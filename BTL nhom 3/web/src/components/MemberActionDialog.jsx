import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangleIcon, CrownIcon } from './Icons.jsx';

/**
 * Hộp thoại xác nhận thao tác quản lý thành viên (xóa thành viên, chuyển chủ phòng, tự rời phòng)
 * sử dụng phần tử <dialog> chuẩn của trình duyệt (showModal()).
 */
export default function MemberActionDialog({ action, onClose, onConfirm }) {
  const dialogRef = useRef(null);
  const activeActionRef = useRef(action);
  const pendingChoiceRef = useRef('');
  const titleId = useId();
  const descId = useId();

  activeActionRef.current = action;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;

    function handleNativeClose() {
      const choice = dialog.returnValue || '';
      dialog.returnValue = '';
      pendingChoiceRef.current = '';

      const targetAction = activeActionRef.current;
      if (choice === 'confirm' && targetAction) {
        onConfirm?.(targetAction);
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

    if (action) {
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
  }, [action]);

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
    if (choice === 'confirm' && action) {
      onConfirm?.(action);
    } else {
      onClose?.();
    }
  }

  let title = '';
  let confirmLabel = '';
  let confirmClass = 'btn btn-danger btn-sm';
  let isTransfer = false;

  if (action?.type === 'remove') {
    title = 'Xóa thành viên khỏi phòng?';
    confirmLabel = 'Xác nhận xóa';
  } else if (action?.type === 'transfer') {
    title = 'Chuyển quyền chủ phòng?';
    confirmLabel = 'Xác nhận chuyển quyền';
    confirmClass = 'btn btn-primary btn-sm';
    isTransfer = true;
  } else if (action?.type === 'leave') {
    title = 'Rời khỏi phòng chat?';
    confirmLabel = 'Xác nhận rời phòng';
  }

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      closedby="closerequest"
      data-testid="member-action-dialog"
    >
      {action && (
        <div className="confirm-dialog-body">
          <div className="confirm-dialog-header">
            <span className="confirm-dialog-icon" aria-hidden="true">
              {isTransfer ? <CrownIcon size={20} /> : <AlertTriangleIcon size={20} />}
            </span>
            <h1 id={titleId} className="confirm-dialog-title">
              {title}
            </h1>
          </div>

          <div id={descId} className="confirm-dialog-desc">
            {action.type === 'remove' && (
              <p>
                Bạn sắp xóa <strong>{action.memberName}</strong> khỏi phòng{' '}
                <strong>{action.groupName}</strong>. Người này sẽ mất quyền truy cập hội thoại và
                lịch chung của phòng.
              </p>
            )}
            {action.type === 'transfer' && (
              <p>
                Bạn sắp chuyển quyền chủ phòng <strong>{action.groupName}</strong> cho{' '}
                <strong>{action.memberName}</strong>. Sau khi chuyển, bạn sẽ trở thành thành viên
                thường và có thể rời phòng nếu muốn.
              </p>
            )}
            {action.type === 'leave' && (
              <p>
                Bạn sắp rời khỏi phòng <strong>{action.groupName}</strong>. Bạn sẽ không còn xem
                được tin nhắn hay lịch nhắc chung của phòng này trừ khi được mời lại.
              </p>
            )}

            {action.type !== 'leave' && action.willAutoDeleteRoom && (
              <p className="confirm-dialog-warning" data-testid="auto-delete-warning">
                Lưu ý: Sau thao tác này phòng chỉ còn 1 người nên toàn bộ phòng chat sẽ tự động bị
                xóa.
              </p>
            )}
          </div>

          <form method="dialog" className="confirm-dialog-actions" onSubmit={handleFormSubmit}>
            <button
              type="submit"
              value="cancel"
              className="btn btn-secondary btn-sm"
              autoFocus
              onClick={() => {
                pendingChoiceRef.current = 'cancel';
              }}
              data-testid="member-action-cancel-btn"
            >
              Hủy
            </button>
            <button
              type="submit"
              value="confirm"
              className={confirmClass}
              onClick={() => {
                pendingChoiceRef.current = 'confirm';
              }}
              data-testid="member-action-confirm-btn"
            >
              {confirmLabel}
            </button>
          </form>
        </div>
      )}
    </dialog>
  );
}
