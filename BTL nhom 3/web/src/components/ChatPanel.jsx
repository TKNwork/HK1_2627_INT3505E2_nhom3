import React, { useEffect, useMemo, useState } from 'react';
import { coreApi } from '../api/client.js';

function mergeMessagesBySeq(existing, incoming) {
  const byId = new Map();
  existing.forEach((msg) => byId.set(msg.id, msg));
  incoming.forEach((msg) => byId.set(msg.id, msg));
  return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
}

function formatTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

export default function ChatPanel({
  token,
  currentUser,
  groupId,
  groupDetail,
  members,
  roomError,
  onSessionExpired,
}) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [pageLimit, setPageLimit] = useState(20);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [sendError, setSendError] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [replyTarget, setReplyTarget] = useState(null);
  const [sending, setSending] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);

  const membersByUserId = useMemo(() => {
    const map = new Map();
    (members || []).forEach((m) => {
      map.set(m.userId, m);
    });
    return map;
  }, [members]);

  const messagesById = useMemo(() => {
    const map = new Map();
    messages.forEach((m) => {
      map.set(m.id, m);
    });
    return map;
  }, [messages]);

  function resolveSenderLabel(msg) {
    if (msg.senderType === 'ai') return 'Trợ lý AI';
    if (msg.senderDisplayName) return msg.senderDisplayName;
    if (msg.senderId && msg.senderId === currentUser?.id) {
      return `${currentUser.displayName} (Bạn)`;
    }
    const member = msg.senderId ? membersByUserId.get(msg.senderId) : null;
    if (member?.displayName) return member.displayName;
    if (msg.senderId) return `Thành viên (${msg.senderId.slice(0, 8)})`;
    return 'Người dùng ứng dụng';
  }

  async function fetchInitialMessages(activeGroupId, limitValue) {
    if (!activeGroupId) return;
    setLoadingInitial(true);
    setChatError(null);
    setSendError(null);
    setReplyTarget(null);
    try {
      const page = await coreApi.listMessages(token, activeGroupId, { limit: limitValue });
      setMessages(mergeMessagesBySeq([], page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setMessages([]);
      setNextCursor(null);
      setChatError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Không thể tải tin nhắn.',
        requestId: err.requestId || null,
      });
    } finally {
      setLoadingInitial(false);
    }
  }

  useEffect(() => {
    if (!groupId) {
      setMessages([]);
      setNextCursor(null);
      setChatError(null);
      setSendError(null);
      setReplyTarget(null);
      return;
    }
    fetchInitialMessages(groupId, pageLimit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, token, pageLimit]);

  async function handleLoadMoreByCursor() {
    if (!groupId || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setChatError(null);
    try {
      const page = await coreApi.listMessages(token, groupId, {
        after: nextCursor,
        limit: pageLimit,
      });
      setMessages((prev) => mergeMessagesBySeq(prev, page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setChatError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Không thể tải tiếp lịch sử hội thoại.',
        requestId: err.requestId || null,
      });
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleRefreshNewMessages() {
    if (!groupId || loadingMore || loadingInitial) return;
    // Nếu còn trang giữa chưa tải (nextCursor != null) hoặc danh sách đang rỗng, nạp lại hoặc tải tiếp theo cursor
    if (messages.length === 0) {
      await fetchInitialMessages(groupId, pageLimit);
      return;
    }
    const cursorToUse = nextCursor || String(messages[messages.length - 1].seq);
    setLoadingMore(true);
    setChatError(null);
    try {
      const page = await coreApi.listMessages(token, groupId, {
        after: cursorToUse,
        limit: pageLimit,
      });
      setMessages((prev) => mergeMessagesBySeq(prev, page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setChatError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Không thể làm mới tin nhắn.',
        requestId: err.requestId || null,
      });
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSendMessage(event) {
    event.preventDefault();
    if (!groupId || !draftText.trim() || sending) return;
    setSending(true);
    setSendError(null);
    const previousLastSeq =
      nextCursor === null && messages.length > 0 ? String(messages[messages.length - 1].seq) : null;

    try {
      const created = await coreApi.createMessage(token, groupId, {
        text: draftText,
        replyToId: replyTarget?.id || null,
      });
      setDraftText('');
      setReplyTarget(null);

      // Nếu đã ở cuối lịch sử, đồng bộ thêm các tin xen kẽ từ thành viên khác (nếu có)
      if (previousLastSeq) {
        try {
          const delta = await coreApi.listMessages(token, groupId, {
            after: previousLastSeq,
            limit: pageLimit,
          });
          setMessages((prev) => mergeMessagesBySeq(prev, [...(delta?.items || []), created]));
          setNextCursor(delta?.nextCursor ?? null);
        } catch {
          setMessages((prev) => mergeMessagesBySeq(prev, [created]));
        }
      } else {
        setMessages((prev) => mergeMessagesBySeq(prev, [created]));
      }
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setSendError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Không gửi được tin nhắn.',
        requestId: err.requestId || null,
      });
    } finally {
      setSending(false);
    }
  }

  function focusOriginalMessage(parentId) {
    setHighlightedMsgId(parentId);
    const element = document.getElementById(`msg-${parentId}`);
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    window.setTimeout(() => {
      setHighlightedMsgId((curr) => (curr === parentId ? null : curr));
    }, 1800);
  }

  if (!groupId) {
    return (
      <section className="chat-panel empty-chat-state" aria-label="Khu vực hội thoại">
        <div className="empty-card">
          <h2>Chọn một phòng chat để bắt đầu</h2>
          <p className="muted">
            Danh sách phòng bên trái hiển thị các phòng của tài khoản hiện tại. Bạn có thể chọn
            phòng sẵn có, tạo phòng mới hoặc tham gia bằng mã mời.
          </p>
        </div>
      </section>
    );
  }

  const effectiveError = chatError || roomError;

  return (
    <section className="chat-panel" aria-label="Hội thoại trong phòng">
      <header className="chat-header">
        <div>
          <h2 data-testid="chat-room-title">
            {groupDetail?.name || `Phòng ${groupId}`}
          </h2>
          <div className="chat-subtitle">
            <span>Group ID: {groupId}</span>
            {groupDetail?.myRole && (
              <span className="dot-sep">
                Vai trò: {groupDetail.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'}
              </span>
            )}
          </div>
        </div>

        <div className="chat-toolbar">
          <label className="toolbar-select">
            <span>Cỡ trang:</span>
            <select
              aria-label="Số tin mỗi trang"
              value={pageLimit}
              onChange={(e) => setPageLimit(Number(e.target.value))}
            >
              <option value={5}>5</option>
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleRefreshNewMessages}
            disabled={loadingInitial || loadingMore}
            data-testid="refresh-messages"
          >
            {loadingMore ? 'Đang đồng bộ...' : 'Làm mới tin nhắn'}
          </button>
        </div>
      </header>

      {effectiveError && (
        <div className="banner banner-error" role="alert" data-testid="chat-error-banner">
          <div className="banner-title">
            {effectiveError.status === 403
              ? `Không có quyền truy cập phòng (403 · ${effectiveError.code})`
              : `Lỗi ${effectiveError.status || ''} (${effectiveError.code})`}
          </div>
          <div>{effectiveError.message}</div>
          {effectiveError.requestId && (
            <div className="banner-meta">Mã yêu cầu: {effectiveError.requestId}</div>
          )}
        </div>
      )}

      <div className="messages-viewport" data-testid="messages-list">
        {loadingInitial ? (
          <p className="empty-hint">Đang tải lịch sử hội thoại...</p>
        ) : messages.length === 0 && !effectiveError ? (
          <p className="empty-hint">
            Chưa có tin nhắn nào trong phòng này. Hãy gửi tin nhắn đầu tiên!
          </p>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.senderId && msg.senderId === currentUser?.id;
            const parentMessage = msg.replyToId ? messagesById.get(msg.replyToId) : null;
            const isHighlighted = highlightedMsgId === msg.id;

            return (
              <article
                key={msg.id}
                id={`msg-${msg.id}`}
                data-testid={`message-item-${msg.id}`}
                className={[
                  'message-card',
                  isOwn ? 'mine' : 'theirs',
                  isHighlighted ? 'highlighted' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="message-meta">
                  <strong className="sender-name">{resolveSenderLabel(msg)}</strong>
                  <span className="seq-tag">#{msg.seq}</span>
                  <time dateTime={msg.sentAt} className="sent-time">
                    {formatTime(msg.sentAt)}
                  </time>
                </div>

                {msg.replyToId && (
                  <div
                    className="reply-quote"
                    data-testid={`reply-ref-${msg.id}`}
                    data-reply-to-id={msg.replyToId}
                  >
                    {parentMessage ? (
                      <button
                        type="button"
                        className="reply-jump-btn"
                        onClick={() => focusOriginalMessage(parentMessage.id)}
                      >
                        Trả lời #{parentMessage.seq} ({resolveSenderLabel(parentMessage)}):{' '}
                        <span>{parentMessage.text}</span>
                      </button>
                    ) : (
                      <span>Trả lời tin gốc ID: {msg.replyToId}</span>
                    )}
                  </div>
                )}

                <p className="message-text">{msg.text}</p>

                <div className="message-actions">
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setReplyTarget(msg)}
                    data-testid={`reply-btn-${msg.id}`}
                  >
                    Trả lời
                  </button>
                </div>
              </article>
            );
          })
        )}

        {nextCursor && (
          <div className="pagination-bar">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleLoadMoreByCursor}
              disabled={loadingMore}
              data-testid="load-more-messages"
            >
              {loadingMore
                ? 'Đang tải tiếp...'
                : `Tải tiếp lịch sử (after=${nextCursor})`}
            </button>
          </div>
        )}
      </div>

      {sendError && (
        <div className="banner banner-error" role="alert" data-testid="send-message-error">
          <strong>
            Lỗi gửi tin ({sendError.status} · {sendError.code}):
          </strong>{' '}
          {sendError.message}
        </div>
      )}

      <form onSubmit={handleSendMessage} className="composer-form">
        {replyTarget && (
          <div className="replying-banner" data-testid="active-reply-banner">
            <div className="replying-info">
              <strong>Đang trả lời #{replyTarget.seq}</strong> ({resolveSenderLabel(replyTarget)}):{' '}
              <span>{replyTarget.text}</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setReplyTarget(null)}
            >
              Hủy trả lời
            </button>
          </div>
        )}

        <div className="composer-row">
          <textarea
            name="messageText"
            aria-label="Nội dung tin nhắn"
            rows={2}
            placeholder="Nhập tin nhắn trao đổi lịch họp (có thể gọi @AI)..."
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={sending || !draftText.trim()}
          >
            {sending ? 'Đang gửi...' : replyTarget ? 'Gửi trả lời' : 'Gửi tin'}
          </button>
        </div>
      </form>
    </section>
  );
}
