import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  coreApi,
  createAnalysisRunOperation,
  hasAiMention,
  isAbortError,
} from '../api/client.js';
import {
  DEFAULT_ANALYSIS_POLL_INTERVAL_MS,
  useAnalysisRunTracker,
} from '../hooks/useAnalysisRunTracker.js';
import { scrollToTargetElement } from '../utils/reminderFormat.js';
import AnalysisRunStatusBanner from './AnalysisRunStatusBanner.jsx';
import EvidenceReferences from './EvidenceReferences.jsx';
import {
  AlertCircleIcon,
  CalendarDaysIcon,
  CrosshairIcon,
  EditIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  ReplyIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
  getAvatarInitials,
  getAvatarTone,
} from './Icons.jsx';

const MAX_CLARIFICATION_SYNC_PAGES = 10;
const MAX_EVIDENCE_SCAN_PAGES = 10;
const MAX_EVIDENCE_LOAD_PAGES = 15;
const EVIDENCE_SCAN_LIMIT = 100;
const EMPTY_MAP = new Map();
const EMPTY_SET = new Set();

function mergeMessagesBySeq(existing, incoming) {
  const byId = new Map();
  (existing || []).forEach((msg) => {
    if (msg?.id) byId.set(msg.id, msg);
  });
  (incoming || []).forEach((msg) => {
    if (msg?.id) byId.set(msg.id, msg);
  });
  return Array.from(byId.values()).toSorted((a, b) => a.seq - b.seq);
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

export function resolveMessageSenderLabel(msg, { currentUser = null, membersByUserId = null } = {}) {
  if (!msg) return 'Người dùng ứng dụng';
  if (msg.senderType === 'ai') return msg.senderDisplayName || 'Trợ lý AI';
  if (msg.senderDisplayName) return msg.senderDisplayName;
  if (msg.senderId && msg.senderId === currentUser?.id) {
    return `${currentUser.displayName} (Bạn)`;
  }
  const member = msg.senderId && membersByUserId ? membersByUserId.get(msg.senderId) : null;
  if (member?.displayName) return member.displayName;
  if (msg.senderId) return `Thành viên (${msg.senderId.slice(0, 8)})`;
  return 'Người dùng ứng dụng';
}

/**
 * Tìm đúng tin nhắn câu hỏi làm rõ do Core đăng (senderType='ai') tương ứng với AnalysisRun
 * để hiển thị duy nhất một câu hỏi trong luồng chat, không thêm trùng khi đọc GET run và tải lịch sử.
 */
export function findMatchingClarificationMessage(messages, run) {
  if (
    !Array.isArray(messages) ||
    !run ||
    run.status !== 'completed' ||
    run.outcome !== 'needs_clarification' ||
    typeof run.question !== 'string' ||
    !run.question.trim()
  ) {
    return null;
  }

  const targetText = run.question.trim();
  const aiMessages = messages.filter(
    (msg) =>
      msg?.senderType === 'ai' &&
      typeof msg.text === 'string' &&
      msg.text.trim() === targetText,
  );
  if (aiMessages.length === 0) return null;

  if (!run.triggerMessageId) return null;
  return aiMessages.findLast(msg => msg.replyToId === run.triggerMessageId) || null;
}

function TrackedAnalysisRun({ handoff, options, messages, reminders, bannerProps }) {
  const { groupId } = options;
  const { activeRun, retryTrackingRun, pauseTrackingRun, dismissTrackedRun } =
    useAnalysisRunTracker({ ...options, externalLatestRun: handoff });
  if (!activeRun) return null;
  return (
    <AnalysisRunStatusBanner
      {...bannerProps}
      run={activeRun}
      matchedReminder={activeRun.outcome === 'scheduled'
        ? reminders.find(reminder => reminder.id === activeRun.reminderId) || null
        : null}
      matchedClarificationMessage={findMatchingClarificationMessage(messages, activeRun)}
      onRetryCheck={() => retryTrackingRun(groupId)}
      onPauseTracking={() => pauseTrackingRun(groupId)}
      onDismiss={() => dismissTrackedRun(groupId)}
    />
  );
}

export default function ChatPanel({
  token,
  currentUser,
  groupId,
  groupDetail,
  members,
  roomError,
  latestAnalysisRun = null,
  completedAnalysisRun = null,
  reminders = [],
  reminderEvidenceIds = [],
  evidenceJumpRequest = null,
  onAnalysisRunCreated,
  onAnalysisRunUpdated,
  onAnalysisRunCompleted,
  onEvidenceContextChange,
  onJumpToReminder,
  onOpenCalendar = null,
  onGroupRenamed = null,
  isDemo = false,
  analysisPollIntervalMs = DEFAULT_ANALYSIS_POLL_INTERVAL_MS,
  analysisRequestTimeoutMs = 0,
  onSessionExpired,
}) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [pageLimit, setPageLimit] = useState(20);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);
  const [pendingFocusMessageId, setPendingFocusMessageId] = useState(null);
  const [syncingClarification, setSyncingClarification] = useState(false);

  const [editingRoomName, setEditingRoomName] = useState(false);
  const [draftRoomName, setDraftRoomName] = useState('');
  const [renamingRoom, setRenamingRoom] = useState(false);
  const [renameError, setRenameError] = useState(null);
  const renameInputRef = useRef(null);
  const renameErrorId = useId();

  // Bộ nhớ tin làm căn cứ tra cứu ngoài trang lịch sử đang hiển thị (tách riêng theo groupId)
  const [resolvedEvidenceByGroup, setResolvedEvidenceByGroup] = useState({});
  const [resolvingEvidenceIdsByGroup, setResolvingEvidenceIdsByGroup] = useState({});
  const [unavailableEvidenceIdsByGroup, setUnavailableEvidenceIdsByGroup] = useState({});

  // Trạng thái soạn tin, gửi tin và gọi @AI được tách riêng theo từng groupId
  // để người dùng đổi phòng giữa chừng không làm lệch request hay trộn giao diện.
  const [draftByGroup, setDraftByGroup] = useState({});
  const [replyTargetByGroup, setReplyTargetByGroup] = useState({});
  const [focusTargetByGroup, setFocusTargetByGroup] = useState({});
  const [sendingByGroup, setSendingByGroup] = useState({});
  const [sendErrorByGroup, setSendErrorByGroup] = useState({});
  const [aiStateByGroup, setAiStateByGroup] = useState({});

  const [handoffs, setHandoffs] = useState([]);
  const [completedRuns, setCompletedRuns] = useState({});
  const rememberRun = useCallback((run) => {
    const id = run?.runId || run?.id;
    if (!id || !run.groupId || !run.location) return;
    setHandoffs(previous => previous.some(entry =>
      entry.groupId === run.groupId && (entry.runId || entry.id) === id
    ) ? previous : [...previous, run]);
  }, []);

  const activeGroupIdRef = useRef(groupId);
  activeGroupIdRef.current = groupId;

  const latestTokenRef = useRef(token);
  latestTokenRef.current = token;

  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const nextCursorRef = useRef(nextCursor);
  nextCursorRef.current = nextCursor;

  const pageLimitRef = useRef(pageLimit);
  pageLimitRef.current = pageLimit;

  const isMountedRef = useRef(true);
  const loadRequestSeqRef = useRef(0);
  const aiStateByGroupRef = useRef({});
  const sendingByGroupRef = useRef({});
  const highlightScrollSeqRef = useRef(0);
  const highlightTimerRef = useRef(null);
  const clarificationSyncControllerRef = useRef(null);
  const evidenceLoadControllerRef = useRef(null);

  const onAnalysisRunCompletedRef = useRef(onAnalysisRunCompleted);
  onAnalysisRunCompletedRef.current = onAnalysisRunCompleted;

  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const abortBackgroundSyncs = useCallback(() => {
    if (clarificationSyncControllerRef.current) {
      clarificationSyncControllerRef.current.abort();
      clarificationSyncControllerRef.current = null;
    }
    if (evidenceLoadControllerRef.current) {
      evidenceLoadControllerRef.current.abort();
      evidenceLoadControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortBackgroundSyncs();
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, [abortBackgroundSyncs]);

  useEffect(() => {
    setEditingRoomName(false);
    setRenameError(null);
    setRenamingRoom(false);
  }, [groupId]);

  useEffect(() => {
    if (groupDetail?.myRole !== 'owner') {
      setEditingRoomName(false);
      setRenameError(null);
    }
  }, [groupDetail?.myRole]);

  useEffect(() => {
    if (editingRoomName) {
      renameInputRef.current?.focus();
    }
  }, [editingRoomName]);

  // Xóa trạng thái cục bộ theo phòng khi đổi tài khoản đang đăng nhập
  useEffect(() => {
    abortBackgroundSyncs();
    setDraftByGroup({});
    setReplyTargetByGroup({});
    setFocusTargetByGroup({});
    setSendingByGroup({});
    sendingByGroupRef.current = {};
    setSendErrorByGroup({});
    aiStateByGroupRef.current = {};
    setAiStateByGroup({});
    setHandoffs([]);
    setCompletedRuns({});
    setResolvedEvidenceByGroup({});
    setResolvingEvidenceIdsByGroup({});
    setUnavailableEvidenceIdsByGroup({});
    setHighlightedMsgId(null);
    setPendingFocusMessageId(null);
    setSyncingClarification(false);
  }, [currentUser?.id, abortBackgroundSyncs]);

  /**
   * Đồng bộ các tin nhắn mới nhất từ Core khi run kết thúc với outcome=needs_clarification
   * để hiển thị đúng tin câu hỏi do Core đăng (không tự chèn tin giả gây trùng).
   */
  const syncLatestMessagesForClarification = useCallback(async (originGroupId) => {
    if (!originGroupId || activeGroupIdRef.current !== originGroupId) return;
    const activeToken = latestTokenRef.current;
    if (!activeToken) return;

    if (clarificationSyncControllerRef.current) {
      clarificationSyncControllerRef.current.abort();
    }
    const controller = new AbortController();
    clarificationSyncControllerRef.current = controller;
    setSyncingClarification(true);

    try {
      const currentMessages = messagesRef.current;
      let cursor =
        nextCursorRef.current ||
        (currentMessages.length > 0
          ? String(currentMessages[currentMessages.length - 1].seq)
          : undefined);
      const limit = pageLimitRef.current || 20;

      for (let pageIdx = 0; pageIdx < MAX_CLARIFICATION_SYNC_PAGES; pageIdx += 1) {
        if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;

        const page = await coreApi.listMessages(
          latestTokenRef.current || activeToken,
          originGroupId,
          { after: cursor, limit },
          { signal: controller.signal },
        );

        if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;

        const items = page?.items || [];
        if (items.length > 0) {
          setMessages((prev) => mergeMessagesBySeq(prev, items));
        }

        const returnedCursor = page?.nextCursor ?? null;
        setNextCursor(returnedCursor);

        if (!returnedCursor || returnedCursor === cursor) {
          break;
        }
        cursor = returnedCursor;
      }
    } catch (err) {
      if (isAbortError(err)) return;
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
      }
    } finally {
      if (clarificationSyncControllerRef.current === controller) {
        clarificationSyncControllerRef.current = null;
      }
      if (isMountedRef.current && activeGroupIdRef.current === originGroupId) {
        setSyncingClarification(false);
      }
    }
  }, []);

  const handleTrackedRunCompleted = useCallback(
    (completedRun) => {
      setCompletedRuns(previous => ({ ...previous, [completedRun.runId]: completedRun }));
      onAnalysisRunCompletedRef.current?.(completedRun);
      if (
        completedRun?.outcome === 'needs_clarification' &&
        completedRun.groupId &&
        activeGroupIdRef.current === completedRun.groupId
      ) {
        void syncLatestMessagesForClarification(completedRun.groupId);
      }
    },
    [syncLatestMessagesForClarification],
  );

  useEffect(() => {
    rememberRun(latestAnalysisRun);
  }, [latestAnalysisRun, rememberRun]);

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

  const resolveSenderLabel = useCallback(
    (msg) => resolveMessageSenderLabel(msg, { currentUser, membersByUserId }),
    [currentUser, membersByUserId],
  );

  const resolvedEvidenceById = (groupId && resolvedEvidenceByGroup[groupId]) || EMPTY_MAP;
  const resolvingEvidenceIds = (groupId && resolvingEvidenceIdsByGroup[groupId]) || EMPTY_SET;
  const unavailableEvidenceIds = (groupId && unavailableEvidenceIdsByGroup[groupId]) || EMPTY_SET;

  const roomCompletedRuns = useMemo(() => (
    [...Object.values(completedRuns), completedAnalysisRun].filter(
      run => run?.groupId === groupId && run.status === 'completed',
    )
  ), [completedRuns, completedAnalysisRun, groupId]);

  const clarificationRunsByMessage = useMemo(() => {
    const runs = new Map();
    for (const run of roomCompletedRuns) {
      const message = findMatchingClarificationMessage(messages, run);
      if (message) runs.set(message.id, run);
    }
    return runs;
  }, [messages, roomCompletedRuns]);

  const activeEvidenceIds = useMemo(() => {
    const seen = new Set();
    const list = [];
    const addIds = (ids) => {
      if (!Array.isArray(ids)) return;
      ids.forEach((rawId) => {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (id && !seen.has(id)) {
          seen.add(id);
          list.push(id);
        }
      });
    };

    roomCompletedRuns.forEach(run => addIds(run.evidenceMessageIds));
    addIds(reminderEvidenceIds);

    return list;
  }, [roomCompletedRuns, reminderEvidenceIds]);

  const activeEvidenceIdSet = useMemo(() => new Set(activeEvidenceIds), [activeEvidenceIds]);

  const missingEvidenceIds = useMemo(() => {
    if (!groupId || loadingInitial || roomError || chatError) return [];
    return activeEvidenceIds.filter(
      (id) =>
        !messagesById.has(id) &&
        !resolvedEvidenceById.has(id) &&
        !unavailableEvidenceIds.has(id),
    );
  }, [
    groupId,
    loadingInitial,
    roomError,
    chatError,
    activeEvidenceIds,
    messagesById,
    resolvedEvidenceById,
    unavailableEvidenceIds,
  ]);

  const missingEvidenceKey = missingEvidenceIds.join(',');

  // Tự động tra cứu nội dung tin làm căn cứ ngoài trang lịch sử đang hiển thị
  // mà không làm gián đoạn phân trang hiện tại của người dùng.
  useEffect(() => {
    if (!groupId || !missingEvidenceKey) return undefined;

    const originGroupId = groupId;
    const targetIds = missingEvidenceKey.split(',').filter(Boolean);
    const activeToken = latestTokenRef.current;
    if (!activeToken || targetIds.length === 0) return undefined;

    const controller = new AbortController();
    let cancelled = false;

    setResolvingEvidenceIdsByGroup((prev) => {
      const nextSet = new Set(prev[originGroupId] || []);
      targetIds.forEach((id) => nextSet.add(id));
      return { ...prev, [originGroupId]: nextSet };
    });

    async function scanForEvidence() {
      const remaining = new Set(targetIds);
      const foundMessages = new Map();

      async function scanFromCursor(startCursor) {
        let cursor = startCursor;
        for (let pageIdx = 0; pageIdx < MAX_EVIDENCE_SCAN_PAGES; pageIdx += 1) {
          if (cancelled || !isMountedRef.current || activeGroupIdRef.current !== originGroupId) {
            return;
          }
          const page = await coreApi.listMessages(
            latestTokenRef.current || activeToken,
            originGroupId,
            { after: cursor, limit: EVIDENCE_SCAN_LIMIT },
            { signal: controller.signal },
          );
          if (cancelled || !isMountedRef.current || activeGroupIdRef.current !== originGroupId) {
            return;
          }

          const items = page?.items || [];
          items.forEach((msg) => {
            if (msg?.id && remaining.has(msg.id)) {
              foundMessages.set(msg.id, msg);
              remaining.delete(msg.id);
            }
          });

          const returnedCursor = page?.nextCursor ?? null;
          if (remaining.size === 0 || !returnedCursor || returnedCursor === cursor) {
            break;
          }
          cursor = returnedCursor;
        }
      }

      try {
        const currentMessages = messagesRef.current;
        const startCursor =
          nextCursorRef.current ||
          (currentMessages.length > 0
            ? String(currentMessages[currentMessages.length - 1].seq)
            : undefined);

        await scanFromCursor(startCursor);

        // Nếu vẫn còn tin căn cứ chưa thấy và trang hiện tại không bắt đầu từ seq 1, quét thêm từ đầu lịch sử
        const firstSeq = currentMessages.length > 0 ? currentMessages[0].seq : null;
        if (remaining.size > 0 && startCursor && firstSeq !== 1) {
          await scanFromCursor(undefined);
        }

        if (cancelled || !isMountedRef.current || activeGroupIdRef.current !== originGroupId) {
          return;
        }

        if (foundMessages.size > 0) {
          setResolvedEvidenceByGroup((prev) => {
            const nextMap = new Map(prev[originGroupId] || []);
            foundMessages.forEach((msg, id) => nextMap.set(id, msg));
            return { ...prev, [originGroupId]: nextMap };
          });
        }

        if (remaining.size > 0) {
          setUnavailableEvidenceIdsByGroup((prev) => {
            const nextSet = new Set(prev[originGroupId] || []);
            remaining.forEach((id) => nextSet.add(id));
            return { ...prev, [originGroupId]: nextSet };
          });
        }
      } catch (err) {
        if (isAbortError(err) || cancelled || !isMountedRef.current) return;
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return;
        }
        setUnavailableEvidenceIdsByGroup((prev) => {
          const nextSet = new Set(prev[originGroupId] || []);
          targetIds.forEach((id) => nextSet.add(id));
          return { ...prev, [originGroupId]: nextSet };
        });
      } finally {
        if (!cancelled && isMountedRef.current) {
          setResolvingEvidenceIdsByGroup((prev) => {
            const existingSet = prev[originGroupId];
            if (!existingSet) return prev;
            const nextSet = new Set(existingSet);
            targetIds.forEach((id) => nextSet.delete(id));
            return { ...prev, [originGroupId]: nextSet };
          });
        }
      }
    }

    void scanForEvidence();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [groupId, missingEvidenceKey]);

  // Chia sẻ bản đồ tin căn cứ của phòng hiện tại lên App để RemindersPanel dùng đồng nhất
  useEffect(() => {
    onEvidenceContextChange?.({
      groupId,
      messagesById,
      resolvedEvidenceById,
      resolvingEvidenceIds,
      unavailableEvidenceIds,
    });
  }, [
    groupId,
    messagesById,
    resolvedEvidenceById,
    resolvingEvidenceIds,
    unavailableEvidenceIds,
    onEvidenceContextChange,
  ]);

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
    abortBackgroundSyncs();
    setHighlightedMsgId(null);
    setPendingFocusMessageId(null);
    setSyncingClarification(false);

    if (!groupId || isDemo) {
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
  }, [groupId, token, pageLimit, isDemo]);

  const focusOriginalMessage = useCallback(async (targetId) => {
    if (!targetId) return;
    const scrollSeq = ++highlightScrollSeqRef.current;
    const element = document.getElementById(`msg-${targetId}`);

    if (element) {
      const completed = await scrollToTargetElement(element, {
        isCancelled: () => !isMountedRef.current || highlightScrollSeqRef.current !== scrollSeq,
      });
      if (!completed) return;
    } else if (!isMountedRef.current || highlightScrollSeqRef.current !== scrollSeq) {
      return;
    }

    setHighlightedMsgId(targetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      if (isMountedRef.current) {
        setHighlightedMsgId((curr) => (curr === targetId ? null : curr));
      }
    }, 2500);
  }, []);

  // Tự động cuộn và làm nổi bật tin căn cứ ngay sau khi trang chứa tin đó được nạp vào danh sách
  useEffect(() => {
    if (!pendingFocusMessageId) return;
    if (!messagesById.has(pendingFocusMessageId)) return;
    const targetId = pendingFocusMessageId;
    setPendingFocusMessageId(null);
    void focusOriginalMessage(targetId);
  }, [pendingFocusMessageId, messagesById, focusOriginalMessage]);

  const inspectEvidenceMessage = useCallback(
    async (evidenceId) => {
      const originGroupId = activeGroupIdRef.current;
      if (!originGroupId || !evidenceId) return;

      if (messagesRef.current.some((msg) => msg.id === evidenceId)) {
        await focusOriginalMessage(evidenceId);
        return;
      }

      const activeToken = latestTokenRef.current;
      if (!activeToken) return;

      if (evidenceLoadControllerRef.current) {
        evidenceLoadControllerRef.current.abort();
      }
      const controller = new AbortController();
      evidenceLoadControllerRef.current = controller;

      // Xóa khỏi danh sách unavailable nếu người dùng chủ động thử tải lại
      setUnavailableEvidenceIdsByGroup((prev) => {
        const existingSet = prev[originGroupId];
        if (!existingSet || !existingSet.has(evidenceId)) return prev;
        const nextSet = new Set(existingSet);
        nextSet.delete(evidenceId);
        return { ...prev, [originGroupId]: nextSet };
      });

      setLoadingMore(true);
      setChatError(null);

      try {
        const currentMessages = messagesRef.current;
        let cursor =
          nextCursorRef.current ||
          (currentMessages.length > 0
            ? String(currentMessages[currentMessages.length - 1].seq)
            : undefined);
        let foundInLoaded = false;

        for (let pageIdx = 0; pageIdx < MAX_EVIDENCE_LOAD_PAGES; pageIdx += 1) {
          if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;

          const page = await coreApi.listMessages(
            latestTokenRef.current || activeToken,
            originGroupId,
            { after: cursor, limit: pageLimitRef.current || 20 },
            { signal: controller.signal },
          );

          if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;

          const items = page?.items || [];
          const returnedCursor = page?.nextCursor ?? null;

          if (items.length > 0) {
            setMessages((prev) => mergeMessagesBySeq(prev, items));
            const matched = items.find((msg) => msg.id === evidenceId);
            if (matched) {
              foundInLoaded = true;
              setResolvedEvidenceByGroup((prev) => {
                const nextMap = new Map(prev[originGroupId] || []);
                nextMap.set(matched.id, matched);
                return { ...prev, [originGroupId]: nextMap };
              });
            }
          }

          setNextCursor(returnedCursor);

          if (foundInLoaded || !returnedCursor || returnedCursor === cursor) {
            break;
          }
          cursor = returnedCursor;
        }

        if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;

        if (foundInLoaded) {
          setPendingFocusMessageId(evidenceId);
        } else {
          setUnavailableEvidenceIdsByGroup((prev) => {
            const nextSet = new Set(prev[originGroupId] || []);
            nextSet.add(evidenceId);
            return { ...prev, [originGroupId]: nextSet };
          });
        }
      } catch (err) {
        if (isAbortError(err)) return;
        if (!isMountedRef.current || activeGroupIdRef.current !== originGroupId) return;
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return;
        }
        setChatError({
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể tải trang chứa tin nhắn làm căn cứ.',
          requestId: err.requestId || null,
        });
      } finally {
        if (evidenceLoadControllerRef.current === controller) {
          evidenceLoadControllerRef.current = null;
        }
        if (isMountedRef.current && activeGroupIdRef.current === originGroupId) {
          setLoadingMore(false);
        }
      }
    },
    [focusOriginalMessage],
  );

  // Nhận yêu cầu đối chiếu tin căn cứ từ thẻ lịch ở RemindersPanel
  useEffect(() => {
    if (
      !evidenceJumpRequest ||
      !evidenceJumpRequest.messageId ||
      evidenceJumpRequest.groupId !== groupId
    ) {
      return;
    }
    void inspectEvidenceMessage(evidenceJumpRequest.messageId);
  }, [evidenceJumpRequest, groupId, inspectEvidenceMessage]);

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

      if (!isMountedRef.current || aiStateByGroupRef.current[originGroupId]?.[triggerId] !== pending) {
        return null;
      }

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

      rememberRun(handoff);
      onAnalysisRunCreated?.(handoff);
      return handoff;
    } catch (err) {
      if (!isMountedRef.current || aiStateByGroupRef.current[originGroupId]?.[triggerId] !== pending) {
        return null;
      }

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

  function startRenameRoom() {
    setDraftRoomName(groupDetail?.name || '');
    setRenameError(null);
    setEditingRoomName(true);
  }

  function cancelRenameRoom() {
    setEditingRoomName(false);
    setRenameError(null);
  }

  async function handleSubmitRename(event) {
    event.preventDefault();
    if (renamingRoom || !groupId) return;
    const trimmed = draftRoomName.trim();
    if (!trimmed) {
      setRenameError('Tên phòng không được để trống.');
      renameInputRef.current?.focus();
      return;
    }
    if (trimmed === (groupDetail?.name || '').trim()) {
      setEditingRoomName(false);
      setRenameError(null);
      return;
    }

    setRenamingRoom(true);
    setRenameError(null);
    try {
      const updated = await coreApi.updateGroup(token, groupId, { name: trimmed });
      setEditingRoomName(false);
      setRenameError(null);
      await onGroupRenamed?.(updated);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setRenameError(`${err.status ? `[${err.status}] ` : ''}${err.message}`);
      renameInputRef.current?.focus();
    } finally {
      setRenamingRoom(false);
    }
  }

  if (!groupId || isDemo) {
    return (
      <section className="chat-panel empty-chat-state" aria-label="Khu vực hội thoại">
        <div className="empty-card">
          <div className="empty-icon-badge" aria-hidden="true">
            <MessageSquareIcon size={24} />
            <span className="empty-icon-spark">
              <SparklesIcon size={12} />
            </span>
          </div>
          <h2>
            {isDemo && groupId
              ? `${groupDetail?.name || 'Phòng chat'} (Chế độ Demo ngoại tuyến)`
              : 'Chọn một phòng chat để bắt đầu'}
          </h2>
          <p className="muted">
            {isDemo && groupId
              ? 'Phòng này đang ở chế độ xem thử ngoại tuyến nên chưa tải tin nhắn từ máy chủ. Bạn có thể mở Bảng lịch của tôi để xem lịch từng ngày và đổi user.'
              : 'Danh sách phòng bên trái hiển thị các phòng của tài khoản hiện tại. Bạn có thể chọn phòng sẵn có, tạo phòng mới hoặc tham gia bằng mã mời.'}
          </p>
          <div className="empty-hints" aria-hidden="true">
            <span className="empty-hint-chip">
              <MessageSquareIcon size={13} />
              <span>Trao đổi &amp; trả lời theo chuỗi</span>
            </span>
            <span className="empty-hint-chip">
              <SparklesIcon size={13} />
              <span>Gọi @AI để chốt lịch nhắc</span>
            </span>
          </div>
          {onOpenCalendar && (
            <div className="empty-calendar-cta">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onOpenCalendar}
                data-testid="empty-open-calendar-btn"
              >
                <CalendarDaysIcon size={15} />
                <span>Mở bảng lịch của tôi</span>
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  const effectiveError = chatError || roomError;
  const roomName = groupDetail?.name || `Phòng ${groupId}`;
  const roomTone = getAvatarTone(groupId || roomName);
  const roomInitials = getAvatarInitials(roomName);
  const hasBanners = Boolean(effectiveError) || aiOperations.length > 0 || handoffs.length > 0;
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
    <section
      className="chat-panel"
      aria-label="Hội thoại trong phòng"
      data-completed-run-id={completedAnalysisRun?.runId || ''}
    >
      <header className="chat-header">
        <div className="chat-header-identity">
          <span className={`room-avatar room-avatar-lg avatar-${roomTone}`} aria-hidden="true">
            {roomInitials}
          </span>
          <div className="chat-header-main">
            <div className="chat-title-row">
              {editingRoomName ? (
                <form
                  className="rename-room-form"
                  noValidate
                  onSubmit={handleSubmitRename}
                  data-testid="rename-room-form"
                >
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="rename-room-input"
                    aria-label="Tên phòng mới"
                    required
                    maxLength={120}
                    value={draftRoomName}
                    onChange={(e) => {
                      setDraftRoomName(e.target.value);
                      if (renameError) setRenameError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelRenameRoom();
                      }
                    }}
                    disabled={renamingRoom}
                    aria-invalid={renameError ? 'true' : 'false'}
                    aria-describedby={renameError ? renameErrorId : undefined}
                    data-testid="rename-room-input"
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-xs"
                    disabled={renamingRoom}
                    data-testid="rename-room-save"
                  >
                    {renamingRoom ? 'Đang lưu...' : 'Lưu'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={renamingRoom}
                    onClick={cancelRenameRoom}
                    data-testid="rename-room-cancel"
                  >
                    Hủy
                  </button>
                </form>
              ) : (
                <>
                  <h2 data-testid="chat-room-title">{roomName}</h2>
                  {groupDetail?.myRole && (
                    <span
                      className={
                        groupDetail.myRole === 'owner' ? 'role-pill owner' : 'role-pill member'
                      }
                    >
                      {groupDetail.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'}
                    </span>
                  )}
                  {groupDetail?.myRole === 'owner' && !isDemo && onGroupRenamed && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      aria-label="Đổi tên phòng"
                      onClick={startRenameRoom}
                      data-testid="rename-room-btn"
                    >
                      <EditIcon size={12} />
                      <span>Đổi tên</span>
                    </button>
                  )}
                </>
              )}
            </div>
            {renameError && (
              <p
                id={renameErrorId}
                className="rename-room-error"
                role="alert"
                data-testid="rename-room-error"
              >
                {renameError}
              </p>
            )}
            <div className="chat-subtitle">
              <span>Group ID: {groupId}</span>
              {groupDetail?.myRole && (
                <span className="dot-sep">
                  Vai trò: {groupDetail.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'}
                </span>
              )}
            </div>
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
            <RefreshCwIcon size={13} className={loadingMore ? 'spin-icon' : ''} />
            <span>{loadingMore ? 'Đang đồng bộ...' : 'Làm mới tin nhắn'}</span>
          </button>
        </div>
      </header>

      {hasBanners && (
        <div className="chat-banners-stack">
          {effectiveError && (
            <div className="banner banner-error" role="alert" data-testid="chat-error-banner">
              <div className="banner-title banner-title-row">
                <AlertCircleIcon size={15} />
                <span>
                  {effectiveError.status === 403
                    ? `Không có quyền truy cập phòng (403 · ${effectiveError.code})`
                    : `Lỗi ${effectiveError.status || ''} (${effectiveError.code})`}
                </span>
              </div>
              <div>{effectiveError.message}</div>
              {effectiveError.requestId && (
                <div className="banner-meta">Mã yêu cầu: {effectiveError.requestId}</div>
              )}
            </div>
          )}

          {aiOperations.map((aiState) =>
            aiState.phase !== 'error' ? (
              <div
                key={aiState.operation.payload.triggerMessageId}
                className="banner banner-info ai-run-banner"
                role="progressbar"
                aria-label="Đang gửi yêu cầu phân tích AI"
                data-testid="ai-run-pending"
              >
                <div className="banner-title ai-run-title-row">
                  <span className="polling-dot" aria-hidden="true" />
                  <span>
                    {aiState.phase === 'retrying'
                      ? `Đang thử gọi lại @AI (lần ${aiState.attemptCount})...`
                      : 'Đang tạo lần phân tích @AI...'}
                  </span>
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
                <div className="banner-title banner-title-row">
                  <AlertCircleIcon size={15} />
                  <span>
                    Chưa tạo được lần phân tích @AI (
                    {aiState.error.status ? aiState.error.status : 'Mạng'} · {aiState.error.code})
                  </span>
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
                      onClick={() =>
                        handleRetryAnalysisRun(groupId, aiState.operation.payload.triggerMessageId)
                      }
                      data-testid="retry-analysis-run-btn"
                    >
                      <RefreshCwIcon size={13} />
                      <span>Thử gọi lại @AI</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      updateAiOperation(groupId, aiState.operation.payload.triggerMessageId, null)
                    }
                    data-testid="dismiss-ai-run-btn"
                  >
                    <XIcon size={13} />
                    <span>Đóng</span>
                  </button>
                </div>
              </div>
            ),
          )}

          {handoffs.map((run) => (
            <TrackedAnalysisRun
              key={run.groupId + '/' + (run.runId || run.id)}
              handoff={run}
              messages={messages}
              reminders={reminders}
              options={{
                groupId,
                token,
                currentUserId: currentUser?.id,
                pollIntervalMs: analysisPollIntervalMs,
                requestTimeoutMs: analysisRequestTimeoutMs,
                onAnalysisRunUpdated,
                onAnalysisRunCompleted: handleTrackedRunCompleted,
                onSessionExpired,
              }}
              bannerProps={{
                syncingClarification,
                messagesById,
                resolvedEvidenceById,
                resolvingEvidenceIds,
                unavailableEvidenceIds,
                resolveSenderLabel,
                onJumpToReminder,
                onInspectEvidenceMessage: inspectEvidenceMessage,
                onJumpToMessage: focusOriginalMessage,
                onReloadMessagesForClarification: () => syncLatestMessagesForClarification(groupId),
              }}
            />
          ))}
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
            const isAi = msg.senderType === 'ai';
            const isOwn = !isAi && msg.senderId && msg.senderId === currentUser?.id;
            const parentMessage = msg.replyToId ? messagesById.get(msg.replyToId) : null;
            const isHighlighted = highlightedMsgId === msg.id;
            const isFocusTarget = focusTarget?.id === msg.id;
            const isEvidenceReferenced = activeEvidenceIdSet.has(msg.id);
            const clarificationRun = clarificationRunsByMessage.get(msg.id);
            const isMatchedClarification = Boolean(clarificationRun);
            const clarificationEvidenceIds = clarificationRun?.evidenceMessageIds || [];
            const senderLabel = resolveSenderLabel(msg);
            const senderTone = isAi ? 'teal' : getAvatarTone(msg.senderId || senderLabel);

            return (
              <article
                key={msg.id}
                id={`msg-${msg.id}`}
                tabIndex={-1}
                data-testid={`message-item-${msg.id}`}
                data-sender-type={msg.senderType || 'user'}
                data-evidence-referenced={isEvidenceReferenced ? 'true' : 'false'}
                data-ai-question={isMatchedClarification ? 'true' : 'false'}
                className={[
                  'message-card',
                  isAi ? 'ai-message' : isOwn ? 'mine' : 'theirs',
                  isMatchedClarification ? 'ai-clarification' : '',
                  isEvidenceReferenced ? 'evidence-referenced' : '',
                  isHighlighted ? 'highlighted' : '',
                  isFocusTarget ? 'focus-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="message-meta">
                  <span
                    className={`msg-avatar ${isAi ? 'msg-avatar-ai' : `avatar-${senderTone}`}`}
                    aria-hidden="true"
                  >
                    {isAi ? <SparklesIcon size={12} /> : getAvatarInitials(senderLabel)}
                  </span>
                  <strong className="sender-name">{senderLabel}</strong>
                  <span className="seq-tag">#{msg.seq}</span>
                  {isAi && (
                    <span
                      className={isMatchedClarification ? 'ai-question-pill' : 'ai-pill'}
                      data-testid={
                        isMatchedClarification
                          ? `ai-question-badge-${msg.id}`
                          : `ai-badge-${msg.id}`
                      }
                    >
                      <SparklesIcon size={11} />
                      <span>{isMatchedClarification ? 'Câu hỏi làm rõ' : 'Phản hồi @AI'}</span>
                    </span>
                  )}
                  {isEvidenceReferenced && (
                    <span
                      className="evidence-pill"
                      data-testid={`evidence-pill-${msg.id}`}
                    >
                      Căn cứ @AI
                    </span>
                  )}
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

                {clarificationEvidenceIds.length > 0 && (
                  <EvidenceReferences
                    evidenceMessageIds={clarificationEvidenceIds}
                    messagesById={messagesById}
                    resolvedEvidenceById={resolvedEvidenceById}
                    resolvingEvidenceIds={resolvingEvidenceIds}
                    unavailableEvidenceIds={unavailableEvidenceIds}
                    resolveSenderLabel={resolveSenderLabel}
                    onInspectEvidenceMessage={inspectEvidenceMessage}
                    compact
                    heading={`Căn cứ câu hỏi (${clarificationEvidenceIds.length})`}
                    testId={`message-evidence-${msg.id}`}
                  />
                )}

                <div className="message-actions">
                  {!isAi && (
                    <button
                      type="button"
                      className={`link-btn icon-inline-btn${isFocusTarget ? ' link-btn-active' : ''}`}
                      onClick={() => handleToggleFocusTarget(msg)}
                      aria-pressed={isFocusTarget}
                      aria-label={
                        isFocusTarget
                          ? `Bỏ ngữ cảnh @AI cho tin #${msg.seq}`
                          : `Chọn ngữ cảnh @AI từ tin #${msg.seq}`
                      }
                      data-testid={`focus-btn-${msg.id}`}
                    >
                      <CrosshairIcon size={12} />
                      <span>{isFocusTarget ? 'Bỏ ngữ cảnh @AI' : 'Chọn ngữ cảnh @AI'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="link-btn icon-inline-btn"
                    onClick={() => setGroupEntry(setReplyTargetByGroup, groupId, msg)}
                    aria-label={`Trả lời tin #${msg.seq}`}
                    data-testid={`reply-btn-${msg.id}`}
                  >
                    <ReplyIcon size={12} />
                    <span>Trả lời</span>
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
        <div className="banner banner-error composer-error-banner" role="alert" data-testid="send-message-error">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>
              <strong>
                Lỗi gửi tin ({sendError.status} · {sendError.code}):
              </strong>{' '}
              {sendError.message}
              {sendError.requestId && (
                <div className="banner-meta">Mã yêu cầu: {sendError.requestId}</div>
              )}
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSendMessage} className="composer-form">
        {replyTarget && (
          <div className="replying-banner" data-testid="active-reply-banner">
            <div className="replying-info">
              <ReplyIcon size={14} className="inline-banner-icon" />
              <div>
                <strong>Đang trả lời #{replyTarget.seq}</strong> ({resolveSenderLabel(replyTarget)}):{' '}
                <span>{replyTarget.text}</span>
              </div>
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
              <CrosshairIcon size={14} className="inline-banner-icon" />
              <div>
                <strong>Ngữ cảnh @AI · #{focusTarget.seq}</strong> (
                {resolveSenderLabel(focusTarget)}): <span>{focusTarget.text}</span>
              </div>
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
            <SparklesIcon size={14} />
            <span>
              Tin nhắn có <code>@AI</code>: sau khi Core lưu tin thành công, hệ thống sẽ tạo lần phân
              tích tự động{focusTarget ? ` với ngữ cảnh #${focusTarget.seq}` : ''}.
            </span>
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
            className="btn btn-primary composer-send-btn"
            disabled={sending || !draftText.trim()}
            data-testid="send-message-submit"
          >
            {draftHasAiMention ? <SparklesIcon size={15} /> : <SendIcon size={15} />}
            <span>{submitLabel}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
