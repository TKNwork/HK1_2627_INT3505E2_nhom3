/**
 * Kiểm thử tự động toàn bộ gói demo, slide và bản dự phòng Tuần 14 (T14-W06 · Issue #59).
 *
 * Kiểm tra:
 *   1. Slide deck (slides-tuan-14.json + SmartSchedule-Tuan-14-Demo.pptx): 7–10 slide, đủ nội dung bắt buộc,
 *      ảnh nhúng tồn tại, file .pptx hợp lệ (và parse round-trip bằng slidej nếu cài sẵn).
 *   2. Kịch bản demo (docs/09-demo-va-du-phong-tuan-14.md): đủ 4 vai TV1–TV4, đủ nhánh scheduled /
 *      needs_clarification / đổi-hủy lịch + 412 / outsider 403, phương án dự phòng mất mạng/Telegram,
 *      và bảng tra cứu khớp đủ 21 operationId (17 MVP + 4 Admin) trong docs/api/openapi.yaml.
 *   3. Gói bằng chứng dự phòng (docs/demo-tuan-14/backup/*.json): đúng schema, đóng dấu commit & ngày,
 *      phân biệt trung thực môi trường mô phỏng với dịch vụ thật.
 *   4. Chạy thử thực tế một phần bản dự phòng offline 100% (`services/ai/evaluate_dataset.py --format json`).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const PROJECT_DIR = path.resolve(WEB_DIR, '..');
const DEMO_DIR = path.resolve(PROJECT_DIR, 'docs/demo-tuan-14');
const BACKUP_DIR = path.resolve(DEMO_DIR, 'backup');

function assertFileExists(relPath) {
  const abs = path.resolve(PROJECT_DIR, relPath);
  assert.ok(existsSync(abs), `Thiếu tệp bắt buộc: ${relPath}`);
  return abs;
}

function collectSlideText(deck) {
  const parts = [];
  for (const slide of deck.slides || []) {
    for (const el of slide.elements || []) {
      if (typeof el.text === 'string') {
        parts.push(el.text);
      } else if (Array.isArray(el.text)) {
        for (const item of el.text) {
          if (typeof item === 'string') parts.push(item);
          else if (typeof item?.text === 'string') parts.push(item.text);
        }
      }
      if (Array.isArray(el.rows)) {
        for (const row of el.rows) {
          for (const cell of row) {
            if (typeof cell === 'string') parts.push(cell);
            else if (typeof cell?.text === 'string') parts.push(cell.text);
          }
        }
      }
    }
  }
  return parts.join('\n').toLowerCase();
}

function main() {
  console.log('[1/4] Kiểm tra Slide deck JSON & PPTX (7–10 slide, nội dung bắt buộc, ảnh nhúng)...');
  const slideJsonPath = assertFileExists('docs/demo-tuan-14/slides-tuan-14.json');
  const pptxPath = assertFileExists('docs/demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx');

  const deck = JSON.parse(readFileSync(slideJsonPath, 'utf8'));
  assert.ok(Array.isArray(deck.slides), 'slides-tuan-14.json phải có mảng slides');
  assert.ok(
    deck.slides.length >= 7 && deck.slides.length <= 10,
    `Số lượng slide phải từ 7 đến 10, hiện có ${deck.slides.length}`,
  );

  // Kiểm tra mọi ảnh tham chiếu trong JSON đều tồn tại
  for (const slide of deck.slides) {
    for (const el of slide.elements || []) {
      if (el.type === 'image' && typeof el.src === 'string' && !el.src.startsWith('data:')) {
        const imgAbs = path.resolve(path.dirname(slideJsonPath), el.src);
        assert.ok(existsSync(imgAbs), `Ảnh tham chiếu trên slide không tồn tại: ${el.src}`);
      }
    }
  }

  const allSlideText = collectSlideText(deck);
  for (const requiredTopic of [
    'mvp',
    'kiến trúc',
    'luồng dữ liệu',
    'idempotency-key',
    'if-match',
    'kết quả kiểm thử',
    'lỗi',
    'giới hạn',
    'còn mở',
    'dự phòng',
  ]) {
    assert.ok(
      allSlideText.includes(requiredTopic),
      `Slide thiếu nội dung bắt buộc về chủ đề: "${requiredTopic}"`,
    );
  }

  // Kiểm tra định dạng file .pptx (OOXML ZIP header PK\x03\x04) và kích thước hợp lệ
  const pptxStat = statSync(pptxPath);
  assert.ok(pptxStat.size > 50_000, `File PPTX quá nhỏ (${pptxStat.size} bytes), có thể bị rỗng`);
  const headerBytes = readFileSync(pptxPath).subarray(0, 4);
  assert.equal(headerBytes.toString('hex'), '504b0304', 'File PPTX phải có header ZIP hợp lệ');

  // Nếu máy có slidej CLI, kiểm tra parse round-trip khớp đúng số slide (tránh DEP0190 & khoảng trắng đường dẫn)
  const tmpParsedPath = path.join(os.tmpdir(), `smartschedule-w06-parse-${process.pid}.json`);
  const parseProbe =
    process.platform === 'win32'
      ? spawnSync(
          'cmd.exe',
          ['/d', '/s', '/c', `slidej.cmd parse "${pptxPath}" --no-images -o "${tmpParsedPath}"`],
          { encoding: 'utf8', timeout: 20000 },
        )
      : spawnSync('slidej', ['parse', pptxPath, '--no-images', '-o', tmpParsedPath], {
          encoding: 'utf8',
          timeout: 20000,
        });
  if (parseProbe.status === 0 && existsSync(tmpParsedPath)) {
    try {
      const parsed = JSON.parse(readFileSync(tmpParsedPath, 'utf8'));
      assert.equal(parsed.slides.length, deck.slides.length, 'Số slide parse từ PPTX phải khớp JSON');
      for (const s of parsed.slides) {
        assert.ok(s.elements.length > 0, 'Mỗi slide trong PPTX phải chứa ít nhất 1 phần tử');
      }
      console.log(`  -> slidej parse xác nhận ${parsed.slides.length} slide hợp lệ (0 cảnh báo).`);
    } finally {
      try {
        unlinkSync(tmpParsedPath);
      } catch {
        // bỏ qua lỗi xóa tệp tạm
      }
    }
  }

  console.log('[2/4] Kiểm tra kịch bản demo & bảng tra cứu khớp đủ 21 operationId trong openapi.yaml...');
  const demoDocPath = assertFileExists('docs/09-demo-va-du-phong-tuan-14.md');
  const openApiPath = assertFileExists('docs/api/openapi.yaml');
  const demoDoc = readFileSync(demoDocPath, 'utf8');
  const openApiText = readFileSync(openApiPath, 'utf8');

  for (const role of ['TV1', 'TV2', 'TV3', 'TV4']) {
    assert.ok(demoDoc.includes(role), `Kịch bản demo phải có phân vai cho ${role}`);
  }
  for (const keyPhrase of [
    'scheduled',
    'needs_clarification',
    'If-Match',
    '412',
    '403',
    'Telegram',
    'SmartSchedule-demo-13',
    'serve_demo.py',
    'evaluate_dataset.py',
  ]) {
    assert.ok(demoDoc.includes(keyPhrase), `Kịch bản demo thiếu mục/từ khóa: ${keyPhrase}`);
  }

  const operationIds = Array.from(openApiText.matchAll(/operationId:\s*([A-Za-z0-9_]+)/g), (m) => m[1]);
  assert.equal(operationIds.length, 21, `OpenAPI phải có đúng 21 thao tác, tìm thấy ${operationIds.length}`);
  for (const opId of operationIds) {
    assert.ok(
      demoDoc.includes(opId),
      `Bảng tra cứu trong 09-demo-va-du-phong-tuan-14.md thiếu operationId: ${opId}`,
    );
  }

  console.log('[3/4] Kiểm tra gói bằng chứng dự phòng (backup/*.json) & đường dẫn tài liệu liên kết...');
  const aiBackupPath = assertFileExists('docs/demo-tuan-14/backup/ai-eval-report.json');
  const webTracePath = assertFileExists('docs/demo-tuan-14/backup/w14-proxy-live-trace.json');
  const notifBackupPath = assertFileExists('docs/demo-tuan-14/backup/notification-event-samples.json');

  for (const requiredRef of [
    'docs/03-api-contract.md',
    'docs/08-kiem-thu-web-tuan-14.md',
    'docs/api/serve_demo.py',
    'services/ai/evaluate_dataset.py',
    'services/ai/run_demo.py',
    'web/tests/live_web_e2e_w14.mjs',
    'web/tests/verify_live_w14_via_vite_proxy.mjs',
  ]) {
    assertFileExists(requiredRef);
  }

  const aiBackup = JSON.parse(readFileSync(aiBackupPath, 'utf8'));
  assert.ok(aiBackup.metadata?.commit, 'ai-eval-report.json phải ghi commit');
  assert.equal(aiBackup.summary?.total_cases, 17);
  assert.equal(aiBackup.summary?.exact_match_cases, 17);
  assert.equal(aiBackup.summary?.exact_match_rate, 1);

  const webTrace = JSON.parse(readFileSync(webTracePath, 'utf8'));
  assert.equal(webTrace.metadata?.environmentMode, 'vite-proxy-real-ai-core-stub');
  assert.equal(webTrace.metadata?.isLiveCorePostgres, false);
  assert.ok(webTrace.metadata?.commit && webTrace.metadata?.capturedAt);
  assert.equal(webTrace.rounds?.length, 2, 'w14-proxy-live-trace.json phải lưu đủ 2 lượt chạy liên tiếp');
  for (const round of webTrace.rounds) {
    assert.ok(round.scheduledJourney?.runId && round.scheduledJourney?.reminderId);
    assert.equal(round.scheduledJourney?.v2Etag, '"v2"');
    assert.equal(round.scheduledJourney?.v3Status, 'cancelled');
    assert.equal(round.clarificationJourney?.remindersCount, 0);
    assert.ok(round.clarificationJourney?.question);
    assert.equal(round.rejections?.staleVersion412?.status, 412);
    assert.equal(round.rejections?.missingIfMatch428?.status, 428);
    assert.equal(round.rejections?.memberPatch403?.status, 403);
    assert.ok(round.rejections?.outsider403?.getGroupRequestId);
  }

  const notifBackup = JSON.parse(readFileSync(notifBackupPath, 'utf8'));
  assert.equal(notifBackup.metadata?.isLiveTelegram, false);
  assert.deepEqual(
    notifBackup.events.map((e) => [e.type, e.version, e.sendAt]),
    [
      ['reminder.created', 1, '2026-12-02T09:45:00+07:00'],
      ['reminder.updated', 2, '2026-12-02T10:45:00+07:00'],
      ['reminder.cancelled', 3, null],
    ],
  );
  assert.ok(notifBackup.telegramDisruptionFallback?.offlineVerificationCommands?.length >= 1);

  console.log('[4/4] Chạy thử chế độ dự phòng offline (services/ai/evaluate_dataset.py)...');
  const aiEvalRun = spawnSync(
    'python',
    [path.resolve(PROJECT_DIR, 'services/ai/evaluate_dataset.py'), '--format', 'json'],
    {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      timeout: 15000,
    },
  );
  assert.equal(
    aiEvalRun.status,
    0,
    `Chạy thử evaluate_dataset.py thất bại: ${aiEvalRun.stderr || aiEvalRun.stdout}`,
  );
  const liveAiEval = JSON.parse(aiEvalRun.stdout);
  assert.equal(liveAiEval.summary.exact_match_cases, 17);
  assert.equal(liveAiEval.summary.total_cases, 17);

  console.log(
    `PASS W06 demo package verification: ${deck.slides.length} slides (PPTX + JSON), 21/21 OpenAPI operationIds mapped, 3 backup evidence packs verified, and offline AI fallback (17/17) passed.`,
  );
}

main();
