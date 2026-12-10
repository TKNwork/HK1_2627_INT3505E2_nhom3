import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { coreApi, isAbortError } from '../api/client.js';
import { resolveMessageSenderLabel } from './ChatPanel.jsx';
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckCircleIcon,
  CrosshairIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
} from './Icons.jsx';

const MAX_MESSAGE_PAGES = 10;
const VISIBLE_RECENT_LIMIT = 8;

function formatMessageTime(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

/**
 * Tích hợp tạo/đồng bộ lịch AI dựa vào hội thoại nhóm chat ngay trên Bảng lịch cá nhân.
 * - Tải lịch sử tin nhắn mới nhất của nhóm chat qua GET /groups/:id/messages.
 * - Cho phép chọn tin ngữ cảnh trọng tâm (focusMessageId) hoặc nhắn tin chốt lịch trực tiếp.
 * - Gọi POST /groups/:id/analysis-runs và theo dõi trạng thái qua GET Location.
 * - Khi outcome === 'scheduled', thông báo để Bảng lịch đồng bộ và nhảy tới đúng ngày lịch AI.
 */
export default function CalendarAiFromChatPanel({
  token = null,
  currentUser = null,
  isDemo = false,
  groups = [],
  analysisPollIntervalMs = 1200,
  onAiScheduled = null,
  onOpenGroup = null,
  onSwitchToManual = null,
  onSessionExpired = null,
  onClose = null,
}) {
  const [selectedGroupId, setSelectedGroupId] = useState(() => groups[0]?.id || '');
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [messagesError, setMessagesError] = useState(null);
  const [focusMessageId, setFocusMessageId] = useState(null);
  const [quickMessage, setQuickMessage] = useState('');
  const [replyToMessageId, setReplyToMessageId] = useState(null);

  const [runState, setRunState] = useState(null); // { status, outcome, question, errorCode, reminderId, evidenceMessageIds, location, groupId }
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [pollError, setPollError] = useState(null);

  const groupSelectId = useId();
  const quickInputId = useId();
  const quickInputRef = useRef(null);
  const messagesControllerRef = useRef(null);
  const pollControllerRef = useRef(null);
  const pollTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const selectedGroupIdRef = useRef(selectedGroupId);
  selectedGroupIdRef.current = selectedGroupId;
  const onAiScheduledRef = useRef(onAiScheduled);
  onAiScheduledRef.current = onAiScheduled;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollControllerRef.current) {
      pollControllerRef.current.abort();
      pollControllerRef.current = null;
    }
  }, []);

  const stopMessagesFetch = useCallback(() => {
    if (messagesControllerRef.current) {
      messagesControllerRef.current.abort();
      messagesControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
      stopMessagesFetch();
    };
  }, [stopPolling, stopMessagesFetch]);

  useEffect(() => {
    if (groups.length === 0) {
      setSelectedGroupId('');
      return;
    }
    if (!groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(groups[0].id);
    }
  }, [groups, selectedGroupId]);

  const loadRoomMessages = useCallback(
    async (targetGroupId) => {
      if (isDemo || !token || !targetGroupId) {
        setMessages([]);
        return;
      }

      stopMessagesFetch();
      const controller = new AbortController();
      messagesControllerRef.current = controller;

      setLoadingMessages(true);
      setMessagesError(null);

      try {
        let cursor = undefined;
        const collected = [];
        for (let pageIdx = 0; pageIdx < MAX_MESSAGE_PAGES; pageIdx += 1) {
          const page = await coreApi.listMessages(
            token,
            targetGroupId,
            { after: cursor, limit: 100 },
            { signal: controller.signal },
          );
          if (!mountedRef.current || selectedGroupIdRef.current !== targetGroupId) return;
          const items = Array.isArray(page?.items) ? page.items : [];
          collected.push(...items);
          if (!page?.nextCursor || page.nextCursor === cursor) {
            break;
          }
          cursor = page.nextCursor;
        }

        if (!mountedRef.current || selectedGroupIdRef.current !== targetGroupId) return;
        setMessages(collected.toSorted((a, b) => a.seq - b.seq));
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current || selectedGroupIdRef.current !== targetGroupId) {
          return;
        }
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return;
        }
        setMessagesError(err?.message || 'Không thể tải tin nhắn của nhóm chat.');
      } finally {
        if (messagesControllerRef.current === controller) {
          messagesControllerRef.current = null;
        }
        if (mountedRef.current && selectedGroupIdRef.current === targetGroupId) {
          setLoadingMessages(false);
        }
      }
    },
    [isDemo, token, stopMessagesFetch],
  );

  useEffect(() => {
    stopPolling();
    setFocusMessageId(null);
    setReplyToMessageId(null);
    setRunState(null);
    setActionError(null);
    setPollError(null);
    if (!isDemo && token && selectedGroupId) {
      void loadRoomMessages(selectedGroupId);
    } else {
      setMessages([]);
    }
  }, [isDemo, token, selectedGroupId, loadRoomMessages, stopPolling]);

  const pollAnalysisRun = useCallback(
    async (originGroupId, location, triggerMessageId) => {
      stopPolling();
      if (!token || !location) return;
      setPollError(null);

      const controller = new AbortController();
      pollControllerRef.current = controller;

      try {
        const snapshot = await coreApi.getAnalysisRunByLocation(token, location, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || !mountedRef.current || selectedGroupIdRef.current !== originGroupId) {
          return;
        }

        const nextSnapshot = {
          ...snapshot,
          location,
          groupId: originGroupId,
          triggerMessageId,
        };
        setRunState(nextSnapshot);

        if (snapshot.status === 'queued' || snapshot.status === 'processing') {
          pollTimerRef.current = window.setTimeout(() => {
            void pollAnalysisRun(originGroupId, location, triggerMessageId);
          }, analysisPollIntervalMs);
          return;
        }

        if (snapshot.status === 'completed') {
          if (snapshot.outcome === 'scheduled' && snapshot.reminderId) {
            await onAiScheduledRef.current?.({
              groupId: originGroupId,
              reminderId: snapshot.reminderId,
              run: nextSnapshot,
            });
          } else if (snapshot.outcome === 'needs_clarification') {
            setReplyToMessageId(triggerMessageId);
            await loadRoomMessages(originGroupId);
            window.setTimeout(() => {
              quickInputRef.current?.focus();
            }, 0);
          }
        }
      } catch (err) {
        if (
          isAbortError(err)
          || controller.signal.aborted
          || !mountedRef.current
          || selectedGroupIdRef.current !== originGroupId
        ) {
          return;
        }
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return;
        }
        setPollError(err?.message || 'Lỗi khi kiểm tra kết quả phân tích AI.');
      } finally {
        if (pollControllerRef.current === controller) {
          pollControllerRef.current = null;
        }
      }
    },
    [token, analysisPollIntervalMs, loadRoomMessages, stopPolling],
  );

  const recentMessages = useMemo(
    () => messages.slice(-VISIBLE_RECENT_LIMIT),
    [messages],
  );

  const latestUserMessage = useMemo(
    () => messages.findLast((msg) => msg.senderType === 'user') || null,
    [messages],
  );

  const isRunning =
    submitting || runState?.status === 'queued' || runState?.status === 'processing';

  async function startAnalysisForMessage(triggerMsgId, { sendQuickText = false } = {}) {
    if (!token || !selectedGroupId || isRunning) return;

    setSubmitting(true);
    setActionError(null);
    stopPolling();

    try {
      let effectiveTriggerId = triggerMsgId;

      if (sendQuickText) {
        const trimmed = quickMessage.trim();
        if (!trimmed) {
          setActionError('Vui lòng nhập nội dung trao đổi hoặc chốt lịch trước khi gửi.');
          quickInputRef.current?.focus();
          return;
        }
        const posted = await coreApi.createMessage(token, selectedGroupId, {
          text: trimmed,
          replyToId: replyToMessageId,
        });
        effectiveTriggerId = posted.id;
        setQuickMessage('');
        setReplyToMessageId(null);
        setMessages((prev) => [...prev, posted]);
      }

      if (!effectiveTriggerId) {
        setActionError('Nhóm chat chưa có tin nhắn người dùng nào để AI phân tích.');
        return;
      }

      const accepted = await coreApi.createAnalysisRun(token, selectedGroupId, {
        triggerMessageId: effectiveTriggerId,
        focusMessageId: focusMessageId || null,
      });

      if (!mountedRef.current || selectedGroupIdRef.current !== selectedGroupId) return;

      setRunState({
        id: accepted.id,
        runId: accepted.runId,
        groupId: selectedGroupId,
        location: accepted.location,
        status: accepted.status,
        outcome: null,
        evidenceMessageIds: [],
        reminderId: null,
        question: null,
        errorCode: null,
        triggerMessageId: effectiveTriggerId,
      });

      await pollAnalysisRun(selectedGroupId, accepted.location, effectiveTriggerId);
    } catch (err) {
      if (isAbortError(err)) return;
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
        return;
      }
      setActionError(err?.message || 'Không thể kích hoạt phân tích AI cho nhóm chat.');
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) || null;

  return (
    <section
      className="calendar-ai-panel"
      aria-label="Tích hợp lịch AI từ nhóm chat"
      data-testid="calendar-ai-panel"
    >
      <header className="calendar-ai-header">
        <div className="calendar-ai-heading-group">
          <span className="calendar-ai-badge">
            <SparklesIcon size={13} />
            <span>Trợ lý Lịch AI</span>
          </span>
          <h3>Tạo &amp; đồng bộ lịch AI từ hội thoại nhóm chat</h3>
        </div>
        {onClose && (
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={onClose}
            aria-label="Đóng bảng lịch AI"
            data-testid="calendar-ai-close-btn"
          >
            <XIcon size={13} />
            <span>Đóng</span>
          </button>
        )}
      </header>

      {isDemo ? (
        <div className="banner banner-info" data-testid="calendar-ai-demo-hint">
          <div>
            Chế độ Demo ngoại tuyến không kết nối AI Service. Hãy đăng nhập tài khoản thật để AI
            đọc hội thoại nhóm chat và tự động chốt lịch vào bảng lịch cá nhân.
          </div>
        </div>
      ) : groups.length === 0 ? (
        <div className="banner banner-info" data-testid="calendar-ai-no-groups">
          <div>
            Bạn chưa tham gia nhóm chat nào. Hãy tạo phòng hoặc tham gia phòng bằng mã mời ở thanh
            bên để AI trích xuất lịch họp từ hội thoại nhóm.
          </div>
        </div>
      ) : (
        <div className="calendar-ai-body">
          <div className="calendar-ai-controls">
            <div className="field calendar-ai-group-field">
              <label htmlFor={groupSelectId}>Chọn nhóm chat nguồn</label>
              <select
                id={groupSelectId}
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                disabled={isRunning}
                data-testid="calendar-ai-group-select"
              >
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name} ({group.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'})
                  </option>
                ))}
              </select>
            </div>

            <div className="calendar-ai-toolbar-btns">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => void loadRoomMessages(selectedGroupId)}
                disabled={loadingMessages || isRunning}
                data-testid="calendar-ai-refresh-msgs-btn"
              >
                <RefreshCwIcon size={12} className={loadingMessages ? 'spin-icon' : ''} />
                <span>Tải lại tin nhắn</span>
              </button>
              {selectedGroupId && onOpenGroup && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => onOpenGroup(selectedGroupId)}
                  data-testid="calendar-ai-open-room-btn"
                >
                  <ArrowUpRightIcon size={12} />
                  <span>Mở phòng chat</span>
                </button>
              )}
            </div>
          </div>

          {messagesError && (
            <div className="banner banner-error" role="alert">
              <div className="banner-row">
                <AlertCircleIcon size={15} className="banner-icon" />
                <div>{messagesError}</div>
              </div>
            </div>
          )}

          <div className="calendar-ai-messages-box">
            <div className="calendar-ai-messages-title">
              <MessageSquareIcon size={13} />
              <span>
                Hội thoại gần đây trong <strong>{selectedGroup?.name}</strong> ({messages.length} tin)
              </span>
            </div>

            {loadingMessages && messages.length === 0 ? (
              <p className="muted small">Đang tải hội thoại của nhóm...</p>
            ) : recentMessages.length === 0 ? (
              <p className="muted small" data-testid="calendar-ai-empty-messages">
                Phòng chưa có tin nhắn nào. Bạn có thể gửi tin chốt lịch bên dưới để AI tạo lịch ngay.
              </p>
            ) : (
              <ul className="calendar-ai-messages" data-testid="calendar-ai-messages-list">
                {recentMessages.map((msg) => {
                  const isAiMsg = msg.senderType === 'ai';
                  const isFocus = focusMessageId === msg.id;
                  const senderLabel = resolveMessageSenderLabel(msg, { currentUser });

                  return (
                    <li
                      key={msg.id}
                      className={[
                        'calendar-ai-msg-item',
                        isAiMsg ? 'is-ai' : '',
                        isFocus ? 'is-focused' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <div className="calendar-ai-msg-meta">
                        <strong>{senderLabel}</strong>
                        <span className="muted">{formatMessageTime(msg.sentAt)}</span>
                      </div>
                      <p className="calendar-ai-msg-text">{msg.text}</p>
                      {!isAiMsg && (
                        <div className="calendar-ai-msg-actions">
                          <button
                            type="button"
                            className={isFocus ? 'link-btn active-focus' : 'link-btn'}
                            onClick={() =>
                              setFocusMessageId((curr) => (curr === msg.id ? null : msg.id))
                            }
                            data-testid={`calendar-ai-focus-${msg.id}`}
                          >
                            <CrosshairIcon size={11} />
                            <span>{isFocus ? 'Bỏ chọn ngữ cảnh' : 'Chọn làm ngữ cảnh'}</span>
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {actionError && (
            <div className="banner banner-error" role="alert" data-testid="calendar-ai-error">
              <div className="banner-row">
                <AlertCircleIcon size={15} className="banner-icon" />
                <div>{actionError}</div>
              </div>
            </div>
          )}

          {pollError && runState?.location && (
            <div className="banner banner-error" role="alert">
              <div className="banner-row">
                <AlertCircleIcon size={15} className="banner-icon" />
                <div>{pollError}</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => void pollAnalysisRun(
                  runState.groupId,
                  runState.location,
                  runState.triggerMessageId,
                )}
              >
                Kiểm tra lại kết quả
              </button>
            </div>
          )}

          {!pollError && runState && (runState.status === 'queued' || runState.status === 'processing') && (
            <div
              className="banner banner-info"
              role="status"
              aria-live="polite"
              data-testid="calendar-ai-running"
            >
              <div className="banner-row">
                <RefreshCwIcon size={15} className="banner-icon spin-icon" />
                <div>
                  AI đang đọc hội thoại nhóm để trích xuất thời gian họp ({runState.status})...
                </div>
              </div>
            </div>
          )}

          {runState?.status === 'completed' && runState.outcome === 'scheduled' && (
            <div
              className="banner banner-success"
              role="status"
              aria-live="polite"
              data-testid="calendar-ai-result-scheduled"
            >
              <div className="banner-row">
                <CheckCircleIcon size={15} className="banner-icon" />
                <div>
                  <strong>AI đã chốt và đồng bộ lịch vào bảng lịch!</strong> ({runState.evidenceMessageIds?.length || 0} tin căn cứ)
                </div>
              </div>
            </div>
          )}

          {runState?.status === 'completed' && runState.outcome === 'needs_clarification' && (
            <div
              className="banner banner-warning"
              role="status"
              aria-live="polite"
              data-testid="calendar-ai-clarification-box"
            >
              <div className="banner-title">AI cần làm rõ thêm thông tin trước khi chốt lịch:</div>
              <div>{runState.question}</div>
              <div className="banner-meta">
                Hãy nhập câu trả lời chốt ngày/giờ vào ô bên dưới để AI phân tích lại ngay.
              </div>
            </div>
          )}

          {runState?.status === 'completed' && runState.outcome === 'no_action' && (
            <div
              className="banner banner-info"
              role="status"
              data-testid="calendar-ai-result-no-action"
            >
              <div>
                Hội thoại hiện tại chưa có thông tin giờ họp được chốt. Bạn có thể gửi tin chốt giờ bên dưới hoặc tự tạo tay lịch.
              </div>
              {onSwitchToManual && (
                <div className="ai-run-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={onSwitchToManual}
                  >
                    <PlusIcon size={12} />
                    <span>Chuyển sang tự tạo tay</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {runState?.status === 'failed' && (
            <div className="banner banner-error" role="alert" data-testid="calendar-ai-result-failed">
              <div>
                Phân tích AI thất bại ({runState.errorCode || 'AI_ANALYSIS_FAILED'}). Vui lòng thử lại.
              </div>
            </div>
          )}

          <div className="calendar-ai-composer">
            <div className="field">
              <label htmlFor={quickInputId}>
                {replyToMessageId
                  ? 'Trả lời câu hỏi làm rõ của AI vào nhóm chat'
                  : 'Nhắn thêm vào nhóm chat & phân tích AI (tùy chọn)'}
              </label>
              <div className="calendar-ai-input-row">
                <input
                  ref={quickInputRef}
                  id={quickInputId}
                  type="text"
                  placeholder="Ví dụ: Chốt họp nhóm lúc 10h ngày 15/12 tại phòng 304"
                  value={quickMessage}
                  onChange={(e) => {
                    setQuickMessage(e.target.value);
                    if (actionError) setActionError(null);
                  }}
                  disabled={isRunning}
                  data-testid="calendar-ai-message-input"
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isRunning || !quickMessage.trim()}
                  onClick={() => void startAnalysisForMessage(null, { sendQuickText: true })}
                  data-testid="calendar-ai-send-run-btn"
                >
                  <SendIcon size={13} />
                  <span>Gửi &amp; tạo lịch AI</span>
                </button>
              </div>
            </div>

            <div className="calendar-ai-footer-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={isRunning || !latestUserMessage}
                onClick={() =>
                  void startAnalysisForMessage(latestUserMessage?.id, { sendQuickText: false })
                }
                data-testid="calendar-ai-run-btn"
              >
                <SparklesIcon size={13} />
                <span>
                  {isRunning ? 'AI đang phân tích...' : 'Phân tích hội thoại hiện tại'}
                </span>
              </button>
              {focusMessageId && (
                <span className="muted small">
                  Đang gắn 1 tin nhắn làm ngữ cảnh trọng tâm.
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
