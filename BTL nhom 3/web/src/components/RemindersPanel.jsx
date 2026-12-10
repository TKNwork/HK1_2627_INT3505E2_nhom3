import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  computeReminderSchedule,
  extractReminderWallClock,
} from '../utils/reminderFormat.js';
import EvidenceReferences from './EvidenceReferences.jsx';
import ReminderCancelDialog from './ReminderCancelDialog.jsx';
import ReminderEditForm from './ReminderEditForm.jsx';
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  BellIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  CheckCircleIcon,
  ClockIcon,
  EditIcon,
  GlobeIcon,
  MapPinIcon,
  RefreshCwIcon,
  SparklesIcon,
  TrashIcon,
} from './Icons.jsx';

function formatStatusLabel(status) {
  return status === 'cancelled' ? 'Đã hủy' : 'Đang hoạt động';
}

function formatMutationErrorHeading(error) {
  switch (error.status) {
    case 403:
      return `Thiếu quyền chủ phòng (403 · ${error.code})`;
    case 404:
      return `Không tìm thấy lịch nhắc trong phòng (404 · ${error.code})`;
    case 422:
      return `Dữ liệu không hợp lệ (422 · ${error.code})`;
    case 428:
      return `Thiếu điều kiện phiên bản If-Match (428 · ${error.code})`;
    case 0:
      return `Mất kết nối tới máy chủ (${error.code})`;
    default:
      return `Cập nhật lịch thất bại (${error.status || 'Lỗi'} · ${error.code})`;
  }
}

/**
 * Hiển thị danh sách lịch nhắc chung của phòng (GET /api/v1/groups/{groupId}/reminders)
 * và thao tác đổi giờ / hủy lịch dành riêng cho chủ phòng kèm xử lý xung đột 412
 * (T14-W03 #56, T14-W04 #57).
 */
export default function RemindersPanel({
  groupId,
  myRole = null,
  reminders = [],
  nextCursor = null,
  statusFilter = 'all',
  loading = false,
  loadingMore = false,
  error = null,
  mutatingById = {},
  mutationNoticeById = {},
  mutationErrorById = {},
  conflictById = {},
  matchedReminderId = null,
  missingMatchedReminderId = null,
  highlightedReminderId = null,
  reminderEvidenceById = {},
  messagesById = null,
  resolvedEvidenceById = null,
  resolvingEvidenceIds = null,
  unavailableEvidenceIds = null,
  resolveSenderLabel = null,
  onChangeStatusFilter,
  onReloadReminders,
  onLoadMoreReminders,
  onInspectEvidenceMessage,
  onRescheduleReminder,
  onCancelReminder,
  onRetryConflictReload,
  onDismissConflict,
  onDismissNotice,
  onDismissError,
  onOpenCalendarDate = null,
}) {
  const filterSelectId = useId();
  const headingId = useId();

  const [editingById, setEditingById] = useState({});
  const [cancelTarget, setCancelTarget] = useState(null);
  const editOpenSeqRef = useRef(0);

  const isOwner = myRole === 'owner';

  // Đóng form sửa và hộp thoại hủy khi đổi phòng hoặc không còn quyền chủ phòng
  useEffect(() => {
    setEditingById({});
    setCancelTarget(null);
  }, [groupId, isOwner]);

  const closeEditForm = useCallback((reminderId) => {
    setEditingById((prev) => {
      if (!(reminderId in prev)) return prev;
      const next = { ...prev };
      delete next[reminderId];
      return next;
    });
  }, []);

  const openEditForm = useCallback(
    (reminder, { initialDate = '', initialTime = '', conflictHint = null } = {}) => {
      if (!reminder?.id) return;
      editOpenSeqRef.current += 1;
      onDismissNotice?.(reminder.id);
      onDismissError?.(reminder.id);
      setEditingById((prev) => ({
        ...prev,
        [reminder.id]: {
          initialDate,
          initialTime,
          conflictHint,
          openSeq: editOpenSeqRef.current,
        },
      }));
    },
    [onDismissNotice, onDismissError],
  );

  const handleCloseCancelDialog = useCallback(() => {
    setCancelTarget(null);
  }, []);

  const handleConfirmCancelDialog = useCallback(
    async (targetReminder) => {
      setCancelTarget(null);
      if (!targetReminder) return;
      closeEditForm(targetReminder.id);
      await onCancelReminder?.(targetReminder);
    },
    [closeEditForm, onCancelReminder],
  );

  function renderMutationNotice(reminderId, notice) {
    return (
      <div
        className="banner banner-success reminder-feedback-banner"
        role="status"
        aria-live="polite"
        data-testid={`reminder-mutation-success-${reminderId}`}
        data-synced-version={String(notice.version)}
      >
        <div className="banner-row">
          <CheckCircleIcon size={15} className="banner-icon" />
          <div>{notice.message}</div>
        </div>
        {notice.etag && (
          <div className="banner-meta">ETag mới: {notice.etag}</div>
        )}
        <div className="ai-run-actions">
          <button
            type="button"
            className="link-btn"
            onClick={() => onDismissNotice?.(reminderId)}
          >
            Đóng thông báo
          </button>
        </div>
      </div>
    );
  }

  function renderConflict(reminder, conflict, inList) {
    const conflictLatestSchedule = conflict?.latestReminder
      ? computeReminderSchedule(conflict.latestReminder)
      : null;
    const conflictAttemptSchedule =
      conflict?.attemptedStartsAt
        ? computeReminderSchedule({
            ...reminder,
            startsAt: conflict.attemptedStartsAt,
          })
        : null;

    return (
      <div
        className="banner banner-warning reminder-conflict-banner"
        role="alert"
        data-testid={`reminder-conflict-${reminder.id}`}
        data-error-status="412"
        data-error-code={conflict.code || 'VERSION_MISMATCH'}
        data-previous-version={String(conflict.previousVersion)}
        data-latest-version={
          conflict.latestReminder ? String(conflict.latestReminder.version) : ''
        }
      >
        <div className="banner-title banner-title-row">
          <AlertTriangleIcon size={15} />
          <span>Xung đột phiên bản (412 · {conflict.code || 'VERSION_MISMATCH'})</span>
        </div>
        <div>{conflict.message}</div>
        {conflict.requestId && (
          <div className="banner-meta">Mã yêu cầu: {conflict.requestId}</div>
        )}

        {conflict.reloading ? (
          <div
            className="reminder-conflict-detail"
            data-testid={`reminder-conflict-reloading-${reminder.id}`}
          >
            Đang tải bản lịch mới nhất từ máy chủ để bạn xem và quyết định lại...
          </div>
        ) : conflict.reloadError ? (
          <div
            className="reminder-conflict-detail"
            data-testid={`reminder-conflict-reload-error-${reminder.id}`}
          >
            <div>
              Không thể tự động tải bản mới nhất (
              {conflict.reloadError.status || 'Mạng'} · {conflict.reloadError.code}):{' '}
              {conflict.reloadError.message}
            </div>
            <div className="ai-run-actions">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => onRetryConflictReload?.(reminder.id)}
                data-testid={`reminder-conflict-retry-reload-${reminder.id}`}
              >
                Tải lại bản mới nhất
              </button>
            </div>
          </div>
        ) : conflict.latestReminder && conflictLatestSchedule ? (
          <div
            className="reminder-conflict-detail"
            data-testid={`reminder-conflict-latest-${reminder.id}`}
          >
            <div>
              <strong>
                Bản mới nhất từ máy chủ (v{conflict.latestReminder.version}):
              </strong>{' '}
              {conflict.latestReminder.status === 'cancelled'
                ? `Đã hủy · Giờ họp ${conflictLatestSchedule.meetingDateTime}`
                : `${conflictLatestSchedule.meetingDateTime} (nhắc ${
                    conflictLatestSchedule.remindDateTime ||
                    conflictLatestSchedule.leadLabel
                  }) · Đang hoạt động`}
            </div>
            <div>
              <strong>
                Yêu cầu trước từ bản cũ (v{conflict.previousVersion}):
              </strong>{' '}
              {conflict.action === 'cancel'
                ? 'Hủy lịch'
                : `Đổi sang ${
                    conflictAttemptSchedule?.meetingDateTime ||
                    conflict.attemptedStartsAt
                  }`}
            </div>

            <div className="ai-run-actions">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => onDismissConflict?.(reminder.id)}
                data-testid={`reminder-conflict-keep-${reminder.id}`}
              >
                Giữ bản mới (v{conflict.latestReminder.version})
              </button>

              {isOwner && inList &&
                conflict.latestReminder.status === 'active' &&
                conflict.action === 'reschedule' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      const attemptedWall = conflict.attemptedStartsAt
                        ? extractReminderWallClock(
                            conflict.attemptedStartsAt,
                            conflict.latestReminder.timezone,
                          )
                        : { valid: false, date: '', time: '' };
                      const latestVersion = conflict.latestReminder.version;
                      const serverSummary = `Bản mới nhất trên máy chủ (v${latestVersion}) đang là ${conflictLatestSchedule.meetingDateTime}. Hãy xem lại trước khi lưu thay đổi.`;
                      onDismissConflict?.(reminder.id);
                      openEditForm(conflict.latestReminder, {
                        initialDate: attemptedWall.valid ? attemptedWall.date : '',
                        initialTime: attemptedWall.valid ? attemptedWall.time : '',
                        conflictHint: serverSummary,
                      });
                    }}
                    data-testid={`reminder-conflict-retry-edit-${reminder.id}`}
                  >
                    Sửa lại từ bản v{conflict.latestReminder.version}
                  </button>
                )}

              {isOwner && inList &&
                conflict.latestReminder.status === 'active' &&
                conflict.action === 'cancel' && (
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    onClick={() => {
                      const latest = conflict.latestReminder;
                      onDismissConflict?.(reminder.id);
                      setCancelTarget(latest);
                    }}
                    data-testid={`reminder-conflict-retry-cancel-${reminder.id}`}
                  >
                    Vẫn hủy bản v{conflict.latestReminder.version}
                  </button>
                )}
            </div>
          </div>
        ) : (
          <div className="reminder-conflict-detail">
            <div>Chưa tìm thấy bản lịch mới nhất trong các trang đã tải.</div>
            <div className="ai-run-actions">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => onRetryConflictReload?.(reminder.id)}
                data-testid={`reminder-conflict-retry-reload-${reminder.id}`}
              >
                {conflict.continuationCursor ? 'Tìm tiếp' : 'Tải lại bản mới nhất'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => onDismissConflict?.(reminder.id)}
              >
                Đóng thông báo
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!groupId) {
    return null;
  }

  return (
    <section
      className="reminders-panel"
      aria-labelledby={headingId}
      data-testid="reminders-panel"
      data-group-id={groupId}
      data-my-role={myRole || ''}
    >
      <div className="section-title-row">
        <div className="section-heading-with-icon">
          <CalendarClockIcon size={16} />
          <h3 id={headingId}>Lịch chung của phòng ({reminders.length})</h3>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={onReloadReminders}
          disabled={loading || loadingMore}
          data-testid="reload-reminders-btn"
        >
          <RefreshCwIcon size={12} className={loading ? 'spin-icon' : ''} />
          <span>{loading ? '...' : 'Tải lại'}</span>
        </button>
      </div>

      {myRole && !isOwner && (
        <p className="muted small reminders-role-hint" data-testid="reminders-readonly-hint">
          Chế độ chỉ xem (Thành viên). Chỉ chủ phòng được đổi giờ hoặc hủy lịch.
        </p>
      )}

      <div className="reminders-filter-row">
        <label htmlFor={filterSelectId} className="field-label">
          Trạng thái lịch
        </label>
        <select
          id={filterSelectId}
          value={statusFilter}
          onChange={(e) => onChangeStatusFilter?.(e.target.value)}
          data-testid="reminders-status-filter"
        >
          <option value="all">Tất cả</option>
          <option value="active">Đang hoạt động</option>
          <option value="cancelled">Đã hủy</option>
        </select>
      </div>

      {error && (
        <div
          className="banner banner-error"
          role="alert"
          data-testid="reminders-error"
          data-error-status={error.status || 0}
          data-error-code={error.code || 'ERROR'}
        >
          <div>
            Chưa tải được lịch phòng ({error.status || 'Mạng'} · {error.code}): {error.message}
          </div>
          {error.requestId && (
            <div className="banner-meta">Mã yêu cầu: {error.requestId}</div>
          )}
          <div className="ai-run-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onReloadReminders}
              data-testid="retry-reminders-btn"
            >
              Thử tải lại lịch
            </button>
          </div>
        </div>
      )}

      {missingMatchedReminderId && !error && (
        <div
          className="banner banner-warning"
          role="status"
          aria-live="polite"
          data-testid="missing-matched-reminder"
        >
          <div>
            Đã nhận mã lịch <code>{missingMatchedReminderId}</code> từ lần phân tích @AI nhưng chưa
            thấy bản ghi khớp trong danh sách hiện tại của phòng.
          </div>
          <div className="ai-run-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onReloadReminders}
            >
              Tải lại lịch từ máy chủ
            </button>
          </div>
        </div>
      )}

      {Object.entries(mutationNoticeById)
        .filter(([id]) => !reminders.some((reminder) => reminder.id === id))
        .map(([id, notice]) => (
          <React.Fragment key={id}>{renderMutationNotice(id, notice)}</React.Fragment>
        ))}

      {Object.entries(conflictById)
        .filter(([id]) => !reminders.some((reminder) => reminder.id === id))
        .map(([id, conflict]) => (
          <React.Fragment key={id}>
            {renderConflict(conflict.previousReminder, conflict, false)}
          </React.Fragment>
        ))}

      {loading && reminders.length === 0 ? (
        <p className="empty-hint" data-testid="reminders-loading">
          Đang tải danh sách lịch chung...
        </p>
      ) : reminders.length === 0 && !error ? (
        <p className="empty-hint" data-testid="reminders-empty">
          Chưa có lịch nhắc chung nào trong phòng này.
        </p>
      ) : (
        <ul className="reminders-list" role="list" data-testid="reminders-list">
          {reminders.map((reminder) => {
            const schedule = computeReminderSchedule(reminder);
            const isMatched = matchedReminderId === reminder.id;
            const isHighlighted = highlightedReminderId === reminder.id;
            const isCancelled = reminder.status === 'cancelled';
            const evidenceMeta = reminderEvidenceById[reminder.id] || null;
            const evidenceIds = Array.isArray(evidenceMeta?.evidenceMessageIds)
              ? evidenceMeta.evidenceMessageIds
              : [];

            const editDraft = editingById[reminder.id] || null;
            const isEditing = Boolean(isOwner && !isCancelled && editDraft);
            const editFormId = `reminder-edit-form-${reminder.id}`;
            const mutatingAction = mutatingById[reminder.id] || null;
            const mutationNotice = mutationNoticeById[reminder.id] || null;
            const mutationError = mutationErrorById[reminder.id] || null;
            const conflict = conflictById[reminder.id] || null;

            return (
              <li key={reminder.id}>
                <article
                  id={`reminder-${reminder.id}`}
                  tabIndex={-1}
                  data-testid={`reminder-card-${reminder.id}`}
                  data-reminder-id={reminder.id}
                  data-reminder-group-id={reminder.groupId}
                  data-reminder-status={reminder.status}
                  data-reminder-version={String(reminder.version)}
                  data-matched-run={isMatched ? 'true' : 'false'}
                  className={[
                    'reminder-card',
                    isCancelled ? 'cancelled' : 'active',
                    isMatched ? 'matched' : '',
                    isHighlighted ? 'highlighted' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="reminder-card-header">
                    <h4 className="reminder-title" data-testid="reminder-title">
                      {reminder.title}
                    </h4>
                    <div className="reminder-badges">
                      {isMatched && (
                        <span
                          className="reminder-matched-pill"
                          data-testid="reminder-matched-badge"
                        >
                          <SparklesIcon size={11} />
                          <span>Khớp từ @AI</span>
                        </span>
                      )}
                      <span
                        className={`reminder-status-pill ${isCancelled ? 'cancelled' : 'active'}`}
                        data-testid="reminder-status"
                      >
                        {formatStatusLabel(reminder.status)}
                      </span>
                    </div>
                  </div>

                  <dl className="reminder-details">
                    <div className="reminder-detail-row">
                      <dt>
                        <ClockIcon size={13} />
                        <span>Giờ họp</span>
                      </dt>
                      <dd data-testid="reminder-starts-at">
                        <time dateTime={schedule.startsAtIso}>{schedule.meetingDateTime}</time>
                      </dd>
                    </div>

                    <div className="reminder-detail-row">
                      <dt>
                        <GlobeIcon size={13} />
                        <span>Múi giờ</span>
                      </dt>
                      <dd data-testid="reminder-timezone">{schedule.timezoneLabel}</dd>
                    </div>

                    <div className="reminder-detail-row">
                      <dt>
                        <BellIcon size={13} />
                        <span>Giờ nhắc</span>
                      </dt>
                      <dd data-testid="reminder-remind-at">
                        {schedule.remindDateTime ? (
                          <>
                            <time dateTime={schedule.remindAtIso}>
                              {schedule.remindDateTime}
                            </time>{' '}
                            <span className="muted">({schedule.leadLabel})</span>
                          </>
                        ) : (
                          schedule.leadLabel
                        )}
                      </dd>
                    </div>

                    {schedule.localEquivalent && (
                      <div className="reminder-detail-row reminder-local-note">
                        <dt>Giờ thiết bị ({schedule.localEquivalent.timeZone})</dt>
                        <dd data-testid="reminder-local-equivalent">
                          Họp {schedule.localEquivalent.meetingDateTime} · Nhắc{' '}
                          {schedule.localEquivalent.remindDateTime}
                        </dd>
                      </div>
                    )}

                    {schedule.location !== null && (
                      <div className="reminder-detail-row">
                        <dt>
                          <MapPinIcon size={13} />
                          <span>Địa điểm</span>
                        </dt>
                        <dd data-testid="reminder-location">{schedule.location}</dd>
                      </div>
                    )}
                  </dl>

                  <div className="reminder-card-meta">
                    <span>
                      ID: <code data-testid="reminder-id">{reminder.id}</code>
                    </span>
                    <span className="version-badge" data-testid="reminder-version">
                      v{reminder.version}
                    </span>
                    {onOpenCalendarDate && (
                      <button
                        type="button"
                        className="link-btn icon-inline-btn"
                        onClick={() => onOpenCalendarDate(reminder)}
                        data-testid={`reminder-open-calendar-${reminder.id}`}
                      >
                        <CalendarDaysIcon size={12} />
                        <span>Xem trên bảng lịch</span>
                      </button>
                    )}
                  </div>

                  {isOwner && !isCancelled && (
                    <div
                      className="reminder-owner-actions"
                      data-testid={`reminder-owner-actions-${reminder.id}`}
                    >
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        aria-expanded={isEditing}
                        aria-controls={isEditing ? editFormId : undefined}
                        disabled={Boolean(mutatingAction)}
                        onClick={() => {
                          if (isEditing) {
                            closeEditForm(reminder.id);
                          } else {
                            openEditForm(reminder);
                          }
                        }}
                        data-testid={`reminder-edit-btn-${reminder.id}`}
                      >
                        <EditIcon size={12} />
                        <span>{isEditing ? 'Ẩn form đổi giờ' : 'Đổi giờ'}</span>
                      </button>

                      <button
                        type="button"
                        className="btn btn-danger-outline btn-xs"
                        disabled={Boolean(mutatingAction)}
                        onClick={() => {
                          onDismissNotice?.(reminder.id);
                          onDismissError?.(reminder.id);
                          setCancelTarget(reminder);
                        }}
                        data-testid={`reminder-cancel-btn-${reminder.id}`}
                      >
                        <TrashIcon size={12} />
                        <span>{mutatingAction === 'cancel' ? 'Đang hủy...' : 'Hủy lịch'}</span>
                      </button>
                    </div>
                  )}

                  {mutatingAction && (
                    <div
                      className="banner banner-info reminder-feedback-banner"
                      role="status"
                      aria-live="polite"
                      data-testid={`reminder-mutating-${reminder.id}`}
                    >
                      {mutatingAction === 'cancel'
                        ? 'Đang gửi yêu cầu hủy lịch (status=cancelled) tới máy chủ...'
                        : 'Đang lưu giờ họp mới tới máy chủ...'}
                    </div>
                  )}

                  {isEditing && (
                    <ReminderEditForm
                      key={`${reminder.id}-v${reminder.version}-${editDraft.openSeq}`}
                      formId={editFormId}
                      reminder={reminder}
                      initialDate={editDraft.initialDate}
                      initialTime={editDraft.initialTime}
                      conflictHint={editDraft.conflictHint}
                      submitting={Boolean(mutatingAction)}
                      onSubmit={async (startsAt) => {
                        const result = await onRescheduleReminder?.(reminder, startsAt);
                        if (result?.ok || result?.conflict) {
                          closeEditForm(reminder.id);
                        }
                      }}
                      onCancel={() => closeEditForm(reminder.id)}
                    />
                  )}

                  {mutationNotice && renderMutationNotice(reminder.id, mutationNotice)}

                  {mutationError && (
                    <div
                      className="banner banner-error reminder-feedback-banner"
                      role="alert"
                      data-testid={`reminder-mutation-error-${reminder.id}`}
                      data-error-status={mutationError.status || 0}
                      data-error-code={mutationError.code || 'ERROR'}
                    >
                      <div className="banner-title banner-title-row">
                        <AlertCircleIcon size={15} />
                        <span>{formatMutationErrorHeading(mutationError)}</span>
                      </div>
                      <div>{mutationError.message}</div>
                      <div className="banner-meta">
                        Thẻ lịch chưa thay đổi; không có cập nhật nào được xác nhận thành công.
                      </div>
                      {mutationError.requestId && (
                        <div className="banner-meta">Mã yêu cầu: {mutationError.requestId}</div>
                      )}
                      <div className="ai-run-actions">
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onDismissError?.(reminder.id)}
                        >
                          Đóng
                        </button>
                      </div>
                    </div>
                  )}

                  {conflict && renderConflict(reminder, conflict, true)}

                  {evidenceIds.length > 0 && (
                    <EvidenceReferences
                      evidenceMessageIds={evidenceIds}
                      messagesById={messagesById}
                      resolvedEvidenceById={resolvedEvidenceById}
                      resolvingEvidenceIds={resolvingEvidenceIds}
                      unavailableEvidenceIds={unavailableEvidenceIds}
                      resolveSenderLabel={resolveSenderLabel}
                      onInspectEvidenceMessage={onInspectEvidenceMessage}
                      compact
                      heading={`Căn cứ tạo lịch (${evidenceIds.length})`}
                      testId={`reminder-evidence-${reminder.id}`}
                    />
                  )}
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor && (
        <button
          type="button"
          className="btn btn-secondary btn-block btn-sm"
          onClick={onLoadMoreReminders}
          disabled={loadingMore || loading}
          data-testid="load-more-reminders"
        >
          {loadingMore ? 'Đang tải thêm lịch...' : 'Tải thêm lịch'}
        </button>
      )}

      {isOwner && (
        <ReminderCancelDialog
          reminder={cancelTarget}
          onClose={handleCloseCancelDialog}
          onConfirm={handleConfirmCancelDialog}
        />
      )}
    </section>
  );
}
