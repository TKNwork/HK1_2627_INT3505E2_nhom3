import React from 'react';

function formatRunStatusLabel(status) {
  switch (status) {
    case 'queued':
      return 'Đang chờ xử lý (queued)';
    case 'processing':
      return 'Đang phân tích (processing)';
    case 'completed':
      return 'Hoàn tất (completed)';
    case 'failed':
      return 'Thất bại (failed)';
    default:
      return status || 'queued';
  }
}

function describeRunFailureCode(errorCode) {
  switch (errorCode) {
    case 'AI_TIMEOUT':
      return 'Dịch vụ AI xử lý quá thời gian cho phép.';
    case 'AI_UNAVAILABLE':
      return 'Dịch vụ AI tạm thời không sẵn sàng.';
    case 'AI_INVALID_SCHEMA':
    case 'INVALID_AI_OUTPUT':
      return 'Kết quả trả về từ AI không đúng cấu trúc dữ liệu hợp lệ.';
    case 'INTERNAL_ERROR':
      return 'Hệ thống gặp lỗi nội bộ trong quá trình phân tích.';
    default:
      return 'Lần phân tích kết thúc với lỗi xử lý trên máy chủ.';
  }
}

function getBannerVariantClass(run) {
  switch (run.trackingState) {
    case 'polling':
      return 'banner-info';
    case 'completed':
      return run.outcome === 'no_action' ? 'banner-neutral' : 'banner-success';
    case 'failed':
      return 'banner-error';
    case 'fetch_error':
    case 'paused':
      return 'banner-warning';
    default:
      return 'banner-info';
  }
}

function getBannerTitle(run) {
  if (run.trackingState === 'polling') {
    return run.status === 'processing'
      ? `Đang theo dõi phân tích @AI · ${formatRunStatusLabel(run.status)}`
      : `Đã tiếp nhận phân tích @AI · ${formatRunStatusLabel(run.status)}`;
  }

  if (run.trackingState === 'completed') {
    if (run.outcome === 'no_action') {
      return 'Phân tích @AI hoàn tất · Không cần tạo lịch (no_action)';
    }
    if (run.outcome === 'scheduled') {
      return 'Phân tích @AI hoàn tất · Đã chốt lịch nhắc (scheduled)';
    }
    if (run.outcome === 'needs_clarification') {
      return 'Phân tích @AI hoàn tất · Cần làm rõ thêm (needs_clarification)';
    }
    return `Phân tích @AI hoàn tất (${run.outcome || 'completed'})`;
  }

  if (run.trackingState === 'failed') {
    return 'Phân tích @AI thất bại (failed)';
  }

  if (run.trackingState === 'fetch_error') {
    const httpLabel = run.fetchError?.status ? `HTTP ${run.fetchError.status}` : 'Lỗi mạng';
    const codeLabel = run.fetchError?.code || 'ERROR';
    return `Chưa tải được trạng thái phân tích @AI (${httpLabel} · ${codeLabel})`;
  }

  if (run.trackingState === 'paused') {
    if (run.pauseReason === 'left_room') {
      return `Đã tạm dừng theo dõi @AI khi rời phòng · ${formatRunStatusLabel(run.status)}`;
    }
    if (run.pauseReason === 'accepted_in_background') {
      return `Đã tiếp nhận phân tích @AI · ${formatRunStatusLabel(run.status)}`;
    }
    return `Đã dừng theo dõi phân tích @AI · ${formatRunStatusLabel(run.status)}`;
  }

  return `Phân tích @AI · ${formatRunStatusLabel(run.status)}`;
}

export default function AnalysisRunStatusBanner({
  run,
  onRetryCheck,
  onPauseTracking,
  onDismiss,
}) {
  if (!run) return null;

  const isPolling = run.trackingState === 'polling';
  const isCompleted = run.trackingState === 'completed';
  const isRunFailed = run.trackingState === 'failed';
  const isFetchError = run.trackingState === 'fetch_error';
  const isPaused = run.trackingState === 'paused';

  const a11yProps = isPolling
    ? {
        role: 'progressbar',
        'aria-label': `Đang theo dõi trạng thái phân tích AI: ${run.status}`,
        'aria-busy': 'true',
      }
    : isRunFailed || isFetchError
      ? { role: 'alert' }
      : { role: 'status', 'aria-live': 'polite' };

  const evidenceIds = Array.isArray(run.evidenceMessageIds) ? run.evidenceMessageIds : [];

  return (
    <div
      className={`banner ${getBannerVariantClass(run)} ai-run-banner`}
      data-testid="ai-run-accepted"
      data-run-id={run.runId || ''}
      data-group-id={run.groupId || ''}
      data-location={run.location || ''}
      data-trigger-message-id={run.triggerMessageId || ''}
      data-focus-message-id={run.focusMessageId || ''}
      data-idempotency-key={run.idempotencyKey || ''}
      data-run-status={run.status || ''}
      data-run-outcome={run.outcome || ''}
      data-tracking-state={run.trackingState || ''}
      {...a11yProps}
    >
      <div className="banner-title ai-run-title-row">
        {isPolling && (
          <span
            className="polling-dot"
            aria-hidden="true"
            data-testid="ai-run-polling-indicator"
          />
        )}
        <span>{getBannerTitle(run)}</span>
      </div>

      {isPolling && (
        <div className="ai-run-detail">
          Hệ thống đang tự động kiểm tra kết quả qua <code>Location</code> cho tới khi hoàn tất.
        </div>
      )}

      {isCompleted && run.outcome === 'no_action' && (
        <div className="ai-run-detail" data-testid="ai-run-outcome-no-action">
          Hội thoại hiện tại không dẫn tới lịch nhắc mới nào. Không có lịch nào được tạo thêm.
        </div>
      )}

      {isCompleted && run.outcome === 'scheduled' && (
        <div className="ai-run-detail" data-testid="ai-run-outcome-scheduled">
          Đã chuyển kết quả sang phần hiển thị lịch chung.
          {run.reminderId && (
            <>
              {' '}
              Reminder ID: <code data-testid="ai-run-reminder-id">{run.reminderId}</code>
            </>
          )}
        </div>
      )}

      {isCompleted && run.outcome === 'needs_clarification' && (
        <div className="ai-run-detail" data-testid="ai-run-outcome-clarification">
          {run.question ? (
            <>
              Câu hỏi làm rõ từ AI:{' '}
              <strong data-testid="ai-run-question">{run.question}</strong>
            </>
          ) : (
            'AI cần nhóm xác nhận thêm thông tin trước khi tạo lịch.'
          )}
        </div>
      )}

      {isCompleted && evidenceIds.length > 0 && (
        <div className="banner-meta" data-testid="ai-run-evidence-ids">
          Tin làm căn cứ ({evidenceIds.length}):{' '}
          {evidenceIds.map((id, idx) => (
            <React.Fragment key={id}>
              {idx > 0 ? ', ' : ''}
              <code>{id}</code>
            </React.Fragment>
          ))}
        </div>
      )}

      {isRunFailed && (
        <div
          className="ai-run-detail"
          data-testid="ai-run-failed-detail"
          data-error-kind="run-failed"
          data-error-code={run.errorCode || 'UNKNOWN_ERROR'}
        >
          <div>
            {describeRunFailureCode(run.errorCode)} Đã dừng theo dõi tự động.
          </div>
          <div className="banner-meta">
            Mã lỗi xử lý (errorCode):{' '}
            <code data-testid="ai-run-error-code">{run.errorCode || 'UNKNOWN_ERROR'}</code>
          </div>
        </div>
      )}

      {isFetchError && run.fetchError && (
        <div
          className="ai-run-detail"
          data-testid="ai-run-poll-error"
          data-error-kind="fetch-error"
          data-http-status={String(run.fetchError.status || 0)}
          data-error-code={run.fetchError.code || 'ERROR'}
        >
          <div>{run.fetchError.message}</div>
          <div className="banner-meta">
            Đây là lỗi khi tải kết quả GET (không phải lỗi xử lý của AI). Lần phân tích cũ vẫn
            được giữ — bạn có thể kiểm tra lại cùng <code>runId</code> bên dưới mà không cần gọi
            @AI lại.
          </div>
          {run.fetchError.requestId && (
            <div className="banner-meta">Mã yêu cầu: {run.fetchError.requestId}</div>
          )}
        </div>
      )}

      {isPaused && (
        <div className="ai-run-detail" data-testid="ai-run-paused-notice">
          {run.pauseReason === 'left_room'
            ? 'Đã ngừng gửi GET định kỳ khi bạn rời phòng. Bạn có thể kiểm tra lại kết quả của lần phân tích cũ này.'
            : run.pauseReason === 'accepted_in_background'
              ? 'Lần phân tích đã được tiếp nhận khi bạn đang ở phòng khác. Bấm kiểm tra lại để đọc trạng thái mới nhất.'
              : 'Đã dừng tự động kiểm tra. Bạn có thể kiểm tra lại kết quả của lần phân tích này bất cứ lúc nào.'}
        </div>
      )}

      <div className="banner-meta">
        Run ID: <code>{run.runId}</code>
        {run.triggerMessageId && (
          <>
            {' · '}Tin kích hoạt: {run.triggerSeq ? `#${run.triggerSeq} · ` : ''}
            <code>{run.triggerMessageId}</code>
          </>
        )}
        {run.focusMessageId && (
          <>
            {' · '}Ngữ cảnh: <code>{run.focusMessageId}</code>
          </>
        )}
      </div>

      {run.location && (
        <div className="banner-meta">
          Location: <code data-testid="ai-run-location">{run.location}</code>
        </div>
      )}

      <div className="ai-run-actions">
        {(isFetchError || isPaused) && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onRetryCheck}
            data-testid="retry-poll-run-btn"
          >
            Kiểm tra lại kết quả
          </button>
        )}
        {isPolling && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onPauseTracking}
            data-testid="pause-poll-run-btn"
          >
            Dừng theo dõi
          </button>
        )}
        {!isPolling && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onDismiss}
            data-testid="dismiss-tracked-run-btn"
          >
            Đóng
          </button>
        )}
      </div>
    </div>
  );
}
