import React, { useId } from 'react';
import { computeReminderSchedule } from '../utils/reminderFormat.js';
import EvidenceReferences from './EvidenceReferences.jsx';

function formatStatusLabel(status) {
  return status === 'cancelled' ? 'Đã hủy' : 'Đang hoạt động';
}

/**
 * Hiển thị danh sách lịch nhắc chung của phòng (GET /api/v1/groups/{groupId}/reminders).
 * - Ghép đúng reminderId từ AnalysisRun (outcome=scheduled) khi có.
 * - Hiển thị giờ họp, múi giờ phù hợp, giờ nhắc và chỉ hiện địa điểm khi có giá trị thật.
 * - Gắn tin làm căn cứ (evidenceMessageIds) để người dùng đối chiếu trực tiếp.
 */
export default function RemindersPanel({
  groupId,
  reminders = [],
  nextCursor = null,
  statusFilter = 'all',
  loading = false,
  loadingMore = false,
  error = null,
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
}) {
  const filterSelectId = useId();
  const headingId = useId();

  if (!groupId) {
    return null;
  }

  return (
    <section
      className="reminders-panel"
      aria-labelledby={headingId}
      data-testid="reminders-panel"
      data-group-id={groupId}
    >
      <div className="section-title-row">
        <h3 id={headingId}>Lịch chung của phòng ({reminders.length})</h3>
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={onReloadReminders}
          disabled={loading || loadingMore}
          data-testid="reload-reminders-btn"
        >
          {loading ? '...' : 'Tải lại'}
        </button>
      </div>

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
                          Khớp từ @AI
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
                      <dt>Giờ họp</dt>
                      <dd data-testid="reminder-starts-at">
                        <time dateTime={schedule.startsAtIso}>{schedule.meetingDateTime}</time>
                      </dd>
                    </div>

                    <div className="reminder-detail-row">
                      <dt>Múi giờ</dt>
                      <dd data-testid="reminder-timezone">{schedule.timezoneLabel}</dd>
                    </div>

                    <div className="reminder-detail-row">
                      <dt>Giờ nhắc</dt>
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
                        <dt>Địa điểm</dt>
                        <dd data-testid="reminder-location">{schedule.location}</dd>
                      </div>
                    )}
                  </dl>

                  <div className="reminder-card-meta">
                    <span>
                      ID: <code data-testid="reminder-id">{reminder.id}</code>
                    </span>
                    <span data-testid="reminder-version">v{reminder.version}</span>
                  </div>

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
    </section>
  );
}
