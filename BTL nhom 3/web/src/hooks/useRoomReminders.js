import { useCallback, useEffect, useRef, useState } from 'react';
import { coreApi, isAbortError } from '../api/client.js';
import { mergeUniqueReminders, sortReminders } from '../utils/reminderFormat.js';

const DEFAULT_REMINDERS_PAGE_LIMIT = 20;
const MAX_MATCH_SCAN_PAGES = 10;

/**
 * Quản lý danh sách lịch chung của phòng từ GET /api/v1/groups/{groupId}/reminders
 * (T14-C04 #49 / T14-W03 #56).
 *
 * Bảo đảm:
 * - Tải lại dữ liệu lịch thật từ Core mỗi khi vào hoặc quay lại phòng (không trộn giữa các phòng).
 * - Hủy request đang chạy bằng AbortController và chặn phản hồi về muộn khi đổi phòng/unmount.
 * - Với outcome=scheduled, tải lại danh sách thật (duyệt thêm trang nếu cần) để ghép đúng reminderId
 *   và gắn evidenceMessageIds; tuyệt đối không tự tạo thẻ lịch giả trên client.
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

  const abortActiveRequest = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
    }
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
    setMatchedReminderIdByGroup({});
    setMissingMatchedReminderIdByGroup({});
    setReminderEvidenceByGroup({});
  }, [currentUserId, abortActiveRequest]);

  // Đặt lại bộ lọc trạng thái về "all" khi chuyển phòng để mỗi phòng hiển thị độc lập
  useEffect(() => {
    setStatusFilter('all');
  }, [groupId]);

  const fetchReminders = useCallback(
    async ({
      targetGroupId,
      filterStatus = 'all',
      cursor = null,
      append = false,
      targetReminderId = null,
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
      setError(null);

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

        let collectedItems = firstPage.items || [];
        let latestCursor = firstPage.nextCursor ?? null;

        // Nếu đang ghép một reminderId từ outcome=scheduled mà chưa thấy ở trang 1,
        // tiếp tục đọc qua nextCursor (có giới hạn an toàn) để ghép đúng lịch thật từ Core.
        if (
          targetReminderId &&
          !append &&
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

            collectedItems = mergeUniqueReminders(collectedItems, nextPage.items || []);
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

        const sortedItems = sortReminders(collectedItems);
        setReminders((prev) => (append ? mergeUniqueReminders(prev, sortedItems) : sortedItems));
        setNextCursor(latestCursor);

        if (targetReminderId) {
          const found = sortedItems.some((item) => item.id === targetReminderId);
          setMissingMatchedReminderIdByGroup((prev) => {
            const next = { ...prev };
            if (found) {
              delete next[targetGroupId];
            } else {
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

        return { items: sortedItems, nextCursor: latestCursor };
      } catch (err) {
        if (isAbortError(err) || isStale()) {
          return null;
        }
        if (err.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return null;
        }
        if (!append) {
          setReminders([]);
          setNextCursor(null);
        }
        setError({
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể tải danh sách lịch chung của phòng.',
          requestId: err.requestId || null,
        });
        return null;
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
    [abortActiveRequest],
  );

  // Luôn tải lại lịch thật từ server mỗi khi vào phòng, quay lại phòng, hoặc đổi bộ lọc
  useEffect(() => {
    if (!token || !groupId || roomError) {
      abortActiveRequest();
      requestSeqRef.current += 1;
      setReminders([]);
      setNextCursor(null);
      setError(null);
      setLoading(false);
      setLoadingMore(false);
      return undefined;
    }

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
    matchedReminderId,
    missingMatchedReminderId,
    reminderEvidenceById,
    reloadReminders,
    loadMoreReminders,
    syncScheduledReminder,
  };
}
