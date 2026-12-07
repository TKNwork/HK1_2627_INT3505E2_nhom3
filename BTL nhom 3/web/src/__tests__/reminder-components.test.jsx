import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AnalysisRunStatusBanner from '../components/AnalysisRunStatusBanner.jsx';
import EvidenceReferences from '../components/EvidenceReferences.jsx';
import ReminderCancelDialog from '../components/ReminderCancelDialog.jsx';
import ReminderEditForm from '../components/ReminderEditForm.jsx';
import RemindersPanel from '../components/RemindersPanel.jsx';

const SAMPLE_REMINDER = {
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

describe('Component Unit Tests (tách riêng khỏi diễn tập UI toàn màn hình)', () => {
  it('ReminderEditForm tách giờ theo múi giờ lịch, cảnh báo DST và đồng bộ aria-invalid khi validate', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    render(
      <ReminderEditForm
        formId="edit-form-sample"
        reminder={{
          ...SAMPLE_REMINDER,
          startsAt: '2025-03-08T10:00:00-05:00',
          timezone: 'America/New_York',
        }}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );

    const dateInput = screen.getByTestId(`reminder-date-input-${SAMPLE_REMINDER.id}`);
    const timeInput = screen.getByTestId(`reminder-time-input-${SAMPLE_REMINDER.id}`);

    expect(dateInput).toHaveValue('2025-03-08');
    expect(timeInput).toHaveValue('10:00');
    expect(dateInput).toHaveAttribute('aria-invalid', 'false');
    expect(timeInput).toHaveAttribute('aria-invalid', 'false');

    // Chọn giờ rơi vào khoảng nhảy DST (02:30 ngày 09/03/2025 tại America/New_York)
    fireEvent.change(dateInput, { target: { value: '2025-03-09' } });
    fireEvent.change(timeInput, { target: { value: '02:30' } });
    expect(screen.getByTestId(`reminder-dst-warning-${SAMPLE_REMINDER.id}`)).toBeInTheDocument();

    // Xóa trống giờ -> submit không gọi onSubmit, gắn aria-invalid="true" và focus vào ô lỗi
    fireEvent.change(timeInput, { target: { value: '' } });
    await user.click(screen.getByTestId(`reminder-save-btn-${SAMPLE_REMINDER.id}`));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(timeInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(timeInput);

    // Nhập lại giờ hợp lệ -> xóa lỗi và gửi đúng startsAt có offset (-04:00 sau chuyển giờ mùa hè)
    fireEvent.change(timeInput, { target: { value: '11:00' } });
    expect(timeInput).toHaveAttribute('aria-invalid', 'false');
    await user.click(screen.getByTestId(`reminder-save-btn-${SAMPLE_REMINDER.id}`));
    expect(onSubmit).toHaveBeenCalledWith('2025-03-09T11:00:00-04:00');
  });

  it('ReminderCancelDialog mở bằng showModal(), ưu tiên nút an toàn và xóa returnValue khi đóng để tránh rò rỉ', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirm = vi.fn();

    const { rerender } = render(
      <ReminderCancelDialog reminder={SAMPLE_REMINDER} onClose={onClose} onConfirm={onConfirm} />,
    );

    const dialog = screen.getByTestId('cancel-reminder-dialog');
    expect(dialog).toHaveAttribute('open');
    expect(dialog.getAttribute('role')).toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBeNull();

    // Bấm Xác nhận hủy -> gọi onConfirm đúng 1 lần và đặt lại returnValue = ''
    await user.click(within(dialog).getByTestId('cancel-reminder-confirm-btn'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(SAMPLE_REMINDER);
    expect(dialog.returnValue).toBe('');

    // Mở lại dialog rồi đóng kiểu hủy/Esc (close không truyền confirm) -> chỉ gọi onClose, KHÔNG gọi lại onConfirm
    rerender(<ReminderCancelDialog reminder={null} onClose={onClose} onConfirm={onConfirm} />);
    rerender(
      <ReminderCancelDialog reminder={SAMPLE_REMINDER} onClose={onClose} onConfirm={onConfirm} />,
    );
    expect(dialog).toHaveAttribute('open');
    dialog.close('');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('RemindersPanel phân tách đúng quyền owner/member, ẩn nút với lịch đã hủy và hiển thị xung đột 412', () => {
    const { rerender } = render(
      <RemindersPanel
        groupId={SAMPLE_REMINDER.groupId}
        myRole="member"
        reminders={[SAMPLE_REMINDER]}
      />,
    );

    expect(screen.getByTestId('reminders-readonly-hint')).toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-owner-actions-${SAMPLE_REMINDER.id}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('reminder-location')).not.toBeInTheDocument();

    // Chủ phòng nhìn thấy nút thao tác trên lịch active nhưng không thấy trên lịch cancelled
    const cancelledReminder = {
      ...SAMPLE_REMINDER,
      id: '44444444-4444-4444-8444-444444444444',
      status: 'cancelled',
      version: 2,
    };
    rerender(
      <RemindersPanel
        groupId={SAMPLE_REMINDER.groupId}
        myRole="owner"
        reminders={[SAMPLE_REMINDER, cancelledReminder]}
        conflictById={{
          [SAMPLE_REMINDER.id]: {
            action: 'reschedule',
            previousVersion: 1,
            attemptedStartsAt: '2026-12-02T14:00:00+07:00',
            status: 412,
            code: 'VERSION_MISMATCH',
            message: 'Phiên bản lịch đã thay đổi.',
            requestId: 'req-unit-412',
            latestReminder: { ...SAMPLE_REMINDER, startsAt: '2026-12-02T11:00:00+07:00', version: 2 },
            reloading: false,
            reloadError: null,
          },
        }}
      />,
    );

    expect(screen.getByTestId(`reminder-owner-actions-${SAMPLE_REMINDER.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`reminder-owner-actions-${cancelledReminder.id}`)).not.toBeInTheDocument();
    const conflict = screen.getByTestId(`reminder-conflict-${SAMPLE_REMINDER.id}`);
    expect(conflict).toHaveTextContent('req-unit-412');
    expect(within(conflict).getByTestId(`reminder-conflict-keep-${SAMPLE_REMINDER.id}`)).toBeInTheDocument();
    expect(
      within(conflict).getByTestId(`reminder-conflict-retry-edit-${SAMPLE_REMINDER.id}`),
    ).toBeInTheDocument();
  });

  it('EvidenceReferences và AnalysisRunStatusBanner hiển thị đúng tin căn cứ (kể cả ngoài trang/thiếu) và các nhánh kết quả AI', async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn();
    const onJumpReminder = vi.fn();

    const msgInPage = {
      id: '11000000-0000-4000-8000-000000000001',
      senderType: 'user',
      senderId: 'u1',
      senderDisplayName: 'Chủ phòng',
      seq: 3,
      text: 'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
    };
    const msgOutsidePage = {
      id: '11000000-0000-4000-8000-000000000002',
      senderType: 'user',
      senderId: 'u2',
      senderDisplayName: 'Thành viên',
      seq: 1,
      text: 'Họp tại Phòng B204 nhé.',
    };
    const missingId = '11000000-0000-4000-8000-000000000099';

    render(
      <div>
        <EvidenceReferences
          evidenceMessageIds={[msgInPage.id, msgOutsidePage.id, missingId]}
          messagesById={new Map([[msgInPage.id, msgInPage]])}
          resolvedEvidenceById={new Map([[msgOutsidePage.id, msgOutsidePage]])}
          unavailableEvidenceIds={new Set([missingId])}
          onInspectEvidenceMessage={onInspect}
          testId="unit-evidence-box"
        />
        <AnalysisRunStatusBanner
          run={{
            id: 'run-unit-1',
            runId: 'run-unit-1',
            groupId: SAMPLE_REMINDER.groupId,
            status: 'completed',
            outcome: 'scheduled',
            reminderId: SAMPLE_REMINDER.id,
            evidenceMessageIds: [msgInPage.id],
            trackingState: 'completed',
          }}
          matchedReminder={SAMPLE_REMINDER}
          onJumpToReminder={onJumpReminder}
        />
      </div>,
    );

    const evidenceBox = screen.getByTestId('unit-evidence-box');
    expect(evidenceBox).toHaveTextContent('Chốt 10h ngày 02/12, nhắc trước 15 phút.');
    expect(evidenceBox).toHaveTextContent('Ngoài trang đang hiển thị');
    expect(evidenceBox).toHaveTextContent('Họp tại Phòng B204 nhé.');
    expect(evidenceBox).toHaveTextContent(missingId);

    await user.click(screen.getByTestId(`inspect-evidence-${msgOutsidePage.id}`));
    expect(onInspect).toHaveBeenCalledWith(msgOutsidePage.id);

    await user.click(screen.getByTestId('jump-to-matched-reminder-btn'));
    expect(onJumpReminder).toHaveBeenCalledWith(SAMPLE_REMINDER.id);
  });
});
