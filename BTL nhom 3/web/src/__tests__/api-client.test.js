import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  coreApi,
  createAnalysisRunOperation,
  createIdempotencyKey,
  hasAiMention,
  loadStoredSession,
  saveStoredSession,
} from '../api/client.js';
import { parseGroupIdFromPath } from '../App.jsx';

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
});
