import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, runLiveJourney } from '../web/tests/live_web_e2e_w14.mjs';

const project = `smartschedule-n06-${randomUUID().slice(0, 8)}`;
const env = {
  ...process.env,
  COMPOSE_DISABLE_ENV_FILE: '1',
  CORE_JWT_SECRET: randomUUID(),
  CORE_DB_PASSWORD: randomUUID(),
  NOTIFICATION_DB_PASSWORD: randomUUID(),
  DEMO_PASSWORD: 'SmartSchedule-demo-13',
  AI_API_KEY: '',
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_BOT_USERNAME: '',
  NOTIFICATION_INTERNAL_API_KEY: randomUUID(),
};
const composeArgs = ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'tests/compose.notification-w14.yaml'];

function compose(args, stdio = 'pipe') {
  return execFileSync('docker', [...composeArgs, ...args], { env, stdio, encoding: 'utf8' });
}

function sql(service, database, statement) {
  return compose([
    'exec', '-T', service, 'psql', '-X', '-U', 'smartschedule', '-d', database,
    '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement,
  ]).trim();
}

const core = (statement) => sql('core-db', 'smartschedule_core', statement);
const notify = (statement) => sql('notification-db', 'smartschedule_notification', statement);

function uuid(value) {
  assert.match(value, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  return `'${value}'::uuid`;
}

async function waitFor(description, read, ready) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const result = read();
    if (ready(result)) return result;
    await delay(350);
  }
  throw new Error(`Quá thời gian chờ ${description}`);
}

function outbox(reminderId) {
  return JSON.parse(core(`
    SELECT COALESCE(json_agg(payload ORDER BY version), '[]'::json)
    FROM reminder_outbox WHERE reminder_id = ${uuid(reminderId)} AND published_at IS NOT NULL
  `));
}

function applied(reminderId) {
  return JSON.parse(notify(`
    SELECT COALESCE(json_agg(json_build_object('eventId', event_id, 'version', version,
      'type', event_type, 'groupId', group_id) ORDER BY version), '[]'::json)
    FROM applied_reminder_events WHERE reminder_id = ${uuid(reminderId)}
  `));
}

function deliveries(reminderId) {
  return JSON.parse(notify(`
    SELECT COALESCE(json_agg(json_build_object('reminderId', reminder_id, 'version', version,
      'userId', user_id, 'status', status, 'scheduledAt', scheduled_at, 'sentAt', sent_at,
      'attemptCount', attempt_count, 'result', result_detail) ORDER BY version, user_id), '[]'::json)
    FROM reminder_deliveries WHERE reminder_id = ${uuid(reminderId)}
  `));
}

async function checkExtraApi({ trace, request, pollAnalysisRun, ownerToken }) {
  const { data: room } = await request('POST', '/api/v1/groups', 201, {
    token: ownerToken, body: { name: `N06 No Action ${trace.runTag}` },
  });
  const group = `/api/v1/groups/${room.id}`;
  const invalid = await request('POST', `${group}/messages`, 422, {
    token: ownerToken, body: { text: '' }, expectedCode: 'VALIDATION_ERROR',
  });
  trace.rejections.invalidMessage = {
    status: 422, code: invalid.data.code, requestId: invalid.data.requestId,
  };

  const { data: messages } = await request('GET', `${group}/messages`, 200, { token: ownerToken });
  assert.equal(messages.items.length, 0);
  const dialogue = [
    'Mọi người gửi link slide vào nhóm nhé.',
    'Mình vừa đẩy bản mới lên Drive rồi.',
    '@AI xem giúp nhóm có lịch nào chưa.',
  ];
  let trigger;
  for (const text of dialogue) {
    const posted = await request('POST', `${group}/messages`, 201, { token: ownerToken, body: { text } });
    trigger = posted.data.id;
  }
  const accepted = await request('POST', `${group}/analysis-runs`, 202, {
    token: ownerToken,
    extraHeaders: { 'Idempotency-Key': `n06-no-action-${randomUUID()}` },
    body: { triggerMessageId: trigger },
  });
  assert.ok(accepted.location);
  const { run } = await pollAnalysisRun(ownerToken, accepted.location);
  assert.equal(run.status, 'completed');
  assert.equal(run.outcome, 'no_action');
  assert.equal(run.reminderId, null);
  const { data: reminderList } = await request('GET', `${group}/reminders`, 200, { token: ownerToken });
  assert.equal(reminderList.items.length, 0);
  const { data: after } = await request('GET', `${group}/messages`, 200, { token: ownerToken });
  assert.equal(after.items.filter((message) => message.senderType === 'ai').length, 0);
  trace.noActionJourney = { groupId: room.id, triggerMessageId: trigger, runId: run.id, remindersCount: 0 };
}

async function verifyIntegrations(webUrl) {
  let recipients;
  let originalDeliveries;
  const config = { ...parseArgs([]), webUrl, demoPassword: env.DEMO_PASSWORD };
  const scheduledDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const updatedStartsAt = new Date(Date.now() + 86400000).toISOString();

  const trace = await runLiveJourney(config, {
    checkWebPage: false,
    scheduledDate,
    updatedStartsAt,
    extraApiChecks: checkExtraApi,
    async onScheduled({ reminder, ownerId, memberId, remindersCount }) {
      assert.equal(remindersCount, 1, 'Retry cùng khóa phải giữ đúng một lịch trong phòng');
      recipients = [ownerId, memberId].sort();
      originalDeliveries = await waitFor('kết quả gửi v1', () => deliveries(reminder.id),
        (rows) => rows.length === 2 && rows.every((row) => ['sent', 'skipped'].includes(row.status)));
      const sent = originalDeliveries.find((row) => row.userId === ownerId);
      const skipped = originalDeliveries.find((row) => row.userId === memberId);
      assert.equal(sent?.status, 'sent');
      assert.equal(sent.attemptCount, 1);
      assert.ok(sent.sentAt && Date.parse(sent.sentAt) >= Date.parse(sent.scheduledAt));
      assert.equal(skipped?.status, 'skipped');
      assert.equal(skipped.attemptCount, 0);
      assert.equal(skipped.result, 'not_linked');
    },
  });

  const journey = trace.scheduledJourney;
  const { reminderId, groupId } = journey;
  assert.equal(core(`
    SELECT count(*) FROM analysis_runs a
    JOIN reminders r ON r.analysis_run_id = a.id AND r.group_id = a.group_id
    WHERE a.id = ${uuid(journey.runId)} AND a.trigger_message_id = ${uuid(journey.triggerMessageId)}
      AND r.id = ${uuid(reminderId)} AND r.group_id = ${uuid(groupId)}
  `), '1', 'Core DB phải ghép đúng tin kích hoạt → lần phân tích → lịch nhắc');
  const events = await waitFor('Core xuất đủ ba phiên bản', () => outbox(reminderId), (rows) => rows.length >= 3);
  const received = await waitFor('Notification nhận sự kiện hủy', () => applied(reminderId), (rows) => rows.length >= 3);
  const types = ['reminder.created', 'reminder.updated', 'reminder.cancelled'];
  assert.deepEqual(events.map(({ type }) => type), types);
  assert.equal(new Set(events.map(({ eventId }) => eventId)).size, 3);
  assert.deepEqual(received, events.map(({ eventId, version, type, groupId: eventGroup }) => ({
    eventId, version, type, groupId: eventGroup,
  })));
  const startsAts = [journey.v1StartsAt, journey.v2StartsAt];
  for (const [index, event] of events.entries()) {
    assert.equal(event.version, index + 1);
    assert.equal(event.groupId, groupId);
    assert.equal(event.reminderId, reminderId);
    assert.deepEqual(event.recipientUserIds.sort(), recipients);
    if (index < 2) {
      assert.equal(Date.parse(event.sendAt), Date.parse(startsAts[index]) - 15 * 60000);
    } else {
      assert.equal(event.sendAt, null);
    }
  }
  const rows = deliveries(reminderId);
  assert.equal(rows.length, 4, 'Mỗi phiên bản v1/v2 có đúng hai lượt và v3 không sinh lượt mới');
  assert.deepEqual(rows.filter((row) => row.version === 1), originalDeliveries);
  const cancelled = rows.filter((row) => row.version === 2);
  assert.deepEqual(cancelled.map((row) => row.userId), recipients);
  for (const row of cancelled) {
    assert.equal(row.status, 'cancelled');
    assert.equal(row.attemptCount, 0);
    assert.equal(row.sentAt, null);
    assert.equal(Date.parse(row.scheduledAt), Date.parse(events[1].sendAt));
  }
  for (const row of originalDeliveries) {
    assert.equal(Date.parse(row.scheduledAt), Date.parse(events[0].sendAt));
  }
  for (const emptyGroup of [trace.noActionJourney.groupId, trace.clarificationJourney.groupId]) {
    assert.equal(core(`
      SELECT count(*) FROM reminder_outbox WHERE payload->>'groupId' = ${uuid(emptyGroup)}::text
    `), '0');
    assert.equal(notify(`SELECT count(*) FROM applied_reminder_events WHERE group_id = ${uuid(emptyGroup)}`), '0');
  }
  return { ...trace, notification: { events: received, deliveries: rows } };
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--report'),
    'Cách dùng: node tests/smoke_notification_w14.mjs [--report <file.json>]');
  const services = compose(['config', '--services']).trim().split(/\r?\n/);
  assert.ok(services.includes('core-outbox'),
    'Checkout tích hợp cần có Core outbox (#51) trước khi chạy N06.');
  const report = { project, telegram: 'simulated', runs: [] };
  try {
    compose(['up', '-d', '--build', '--wait', '--wait-timeout', '120',
      'gateway', 'ai', 'core-outbox', 'notification-worker'], 'inherit');
    const address = compose(['port', 'gateway', '8080']).trim();
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    const webUrl = `http://${address}`;
    compose(['exec', '-T', 'core', 'python', '-m', 'app.seed'], 'inherit');
    await waitFor('migration Notification', () => notify("SELECT to_regclass('telegram_links') IS NOT NULL"), (value) => value === 't');
    const owner = core("SELECT id FROM users WHERE email = 'owner@smartschedule.example.com'");
    notify(`
      INSERT INTO telegram_links (user_id, code_hash, code_expires_at, telegram_chat_id, linked_at)
      VALUES (${uuid(owner)}, 'n06-demo-fixture', now(), 123, now())
    `);

    execFileSync('python', ['tests/smoke_core.py', '--base-url', webUrl, '--include-week14'], { env, stdio: 'inherit' });
    for (let index = 1; index <= 2; index += 1) {
      const trace = await verifyIntegrations(webUrl);
      report.runs.push(trace);
      console.log(`PASS N06 lượt ${index}/2 · ${trace.runTag} · ${trace.scheduledJourney.reminderId}`);
    }
    assert.notEqual(report.runs[0].scheduledJourney.groupId, report.runs[1].scheduledJourney.groupId);
    if (args.length) writeFileSync(resolve(args[1]), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    else console.log(JSON.stringify(report, null, 2));
  } finally {
    compose(['down', '--volumes', '--remove-orphans'], 'inherit');
  }
}

main().catch((error) => {
  console.error('FAIL N06:', error.stderr?.trim() || error.message);
  process.exitCode = 1;
});
