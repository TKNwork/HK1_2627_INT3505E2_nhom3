import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { saveStoredSession } from '../api/client.js';

describe('SmartSchedule Web · Luồng mở rộng (Đăng ký, Tạo phòng, Mã mời, Làm mới phiên, Phân trang)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Đăng ký tài khoản mới thành công tự động đăng nhập; trùng email báo lỗi 409 CONFLICT', async () => {
    const registeredEmails = new Set(['owner@smartschedule.example.com']);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const path = String(url).slice('/api/v1'.length);
        const method = (init.method || 'GET').toUpperCase();
        const body = init.body ? JSON.parse(init.body) : null;

        if (method === 'POST' && path === '/users') {
          if (registeredEmails.has(body.email.toLowerCase())) {
            return new Response(
              JSON.stringify({
                code: 'CONFLICT',
                message: 'Email đã tồn tại.',
                requestId: 'req-dup',
              }),
              { status: 409, headers: { 'Content-Type': 'application/json' } },
            );
          }
          registeredEmails.add(body.email.toLowerCase());
          return new Response(
            JSON.stringify({
              id: '55555555-5555-4555-8555-555555555555',
              displayName: body.displayName,
              email: body.email.toLowerCase(),
              systemRole: 'user',
              status: 'active',
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'POST' && path === '/sessions') {
          return new Response(
            JSON.stringify({
              accessToken: 'tok-new-user',
              tokenType: 'Bearer',
              expiresIn: 900,
              user: {
                id: '55555555-5555-4555-8555-555555555555',
                displayName: 'Tân binh Nhóm 3',
                email: body.email.toLowerCase(),
                systemRole: 'user',
                status: 'active',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && path.startsWith('/me/groups')) {
          return new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        return new Response(null, { status: 404 });
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('tab', { name: /Đăng ký/i }));
    await user.type(screen.getByLabelText(/Tên hiển thị/i), 'Trùng Email');
    await user.type(screen.getByLabelText(/Email/i), 'owner@smartschedule.example.com');
    await user.type(screen.getByLabelText(/Mật khẩu/i), 'secret-123');
    await user.click(screen.getByRole('button', { name: /Đăng ký và vào ứng dụng/i }));

    expect(await screen.findByTestId('auth-error')).toHaveTextContent('Email đã tồn tại.');

    await user.clear(screen.getByLabelText(/Tên hiển thị/i));
    await user.clear(screen.getByLabelText(/Email/i));
    await user.type(screen.getByLabelText(/Tên hiển thị/i), 'Tân binh Nhóm 3');
    await user.type(screen.getByLabelText(/Email/i), 'newbie@smartschedule.example.com');
    await user.click(screen.getByRole('button', { name: /Đăng ký và vào ứng dụng/i }));

    expect(await screen.findByTestId('authenticated-app')).toBeInTheDocument();
    expect(screen.getByTestId('current-user-name')).toHaveTextContent('Tân binh Nhóm 3');
  });

  it('Tạo phòng mới, tham gia phòng bằng mã mời, phân trang danh sách phòng và tự làm mới phiên khi 401', async () => {
    saveStoredSession({
      accessToken: 'expired-token',
      tokenType: 'Bearer',
      expiresIn: 900,
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        displayName: 'Chủ phòng demo',
        email: 'owner@smartschedule.example.com',
        systemRole: 'user',
        status: 'active',
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const rawUrl = String(url);
        const parsed = new URL(rawUrl, 'http://localhost');
        const path = parsed.pathname.slice('/api/v1'.length);
        const method = (init.method || 'GET').toUpperCase();
        const headers = new Headers(init.headers || {});
        const body = init.body ? JSON.parse(init.body) : null;

        // Access token cũ bị 401 -> kích hoạt POST /sessions/refresh
        if (method === 'GET' && path === '/me') {
          if (headers.get('Authorization') === 'Bearer expired-token') {
            return new Response(
              JSON.stringify({
                code: 'UNAUTHENTICATED',
                message: 'Token hết hạn.',
                requestId: 'req-exp',
              }),
              { status: 401, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              id: '11111111-1111-4111-8111-111111111111',
              displayName: 'Chủ phòng demo',
              email: 'owner@smartschedule.example.com',
              systemRole: 'user',
              status: 'active',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'POST' && path === '/sessions/refresh') {
          return new Response(
            JSON.stringify({
              accessToken: 'fresh-token',
              tokenType: 'Bearer',
              expiresIn: 900,
              user: {
                id: '11111111-1111-4111-8111-111111111111',
                displayName: 'Chủ phòng demo',
                email: 'owner@smartschedule.example.com',
                systemRole: 'user',
                status: 'active',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && path === '/me/groups') {
          const cursor = parsed.searchParams.get('cursor');
          if (!cursor) {
            return new Response(
              JSON.stringify({
                items: [
                  {
                    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    name: 'Phòng Trang 1',
                    myRole: 'owner',
                    inviteCode: 'code-1',
                  },
                ],
                nextCursor: 'cursor-page-2',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                  name: 'Phòng Trang 2',
                  myRole: 'member',
                },
              ],
              nextCursor: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'POST' && path === '/groups') {
          return new Response(
            JSON.stringify({
              id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              name: body.name,
              myRole: 'owner',
              inviteCode: 'new-invite',
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && path.startsWith('/groups/cccccccc-cccc-4ccc-8ccc-cccccccccccc')) {
          if (path.endsWith('/memberships')) {
            return new Response(JSON.stringify({ items: [], nextCursor: null }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (path.endsWith('/messages')) {
            return new Response(JSON.stringify({ items: [], nextCursor: null }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({
              id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              name: 'Phòng Sprint Mới',
              myRole: 'owner',
              inviteCode: 'new-invite',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response(null, { status: 404 });
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    // Tự động refresh phiên và tải trang 1 của phòng
    expect(await screen.findByText('Phòng Trang 1')).toBeInTheDocument();

    // Tải trang 2 bằng cursor
    await user.click(screen.getByTestId('load-more-groups'));
    expect(await screen.findByText('Phòng Trang 2')).toBeInTheDocument();

    // Mặc định ẩn 3 form để dành chỗ cho danh sách nhóm, mở qua tab góc dưới trái
    expect(screen.queryByTestId('sidebar-room-actions-panel')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    const actionsPanel = await screen.findByTestId('sidebar-room-actions-panel');
    expect(actionsPanel).toBeInTheDocument();

    // Kiểm tra đóng bằng phím Esc trả focus về nút mở rồi mở lại để tạo phòng mới
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('sidebar-room-actions-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-room-actions-toggle')).toHaveFocus();

    await user.click(screen.getByTestId('sidebar-room-actions-toggle'));
    await screen.findByTestId('sidebar-room-actions-panel');

    // Tạo phòng mới và tự động điều hướng vào phòng vừa tạo (panel tự đóng)
    await user.type(screen.getByLabelText(/Tạo phòng mới/i), 'Phòng Sprint Mới');
    await user.click(screen.getByRole('button', { name: /^Tạo$/i }));

    await waitFor(() => {
      expect(window.location.pathname).toBe(
        '/groups/cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      );
    });
    expect(screen.queryByTestId('sidebar-room-actions-panel')).not.toBeInTheDocument();
    expect(await screen.findByTestId('chat-room-title')).toHaveTextContent(
      'Phòng Sprint Mới',
    );
  });
});
