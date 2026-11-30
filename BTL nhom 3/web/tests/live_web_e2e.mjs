/**
 * Kiểm thử tích hợp End-to-End cho SmartSchedule Web (Issue #22, #23, #24, #25)
 * chạy trực tiếp qua Web Dev Server Proxy (mặc định http://127.0.0.1:5173) -> Gateway -> Core -> PostgreSQL thật.
 *
 * Cách chạy sau khi bật `docker compose up -d --build --wait` và `seed`:
 *   npm run test:live
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const WEB_URL = (process.env.WEB_BASE_URL || 'http://127.0.0.1:5173').replace(/\/$/, '');
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'SmartSchedule-demo-13';

async function request(method, path, expectedStatus, { token = null, body = undefined, cookie = null, expectedCode = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = `refreshToken=${cookie}`;
  let payloadBody;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payloadBody = JSON.stringify(body);
  }

  const res = await fetch(`${WEB_URL}${path}`, {
    method,
    headers,
    body: payloadBody,
  });

  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;

  assert.equal(
    res.status,
    expectedStatus,
    `${method} ${path} mong đợi HTTP ${expectedStatus}, nhận được ${res.status}: ${text}`,
  );

  if (expectedCode) {
    assert.equal(data?.code, expectedCode, `${method} ${path} mong đợi code=${expectedCode}, nhận được ${JSON.stringify(data)}`);
    assert.ok(data?.message, 'Error response cần có message');
    assert.ok(data?.requestId, 'Error response cần có requestId');
  }

  const setCookie = res.headers.get('set-cookie') || '';
  const refreshMatch = /refreshToken=([^;]*)/.exec(setCookie);
  return { data, setCookie, refreshToken: refreshMatch ? refreshMatch[1] : null };
}

async function main() {
  console.log(`[1/5] Kiểm tra trang Web React và /health tại ${WEB_URL}...`);
  const healthRes = await fetch(`${WEB_URL}/health`);
  assert.equal(healthRes.status, 200);
  const indexRes = await fetch(`${WEB_URL}/`);
  assert.equal(indexRes.status, 200);
  const html = await indexRes.text();
  assert.ok(html.includes('<div id="root"></div>'), 'Trang chủ phải chứa #root của React');

  console.log('[2/5] Issue #22: Kiểm tra đăng nhập đúng/sai và phiên qua proxy /api/v1/sessions...');
  await request('POST', '/api/v1/sessions', 401, {
    body: { email: 'owner@smartschedule.example.com', password: 'wrong-password' },
    expectedCode: 'UNAUTHENTICATED',
  });

  const ownerLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: 'owner@smartschedule.example.com', password: DEMO_PASSWORD },
  });
  const ownerToken = ownerLogin.data.accessToken;
  assert.ok(ownerToken);

  const memberLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: 'member@smartschedule.example.com', password: DEMO_PASSWORD },
  });
  const memberToken = memberLogin.data.accessToken;
  const memberId = memberLogin.data.user.id;

  const outsiderEmail = `web-e2e-${randomUUID()}@smartschedule.example.com`;
  const registered = await request('POST', '/api/v1/users', 201, {
    body: { displayName: 'Web E2E User', email: outsiderEmail, password: DEMO_PASSWORD },
  });
  const newUserId = registered.data.id;
  const newUserLogin = await request('POST', '/api/v1/sessions', 201, {
    body: { email: outsiderEmail, password: DEMO_PASSWORD },
  });
  const newUserToken = newUserLogin.data.accessToken;

  console.log('[3/5] Issue #23 & #25: Tạo phòng, kiểm tra phân quyền thêm thành viên (201, 409, 403) và danh sách phòng...');
  const createdGroup = await request('POST', '/api/v1/groups', 201, {
    token: ownerToken,
    body: { name: `Web E2E Room ${randomUUID().slice(0, 8)}` },
  });
  const groupId = createdGroup.data.id;

  // Chủ phòng thêm member thành công (201)
  await request('POST', `/api/v1/groups/${groupId}/memberships`, 201, {
    token: ownerToken,
    body: { userId: memberId },
  });

  // Thêm trùng trả 409 CONFLICT
  await request('POST', `/api/v1/groups/${groupId}/memberships`, 409, {
    token: ownerToken,
    body: { userId: memberId },
    expectedCode: 'CONFLICT',
  });

  // Thành viên thường thêm người khác trả 403 FORBIDDEN
  await request('POST', `/api/v1/groups/${groupId}/memberships`, 403, {
    token: memberToken,
    body: { userId: newUserId },
    expectedCode: 'FORBIDDEN',
  });

  console.log('[4/5] Issue #24: Kiểm tra người ngoài bị chặn 403, hai thành viên chat + trả lời + phân trang cursor after...');
  await request('GET', `/api/v1/groups/${groupId}/messages`, 403, {
    token: newUserToken,
    expectedCode: 'FORBIDDEN',
  });

  const msg1 = await request('POST', `/api/v1/groups/${groupId}/messages`, 201, {
    token: memberToken,
    body: { text: 'Đề xuất họp nhóm lúc 10h ngày 02/12.' },
  });
  const msg2 = await request('POST', `/api/v1/groups/${groupId}/messages`, 201, {
    token: ownerToken,
    body: { text: 'Đồng ý chốt 10h, nhắc trước 15 phút.', replyToId: msg1.data.id },
  });
  assert.equal(msg2.data.replyToId, msg1.data.id);

  const page1 = await request('GET', `/api/v1/groups/${groupId}/messages?limit=1`, 200, {
    token: ownerToken,
  });
  assert.equal(page1.data.items.length, 1);
  assert.ok(page1.data.nextCursor);

  const page2 = await request(
    'GET',
    `/api/v1/groups/${groupId}/messages?limit=1&after=${encodeURIComponent(page1.data.nextCursor)}`,
    200,
    { token: memberToken },
  );
  assert.equal(page2.data.items.length, 1);
  assert.equal(page2.data.items[0].id, msg2.data.id);
  assert.equal(page2.data.nextCursor, null);

  console.log('[5/5] Issue #25 & #23: Chủ phòng thêm tài khoản mới bằng userId -> tài khoản mới thấy phòng trong /me/groups và mở được phòng...');
  await request('POST', `/api/v1/groups/${groupId}/memberships`, 201, {
    token: ownerToken,
    body: { userId: newUserId },
  });

  const newUserGroups = await request('GET', '/api/v1/me/groups?limit=20', 200, {
    token: newUserToken,
  });
  assert.ok(
    newUserGroups.data.items.some((g) => g.id === groupId && g.myRole === 'member'),
    'Tài khoản mới được thêm phải thấy phòng trong GET /api/v1/me/groups',
  );

  const newUserRead = await request('GET', `/api/v1/groups/${groupId}/messages`, 200, {
    token: newUserToken,
  });
  assert.equal(newUserRead.data.items.length, 2);

  console.log('Web Live E2E passed: proxy Vite -> Gateway -> Core -> PostgreSQL hoạt động chính xác cho mọi tiêu chí Issue #22-#25.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
