import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  coreApi,
  createAnalysisRunOperation,
  createIdempotencyKey,
  formatReminderETag,
  hasAiMention,
  hasExplicitDateTimeOffset,
  isAbortError,
  isAnalysisRunPending,
  isAnalysisRunTerminal,
  loadStoredSession,
  normalizeAnalysisRun,
  normalizeReminder,
  parseReminderETag,
  resolveAnalysisRunLocation,
  saveStoredSession,
} from '../api/client.js';
import { parseGroupIdFromPath } from '../App.jsx';
import { findMatchingClarificationMessage } from '../components/ChatPanel.jsx';
import {
  buildReminderStartsAtWithOffset,
  canonicalizeIanaTimeZone,
  computeReminderSchedule,
  extractReminderWallClock,
  getViewerTimeZone,
  sortReminders,
} from '../utils/reminderFormat.js';

describe('API Client & Helpers Contract Tests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it('parseGroupIdFromPath trích xuất đúng groupId từ đường dẫn /groups/:groupId', () => {
    expect(parseGroupIdFromPath('/')).toBeNull();
    expect(parseGroupIdFromPath('/groups/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    expect(parseGroupIdFromPath('/groups/room%201/')).toBe('room 1');
  });

  it('saveStoredSession và loadStoredSession lưu trữ phiên theo từng tab (sessionStorage)', () => {
    expect(loadStoredSession()).toBeNull();
    const sample = {
      accessToken: 'jwt-token-123',
      tokenType: 'Bearer',
      expiresIn: 900,
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        displayName: 'Demo',
        email: 'demo@example.com',
        systemRole: 'user',
        status: 'active',
      },
    };
    saveStoredSession(sample);
    expect(loadStoredSession()).toEqual(sample);

    saveStoredSession(null);
    expect(loadStoredSession()).toBeNull();
  });

  it('coreApi.createMessage không gửi trường replyToId thừa khi tin nhắn thường và gửi đúng khi trả lời', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: '10000000-0000-4000-8000-000000000001',
          groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          senderType: 'user',
          senderId: '11111111-1111-4111-8111-111111111111',
          text: 'Xin chào',
          replyToId: null,
          seq: 1,
          sentAt: '2026-11-30T10:00:00+07:00',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    await coreApi.createMessage('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
      text: '  Xin chào  ',
    });
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ text: 'Xin chào' });

    await coreApi.createMessage('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
      text: 'Đồng ý',
      replyToId: '10000000-0000-4000-8000-000000000001',
    });
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body)).toEqual({
      text: 'Đồng ý',
      replyToId: '10000000-0000-4000-8000-000000000001',
    });
  });

  it('ném ApiRequestError giữ nguyên status, code, message, requestId từ Core khi lỗi HTTP', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            code: 'CONFLICT',
            message: 'Tài khoản đã là thành viên của phòng.',
            requestId: 'abcd1234-0000-4000-8000-000000000000',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      coreApi.addGroupMember('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        userId: '22222222-2222-4222-8222-222222222222',
      }),
    ).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 409,
      code: 'CONFLICT',
      message: 'Tài khoản đã là thành viên của phòng.',
      requestId: 'abcd1234-0000-4000-8000-000000000000',
    });
  });

  it('ném NETWORK_ERROR thân thiện khi mất kết nối mạng tới Gateway', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    try {
      await coreApi.getMe('tok-1');
      expect.unreachable('Phải ném lỗi');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiRequestError);
      expect(err.code).toBe('NETWORK_ERROR');
      expect(err.status).toBe(0);
    }
  });

  it('hasAiMention nhận diện đúng lệnh @AI và bỏ qua tin thường hoặc email', () => {
    expect(hasAiMention('@AI nhắc cả nhóm họp lúc 10h, trước 15 phút.')).toBe(true);
    expect(hasAiMention('@ai tạo lịch giúp nhóm.')).toBe(true);
    expect(hasAiMention('Mọi người ơi @Ai chốt lịch nhé!')).toBe(true);
    expect(hasAiMention('Chốt lịch nhé @AI.')).toBe(true);
    expect(hasAiMention('(@AI) tổng hợp chủ đề này')).toBe(true);
    expect(hasAiMention('Xin chào\n@AI tạo lịch')).toBe(true);

    expect(hasAiMention('Họp ngày mai lúc 10h nhé')).toBe(false);
    expect(hasAiMention('Gửi tài liệu tới contact@ai.com')).toBe(false);
    expect(hasAiMention('Liên hệ @ai.vn để hỗ trợ')).toBe(false);
    expect(hasAiMention('@airlines bay lúc 8h')).toBe(false);
    expect(hasAiMention('@AI2 test')).toBe(false);
    expect(hasAiMention('')).toBe(false);
    expect(hasAiMention(null)).toBe(false);
  });

  it('createIdempotencyKey và createAnalysisRunOperation tạo khóa hợp lệ (1–128 ký tự) và phân biệt lần gọi mới', () => {
    const k1 = createIdempotencyKey();
    const k2 = createIdempotencyKey();
    expect(k1.length).toBeGreaterThanOrEqual(1);
    expect(k1.length).toBeLessThanOrEqual(128);
    expect(k2).not.toBe(k1);

    const opWithoutFocus = createAnalysisRunOperation({
      groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      triggerMessageId: '10000000-0000-4000-8000-000000000001',
    });
    expect(opWithoutFocus.payload).toEqual({
      triggerMessageId: '10000000-0000-4000-8000-000000000001',
    });
    expect('focusMessageId' in opWithoutFocus.payload).toBe(false);

    const opWithFocus = createAnalysisRunOperation({
      groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      triggerMessageId: '10000000-0000-4000-8000-000000000002',
      focusMessageId: '10000000-0000-4000-8000-000000000001',
    });
    expect(opWithFocus.payload).toEqual({
      triggerMessageId: '10000000-0000-4000-8000-000000000002',
      focusMessageId: '10000000-0000-4000-8000-000000000001',
    });
    expect(opWithFocus.idempotencyKey).not.toBe(opWithoutFocus.idempotencyKey);
  });

  it('coreApi.createAnalysisRun gửi đúng header Authorization, Idempotency-Key, body và trả về Location từ 202', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const runId = '11111111-1111-4111-8111-111111111111';
    const expectedLocation = `/api/v1/groups/${groupId}/analysis-runs/${runId}`;

    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: runId,
          status: 'queued',
        }),
        {
          status: 202,
          headers: {
            'Content-Type': 'application/json',
            Location: expectedLocation,
          },
        },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const result1 = await coreApi.createAnalysisRun('tok-session-1', groupId, {
      triggerMessageId: '22222222-2222-4222-8222-222222222222',
      idempotencyKey: 'idem-key-1',
    });

    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/v1/groups/${groupId}/analysis-runs`);
    expect(fetchSpy.mock.calls[0][1].method).toBe('POST');
    expect(fetchSpy.mock.calls[0][1].headers).toMatchObject({
      Authorization: 'Bearer tok-session-1',
      'Idempotency-Key': 'idem-key-1',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({
      triggerMessageId: '22222222-2222-4222-8222-222222222222',
    });
    expect(result1).toMatchObject({
      id: runId,
      runId,
      status: 'queued',
      location: expectedLocation,
      hasLocationHeader: true,
      httpStatus: 202,
      groupId,
      triggerMessageId: '22222222-2222-4222-8222-222222222222',
      focusMessageId: null,
      idempotencyKey: 'idem-key-1',
    });

    await coreApi.createAnalysisRun('tok-session-1', groupId, {
      triggerMessageId: '22222222-2222-4222-8222-222222222223',
      focusMessageId: '22222222-2222-4222-8222-222222222220',
      idempotencyKey: 'idem-key-2',
    });
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body)).toEqual({
      triggerMessageId: '22222222-2222-4222-8222-222222222223',
      focusMessageId: '22222222-2222-4222-8222-222222222220',
    });
  });

  it('coreApi.createAnalysisRun từ chối Idempotency-Key rỗng hoặc >128 ký tự và giữ lỗi 409 CONFLICT từ server', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          code: 'CONFLICT',
          message: 'Cùng Idempotency-Key nhưng payload khác.',
          requestId: 'req-409-idem',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    await expect(
      coreApi.createAnalysisRun('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        triggerMessageId: '22222222-2222-4222-8222-222222222222',
        idempotencyKey: '',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    await expect(
      coreApi.createAnalysisRun('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        triggerMessageId: '22222222-2222-4222-8222-222222222222',
        idempotencyKey: 'k'.repeat(129),
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    expect(fetchSpy).not.toHaveBeenCalled();

    await expect(
      coreApi.createAnalysisRun('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        triggerMessageId: '22222222-2222-4222-8222-222222222222',
        idempotencyKey: 'conflict-key',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      requestId: 'req-409-idem',
    });
  });

  it('ném NETWORK_ERROR khi mất phản hồi giữa chừng lúc đọc body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 202,
        ok: true,
        headers: new Headers(),
        async text() {
          throw new TypeError('network connection lost while reading body');
        },
      })),
    );

    await expect(
      coreApi.createAnalysisRun('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        triggerMessageId: '22222222-2222-4222-8222-222222222222',
        idempotencyKey: 'lost-body-key',
      }),
    ).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });

  it('resolveAnalysisRunLocation chuẩn hóa Location hợp lệ (tương đối & same-origin) và từ chối cross-origin/sai tài nguyên', () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const runId = '11111111-1111-4111-8111-111111111111';

    expect(
      resolveAnalysisRunLocation(`/api/v1/groups/${groupId}/analysis-runs/${runId}?source=header`),
    ).toEqual({
      apiPath: `/groups/${groupId}/analysis-runs/${runId}?source=header`,
      location: `/api/v1/groups/${groupId}/analysis-runs/${runId}?source=header`,
      groupId,
      runId,
    });

    expect(resolveAnalysisRunLocation(`/groups/${groupId}/analysis-runs/${runId}`)).toEqual({
      apiPath: `/groups/${groupId}/analysis-runs/${runId}`,
      location: `/api/v1/groups/${groupId}/analysis-runs/${runId}`,
      groupId,
      runId,
    });

    const sameOriginUrl = `${window.location.origin}/api/v1/groups/${groupId}/analysis-runs/${runId}`;
    expect(resolveAnalysisRunLocation(sameOriginUrl)).toEqual({
      apiPath: `/groups/${groupId}/analysis-runs/${runId}`,
      location: `/api/v1/groups/${groupId}/analysis-runs/${runId}`,
      groupId,
      runId,
    });

    expect(() =>
      resolveAnalysisRunLocation(`https://evil.example.com/api/v1/groups/${groupId}/analysis-runs/${runId}`),
    ).toThrowError(ApiRequestError);
    expect(() =>
      resolveAnalysisRunLocation(`//evil.example.com/api/v1/groups/${groupId}/analysis-runs/${runId}`),
    ).toThrowError(ApiRequestError);
    expect(() => resolveAnalysisRunLocation('/api/v1/me')).toThrowError(ApiRequestError);
    expect(() => resolveAnalysisRunLocation('')).toThrowError(ApiRequestError);
  });

  it('phân biệt trạng thái pending/terminal và chuẩn hóa AnalysisRun từ GET Location', () => {
    expect(isAnalysisRunPending('queued')).toBe(true);
    expect(isAnalysisRunPending('processing')).toBe(true);
    expect(isAnalysisRunPending('completed')).toBe(false);
    expect(isAnalysisRunPending('failed')).toBe(false);

    expect(isAnalysisRunTerminal('completed')).toBe(true);
    expect(isAnalysisRunTerminal('failed')).toBe(true);
    expect(isAnalysisRunTerminal('queued')).toBe(false);
    expect(isAnalysisRunTerminal('processing')).toBe(false);

    expect(
      normalizeAnalysisRun(
        {
          id: '11111111-1111-4111-8111-111111111111',
          status: 'failed',
          outcome: null,
          evidenceMessageIds: [],
          reminderId: null,
          question: null,
          errorCode: 'AI_TIMEOUT',
        },
        {
          groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          location: '/api/v1/groups/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/analysis-runs/11111111-1111-4111-8111-111111111111',
        },
      ),
    ).toMatchObject({
      id: '11111111-1111-4111-8111-111111111111',
      runId: '11111111-1111-4111-8111-111111111111',
      status: 'failed',
      errorCode: 'AI_TIMEOUT',
      outcome: null,
    });

    expect(() =>
      normalizeAnalysisRun({
        id: '11111111-1111-4111-8111-111111111111',
        status: 'completed',
        outcome: null,
      }),
    ).toThrowError(ApiRequestError);
  });

  it('coreApi.getAnalysisRunByLocation gọi GET theo đúng Location kèm Bearer token, chuyển tiếp signal và phân biệt AbortError với lỗi mạng', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const runId = '11111111-1111-4111-8111-111111111111';
    const location = `/api/v1/groups/${groupId}/analysis-runs/${runId}?trace=w02`;

    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: runId,
          status: 'completed',
          outcome: 'scheduled',
          evidenceMessageIds: ['22222222-2222-4222-8222-222222222222'],
          reminderId: '33333333-3333-4333-8333-333333333333',
          question: null,
          errorCode: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const controller = new AbortController();
    const run = await coreApi.getAnalysisRunByLocation('tok-w02', location, {
      signal: controller.signal,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(location);
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        Authorization: 'Bearer tok-w02',
      },
    });
    expect(run).toMatchObject({
      id: runId,
      runId,
      groupId,
      location,
      status: 'completed',
      outcome: 'scheduled',
      reminderId: '33333333-3333-4333-8333-333333333333',
      evidenceMessageIds: ['22222222-2222-4222-8222-222222222222'],
      httpStatus: 200,
    });

    // AbortError phải được giữ nguyên để lớp polling không hiển thị nhầm thành lỗi mạng
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }),
    );

    try {
      await coreApi.getAnalysisRunByLocation('tok-w02', location, { signal: controller.signal });
      expect.unreachable('Phải ném AbortError');
    } catch (err) {
      expect(isAbortError(err)).toBe(true);
      expect(err).not.toBeInstanceOf(ApiRequestError);
    }

    // TimeoutError phải chuyển thành ApiRequestError với code TIMEOUT_ERROR
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      }),
    );

    await expect(coreApi.getAnalysisRunByLocation('tok-w02', location)).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 0,
      code: 'TIMEOUT_ERROR',
    });
  });

  it('coreApi.listReminders gọi đúng query lọc/phân trang, chuyển tiếp signal và chuẩn hóa location rỗng thành null (không sinh dữ liệu giả)', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              groupId,
              title: 'Họp nhóm',
              startsAt: '2026-12-02T10:00:00+07:00',
              timezone: 'Asia/Ho_Chi_Minh',
              location: '   ',
              leadMinutes: 15,
              status: 'active',
              version: 1,
            },
            {
              id: '33333333-3333-4333-8333-333333333334',
              groupId,
              title: 'Báo cáo tuần',
              startsAt: '2026-12-03T14:30:00+07:00',
              timezone: 'Asia/Ho_Chi_Minh',
              location: '  Phòng họp B203  ',
              leadMinutes: 30,
              status: 'cancelled',
              version: 2,
            },
          ],
          nextCursor: 'cursor-next-2',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const controller = new AbortController();
    const page = await coreApi.listReminders(
      'tok-w03',
      groupId,
      {
        status: 'active',
        from: '2026-12-01T00:00:00+07:00',
        to: '2026-12-10T00:00:00+07:00',
        cursor: 'cursor-1',
        limit: 20,
      },
      { signal: controller.signal },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0];
    const parsed = new URL(calledUrl, 'http://localhost');
    expect(parsed.pathname).toBe(`/api/v1/groups/${groupId}/reminders`);
    expect(parsed.searchParams.get('status')).toBe('active');
    expect(parsed.searchParams.get('from')).toBe('2026-12-01T00:00:00+07:00');
    expect(parsed.searchParams.get('to')).toBe('2026-12-10T00:00:00+07:00');
    expect(parsed.searchParams.get('cursor')).toBe('cursor-1');
    expect(parsed.searchParams.get('limit')).toBe('20');
    expect(calledInit).toMatchObject({
      method: 'GET',
      signal: controller.signal,
      headers: { Authorization: 'Bearer tok-w03' },
    });

    expect(page).toEqual({
      items: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          groupId,
          title: 'Họp nhóm',
          startsAt: '2026-12-02T10:00:00+07:00',
          timezone: 'Asia/Ho_Chi_Minh',
          location: null,
          leadMinutes: 15,
          status: 'active',
          version: 1,
        },
        {
          id: '33333333-3333-4333-8333-333333333334',
          groupId,
          title: 'Báo cáo tuần',
          startsAt: '2026-12-03T14:30:00+07:00',
          timezone: 'Asia/Ho_Chi_Minh',
          location: 'Phòng họp B203',
          leadMinutes: 30,
          status: 'cancelled',
          version: 2,
        },
      ],
      nextCursor: 'cursor-next-2',
    });

    await expect(coreApi.listReminders('tok-w03', '')).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
    });

    expect(() => normalizeReminder({ id: 'bad', status: 'unknown' })).toThrowError(
      ApiRequestError,
    );
  });

  it('computeReminderSchedule tính đúng giờ họp 10:00, giờ nhắc 09:45 theo múi giờ IANA (cả Temporal lẫn dự phòng Intl) và không mutate khi sortReminders', () => {
    const fixtureReminder = {
      id: '33333333-3333-4333-8333-333333333333',
      groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Họp nhóm',
      startsAt: '2026-12-02T10:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: null,
      leadMinutes: 15,
      status: 'active',
      version: 1,
    };

    const scheduleNative = computeReminderSchedule(fixtureReminder, {
      viewerTimeZone: 'Asia/Ho_Chi_Minh',
    });
    expect(scheduleNative).toMatchObject({
      valid: true,
      meetingTime: '10:00',
      meetingDate: '02/12/2026',
      meetingDateTime: '10:00 · 02/12/2026',
      remindTime: '09:45',
      remindDate: '02/12/2026',
      remindDateTime: '09:45 · 02/12/2026',
      leadLabel: 'Trước 15 phút',
      location: null,
      localEquivalent: null,
    });
    expect(scheduleNative.timezoneLabel).toContain('Asia/Ho_Chi_Minh');

    // Khi múi giờ thiết bị khác Asia/Ho_Chi_Minh, vẫn hiển thị đúng giờ gốc + bổ sung quy đổi thiết bị
    const scheduleDifferentViewer = computeReminderSchedule(fixtureReminder, {
      viewerTimeZone: 'UTC',
    });
    expect(scheduleDifferentViewer.meetingTime).toBe('10:00');
    expect(scheduleDifferentViewer.remindTime).toBe('09:45');
    expect(scheduleDifferentViewer.localEquivalent).toMatchObject({
      timeZone: 'UTC',
      meetingDateTime: '03:00 · 02/12/2026',
      remindDateTime: '02:45 · 02/12/2026',
    });

    // Kiểm tra trường hợp qua nửa đêm & nhánh dự phòng khi Temporal không khả dụng (Safari cũ)
    const midnightReminder = {
      ...fixtureReminder,
      startsAt: '2026-12-03T00:10:00+07:00',
      leadMinutes: 30,
      location: 'Phòng Lab 305',
    };
    const originalTemporal = globalThis.Temporal;
    vi.stubGlobal('Temporal', undefined);
    try {
      const fallbackFixture = computeReminderSchedule(fixtureReminder, {
        viewerTimeZone: 'Asia/Ho_Chi_Minh',
      });
      expect(fallbackFixture.meetingDateTime).toBe('10:00 · 02/12/2026');
      expect(fallbackFixture.remindDateTime).toBe('09:45 · 02/12/2026');

      const fallbackMidnight = computeReminderSchedule(midnightReminder, {
        viewerTimeZone: 'Asia/Ho_Chi_Minh',
      });
      expect(fallbackMidnight.meetingDateTime).toBe('00:10 · 03/12/2026');
      expect(fallbackMidnight.remindDateTime).toBe('23:40 · 02/12/2026');
      expect(fallbackMidnight.location).toBe('Phòng Lab 305');
    } finally {
      vi.stubGlobal('Temporal', originalTemporal);
    }

    // sortReminders sắp theo startsAt tăng dần rồi id tăng dần mà không mutate mảng đầu vào
    const rawList = [
      { id: 'b-id', startsAt: '2026-12-02T10:00:00+07:00' },
      { id: 'a-id', startsAt: '2026-12-02T10:00:00+07:00' },
      { id: 'c-id', startsAt: '2026-12-02T08:30:00+07:00' },
    ];
    const sorted = sortReminders(rawList);
    expect(sorted.map((item) => item.id)).toEqual(['c-id', 'a-id', 'b-id']);
    expect(rawList.map((item) => item.id)).toEqual(['b-id', 'a-id', 'c-id']);
  });

  it('findMatchingClarificationMessage ghép đúng tin nhắn senderType=ai do Core đăng và bỏ qua tin người dùng', () => {
    const question = 'Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?';
    const triggerId = '22000000-0000-4000-8000-000000000003';
    const messages = [
      { id: 'm1', senderType: 'user', text: question, replyToId: null, seq: 1 },
      { id: 'm2', senderType: 'ai', text: question, replyToId: null, seq: 2 },
      { id: triggerId, senderType: 'user', text: '@AI nhóm họp lúc nào?', replyToId: null, seq: 3 },
      { id: 'm4', senderType: 'ai', text: question, replyToId: triggerId, seq: 4 },
    ];

    const matched = findMatchingClarificationMessage(messages, {
      status: 'completed',
      outcome: 'needs_clarification',
      question,
      triggerMessageId: triggerId,
      triggerSeq: 3,
    });
    expect(matched?.id).toBe('m4');

    expect(
      findMatchingClarificationMessage(
        [{ id: 'm1', senderType: 'user', text: question, replyToId: triggerId, seq: 4 }],
        { status: 'completed', outcome: 'needs_clarification', question, triggerMessageId: triggerId },
      ),
    ).toBeNull();
  });

  it('formatReminderETag, parseReminderETag và hasExplicitDateTimeOffset kiểm tra chặt hợp đồng C05/W04', () => {
    expect(formatReminderETag(1)).toBe('"v1"');
    expect(formatReminderETag(2)).toBe('"v2"');
    expect(formatReminderETag(15)).toBe('"v15"');
    expect(() => formatReminderETag(0)).toThrowError(ApiRequestError);
    expect(() => formatReminderETag(-1)).toThrowError(ApiRequestError);
    expect(() => formatReminderETag(1.5)).toThrowError(ApiRequestError);
    expect(() => formatReminderETag('v1')).toThrowError(ApiRequestError);

    expect(parseReminderETag('"v1"')).toBe(1);
    expect(parseReminderETag(' "v42" ')).toBe(42);
    expect(parseReminderETag('W/"v2"')).toBeNull();
    expect(parseReminderETag('v2')).toBeNull();
    expect(parseReminderETag('"v0"')).toBeNull();
    expect(parseReminderETag(null)).toBeNull();

    expect(hasExplicitDateTimeOffset('2026-12-02T11:00:00+07:00')).toBe(true);
    expect(hasExplicitDateTimeOffset('2026-12-02T04:00:00Z')).toBe(true);
    expect(hasExplicitDateTimeOffset('2026-12-02T11:00:00-05:00')).toBe(true);
    expect(hasExplicitDateTimeOffset('2026-12-02T11:00:00')).toBe(false);
    expect(hasExplicitDateTimeOffset('2026-12-02')).toBe(false);
    expect(hasExplicitDateTimeOffset('')).toBe(false);
  });

  it('coreApi.updateReminder gửi PATCH kèm If-Match mạnh, đúng payload oneOf và đọc ETag/Reminder mới', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const reminderId = '33333333-3333-4333-8333-333333333333';

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: reminderId,
            groupId,
            title: 'Họp nhóm',
            startsAt: '2026-12-02T11:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: null,
            leadMinutes: 15,
            status: 'active',
            version: 2,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              ETag: '"v2"',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: reminderId,
            groupId,
            title: 'Họp nhóm',
            startsAt: '2026-12-02T11:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: null,
            leadMinutes: 15,
            status: 'cancelled',
            version: 3,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              ETag: '"v3"',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'VERSION_MISMATCH',
            message: 'Phiên bản lịch đã thay đổi.',
            requestId: 'req-412-patch',
          }),
          { status: 412, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchSpy);

    const rescheduled = await coreApi.updateReminder('tok-owner', groupId, reminderId, {
      version: 1,
      startsAt: '2026-12-02T11:00:00+07:00',
    });

    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/v1/groups/${groupId}/reminders/${reminderId}`);
    expect(fetchSpy.mock.calls[0][1].method).toBe('PATCH');
    expect(fetchSpy.mock.calls[0][1].headers).toMatchObject({
      Authorization: 'Bearer tok-owner',
      'If-Match': '"v1"',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({
      startsAt: '2026-12-02T11:00:00+07:00',
    });
    expect(rescheduled).toMatchObject({
      httpStatus: 200,
      etag: '"v2"',
      etagVersion: 2,
      ifMatch: '"v1"',
      reminder: {
        id: reminderId,
        startsAt: '2026-12-02T11:00:00+07:00',
        status: 'active',
        version: 2,
      },
    });

    const cancelled = await coreApi.updateReminder('tok-owner', groupId, reminderId, {
      version: 2,
      status: 'cancelled',
    });
    expect(fetchSpy.mock.calls[1][1].headers).toMatchObject({
      'If-Match': '"v2"',
    });
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body)).toEqual({
      status: 'cancelled',
    });
    expect(cancelled).toMatchObject({
      etag: '"v3"',
      etagVersion: 3,
      reminder: { status: 'cancelled', version: 3 },
    });

    await expect(
      coreApi.updateReminder('tok-owner', groupId, reminderId, {
        version: 1,
        startsAt: '2026-12-02T14:00:00+07:00',
      }),
    ).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 412,
      code: 'VERSION_MISMATCH',
      requestId: 'req-412-patch',
    });

    // Kiểm tra chặn payload/header sai hợp đồng ngay tại client trước khi gọi fetch
    const callsBeforeValidation = fetchSpy.mock.calls.length;
    await expect(
      coreApi.updateReminder('tok-owner', groupId, reminderId, {
        version: 1,
        startsAt: '2026-12-02T11:00:00', // thiếu offset
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      coreApi.updateReminder('tok-owner', groupId, reminderId, {
        version: 1,
        startsAt: '2026-12-02T11:00:00+07:00',
        status: 'cancelled', // gửi cả 2 trường vi phạm oneOf
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      coreApi.updateReminder('tok-owner', groupId, reminderId, {
        version: 1,
        status: 'active', // chỉ cho phép cancelled
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      coreApi.updateReminder('tok-owner', groupId, reminderId, {
        version: 0,
        status: 'cancelled',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeValidation);
  });

  it('extractReminderWallClock và buildReminderStartsAtWithOffset giữ đúng offset theo múi giờ lịch (cả Temporal lẫn dự phòng Intl)', () => {
    expect(extractReminderWallClock('2026-12-02T10:00:00+07:00', 'Asia/Ho_Chi_Minh')).toEqual({
      valid: true,
      date: '2026-12-02',
      time: '10:00',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    expect(extractReminderWallClock('2026-12-02T03:00:00Z', 'Asia/Ho_Chi_Minh')).toEqual({
      valid: true,
      date: '2026-12-02',
      time: '10:00',
      timeZone: 'Asia/Ho_Chi_Minh',
    });

    const vn11 = buildReminderStartsAtWithOffset({
      date: '2026-12-02',
      time: '11:00',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    expect(vn11).toMatchObject({
      valid: true,
      startsAt: '2026-12-02T11:00:00+07:00',
      offset: '+07:00',
      dstConflict: false,
    });

    // Kiểm tra phát hiện DST gap ở America/New_York (02:30 ngày 09/03/2025 bị nhảy giờ)
    const dstGap = buildReminderStartsAtWithOffset({
      date: '2025-03-09',
      time: '02:30',
      timeZone: 'America/New_York',
    });
    expect(dstGap.valid).toBe(true);
    expect(dstGap.dstConflict).toBe(true);
    expect(hasExplicitDateTimeOffset(dstGap.startsAt)).toBe(true);

    // Từ chối ngày không tồn tại trên lịch
    expect(
      buildReminderStartsAtWithOffset({
        date: '2026-02-30',
        time: '10:00',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).valid,
    ).toBe(false);

    // Kiểm tra nhánh dự phòng Intl khi Temporal không tồn tại
    const originalTemporal = globalThis.Temporal;
    vi.stubGlobal('Temporal', undefined);
    try {
      expect(extractReminderWallClock('2026-12-02T03:00:00Z', 'Asia/Ho_Chi_Minh')).toEqual({
        valid: true,
        date: '2026-12-02',
        time: '10:00',
        timeZone: 'Asia/Ho_Chi_Minh',
      });
      expect(
        buildReminderStartsAtWithOffset({
          date: '2026-12-02',
          time: '11:00',
          timeZone: 'Asia/Ho_Chi_Minh',
        }),
      ).toMatchObject({
        valid: true,
        startsAt: '2026-12-02T11:00:00+07:00',
        offset: '+07:00',
        dstConflict: false,
      });
      expect(
        buildReminderStartsAtWithOffset({
          date: '2025-07-10',
          time: '09:00',
          timeZone: 'America/New_York',
        }),
      ).toMatchObject({
        valid: true,
        startsAt: '2025-07-10T09:00:00-04:00',
        offset: '-04:00',
      });
    } finally {
      vi.stubGlobal('Temporal', originalTemporal);
    }
  });

  it('coreApi hỗ trợ đầy đủ lịch cá nhân (/me/calendar*) và tạo tay lịch phòng (POST /groups/:id/reminders)', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const eventId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const reminderId = '99999999-9999-4999-8999-999999999999';
    const baseEvent = {
      id: eventId,
      source: 'manual',
      title: 'Lịch cá nhân tự tạo',
      date: '2026-12-14',
      time: '09:30',
      timezone: 'Asia/Ho_Chi_Minh',
      category: 'personal',
      priority: 'high',
      done: false,
      location: 'Phòng 304',
      note: 'Chuẩn bị slide',
      leadMinutes: 15,
      groupId: null,
      groupName: null,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    };

    const fetchSpy = vi.fn(async (input, init) => {
      const url = new URL(input, 'http://localhost');
      const path = url.pathname.slice('/api/v1'.length);
      if (path === '/me/calendar') {
        return new Response(
          JSON.stringify({
            personalEvents: [baseEvent],
            roomReminders: [
              {
                id: reminderId,
                groupId,
                groupName: 'Nhóm 3',
                myRole: 'owner',
                title: 'Họp AI chốt lịch',
                startsAt: '2026-12-15T10:00:00+07:00',
                timezone: 'Asia/Ho_Chi_Minh',
                location: 'Meet',
                leadMinutes: 15,
                status: 'active',
                version: 1,
                origin: 'ai',
                analysisRunId: '11111111-1111-4111-8111-111111111111',
                evidenceMessageIds: ['22222222-2222-4222-8222-222222222222'],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === '/me/calendar-events' && init?.method === 'POST') {
        return new Response(JSON.stringify(baseEvent), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/me/calendar-events/${eventId}` && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ ...baseEvent, done: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === `/me/calendar-events/${eventId}` && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (path === `/groups/${groupId}/reminders` && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: reminderId,
            groupId,
            title: 'Lịch phòng tự tạo',
            startsAt: '2026-12-16T14:00:00+07:00',
            timezone: 'Asia/Ho_Chi_Minh',
            location: 'E3-304',
            leadMinutes: 10,
            status: 'active',
            version: 1,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json', ETag: '"v1"' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const cal = await coreApi.getMyCalendar('tok-1', { source: 'all' });
    expect(cal.personalEvents).toHaveLength(1);
    expect(cal.roomReminders[0]).toMatchObject({
      origin: 'ai',
      myRole: 'owner',
      groupName: 'Nhóm 3',
    });

    const created = await coreApi.createCalendarEvent('tok-1', {
      title: 'Lịch cá nhân tự tạo',
      date: '2026-12-14',
      time: '09:30',
    });
    expect(created.id).toBe(eventId);

    const updated = await coreApi.updateCalendarEvent('tok-1', eventId, { done: true });
    expect(updated.done).toBe(true);

    await expect(coreApi.deleteCalendarEvent('tok-1', eventId)).resolves.toBeNull();

    const createdRoom = await coreApi.createReminder('tok-1', groupId, {
      title: 'Lịch phòng tự tạo',
      startsAt: '2026-12-16T14:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      location: 'E3-304',
      leadMinutes: 10,
    });
    expect(createdRoom).toMatchObject({
      etag: '"v1"',
      etagVersion: 1,
      reminder: { title: 'Lịch phòng tự tạo', version: 1 },
    });

    // Kiểm tra validation ở client
    await expect(
      coreApi.createCalendarEvent('tok-1', { title: '   ', date: '2026-12-14' }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    await expect(
      coreApi.createReminder('tok-1', groupId, {
        title: 'Thiếu offset',
        startsAt: '2026-12-16T14:00:00',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
  });

  it('gọi đúng endpoint DELETE/PATCH cho xóa thành viên, tự rời phòng và chuyển quyền chủ phòng', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const memberId = '22222222-2222-4222-8222-222222222222';
    const fetchSpy = vi.fn(async (url, init) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (path === `/api/v1/groups/${groupId}` && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            id: groupId,
            name: 'Tên mới',
            myRole: 'owner',
            inviteCode: 'invite-123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/api/v1/groups/${groupId}/memberships/${memberId}` && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({
            groupId,
            removedUserId: memberId,
            groupDeleted: true,
            remainingMemberCount: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/api/v1/groups/${groupId}/memberships/me` && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({
            groupId,
            removedUserId: memberId,
            groupDeleted: false,
            remainingMemberCount: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (path === `/api/v1/groups/${groupId}/owner` && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            id: '90000000-0000-4000-8000-000000000002',
            groupId,
            userId: memberId,
            role: 'owner',
            joinedAt: '2026-11-30T08:05:00+07:00',
            displayName: 'Thành viên demo',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const renamed = await coreApi.updateGroup('tok-1', groupId, { name: '  Tên mới  ' });
    expect(renamed.name).toBe('Tên mới');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ name: 'Tên mới' });

    const removed = await coreApi.removeGroupMember('tok-1', groupId, memberId);
    expect(removed).toEqual({
      groupId,
      removedUserId: memberId,
      groupDeleted: true,
      remainingMemberCount: 0,
    });

    const left = await coreApi.leaveGroup('tok-1', groupId);
    expect(left).toEqual({
      groupId,
      removedUserId: memberId,
      groupDeleted: false,
      remainingMemberCount: 2,
    });

    const transferred = await coreApi.transferGroupOwnership('tok-1', groupId, {
      userId: `  ${memberId}  `,
    });
    expect(transferred.role).toBe('owner');
    expect(JSON.parse(fetchSpy.mock.calls[3][1].body)).toEqual({ userId: memberId });
    expect(fetchSpy.mock.calls[1][1].headers.Authorization).toBe('Bearer tok-1');
  });

  it('chuẩn hóa alias múi giờ IANA cũ (Asia/Saigon -> Asia/Ho_Chi_Minh) ở helper, schedule và API client', async () => {
    expect(canonicalizeIanaTimeZone('Asia/Saigon')).toBe('Asia/Ho_Chi_Minh');
    expect(canonicalizeIanaTimeZone('Asia/Calcutta')).toBe('Asia/Kolkata');

    const resolvedSpy = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'Asia/Saigon' });
    expect(getViewerTimeZone()).toBe('Asia/Ho_Chi_Minh');
    resolvedSpy.mockRestore();

    const schedule = computeReminderSchedule(
      {
        id: '33333333-3333-4333-8333-333333333333',
        groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        title: 'Họp nhóm',
        startsAt: '2026-12-20T09:00:00+07:00',
        timezone: 'Asia/Ho_Chi_Minh',
        leadMinutes: 15,
      },
      { viewerTimeZone: 'Asia/Saigon' },
    );
    expect(schedule.valid).toBe(true);
    expect(schedule.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(schedule.localEquivalent).toBeNull();

    const fetchSpy = vi.fn(async (url) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (path === '/api/v1/me/calendar-events') {
        return new Response(
          JSON.stringify({
            id: '44444444-4444-4444-8444-444444444444',
            source: 'manual',
            title: 'Họp',
            date: '2026-12-20',
            time: '09:00',
            timezone: 'Asia/Ho_Chi_Minh',
            category: 'personal',
            priority: 'medium',
            done: false,
            leadMinutes: 15,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          id: '55555555-5555-4555-8555-555555555555',
          groupId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          title: 'Họp phòng',
          startsAt: '2026-12-20T09:00:00+07:00',
          timezone: 'Asia/Ho_Chi_Minh',
          leadMinutes: 15,
          status: 'active',
          version: 1,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json', ETag: '"v1"' } },
      );
    });
    vi.stubGlobal('fetch', fetchSpy);

    await coreApi.createCalendarEvent('tok-1', {
      title: 'Họp',
      date: '2026-12-20',
      time: '09:00',
      timezone: 'Asia/Saigon',
    });
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).timezone).toBe('Asia/Ho_Chi_Minh');

    await coreApi.createReminder('tok-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
      title: 'Họp phòng',
      startsAt: '2026-12-20T09:00:00+07:00',
      timezone: 'Asia/Saigon',
      leadMinutes: 15,
    });
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body).timezone).toBe('Asia/Ho_Chi_Minh');
  });
});
