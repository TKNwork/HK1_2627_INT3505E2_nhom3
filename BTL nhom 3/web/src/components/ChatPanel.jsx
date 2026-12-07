import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  coreApi,
  createAnalysisRunOperation,
  hasAiMention,
} from '../api/client.js';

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

function isRetryableAnalysisError(err) {
  const status = Number(err?.status || 0);
  return (
    status === 0 ||
    err?.code === 'NETWORK_ERROR' ||
    status === 401 ||
    status === 408 ||
    status === 429 ||
    status >= 500
  );
}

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

export default function ChatPanel({
  token,
  currentUser,
  groupId,
  groupDetail,
  members,
  roomError,
  latestAnalysisRun = null,
  onAnalysisRunCreated,
  onSessionExpired,
}) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [pageLimit, setPageLimit] = useState(20);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);

  // Trạng thái soạn tin, gửi tin và gọi @AI được tách riêng theo từng groupId
  // để người dùng đổi phòng giữa chừng không làm lệch request hay trộn giao diện.
  const [draftByGroup, setDraftByGroup] = useState({});
  const [replyTargetByGroup, setReplyTargetByGroup] = useState({});
  const [focusTargetByGroup, setFocusTargetByGroup] = useState({});
  const [sendingByGroup, setSendingByGroup] = useState({});
  const [sendErrorByGroup, setSendErrorByGroup] = useState({});
  const [aiStateByGroup, setAiStateByGroup] = useState({});
  const [localLatestRunByGroup, setLocalLatestRunByGroup] = useState({});

  const activeGroupIdRef = useRef(groupId);
  activeGroupIdRef.current = groupId;

  const latestTokenRef = useRef(token);
  latestTokenRef.current = token;

  const isMountedRef = useRef(true);
  const loadRequestSeqRef = useRef(0);
  const aiStateByGroupRef = useRef({});
  const sendingByGroupRef = useRef({});

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Xóa trạng thái cục bộ theo phòng khi đổi tài khoản đang đăng nhập
  useEffect(() => {
    setDraftByGroup({});
    setReplyTargetByGroup({});
    setFocusTargetByGroup({});
    setSendingByGroup({});
    sendingByGroupRef.current = {};
    setSendErrorByGroup({});
    aiStateByGroupRef.current = {};
    setAiStateByGroup({});
    setLocalLatestRunByGroup({});
  }, [currentUser?.id]);

  function updateAiOperation(group, triggerId, state) {
    const operations = { ...aiStateByGroupRef.current[group] };
    if (state) operations[triggerId] = state;
    else delete operations[triggerId];
    const next = { ...aiStateByGroupRef.current, [group]: operations };
    aiStateByGroupRef.current = next;
    setAiStateByGroup(next);
  }

  function setGroupEntry(setter, targetGroupId, value) {
    setter((prev) => {
      const next = { ...prev };
      if (value === null || value === undefined || value === '' || value === false) {
        delete next[targetGroupId];
      } else {
        next[targetGroupId] = value;
      }
      return next;
    });
  }

  const draftText = groupId ? draftByGroup[groupId] || '' : '';
  const replyTarget = groupId ? replyTargetByGroup[groupId] || null : null;
  const focusTarget = groupId ? focusTargetByGroup[groupId] || null : null;
  const sending = Boolean(groupId && sendingByGroup[groupId]);
  const sendError = groupId ? sendErrorByGroup[groupId] || null : null;
  const aiOperations = Object.values(aiStateByGroup[groupId] || {});
  const activeLatestRun =
    (latestAnalysisRun && latestAnalysisRun.groupId === groupId ? latestAnalysisRun : null) ||
    (groupId ? localLatestRunByGroup[groupId] || null : null);

  const draftHasAiMention = useMemo(() => hasAiMention(draftText), [draftText]);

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
    const reqSeq = ++loadRequestSeqRef.current;
    setLoadingInitial(true);
    setChatError(null);
    try {
      const page = await coreApi.listMessages(latestTokenRef.current || token, activeGroupId, {
        limit: limitValue,
      });
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== activeGroupId
      ) {
        return;
      }
      setMessages(mergeMessagesBySeq([], page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== activeGroupId
      ) {
        return;
      }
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
      if (
        isMountedRef.current &&
        loadRequestSeqRef.current === reqSeq &&
        activeGroupIdRef.current === activeGroupId
      ) {
        setLoadingInitial(false);
      }
    }
  }

  useEffect(() => {
    if (!groupId) {
      loadRequestSeqRef.current += 1;
      setMessages([]);
      setNextCursor(null);
      setChatError(null);
      setLoadingInitial(false);
      setLoadingMore(false);
      return;
    }
    setMessages([]);
    setNextCursor(null);
    fetchInitialMessages(groupId, pageLimit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, token, pageLimit]);

  async function handleLoadMoreByCursor() {
    if (!groupId || !nextCursor || loadingMore) return;
    const originGroupId = groupId;
    const reqSeq = ++loadRequestSeqRef.current;
    setLoadingMore(true);
    setChatError(null);
    try {
      const page = await coreApi.listMessages(latestTokenRef.current || token, originGroupId, {
        after: nextCursor,
        limit: pageLimit,
      });
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== originGroupId
      ) {
        return;
      }
      setMessages((prev) => mergeMessagesBySeq(prev, page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== originGroupId
      ) {
        return;
      }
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
      if (
        isMountedRef.current &&
        loadRequestSeqRef.current === reqSeq &&
        activeGroupIdRef.current === originGroupId
      ) {
        setLoadingMore(false);
      }
    }
  }

  async function handleRefreshNewMessages() {
    if (!groupId || loadingMore || loadingInitial) return;
    const originGroupId = groupId;
    if (messages.length === 0) {
      await fetchInitialMessages(originGroupId, pageLimit);
      return;
    }
    const cursorToUse = nextCursor || String(messages[messages.length - 1].seq);
    const reqSeq = ++loadRequestSeqRef.current;
    setLoadingMore(true);
    setChatError(null);
    try {
      const page = await coreApi.listMessages(latestTokenRef.current || token, originGroupId, {
        after: cursorToUse,
        limit: pageLimit,
      });
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== originGroupId
      ) {
        return;
      }
      setMessages((prev) => mergeMessagesBySeq(prev, page?.items || []));
      setNextCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (
        !isMountedRef.current ||
        loadRequestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== originGroupId
      ) {
        return;
      }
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
      if (
        isMountedRef.current &&
        loadRequestSeqRef.current === reqSeq &&
        activeGroupIdRef.current === originGroupId
      ) {
        setLoadingMore(false);
      }
    }
  }

  async function submitAnalysisOperation(
    operation,
    { triggerSeq = null, triggerText = '', focusSeq = null } = {},
    { attemptCount = 1, isRetry = false, tokenToUse = null } = {},
  ) {
    const originGroupId = operation.groupId;
    const triggerId = operation.payload.triggerMessageId;
    const activeToken = tokenToUse || latestTokenRef.current || token;

    const pending = {
      phase: isRetry ? 'retrying' : 'creating',
      operation,
      triggerSeq,
      triggerText,
      focusSeq,
      attemptCount,
      error: null,
      retryable: false,
    };
    updateAiOperation(originGroupId, triggerId, pending);

    try {
      const accepted = await coreApi.createAnalysisRun(activeToken, originGroupId, {
        triggerMessageId: operation.payload.triggerMessageId,
        focusMessageId: operation.payload.focusMessageId ?? null,
        idempotencyKey: operation.idempotencyKey,
      });

      if (!isMountedRef.current || aiStateByGroupRef.current[originGroupId]?.[triggerId] !== pending) return null;

      const handoff = {
        id: accepted.id,
        runId: accepted.runId,
        groupId: originGroupId,
        status: accepted.status,
        location: accepted.location,
        hasLocationHeader: accepted.hasLocationHeader,
        triggerMessageId: accepted.triggerMessageId,
        focusMessageId: accepted.focusMessageId,
        idempotencyKey: accepted.idempotencyKey,
        triggerSeq,
        triggerText,
        focusSeq,
        acceptedAt: new Date().toISOString(),
      };

      updateAiOperation(originGroupId, triggerId, null);

      setLocalLatestRunByGroup((prev) => ({
        ...prev,
        [originGroupId]: handoff,
      }));
      onAnalysisRunCreated?.(handoff);
      return handoff;
    } catch (err) {
      if (!isMountedRef.current || aiStateByGroupRef.current[originGroupId]?.[triggerId] !== pending) return null;

      if (err.status === 401) {
        onSessionExpired?.(err.message);
      }

      updateAiOperation(originGroupId, triggerId, {
        ...pending,
        phase: 'error',
        error: {
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể tạo lần phân tích AI.',
          requestId: err.requestId || null,
        },
        retryable: isRetryableAnalysisError(err),
      });
      return null;
    }
  }

  async function handleRetryAnalysisRun(targetGroupId, triggerId) {
    const current = aiStateByGroupRef.current[targetGroupId]?.[triggerId];
    if (
      !current ||
      current.phase !== 'error' ||
      !current.retryable ||
      !current.operation
    ) {
      return;
    }

    await submitAnalysisOperation(
      current.operation,
      {
        triggerSeq: current.triggerSeq,
        triggerText: current.triggerText,
        focusSeq: current.focusSeq,
      },
      {
        attemptCount: (current.attemptCount || 1) + 1,
        isRetry: true,
        tokenToUse: latestTokenRef.current || token,
      },
    );
  }

  async function syncAfterSend(originGroupId, originToken, previousLastSeq, originPageLimit, created) {
    // Nếu vẫn đang ở cuối lịch sử của đúng phòng ban đầu, đồng bộ tin xen kẽ từ thành viên khác
    if (
      isMountedRef.current &&
      activeGroupIdRef.current === originGroupId &&
      previousLastSeq
    ) {
      try {
        const delta = await coreApi.listMessages(
          latestTokenRef.current || originToken,
          originGroupId,
          {
            after: previousLastSeq,
            limit: originPageLimit,
          },
        );
        if (isMountedRef.current && activeGroupIdRef.current === originGroupId) {
          setMessages((prev) =>
            mergeMessagesBySeq(prev, [...(delta?.items || []), created]),
          );
          setNextCursor(delta?.nextCursor ?? null);
        }
      } catch {
        // Tin mới tạo đã được chèn vào danh sách trước đó
      }
    }
  }

  async function handleSendMessage(event) {
    event.preventDefault();
    const originGroupId = groupId;
    if (!originGroupId || sendingByGroupRef.current[originGroupId]) return;

    const currentDraft = draftByGroup[originGroupId] || '';
    const trimmedDraft = currentDraft.trim();
    if (!trimmedDraft) return;

    // Chụp toàn bộ ngữ cảnh tại thời điểm bấm gửi để giữ nguyên phòng & tin khi người dùng đổi phòng
    const originToken = latestTokenRef.current || token;
    const originReplyTarget = replyTargetByGroup[originGroupId] || null;
    const originFocusTarget = focusTargetByGroup[originGroupId] || null;
    const originPageLimit = pageLimit;
    const previousLastSeq =
      nextCursor === null && messages.length > 0
        ? String(messages[messages.length - 1].seq)
        : null;

    sendingByGroupRef.current[originGroupId] = true;
    setGroupEntry(setSendingByGroup, originGroupId, true);
    setGroupEntry(setSendErrorByGroup, originGroupId, null);

    try {
      const created = await coreApi.createMessage(originToken, originGroupId, {
        text: trimmedDraft,
        replyToId: originReplyTarget?.id || null,
      });

      if (!isMountedRef.current) return;

      const savedText = created?.text || trimmedDraft;
      const shouldTriggerAi = hasAiMention(savedText);

      // Xóa nháp và trả lời của đúng phòng đã gửi (không đụng phòng người dùng vừa chuyển sang)
      setGroupEntry(setDraftByGroup, originGroupId, '');
      setGroupEntry(setReplyTargetByGroup, originGroupId, null);
      if (shouldTriggerAi) {
        setGroupEntry(setFocusTargetByGroup, originGroupId, null);
      }

      if (activeGroupIdRef.current === originGroupId) {
        setMessages((prev) => mergeMessagesBySeq(prev, [created]));
      }

      // Chỉ gọi POST analysis-runs SAU KHI Core trả ID thật của tin @AI
      if (shouldTriggerAi) {
        if (!created?.id) {
          setGroupEntry(setSendErrorByGroup, originGroupId, {
            status: 500,
            code: 'INVALID_RESPONSE',
            message: 'Core không trả về ID tin nhắn sau khi lưu nên chưa thể gọi @AI.',
            requestId: null,
          });
        } else {
          const runGroupId = created.groupId || originGroupId;
          const operation = createAnalysisRunOperation({
            groupId: runGroupId,
            triggerMessageId: created.id,
            focusMessageId: originFocusTarget?.id || null,
          });

          void submitAnalysisOperation(
            operation,
            {
              triggerSeq: created.seq ?? null,
              triggerText: savedText,
              focusSeq: originFocusTarget?.seq ?? null,
            },
            {
              attemptCount: 1,
              isRetry: false,
              tokenToUse: latestTokenRef.current || originToken,
            },
          );
        }
      }

      void syncAfterSend(originGroupId, originToken, previousLastSeq, originPageLimit, created);
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setGroupEntry(setSendErrorByGroup, originGroupId, {
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Không gửi được tin nhắn.',
        requestId: err.requestId || null,
      });
    } finally {
      delete sendingByGroupRef.current[originGroupId];
      if (isMountedRef.current) {
        setGroupEntry(setSendingByGroup, originGroupId, false);
      }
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

  function handleToggleFocusTarget(msg) {
    if (!groupId) return;
    setFocusTargetByGroup((prev) => {
      const next = { ...prev };
      if (next[groupId]?.id === msg.id) {
        delete next[groupId];
      } else {
        next[groupId] = msg;
      }
      return next;
    });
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
  const submitLabel = sending
    ? 'Đang gửi...'
    : draftHasAiMention
      ? replyTarget
        ? 'Gửi trả lời & gọi @AI'
        : 'Gửi & gọi @AI'
      : replyTarget
        ? 'Gửi trả lời'
        : 'Gửi tin';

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

      {aiOperations.map((aiState) => aiState.phase !== 'error' ? (
        <div
          key={aiState.operation.payload.triggerMessageId}
          className="banner banner-info ai-run-banner"
          role="progressbar"
          aria-label="Đang gửi yêu cầu phân tích AI"
          data-testid="ai-run-pending"
        >
          <div className="banner-title">
            {aiState.phase === 'retrying'
              ? `Đang thử gọi lại @AI (lần ${aiState.attemptCount})...`
              : 'Đang tạo lần phân tích @AI...'}
          </div>
          <div className="banner-meta">
            Tin kích hoạt: {aiState.triggerSeq ? `#${aiState.triggerSeq} · ` : ''}
            <code>{aiState.operation.payload.triggerMessageId}</code>
            {aiState.operation.payload.focusMessageId && (
              <>
                {' · '}Ngữ cảnh:{' '}
                <code>{aiState.operation.payload.focusMessageId}</code>
              </>
            )}
          </div>
        </div>
      ) : (
        <div
          key={aiState.operation.payload.triggerMessageId}
          className="banner banner-error ai-run-banner"
          role="alert"
          data-testid="ai-run-error"
          data-idempotency-key={aiState.operation.idempotencyKey}
          data-trigger-message-id={aiState.operation.payload.triggerMessageId}
          data-focus-message-id={aiState.operation.payload.focusMessageId || ''}
        >
          <div className="banner-title">
            Chưa tạo được lần phân tích @AI (
            {aiState.error.status ? aiState.error.status : 'Mạng'} · {aiState.error.code})
          </div>
          <div>{aiState.error.message}</div>
          <div className="banner-meta">
            Tin nhắn đã được lưu (
            {aiState.triggerSeq ? `#${aiState.triggerSeq} · ` : ''}
            <code>{aiState.operation.payload.triggerMessageId}</code>).
            {aiState.retryable
              ? ' Bấm thử lại sẽ gửi lại đúng khóa và payload ban đầu để tránh tạo run trùng.'
              : ''}
          </div>
          {aiState.error.requestId && (
            <div className="banner-meta">Mã yêu cầu: {aiState.error.requestId}</div>
          )}
          <div className="ai-run-actions">
            {aiState.retryable && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleRetryAnalysisRun(groupId, aiState.operation.payload.triggerMessageId)}
                data-testid="retry-analysis-run-btn"
              >
                Thử gọi lại @AI
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => updateAiOperation(groupId, aiState.operation.payload.triggerMessageId, null)}
              data-testid="dismiss-ai-run-btn"
            >
              Đóng
            </button>
          </div>
        </div>
      ))}

      {activeLatestRun && (
        <div
          className="banner banner-success ai-run-banner"
          role="status"
          data-testid="ai-run-accepted"
          data-run-id={activeLatestRun.runId}
          data-group-id={activeLatestRun.groupId}
          data-location={activeLatestRun.location || ''}
          data-trigger-message-id={activeLatestRun.triggerMessageId}
          data-focus-message-id={activeLatestRun.focusMessageId || ''}
          data-idempotency-key={activeLatestRun.idempotencyKey}
        >
          <div className="banner-title">
            Đã tiếp nhận phân tích @AI · {formatRunStatusLabel(activeLatestRun.status)}
          </div>
          <div className="banner-meta">
            Run ID: <code>{activeLatestRun.runId}</code> · Tin kích hoạt:{' '}
            {activeLatestRun.triggerSeq ? `#${activeLatestRun.triggerSeq} · ` : ''}
            <code>{activeLatestRun.triggerMessageId}</code>
            {activeLatestRun.focusMessageId && (
              <>
                {' · '}Ngữ cảnh: <code>{activeLatestRun.focusMessageId}</code>
              </>
            )}
          </div>
          {activeLatestRun.location && (
            <div className="banner-meta">
              Location bàn giao: <code data-testid="ai-run-location">{activeLatestRun.location}</code>
            </div>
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
            const isFocusTarget = focusTarget?.id === msg.id;

            return (
              <article
                key={msg.id}
                id={`msg-${msg.id}`}
                data-testid={`message-item-${msg.id}`}
                className={[
                  'message-card',
                  isOwn ? 'mine' : 'theirs',
                  isHighlighted ? 'highlighted' : '',
                  isFocusTarget ? 'focus-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="message-meta">
                  <strong className="sender-name">{resolveSenderLabel(msg)}</strong>
                  <span className="seq-tag">#{msg.seq}</span>
                  {isFocusTarget && <span className="focus-pill">Ngữ cảnh @AI</span>}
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
                    className={`link-btn${isFocusTarget ? ' link-btn-active' : ''}`}
                    onClick={() => handleToggleFocusTarget(msg)}
                    aria-pressed={isFocusTarget}
                    aria-label={
                      isFocusTarget
                        ? `Bỏ ngữ cảnh @AI cho tin #${msg.seq}`
                        : `Chọn ngữ cảnh @AI từ tin #${msg.seq}`
                    }
                    data-testid={`focus-btn-${msg.id}`}
                  >
                    {isFocusTarget ? 'Bỏ ngữ cảnh @AI' : 'Chọn ngữ cảnh @AI'}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setGroupEntry(setReplyTargetByGroup, groupId, msg)}
                    aria-label={`Trả lời tin #${msg.seq}`}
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
          {sendError.requestId && (
            <div className="banner-meta">Mã yêu cầu: {sendError.requestId}</div>
          )}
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
              onClick={() => setGroupEntry(setReplyTargetByGroup, groupId, null)}
            >
              Hủy trả lời
            </button>
          </div>
        )}

        {focusTarget && (
          <div className="focusing-banner" data-testid="active-focus-banner">
            <div className="replying-info">
              <strong>Ngữ cảnh @AI · #{focusTarget.seq}</strong> (
              {resolveSenderLabel(focusTarget)}): <span>{focusTarget.text}</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setGroupEntry(setFocusTargetByGroup, groupId, null)}
              data-testid="clear-focus-btn"
            >
              Hủy ngữ cảnh
            </button>
          </div>
        )}

        {draftHasAiMention && (
          <div className="composer-ai-hint" data-testid="ai-trigger-hint">
            Tin nhắn có <code>@AI</code>: sau khi Core lưu tin thành công, hệ thống sẽ tạo lần phân
            tích tự động{focusTarget ? ` với ngữ cảnh #${focusTarget.seq}` : ''}.
          </div>
        )}

        <div className="composer-row">
          <textarea
            name="messageText"
            aria-label="Nội dung tin nhắn"
            rows={2}
            placeholder="Nhập tin nhắn trao đổi lịch họp (có thể gọi @AI)..."
            value={draftText}
            onChange={(e) => setGroupEntry(setDraftByGroup, groupId, e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={sending || !draftText.trim()}
            data-testid="send-message-submit"
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </section>
  );
}
