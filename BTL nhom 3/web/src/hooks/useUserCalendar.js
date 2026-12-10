import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { coreApi, isAbortError } from '../api/client.js';
import { extractDateKeyFromReminder } from '../utils/calendarDate.js';
import { formatLeadMinutesLabel } from '../utils/reminderFormat.js';
import {
  createPersonalTaskInput,
  loadUserCalendarTasks,
  resetUserCalendarTasks,
  saveUserCalendarTasks,
  sortCalendarItems,
} from '../utils/userCalendarStorage.js';

/**
 * Quản lý bảng lịch cá nhân cho từng user:
 * - Lưu trữ công việc cá nhân tách biệt theo user.id trong localStorage.
 * - Khi ở phiên thật (không phải Demo Mode) và màn hình lịch đang mở (active === true),
 *   tự động đồng bộ thêm lịch nhắc chung từ các phòng user tham gia qua GET /groups/:id/reminders.
 */
export function useUserCalendar({
  user = null,
  token = null,
  isDemo = false,
  groups = [],
  active = false,
  todayIso,
  onSessionExpired,
}) {
  const userId = user?.id || null;

  const [personalTasks, setPersonalTasks] = useState([]);
  const [roomReminderItems, setRoomReminderItems] = useState([]);
  const [loadingReminders, setLoadingReminders] = useState(false);
  const [syncWarning, setSyncWarning] = useState(null);

  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef(null);
  const userRef = useRef(user);
  userRef.current = user;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const abortActiveSync = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
    }
  }, []);

  useEffect(() => () => abortActiveSync(), [abortActiveSync]);

  // Nạp bảng lịch cá nhân riêng biệt mỗi khi đổi user hoặc đăng xuất
  useEffect(() => {
    abortActiveSync();
    requestSeqRef.current += 1;
    setRoomReminderItems([]);
    setLoadingReminders(false);
    setSyncWarning(null);

    if (!user?.id) {
      setPersonalTasks([]);
      return;
    }

    setPersonalTasks(loadUserCalendarTasks(user, todayIso));
  }, [user?.id, todayIso, abortActiveSync]);

  const syncRoomReminders = useCallback(async () => {
    if (!active || isDemo || !token || !userId || !Array.isArray(groups) || groups.length === 0) {
      abortActiveSync();
      setRoomReminderItems([]);
      setLoadingReminders(false);
      setSyncWarning(null);
      return;
    }

    abortActiveSync();
    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    activeControllerRef.current = controller;

    setLoadingReminders(true);
    setSyncWarning(null);

    try {
      const results = await Promise.allSettled(
        groups.map(async (group) => {
          const page = await coreApi.listReminders(
            token,
            group.id,
            { limit: 50 },
            { signal: controller.signal },
          );
          return { group, items: page?.items || [] };
        }),
      );

      if (requestSeqRef.current !== seq) return;

      let expiredErr = null;
      let failedRoomsCount = 0;
      const mapped = [];

      results.forEach((result) => {
        if (result.status === 'rejected') {
          if (isAbortError(result.reason)) return;
          if (result.reason?.status === 401 && !expiredErr) {
            expiredErr = result.reason;
          } else {
            failedRoomsCount += 1;
          }
          return;
        }

        const { group, items } = result.value;
        items.forEach((reminder) => {
          const wall = extractDateKeyFromReminder(reminder);
          if (!wall.valid) return;
          mapped.push({
            id: `reminder:${reminder.id}`,
            reminderId: reminder.id,
            groupId: reminder.groupId || group.id,
            groupName: group.name || `Phòng ${group.id}`,
            source: 'room_reminder',
            date: wall.date,
            time: wall.time,
            title: reminder.title,
            category: 'room_reminder',
            priority: reminder.status === 'cancelled' ? 'low' : 'high',
            done: false,
            status: reminder.status,
            timezone: reminder.timezone,
            leadMinutes: reminder.leadMinutes,
            leadLabel: formatLeadMinutesLabel(reminder.leadMinutes),
            location: reminder.location || null,
            note: `Lịch chung từ ${group.name || group.id}`,
            reminderVersion: reminder.version,
          });
        });
      });

      if (expiredErr) {
        onSessionExpiredRef.current?.(expiredErr.message);
        return;
      }

      setRoomReminderItems(sortCalendarItems(mapped));
      if (failedRoomsCount > 0) {
        setSyncWarning(
          `Không thể đồng bộ lịch chung từ ${failedRoomsCount} phòng (vẫn hiển thị đầy đủ công việc cá nhân).`,
        );
      }
    } finally {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
      if (requestSeqRef.current === seq) {
        setLoadingReminders(false);
      }
    }
  }, [active, isDemo, token, userId, groups, abortActiveSync]);

  // Chỉ tải lịch chung của các phòng khi người dùng thực sự mở màn hình Bảng lịch ở phiên thật
  useEffect(() => {
    if (!active || isDemo || !token || !userId || groups.length === 0) {
      abortActiveSync();
      setRoomReminderItems([]);
      setLoadingReminders(false);
      if (!active || isDemo) {
        setSyncWarning(null);
      }
      return undefined;
    }

    void syncRoomReminders();
    return () => {
      abortActiveSync();
    };
  }, [active, isDemo, token, userId, groups, syncRoomReminders, abortActiveSync]);

  const addTask = useCallback(
    (input) => {
      const currentUser = userRef.current;
      if (!currentUser?.id) return null;
      const newTask = createPersonalTaskInput(input);
      if (!newTask.title || !newTask.date) return null;

      setPersonalTasks((prev) => {
        const next = sortCalendarItems([...prev, newTask]);
        saveUserCalendarTasks(currentUser.id, next);
        return next;
      });
      return newTask;
    },
    [],
  );

  const toggleTaskDone = useCallback((taskId) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !taskId) return;
    setPersonalTasks((prev) => {
      const next = prev.map((task) =>
        task.id === taskId ? { ...task, done: !task.done } : task,
      );
      saveUserCalendarTasks(currentUser.id, next);
      return next;
    });
  }, []);

  const deleteTask = useCallback((taskId) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !taskId) return;
    setPersonalTasks((prev) => {
      const next = prev.filter((task) => task.id !== taskId);
      saveUserCalendarTasks(currentUser.id, next);
      return next;
    });
  }, []);

  const resetDemoTasks = useCallback(() => {
    const currentUser = userRef.current;
    if (!currentUser?.id) return [];
    const seeded = resetUserCalendarTasks(currentUser, todayIso);
    setPersonalTasks(seeded);
    return seeded;
  }, [todayIso]);

  const allItems = useMemo(
    () => sortCalendarItems([...personalTasks, ...roomReminderItems]),
    [personalTasks, roomReminderItems],
  );

  const itemsByDate = useMemo(() => {
    const map = new Map();
    allItems.forEach((item) => {
      if (!item?.date) return;
      const list = map.get(item.date);
      if (list) {
        list.push(item);
      } else {
        map.set(item.date, [item]);
      }
    });
    return map;
  }, [allItems]);

  const todayItems = useMemo(
    () => itemsByDate.get(todayIso) || [],
    [itemsByDate, todayIso],
  );

  return {
    personalTasks,
    roomReminderItems,
    allItems,
    itemsByDate,
    todayItems,
    loadingReminders,
    syncWarning,
    reloadRoomReminders: syncRoomReminders,
    addTask,
    toggleTaskDone,
    deleteTask,
    resetDemoTasks,
  };
}
