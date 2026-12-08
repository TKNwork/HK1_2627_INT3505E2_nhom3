import { useCallback, useEffect, useRef, useState } from 'react';
import { coreApi, isAbortError } from '../api/client.js';
import {
  computeReminderSchedule,
  mergeUniqueReminders,
} from '../utils/reminderFormat.js';

const DEFAULT_REMINDERS_PAGE_LIMIT = 20;
const MAX_MATCH_SCAN_PAGES = 10;

function omitKey(obj, key) {
  if (!obj || !(key in obj)) return obj;
  const next = { ...obj };
  delete next[key];
  return next;
}

function matchesStatus(reminder, filterStatus) {
  return filterStatus === 'all' || reminder.status === filterStatus;
}

/**
 * Quản lý danh sách lịch chung của phòng từ GET /api/v1/groups/{groupId}/reminders
 * và thao tác đổi giờ / hủy lịch của chủ phòng qua PATCH /api/v1/groups/{groupId}/reminders/{reminderId}
 * (T14-C04 #49, T14-C05 #50, T14-W03 #56, T14-W04 #57).
 *
 * Bảo đảm:
 * - Tải lại dữ liệu lịch thật từ Core mỗi khi vào hoặc quay lại phòng (không trộn giữa các phòng).
 * - Hủy request đang chạy bằng AbortController và chặn phản hồi về muộn khi đổi phòng/unmount.
 * - Với outcome=scheduled, tải lại danh sách thật (duyệt thêm trang nếu cần) để ghép đúng reminderId
 *   và gắn evidenceMessageIds; tuyệt đối không tự tạo thẻ lịch giả trên client.
 * - Khi đổi giờ hoặc hủy lịch, gửi If-Match dạng ETag mạnh ("v<version>") từ Reminder.version;
 *   chỉ đồng bộ version, giờ mới và trạng thái từ phản hồi 200 của server.
 * - Khi nhận 412 VERSION_MISMATCH, tự động tải bản lịch mới nhất từ server để người dùng xem và
 *   quyết định lại; khi nhận 403 hoặc lỗi mạng, giữ nguyên dữ liệu thẻ và hiển thị lỗi trung thực.
 */
export function useRoomReminders({
  token,
  groupId,
  currentUserId,
  roomError = null,
  onSessionExpired,
}) {
  const [reminders, setReminders] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);

  const [mutatingById, setMutatingById] = useState({});
  const [mutationNoticeById, setMutationNoticeById] = useState({});
  const [mutationErrorById, setMutationErrorById] = useState({});
  const [conflictById, setConflictById] = useState({});

  const [matchedReminderIdByGroup, setMatchedReminderIdByGroup] = useState({});
  const [missingMatchedReminderIdByGroup, setMissingMatchedReminderIdByGroup] = useState({});
  const [reminderEvidenceByGroup, setReminderEvidenceByGroup] = useState({});

  const activeGroupIdRef = useRef(groupId);
  activeGroupIdRef.current = groupId;

  const latestTokenRef = useRef(token);
  latestTokenRef.current = token;

  const statusFilterRef = useRef(statusFilter);
  statusFilterRef.current = statusFilter;

  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef(null);
  const mutatingIdsRef = useRef(new Set());
  const latestRemindersRef = useRef(new Map());
  const skipNextFilterFetchRef = useRef(false);
  const prevFetchedGroupIdRef = useRef(null);

  const abortActiveRequest = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
    }
  }, []);

  const clearRoomMutationStates = useCallback(() => {
    mutatingIdsRef.current = new Set();
    latestRemindersRef.current.clear();
    setMutatingById({});
    setMutationNoticeById({});
    setMutationErrorById({});
    setConflictById({});
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortActiveRequest();
    };
  }, [abortActiveRequest]);

  // Xóa toàn bộ trạng thái lịch khi đăng xuất hoặc đổi tài khoản
  useEffect(() => {
    abortActiveRequest();
    requestSeqRef.current += 1;
    setReminders([]);
    setNextCursor(null);
    setStatusFilter('all');
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    clearRoomMutationStates();
    setMatchedReminderIdByGroup({});
    setMissingMatchedReminderIdByGroup({});
    setReminderEvidenceByGroup({});
  }, [currentUserId, abortActiveRequest, clearRoomMutationStates]);

  // Đặt lại bộ lọc trạng thái và thông báo thao tác khi chuyển phòng để mỗi phòng hiển thị độc lập
  useEffect(() => {
    setStatusFilter('all');
    clearRoomMutationStates();
  }, [groupId, clearRoomMutationStates]);

  const rememberVersions = useCallback((items) => items.map((item) => {
    const latest = latestRemindersRef.current.get(item.id);
    if (latest && latest.version > item.version) return latest;
    latestRemindersRef.current.set(item.id, item);
    return item;
  }), []);

  const fetchReminders = useCallback(
    async ({
      targetGroupId,
      filterStatus = 'all',
      cursor = null,
      append = false,
      targetReminderId = null,
      preserveOnError = false,
      suppressGlobalError = false,
    }) => {
      const activeToken = latestTokenRef.current;
      if (!activeToken || !targetGroupId) return null;

      abortActiveRequest();
      const reqSeq = ++requestSeqRef.current;
      const controller = new AbortController();
      activeControllerRef.current = controller;

      const isStale = () =>
        !isMountedRef.current ||
        requestSeqRef.current !== reqSeq ||
        activeGroupIdRef.current !== targetGroupId;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      if (!suppressGlobalError) {
        setError(null);
      }

      const queryStatus =
        filterStatus === 'active' || filterStatus === 'cancelled' ? filterStatus : undefined;

      try {
        const firstPage = await coreApi.listReminders(
          activeToken,
          targetGroupId,
          {
            status: queryStatus,
            cursor: cursor || undefined,
            limit: DEFAULT_REMINDERS_PAGE_LIMIT,
          },
          { signal: controller.signal },
        );

        if (isStale()) return null;

        const collectedItems = [...(firstPage.items || [])];
        let latestCursor = firstPage.nextCursor ?? null;

        // Nếu đang ghép một reminderId (từ outcome=scheduled hoặc tải lại sau 412) mà chưa thấy ở trang 1,
        // tiếp tục đọc qua nextCursor (có giới hạn an toàn) để lấy đúng bản ghi thật từ Core.
        if (
          targetReminderId &&
          !collectedItems.some((item) => item.id === targetReminderId) &&
          latestCursor
        ) {
          let scannedPages = 1;
          while (
            latestCursor &&
            scannedPages < MAX_MATCH_SCAN_PAGES &&
            !collectedItems.some((item) => item.id === targetReminderId)
          ) {
            const nextPage = await coreApi.listReminders(
              latestTokenRef.current || activeToken,
              targetGroupId,
              {
                status: queryStatus,
                cursor: latestCursor,
                limit: DEFAULT_REMINDERS_PAGE_LIMIT,
              },
              { signal: controller.signal },
            );
            if (isStale()) return null;

            collectedItems.push(...(nextPage.items || []));
            const returnedCursor = nextPage.nextCursor ?? null;
            if (!returnedCursor || returnedCursor === latestCursor) {
              latestCursor = null;
              break;
            }
            latestCursor = returnedCursor;
            scannedPages += 1;
          }
        }

        if (isStale()) return null;

        const sortedItems = mergeUniqueReminders([], rememberVersions(collectedItems))
          .filter((reminder) => matchesStatus(reminder, filterStatus));
        setReminders((prev) => {
          if (!append) return sortedItems;
          return mergeUniqueReminders(prev, sortedItems).filter((reminder) =>
            matchesStatus(latestRemindersRef.current.get(reminder.id) || reminder, filterStatus));
        });
        setNextCursor(latestCursor);

        if (targetReminderId) {
          const found = sortedItems.some((item) => item.id === targetReminderId);
          setMissingMatchedReminderIdByGroup((prev) => {
            if (!prev[targetGroupId] && found) return prev;
            const next = { ...prev };
            if (found) {
              delete next[targetGroupId];
            } else if (!suppressGlobalError) {
              next[targetGroupId] = targetReminderId;
            }
            return next;
          });
        } else {
          setMissingMatchedReminderIdByGroup((prev) => {
            if (!prev[targetGroupId]) return prev;
            const foundNow = sortedItems.some((item) => item.id === prev[targetGroupId]);
            if (!foundNow) return prev;
            const next = { ...prev };
            delete next[targetGroupId];
            return next;
          });
        }

        return { ok: true, items: sortedItems, nextCursor: latestCursor };
      } catch (err) {
        if (isAbortError(err) || isStale()) {
          return null;
        }
        if (err.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return null;
        }
        const normalizedError = {
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể tải danh sách lịch chung của phòng.',
          requestId: err.requestId || null,
        };
        if (!append && !preserveOnError) {
          setReminders([]);
          setNextCursor(null);
        }
        if (!suppressGlobalError) {
          setError(normalizedError);
        }
        return { ok: false, error: normalizedError };
      } finally {
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null;
        }
        if (!isStale()) {
          if (append) {
            setLoadingMore(false);
          } else {
            setLoading(false);
          }
        }
      }
    },
    [abortActiveRequest, rememberVersions],
  );

  // Luôn tải lại lịch thật từ server mỗi khi vào phòng, quay lại phòng, hoặc đổi bộ lọc
  useEffect(() => {
    const isSameGroup = prevFetchedGroupIdRef.current === groupId;
    if (skipNextFilterFetchRef.current && isSameGroup) {
      skipNextFilterFetchRef.current = false;
      return undefined;
    }
    skipNextFilterFetchRef.current = false;

    if (!token || !groupId || roomError) {
      prevFetchedGroupIdRef.current = null;
      abortActiveRequest();
      requestSeqRef.current += 1;
      setReminders([]);
      setNextCursor(null);
      setError(null);
      setLoading(false);
      setLoadingMore(false);
      return undefined;
    }

    prevFetchedGroupIdRef.current = groupId;
    setReminders([]);
    setNextCursor(null);
    setError(null);
    fetchReminders({
      targetGroupId: groupId,
      filterStatus: statusFilter,
      append: false,
    });

    return () => {
      abortActiveRequest();
    };
  }, [token, groupId, roomError, statusFilter, fetchReminders, abortActiveRequest]);

  const reloadReminders = useCallback(() => {
    if (!groupId || roomError) return Promise.resolve(null);
    return fetchReminders({
      targetGroupId: groupId,
      filterStatus: statusFilterRef.current,
      append: false,
    });
  }, [groupId, roomError, fetchReminders]);

  const loadMoreReminders = useCallback(() => {
    if (!groupId || !nextCursor || loadingMore || roomError) return Promise.resolve(null);
    return fetchReminders({
      targetGroupId: groupId,
      filterStatus: statusFilterRef.current,
      cursor: nextCursor,
      append: true,
    });
  }, [groupId, nextCursor, loadingMore, roomError, fetchReminders]);

  /**
   * Đồng bộ và ghép đúng lịch từ Core khi AnalysisRun kết thúc với outcome=scheduled.
   * Không bao giờ tạo lịch giả khi outcome là needs_clarification hoặc no_action.
   */
  const syncScheduledReminder = useCallback(
    async (completedRun) => {
      if (
        !completedRun ||
        completedRun.status !== 'completed' ||
        completedRun.outcome !== 'scheduled' ||
        !completedRun.groupId ||
        !completedRun.reminderId
      ) {
        return null;
      }

      const targetGroupId = completedRun.groupId;
      const reminderId = completedRun.reminderId;
      const evidenceMessageIds = Array.isArray(completedRun.evidenceMessageIds)
        ? completedRun.evidenceMessageIds
        : [];

      setMatchedReminderIdByGroup((prev) => ({
        ...prev,
        [targetGroupId]: reminderId,
      }));

      setReminderEvidenceByGroup((prev) => ({
        ...prev,
        [targetGroupId]: {
          ...(prev[targetGroupId] || {}),
          [reminderId]: {
            runId: completedRun.runId || completedRun.id || null,
            evidenceMessageIds,
            triggerMessageId: completedRun.triggerMessageId || null,
          },
        },
      }));

      // Chỉ tải ngay nếu người dùng vẫn đang ở đúng phòng đó;
      // nếu đã chuyển phòng, useEffect sẽ tải lại lịch thật khi quay lại phòng.
      if (activeGroupIdRef.current !== targetGroupId || roomError) {
        return null;
      }

      const nextFilter = statusFilterRef.current === 'cancelled' ? 'all' : statusFilterRef.current;
      if (nextFilter !== statusFilterRef.current) {
        skipNextFilterFetchRef.current = true;
        setStatusFilter(nextFilter);
      }

      return fetchReminders({
        targetGroupId,
        filterStatus: nextFilter,
        append: false,
        targetReminderId: reminderId,
      });
    },
    [fetchReminders, roomError],
  );

  const refreshLatestForConflict = useCallback(
    async (targetGroupId, reminderId, previousVersion, cursor = null) => {
      const scope = mutatingIdsRef.current;
      if (statusFilterRef.current !== 'all') {
        skipNextFilterFetchRef.current = true;
        setStatusFilter('all');
        cursor = null;
      }

      const reloadResult = await fetchReminders({
        targetGroupId,
        filterStatus: 'all',
        cursor,
        append: Boolean(cursor),
        targetReminderId: reminderId,
        preserveOnError: true,
        suppressGlobalError: true,
      });

      if (!isMountedRef.current || activeGroupIdRef.current !== targetGroupId || mutatingIdsRef.current !== scope) {
        return null;
      }

      if (!reloadResult) {
        setConflictById((prev) => {
          if (!prev[reminderId]) return prev;
          return {
            ...prev,
            [reminderId]: {
              ...prev[reminderId],
              reloading: false,
            },
          };
        });
        return null;
      }

      if (!reloadResult.ok) {
        setConflictById((prev) => {
          if (!prev[reminderId]) return prev;
          return {
            ...prev,
            [reminderId]: {
              ...prev[reminderId],
              reloading: false,
              reloadError: reloadResult.error,
            },
          };
        });
        return reloadResult;
      }

      const latestReminder =
        reloadResult.items.find((item) => item.id === reminderId && item.version > previousVersion) || null;
      setConflictById((prev) => {
        if (!prev[reminderId]) return prev;
        return {
          ...prev,
          [reminderId]: {
            ...prev[reminderId],
            reloading: false,
            reloadError: null,
            latestReminder,
            continuationCursor: latestReminder ? null : reloadResult.nextCursor,
          },
        };
      });
      return { ok: true, latestReminder };
    },
    [fetchReminders],
  );

  const mutateReminder = useCallback(
    async ({ reminder, action, startsAt = undefined }) => {
      const targetGroupId = activeGroupIdRef.current;
      const activeToken = latestTokenRef.current;
      const reminderId = reminder?.id;

      if (!activeToken || !targetGroupId || !reminderId || roomError) {
        return { ok: false, skipped: true };
      }

      const mutatingIds = mutatingIdsRef.current;
      const isCurrent = () => isMountedRef.current && activeGroupIdRef.current === targetGroupId
        && mutatingIdsRef.current === mutatingIds;
      if (mutatingIds.has(reminderId)) {
        return { ok: false, skipped: true };
      }

      mutatingIds.add(reminderId);
      setMutatingById((prev) => ({ ...prev, [reminderId]: action }));
      setMutationErrorById((prev) => omitKey(prev, reminderId));
      setMutationNoticeById((prev) => omitKey(prev, reminderId));
      setConflictById((prev) => omitKey(prev, reminderId));

      try {
        const payload =
          action === 'cancel'
            ? { version: reminder.version, status: 'cancelled' }
            : { version: reminder.version, startsAt };

        const result = await coreApi.updateReminder(
          activeToken,
          targetGroupId,
          reminderId,
          payload,
        );

        if (!isCurrent()) {
          return { ok: true, stale: true, ...result };
        }

        const [updatedReminder] = rememberVersions([result.reminder]);
        setReminders((prev) => {
          if (!matchesStatus(updatedReminder, statusFilterRef.current)) {
            return prev.filter((item) => item.id !== reminderId);
          }
          return mergeUniqueReminders(prev, [updatedReminder]);
        });

        const updatedSchedule = computeReminderSchedule(updatedReminder);
        const noticeMessage =
          action === 'cancel'
            ? `Đã hủy lịch và đồng bộ phiên bản v${updatedReminder.version} từ máy chủ.`
            : `Đã đổi giờ họp sang ${updatedSchedule.meetingDateTime} (nhắc ${updatedSchedule.remindDateTime || updatedSchedule.leadLabel}) và đồng bộ phiên bản v${updatedReminder.version}.`;

        setMutationNoticeById((prev) => ({
          ...prev,
          [reminderId]: {
            action,
            version: updatedReminder.version,
            etag: result.etag,
            startsAt: updatedReminder.startsAt,
            status: updatedReminder.status,
            message: noticeMessage,
          },
        }));

        return { ok: true, ...result };
      } catch (err) {
        if (isAbortError(err) || !isCurrent()) {
          return { ok: false, aborted: true };
        }

        if (err.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return { ok: false, status: 401, error: err };
        }

        if (err.status === 412) {
          const conflictInfo = {
            action,
            previousReminder: reminder,
            previousVersion: reminder.version,
            attemptedStartsAt: action === 'reschedule' ? startsAt : null,
            status: 412,
            code: err.code || 'VERSION_MISMATCH',
            message: err.message || 'Phiên bản lịch đã thay đổi do một cập nhật khác.',
            requestId: err.requestId || null,
            latestReminder: null,
            continuationCursor: null,
            reloading: true,
            reloadError: null,
          };

          setConflictById((prev) => ({
            ...prev,
            [reminderId]: conflictInfo,
          }));

          const refreshed = await refreshLatestForConflict(targetGroupId, reminderId, reminder.version);
          return {
            ok: false,
            status: 412,
            conflict: true,
            latestReminder: refreshed?.latestReminder || null,
            error: err,
          };
        }

        const normalizedError = {
          action,
          status: err.status || 0,
          code: err.code || 'ERROR',
          message:
            err.message ||
            (action === 'cancel'
              ? 'Không thể hủy lịch. Chưa có thay đổi nào được xác nhận.'
              : 'Không thể cập nhật giờ họp. Chưa có thay đổi nào được xác nhận.'),
          requestId: err.requestId || null,
        };

        setMutationErrorById((prev) => ({
          ...prev,
          [reminderId]: normalizedError,
        }));

        return { ok: false, status: normalizedError.status, error: err };
      } finally {
        mutatingIds.delete(reminderId);
        if (isCurrent()) {
          setMutatingById((prev) => omitKey(prev, reminderId));
        }
      }
    },
    [roomError, refreshLatestForConflict, rememberVersions],
  );

  const rescheduleReminder = useCallback(
    (reminder, startsAt) => mutateReminder({ reminder, action: 'reschedule', startsAt }),
    [mutateReminder],
  );

  const cancelReminder = useCallback(
    (reminder) => mutateReminder({ reminder, action: 'cancel' }),
    [mutateReminder],
  );

  const retryConflictReload = useCallback(
    (reminderId) => {
      const targetGroupId = activeGroupIdRef.current;
      const conflict = conflictById[reminderId];
      if (!targetGroupId || !conflict || conflict.reloading || roomError) return Promise.resolve(null);
      setConflictById((prev) => {
        if (!prev[reminderId]) return prev;
        return {
          ...prev,
          [reminderId]: {
            ...prev[reminderId],
            reloading: true,
            reloadError: null,
          },
        };
      });
      return refreshLatestForConflict(
        targetGroupId, reminderId, conflict.previousVersion, conflict.continuationCursor,
      );
    },
    [conflictById, refreshLatestForConflict, roomError],
  );

  const dismissReminderConflict = useCallback((reminderId) => {
    setConflictById((prev) => omitKey(prev, reminderId));
  }, []);

  const dismissReminderNotice = useCallback((reminderId) => {
    setMutationNoticeById((prev) => omitKey(prev, reminderId));
  }, []);

  const dismissReminderError = useCallback((reminderId) => {
    setMutationErrorById((prev) => omitKey(prev, reminderId));
  }, []);

  const matchedReminderId = groupId ? matchedReminderIdByGroup[groupId] || null : null;
  const missingMatchedReminderId = groupId
    ? missingMatchedReminderIdByGroup[groupId] || null
    : null;
  const reminderEvidenceById = groupId ? reminderEvidenceByGroup[groupId] || {} : {};

  return {
    reminders,
    nextCursor,
    statusFilter,
    setStatusFilter,
    loading,
    loadingMore,
    error,
    mutatingById,
    mutationNoticeById,
    mutationErrorById,
    conflictById,
    matchedReminderId,
    missingMatchedReminderId,
    reminderEvidenceById,
    reloadReminders,
    loadMoreReminders,
    syncScheduledReminder,
    rescheduleReminder,
    cancelReminder,
    retryConflictReload,
    dismissReminderConflict,
    dismissReminderNotice,
    dismissReminderError,
  };
}
