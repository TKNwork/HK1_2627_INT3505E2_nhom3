import React, { useEffect, useId, useRef } from 'react';
import { formatReminderETag } from '../api/client.js';
import { computeReminderSchedule } from '../utils/reminderFormat.js';
import { AlertTriangleIcon } from './Icons.jsx';

/**
 * Hộp thoại xác nhận hủy lịch dùng phần tử <dialog> chuẩn của trình duyệt (showModal()).
 * - Không gán role="dialog", aria-modal hay focus trap thủ công vì native modal đã cung cấp sẵn.
 * - Đặt autoFocus vào nút an toàn ("Giữ lại lịch") để tránh nhấn Enter nhầm làm hủy lịch.
 * - Đọc và đặt lại dialog.returnValue = '' trong sự kiện close để không rò giá trị cũ khi bấm Esc.
 */
export default function ReminderCancelDialog({ reminder, onClose, onConfirm }) {
  const dialogRef = useRef(null);
  const activeReminderRef = useRef(reminder);
  const pendingChoiceRef = useRef('');
  const titleId = useId();
  const descId = useId();

  activeReminderRef.current = reminder;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;

    function handleNativeClose() {
      const choice = dialog.returnValue || '';
      dialog.returnValue = '';
      pendingChoiceRef.current = '';

      const targetReminder = activeReminderRef.current;
      if (choice === 'confirm' && targetReminder) {
        onConfirm?.(targetReminder);
      } else {
        onClose?.();
      }
    }

    dialog.addEventListener('close', handleNativeClose);
    return () => {
      dialog.removeEventListener('close', handleNativeClose);
    };
  }, [onClose, onConfirm]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (reminder) {
      pendingChoiceRef.current = '';
      dialog.returnValue = '';
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close('');
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [reminder]);

  const schedule = reminder ? computeReminderSchedule(reminder) : null;
  let etagText = '';
  if (reminder) {
    try {
      etagText = formatReminderETag(reminder.version);
    } catch {
      etagText = `"v${reminder.version}"`;
    }
  }

  function handleFormSubmit(event) {
    event.preventDefault();
    const dialog = dialogRef.current;
    const choice = event.nativeEvent?.submitter?.value || pendingChoiceRef.current || '';
    pendingChoiceRef.current = '';

    if (dialog && typeof dialog.close === 'function') {
      dialog.close(choice);
      return;
    }

    if (dialog) {
      dialog.removeAttribute('open');
    }
    if (choice === 'confirm' && reminder) {
      onConfirm?.(reminder);
    } else {
      onClose?.();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      closedby="closerequest"
      data-testid="cancel-reminder-dialog"
    >
      {reminder && schedule && (
        <div className="confirm-dialog-body">
          <div className="confirm-dialog-header">
            <span className="confirm-dialog-icon" aria-hidden="true">
              <AlertTriangleIcon size={20} />
            </span>
            <h1 id={titleId} className="confirm-dialog-title">
              Xác nhận hủy lịch nhắc?
            </h1>
          </div>

          <p id={descId} className="confirm-dialog-desc">
            Lịch <strong>{reminder.title}</strong> ({schedule.meetingDateTime} ·{' '}
            {schedule.timezoneLabel}) sẽ được gửi yêu cầu chuyển sang trạng thái{' '}
            <code>cancelled</code> với header <code>If-Match: {etagText}</code>. Thành viên trong
            phòng sẽ thấy trạng thái đã hủy sau khi tải lại.
          </p>

          <form method="dialog" className="confirm-dialog-actions" onSubmit={handleFormSubmit}>
            <button
              type="submit"
              value="keep"
              className="btn btn-secondary btn-sm"
              autoFocus
              onClick={() => {
                pendingChoiceRef.current = 'keep';
              }}
              data-testid="cancel-reminder-keep-btn"
            >
              Giữ lại lịch
            </button>
            <button
              type="submit"
              value="confirm"
              className="btn btn-danger btn-sm"
              onClick={() => {
                pendingChoiceRef.current = 'confirm';
              }}
              data-testid="cancel-reminder-confirm-btn"
            >
              Xác nhận hủy lịch
            </button>
          </form>
        </div>
      )}
    </dialog>
  );
}
