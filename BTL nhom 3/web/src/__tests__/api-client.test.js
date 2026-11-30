import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  coreApi,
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
});
