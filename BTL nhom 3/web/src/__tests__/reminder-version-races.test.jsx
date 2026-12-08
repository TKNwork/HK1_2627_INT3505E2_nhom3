import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { coreApi } from '../api/client.js';
import RemindersPanel from '../components/RemindersPanel.jsx';
import { useRoomReminders } from '../hooks/useRoomReminders.js';

const v1 = {
  id: 'target', groupId: 'room', title: 'Họp nhóm', startsAt: '2026-12-11T10:00:00+07:00',
  timezone: 'Asia/Ho_Chi_Minh', leadMinutes: 15, version: 1, status: 'active',
};
const v2 = { ...v1, startsAt: '2026-12-11T11:00:00+07:00', version: 2 };
const page = (items, nextCursor = null) => ({ items, nextCursor });
const useReminders = () => useRoomReminders({ token: 'test', groupId: 'room', currentUserId: 'owner' });

afterEach(() => vi.restoreAllMocks());

it('giữ giờ và version đã PATCH khi GET v1 trả về muộn, rồi gửi lần tiếp theo từ v2', async () => {
  const oldPage = Promise.withResolvers();
  vi.spyOn(coreApi, 'listReminders').mockResolvedValueOnce(page([v1])).mockReturnValueOnce(oldPage.promise);
  const update = vi.spyOn(coreApi, 'updateReminder')
    .mockResolvedValueOnce({ reminder: v2, etag: '"v2"' })
    .mockResolvedValueOnce({ reminder: { ...v2, status: 'cancelled', version: 3 }, etag: '"v3"' });
  const { result } = renderHook(useReminders);
  await waitFor(() => expect(result.current.reminders[0]?.version).toBe(1));

  let reload;
  act(() => { reload = result.current.reloadReminders(); });
  await act(() => result.current.rescheduleReminder(v1, v2.startsAt));
  await act(async () => { oldPage.resolve(page([v1])); await reload; });
  expect(result.current.reminders[0]).toEqual(v2);
  expect(result.current.mutationNoticeById.target.version).toBe(2);
  await act(() => result.current.cancelReminder(result.current.reminders[0]));
  expect(update).toHaveBeenLastCalledWith('test', 'room', 'target', { version: 2, status: 'cancelled' });
});

it('giữ cảnh báo 412 bên ngoài thẻ và tìm tiếp từ cursor sau trang 10', async () => {
  const otherRecords = Array.from({ length: 200 }, (_, index) => ({ ...v1, id: 'other-' + index }));
  const list = vi.spyOn(coreApi, 'listReminders').mockResolvedValueOnce(page([v1]));
  for (let index = 0; index < 10; index++) {
    list.mockResolvedValueOnce(page(otherRecords.slice(index * 20, (index + 1) * 20), 'cursor-' + index));
  }
  list.mockResolvedValueOnce(page([v2]));
  vi.spyOn(coreApi, 'updateReminder').mockRejectedValue({ status: 412, code: 'VERSION_MISMATCH' });

  function Panel() {
    const room = useReminders();
    return (
      <RemindersPanel
        {...room}
        groupId="room"
        myRole="owner"
        onRescheduleReminder={room.rescheduleReminder}
        onRetryConflictReload={room.retryConflictReload}
        onDismissConflict={room.dismissReminderConflict}
      />
    );
  }

  const user = userEvent.setup();
  render(<Panel />);
  const card = await screen.findByTestId('reminder-card-target');
  await user.click(within(card).getByRole('button', { name: 'Đổi giờ' }));
  const form = await within(card).findByTestId('reminder-edit-form-target');
  const time = form.querySelector('input[type="time"]');
  await user.clear(time);
  await user.type(time, '15:00');
  await user.click(within(form).getByRole('button', { name: /Lưu/i }));

  const next = await screen.findByRole('button', { name: 'Tìm tiếp' });
  expect(screen.queryByTestId('reminder-card-target')).not.toBeInTheDocument();
  const conflict = screen.getByTestId('reminder-conflict-target');
  expect(within(conflict).queryByRole('button', { name: /Sửa lại/i })).not.toBeInTheDocument();
  await user.click(next);
  await waitFor(() => expect(screen.getByTestId('reminder-conflict-target'))
    .toHaveAttribute('data-latest-version', '2'));
  expect(screen.getByTestId('reminder-card-target')).toHaveAttribute('data-reminder-version', '2');
  expect(list.mock.calls.at(-1)[2].cursor).toBe('cursor-9');
});
