import { useCallback, useEffect, useRef, useState } from 'react';
import {
  coreApi,
  isAbortError,
  isAnalysisRunPending,
  isAnalysisRunTerminal,
} from '../api/client.js';

export const DEFAULT_ANALYSIS_POLL_INTERVAL_MS = 1000;

function createTrackedRunRecord(handoff, { trackingState, pauseReason = null }) {
  const runId = handoff.runId || handoff.id || null;
  const status = handoff.status || 'queued';
  return {
    id: runId,
    runId,
    groupId: handoff.groupId || null,
    location: handoff.location || null,
    hasLocationHeader: Boolean(handoff.hasLocationHeader),
    triggerMessageId: handoff.triggerMessageId || null,
    focusMessageId: handoff.focusMessageId ?? null,
    idempotencyKey: handoff.idempotencyKey || null,
    triggerSeq: handoff.triggerSeq ?? null,
    triggerText: handoff.triggerText || '',
    focusSeq: handoff.focusSeq ?? null,
    acceptedAt: handoff.acceptedAt || new Date().toISOString(),

    status,
    outcome: handoff.outcome ?? null,
    evidenceMessageIds: Array.isArray(handoff.evidenceMessageIds)
      ? handoff.evidenceMessageIds
      : [],
    reminderId: handoff.reminderId ?? null,
    question: handoff.question ?? null,
    errorCode: handoff.errorCode ?? null,
    hasFullRun: Boolean(handoff.hasFullRun),

    trackingState,
    pollCount: Number(handoff.pollCount || 0),
    lastCheckedAt: handoff.lastCheckedAt ?? null,
    fetchError: handoff.fetchError ?? null,
    pauseReason,
  };
}

/**
 * Theo dõi trạng thái lần phân tích @AI theo Location (T14-W02 · Issue #55).
 *
 * Bảo đảm:
 * - Gọi GET Location qua coreApi (Bearer token) theo kiểu tuần tự (setTimeout sau khi GET xong).
 * - Phân biệt queued/processing (tiếp tục theo dõi) với completed/failed (dừng polling).
 * - Phân biệt GET 200 status=failed (đọc errorCode) với lỗi HTTP/mạng của chính request GET.
 * - Dừng ngay khi run kết thúc, rời phòng hoặc unmount; hủy/bỏ qua phản hồi về muộn.
 * - Giữ nguyên runId + Location khi lỗi mạng hoặc rời phòng để người dùng kiểm tra lại run cũ.
 */
export function useAnalysisRunTracker({
  token,
  groupId,
  currentUserId,
  externalLatestRun = null,
  pollIntervalMs = DEFAULT_ANALYSIS_POLL_INTERVAL_MS,
  requestTimeoutMs = 0,
  onAnalysisRunUpdated,
  onAnalysisRunCompleted,
  onSessionExpired,
}) {
  const [runsByGroup, setRunsByGroup] = useState({});
  const [pollTriggerNonce, setPollTriggerNonce] = useState(0);

  const runsByGroupRef = useRef({});
  const activeGroupIdRef = useRef(groupId);
  activeGroupIdRef.current = groupId;

  const prevGroupIdRef = useRef(groupId);
  const latestTokenRef = useRef(token);
  latestTokenRef.current = token;

  const callbacksRef = useRef({
    onAnalysisRunUpdated,
    onAnalysisRunCompleted,
    onSessionExpired,
  });
  callbacksRef.current = {
    onAnalysisRunUpdated,
    onAnalysisRunCompleted,
    onSessionExpired,
  };

  const isMountedRef = useRef(true);
  const dismissedRunIdsRef = useRef(new Set());

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const commitRunForGroup = useCallback((targetGroupId, nextRecord) => {
    const nextMap = { ...runsByGroupRef.current };
    if (nextRecord) {
      nextMap[targetGroupId] = nextRecord;
    } else {
      delete nextMap[targetGroupId];
    }
    runsByGroupRef.current = nextMap;
    setRunsByGroup(nextMap);
  }, []);

  // Xóa toàn bộ trạng thái khi đổi tài khoản hoặc đăng xuất
  useEffect(() => {
    runsByGroupRef.current = {};
    dismissedRunIdsRef.current = new Set();
    setRunsByGroup({});
  }, [currentUserId]);

  // Khi người dùng rời phòng (đổi từ phòng A sang B hoặc rời về màn trống),
  // tạm dừng trạng thái polling của phòng cũ để hiển thị rõ khi quay lại.
  useEffect(() => {
    const previousGroupId = prevGroupIdRef.current;
    prevGroupIdRef.current = groupId;

    if (previousGroupId && previousGroupId !== groupId) {
      const prevRun = runsByGroupRef.current[previousGroupId];
      if (prevRun && prevRun.trackingState === 'polling') {
        const pausedRecord = {
          ...prevRun,
          trackingState: 'paused',
          pauseReason: 'left_room',
          fetchError: null,
        };
        commitRunForGroup(previousGroupId, pausedRecord);
        callbacksRef.current.onAnalysisRunUpdated?.(pausedRecord);
      }
    }
  }, [groupId, commitRunForGroup]);

  const startTrackingRun = useCallback(
    (handoff) => {
      if (!handoff?.groupId || !handoff?.location) return null;
      const targetGroupId = handoff.groupId;
      const runId = handoff.runId || handoff.id || null;
      if (runId) {
        dismissedRunIdsRef.current.delete(runId);
      }

      const isActiveRoom = activeGroupIdRef.current === targetGroupId;
      let trackingState;
      let pauseReason = null;

      if (handoff.hasFullRun && isAnalysisRunTerminal(handoff.status)) {
        trackingState = handoff.status === 'completed' ? 'completed' : 'failed';
      } else if (isActiveRoom) {
        trackingState = 'polling';
      } else {
        trackingState = 'paused';
        pauseReason = 'accepted_in_background';
      }

      const record = createTrackedRunRecord(handoff, { trackingState, pauseReason });
      commitRunForGroup(targetGroupId, record);
      if (trackingState === 'polling') {
        setPollTriggerNonce((n) => n + 1);
      }
      return record;
    },
    [commitRunForGroup],
  );

  // Đồng bộ run bàn giao từ prop bên ngoài (ví dụ từ App hoặc test đứng riêng của W02)
  useEffect(() => {
    if (!groupId || !externalLatestRun) return;
    if (externalLatestRun.groupId !== groupId || !externalLatestRun.location) return;

    const extRunId = externalLatestRun.runId || externalLatestRun.id;
    if (!extRunId || dismissedRunIdsRef.current.has(extRunId)) return;

    const existing = runsByGroupRef.current[groupId];
    if (existing && existing.runId === extRunId) return;

    startTrackingRun(externalLatestRun);
  }, [groupId, externalLatestRun, startTrackingRun]);

  const activeRun = groupId ? runsByGroup[groupId] || null : null;
  const activeRunId = activeRun?.runId || null;
  const activeRunLocation = activeRun?.location || null;
  const shouldPoll = Boolean(
    groupId &&
      activeRun &&
      activeRun.groupId === groupId &&
      activeRunLocation &&
      activeRun.trackingState === 'polling',
  );

  // Vòng đời polling cho đúng phòng đang mở; tự abort & hủy timer khi đổi phòng, đổi run, hoặc unmount
  useEffect(() => {
    if (!shouldPoll || !groupId || !activeRunId || !activeRunLocation) {
      return undefined;
    }

    let cancelled = false;
    let timerId = null;
    let activeController = null;

    const originGroupId = groupId;
    const targetRunId = activeRunId;
    const targetLocation = activeRunLocation;

    const isStale = () => {
      if (cancelled || !isMountedRef.current) return true;
      if (activeGroupIdRef.current !== originGroupId) return true;
      const current = runsByGroupRef.current[originGroupId];
      if (!current || current.runId !== targetRunId || current.trackingState !== 'polling') {
        return true;
      }
      return false;
    };

    async function pollOnce() {
      if (isStale()) return;

      const controller = new AbortController();
      activeController = controller;

      try {
        const fetchedRun = await coreApi.getAnalysisRunByLocation(
          latestTokenRef.current,
          targetLocation,
          {
            signal: controller.signal,
            timeoutMs: requestTimeoutMs,
          },
        );

        if (activeController === controller) {
          activeController = null;
        }
        if (isStale()) return;

        const current = runsByGroupRef.current[originGroupId];
        const nextTrackingState = isAnalysisRunPending(fetchedRun.status)
          ? 'polling'
          : fetchedRun.status === 'completed'
            ? 'completed'
            : 'failed';

        const updatedRecord = {
          ...current,
          id: fetchedRun.id || current.id,
          runId: fetchedRun.runId || current.runId,
          location: fetchedRun.location || current.location,
          status: fetchedRun.status,
          outcome: fetchedRun.outcome,
          evidenceMessageIds: fetchedRun.evidenceMessageIds,
          reminderId: fetchedRun.reminderId,
          question: fetchedRun.question,
          errorCode: fetchedRun.errorCode,
          hasFullRun: true,
          trackingState: nextTrackingState,
          pollCount: (current.pollCount || 0) + 1,
          lastCheckedAt: new Date().toISOString(),
          fetchError: null,
          pauseReason: null,
        };

        commitRunForGroup(originGroupId, updatedRecord);
        callbacksRef.current.onAnalysisRunUpdated?.(updatedRecord);

        if (nextTrackingState === 'completed') {
          callbacksRef.current.onAnalysisRunCompleted?.(updatedRecord);
          return;
        }

        if (nextTrackingState === 'failed') {
          return;
        }

        // Tiếp tục theo dõi tuần tự sau pollIntervalMs khi còn queued/processing
        if (!isStale()) {
          const delay = Math.max(0, Number(pollIntervalMs) || 0);
          timerId = window.setTimeout(() => {
            timerId = null;
            pollOnce();
          }, delay);
        }
      } catch (err) {
        if (activeController === controller) {
          activeController = null;
        }
        if (isAbortError(err) || isStale()) {
          return;
        }

        if (err?.status === 401) {
          callbacksRef.current.onSessionExpired?.(err.message);
        }

        const current = runsByGroupRef.current[originGroupId];
        const errorRecord = {
          ...current,
          trackingState: 'fetch_error',
          pollCount: (current.pollCount || 0) + 1,
          lastCheckedAt: new Date().toISOString(),
          pauseReason: null,
          fetchError: {
            status: err?.status || 0,
            code: err?.code || 'ERROR',
            message:
              err?.message || 'Không thể tải trạng thái lần phân tích AI từ máy chủ.',
            requestId: err?.requestId || null,
          },
        };

        commitRunForGroup(originGroupId, errorRecord);
        callbacksRef.current.onAnalysisRunUpdated?.(errorRecord);
      }
    }

    pollOnce();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    };
  }, [
    shouldPoll,
    groupId,
    activeRunId,
    activeRunLocation,
    pollIntervalMs,
    requestTimeoutMs,
    pollTriggerNonce,
    commitRunForGroup,
  ]);

  const retryTrackingRun = useCallback(
    (targetGroupId) => {
      if (!targetGroupId || activeGroupIdRef.current !== targetGroupId) return;
      const current = runsByGroupRef.current[targetGroupId];
      if (!current || !current.location) return;
      if (current.hasFullRun && isAnalysisRunTerminal(current.status)) return;

      const resumedRecord = {
        ...current,
        trackingState: 'polling',
        fetchError: null,
        pauseReason: null,
      };
      commitRunForGroup(targetGroupId, resumedRecord);
      setPollTriggerNonce((n) => n + 1);
    },
    [commitRunForGroup],
  );

  const pauseTrackingRun = useCallback(
    (targetGroupId) => {
      if (!targetGroupId) return;
      const current = runsByGroupRef.current[targetGroupId];
      if (!current || current.trackingState !== 'polling') return;

      const pausedRecord = {
        ...current,
        trackingState: 'paused',
        pauseReason: 'user_paused',
        fetchError: null,
      };
      commitRunForGroup(targetGroupId, pausedRecord);
      callbacksRef.current.onAnalysisRunUpdated?.(pausedRecord);
    },
    [commitRunForGroup],
  );

  const dismissTrackedRun = useCallback(
    (targetGroupId) => {
      if (!targetGroupId) return;
      const current = runsByGroupRef.current[targetGroupId];
      if (current?.runId) {
        dismissedRunIdsRef.current.add(current.runId);
      }
      commitRunForGroup(targetGroupId, null);
    },
    [commitRunForGroup],
  );

  return {
    activeRun,
    runsByGroup,
    startTrackingRun,
    retryTrackingRun,
    pauseTrackingRun,
    dismissTrackedRun,
  };
}
