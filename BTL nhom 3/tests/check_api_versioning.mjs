// #107 · Demo ngoại tuyến. Chỉ thay fetch trong lúc gọi Web hiện tại.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coreApi, hasExplicitDateTimeOffset, normalizeReminder } from '../web/src/api/client.js';
import { computeReminderSchedule } from '../web/src/utils/reminderFormat.js';

function fixture(version) {
  const url = new URL(`../docs/assets/api-versioning/reminders-${version}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

const v1 = fixture('v1');
const v2 = fixture('v2');
const groupId = v1.items[0].groupId;
const { startsAt, ...unchanged } = v1.items[0];
assert.deepEqual(v2, { items: [{ ...unchanged, startTime: startsAt }], nextCursor: v1.nextCursor });

// Tái hiện lỗi nếu API v1 bị đổi cấu trúc ngay trên đường dẫn cũ.
async function currentWeb(page) {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(page, { status: 200 });
    return await coreApi.listReminders('demo', groupId, { status: 'active' });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Đề xuất cho riêng GET danh sách. Giữ một tên trường duy nhất trong Web.
function readPage(page, apiVersion) {
  const items = page.items.map(({ startsAt, startTime, ...rest }) => {
    const time = apiVersion === 'v2' ? startTime : startsAt;
    if (!hasExplicitDateTimeOffset(time)) throw new Error('INVALID_START_TIME');
    return normalizeReminder({ ...rest, startsAt: time });
  });
  return { items, nextCursor: page.nextCursor };
}

function checkSchedule(page) {
  assert.deepEqual(page, v1);
  const schedule = computeReminderSchedule(page.items[0], { viewerTimeZone: 'Asia/Ho_Chi_Minh' });
  assert.equal(schedule.valid, true);
  assert.equal(schedule.meetingTime, '09:00');
  assert.equal(schedule.remindTime, '08:45');
}

checkSchedule(await currentWeb(v1));
console.log('PASS 01  Web hiện tại + v1 → họp 09:00, nhắc 08:45');

await assert.rejects(currentWeb(v2), { status: 502, code: 'INVALID_RESPONSE' });
console.log('PASS 02  Web hiện tại + JSON v2 → HTTP 200, Web báo 502 INVALID_RESPONSE');

checkSchedule(readPage(v1, 'v1'));
console.log('PASS 03  Web đề xuất + v1 → giữ nguyên dữ liệu');

checkSchedule(readPage(v2, 'v2'));
const nextPage = readPage({ ...v2, nextCursor: 'trang-sau' }, 'v2');
assert.equal(nextPage.nextCursor, 'trang-sau');
console.log('PASS 04  Web đề xuất + v2 → họp 09:00, nhắc 08:45, giữ nextCursor');

const before = readPage(v2, 'v2');
const after = readPage(v1, 'v1');
assert.deepEqual(after, before);
console.log('PASS 05  Đổi nguồn v2 → v1 → giữ nguyên lịch và trường version');

for (const badItem of [unchanged, { ...unchanged, startTime: '' }, { ...unchanged, startTime: '2026-12-15T09:00:00' }]) {
  assert.throws(() => readPage({ items: [badItem], nextCursor: null }, 'v2'), /INVALID_START_TIME/);
}
console.log('PASS 06  Từ chối giờ thiếu, trống hoặc thiếu múi giờ');
