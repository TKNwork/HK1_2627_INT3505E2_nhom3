import React, { useMemo } from 'react';
import { ArrowUpRightIcon, MessageSquareIcon } from './Icons.jsx';

/**
 * Hiển thị danh sách tin nhắn làm căn cứ (evidenceMessageIds) cho kết quả phân tích AI,
 * hỗ trợ đối chiếu đúng nội dung/ID kể cả khi tin căn cứ chưa nằm trong trang lịch sử đang hiển thị.
 */
export default function EvidenceReferences({
  evidenceMessageIds = [],
  messagesById = null,
  resolvedEvidenceById = null,
  resolvingEvidenceIds = null,
  unavailableEvidenceIds = null,
  resolveSenderLabel = null,
  onInspectEvidenceMessage = null,
  compact = false,
  heading = null,
  testId = 'evidence-references',
}) {
  const uniqueIds = useMemo(() => {
    const seen = new Set();
    const list = [];
    (Array.isArray(evidenceMessageIds) ? evidenceMessageIds : []).forEach((rawId) => {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (id && !seen.has(id)) {
        seen.add(id);
        list.push(id);
      }
    });
    return list;
  }, [evidenceMessageIds]);

  if (uniqueIds.length === 0) return null;

  return (
    <div
      className={`evidence-box${compact ? ' evidence-box-compact' : ''}`}
      data-testid={testId}
    >
      <div className="evidence-box-header">
        <MessageSquareIcon size={13} />
        <strong>{heading || `Tin làm căn cứ (${uniqueIds.length})`}</strong>
      </div>

      <ul className="evidence-list" role="list">
        {uniqueIds.map((id) => {
          const loadedMsg = messagesById?.get(id) || null;
          const resolvedMsg = loadedMsg || resolvedEvidenceById?.get(id) || null;
          const isInCurrentPage = Boolean(loadedMsg);
          const isResolving = !resolvedMsg && Boolean(resolvingEvidenceIds?.has(id));
          const isUnavailable =
            !resolvedMsg && !isResolving && Boolean(unavailableEvidenceIds?.has(id));

          const senderLabel = resolvedMsg
            ? resolveSenderLabel
              ? resolveSenderLabel(resolvedMsg)
              : resolvedMsg.senderDisplayName ||
                (resolvedMsg.senderType === 'ai' ? 'Trợ lý AI' : 'Thành viên')
            : null;

          return (
            <li
              key={id}
              className="evidence-item"
              data-testid={`evidence-item-${id}`}
              data-evidence-id={id}
              data-in-current-page={isInCurrentPage ? 'true' : 'false'}
              data-resolved={resolvedMsg ? 'true' : 'false'}
            >
              <div className="evidence-item-top">
                {resolvedMsg ? (
                  <>
                    <span className="seq-tag">#{resolvedMsg.seq}</span>
                    <strong className="evidence-sender">{senderLabel}</strong>
                    {!isInCurrentPage && (
                      <span
                        className="evidence-outside-pill"
                        data-testid={`evidence-outside-${id}`}
                      >
                        Ngoài trang đang hiển thị
                      </span>
                    )}
                  </>
                ) : (
                  <span
                    className="evidence-outside-pill"
                    data-testid={`evidence-outside-${id}`}
                  >
                    Ngoài trang đang hiển thị
                  </span>
                )}
                <code className="evidence-id-code" data-testid={`evidence-id-${id}`}>
                  {id}
                </code>
              </div>

              {resolvedMsg ? (
                <p className="evidence-quote" data-testid={`evidence-text-${id}`}>
                  {resolvedMsg.text}
                </p>
              ) : (
                <p className="evidence-fallback" data-testid={`evidence-fallback-${id}`}>
                  {isResolving
                    ? 'Đang tải nội dung tin căn cứ từ lịch sử phòng...'
                    : isUnavailable
                      ? 'Chưa tìm thấy nội dung tin nhắn này trong lịch sử phòng hiện có.'
                      : 'Tin căn cứ chưa nằm trong trang lịch sử đang hiển thị.'}
                </p>
              )}

              {onInspectEvidenceMessage && (
                <div className="evidence-item-actions">
                  <button
                    type="button"
                    className="link-btn icon-inline-btn evidence-inspect-btn"
                    onClick={() => onInspectEvidenceMessage(id)}
                    aria-label={
                      resolvedMsg
                        ? isInCurrentPage
                          ? `Xem trong hội thoại tin căn cứ #${resolvedMsg.seq}`
                          : `Tải và xem trong hội thoại tin căn cứ #${resolvedMsg.seq}`
                        : `Tải tin căn cứ ${id}`
                    }
                    data-testid={`inspect-evidence-${id}`}
                  >
                    <span>
                      {isInCurrentPage
                        ? 'Xem trong hội thoại'
                        : resolvedMsg
                          ? 'Tải & xem trong hội thoại'
                          : 'Tải tin căn cứ'}
                    </span>
                    <ArrowUpRightIcon size={12} />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
