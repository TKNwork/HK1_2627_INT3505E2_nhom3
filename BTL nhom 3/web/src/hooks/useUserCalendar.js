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

function mapPersonalEvent(event) {
  return {
    ...event,
    source: 'manual',
    leadLabel: formatLeadMinutesLabel(event.leadMinutes),
  };
}

function mapRoomReminderItem(reminder) {
  const wall = extractDateKeyFromReminder(reminder);
  if (!wall.valid) return null;
  const origin = reminder.origin === 'manual' ? 'manual' : 'ai';
  const groupName = reminder.groupName || `Phòng ${reminder.groupId}`;
  return {
    id: `reminder:${reminder.id}`,
    reminderId: reminder.id,
    groupId: reminder.groupId,
    groupName,
    myRole: reminder.myRole || 'member',
    source: 'room_reminder',
    origin,
    analysisRunId: reminder.analysisRunId || null,
    evidenceMessageIds: Array.isArray(reminder.evidenceMessageIds)
      ? reminder.evidenceMessageIds
      : [],
    date: wall.date,
    time: wall.time,
    title: reminder.title,
    category: origin === 'ai' ? 'ai_room_reminder' : 'room_reminder',
    priority: reminder.status === 'cancelled' ? 'low' : 'high',
    done: false,
    status: reminder.status,
    startsAt: reminder.startsAt,
    timezone: reminder.timezone,
    leadMinutes: reminder.leadMinutes,
    leadLabel: formatLeadMinutesLabel(reminder.leadMinutes),
    location: reminder.location || null,
    note:
      origin === 'ai'
        ? `Lịch AI từ ${groupName}`
        : `Lịch phòng tự tạo · ${groupName}`,
    version: reminder.version,
    reminderVersion: reminder.version,
  };
}

/**
 * Quản lý bảng lịch cá nhân cho từng user:
 * - Demo Mode (isDemo = true): lưu trữ tách biệt theo user.id trong localStorage, không gọi backend.
 * - Phiên thật (isDemo = false): lưu trữ và đồng bộ hoàn toàn qua Core API
 *   (GET /me/calendar, POST/PATCH/DELETE /me/calendar-events, POST/PATCH /groups/:id/reminders).
 */
export function useUserCalendar({
  user = null,
  token = null,
  isDemo = false,
  active = false,
  todayIso,
  onSessionExpired,
}) {
  const userId = user?.id || null;

  const [personalTasks, setPersonalTasks] = useState([]);
  const [roomReminderItems, setRoomReminderItems] = useState([]);
  const [loadingCalendar, setLoadingCalendar] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [calendarError, setCalendarError] = useState(null);
  const [syncWarning, setSyncWarning] = useState(null);

  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef(null);
  const userRef = useRef(user);
  userRef.current = user;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const isDemoRef = useRef(isDemo);
  isDemoRef.current = isDemo;
  const personalTasksRef = useRef(personalTasks);
  personalTasksRef.current = personalTasks;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const abortActiveSync = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
      activeControllerRef.current = null;
    }
  }, []);

  useEffect(() => () => abortActiveSync(), [abortActiveSync]);

  // Nạp lại trạng thái khi đổi user, đăng xuất hoặc chuyển chế độ Demo/Thật
  useEffect(() => {
    abortActiveSync();
    requestSeqRef.current += 1;
    setRoomReminderItems([]);
    setLoadingCalendar(false);
    setMutating(false);
    setCalendarError(null);
    setSyncWarning(null);

    if (!user?.id || (!isDemo && !token)) {
      setPersonalTasks([]);
      return;
    }

    if (isDemo) {
      setPersonalTasks(loadUserCalendarTasks(user, todayIso));
    } else {
      setPersonalTasks([]);
    }
  }, [user?.id, isDemo, token, todayIso, abortActiveSync]);

  const syncCalendar = useCallback(async () => {
    const activeToken = tokenRef.current;
    const currentUser = userRef.current;
    if (isDemoRef.current || !activeToken || !currentUser?.id) {
      abortActiveSync();
      setLoadingCalendar(false);
      return null;
    }

    abortActiveSync();
    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    activeControllerRef.current = controller;

    setLoadingCalendar(true);
    setCalendarError(null);
    setSyncWarning(null);

    try {
      const payload = await coreApi.getMyCalendar(
        activeToken,
        {},
        { signal: controller.signal },
      );

      if (requestSeqRef.current !== seq) return null;

      const nextPersonal = sortCalendarItems(
        (payload?.personalEvents || []).map(mapPersonalEvent),
      );
      const nextReminders = sortCalendarItems(
        (payload?.roomReminders || []).map(mapRoomReminderItem).filter(Boolean),
      );

      setPersonalTasks(nextPersonal);
      setRoomReminderItems(nextReminders);
      return { personalTasks: nextPersonal, roomReminderItems: nextReminders };
    } catch (err) {
      if (isAbortError(err) || requestSeqRef.current !== seq) {
        return null;
      }
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
        return null;
      }
      setCalendarError({
        status: err?.status || 0,
        code: err?.code || 'ERROR',
        message: err?.message || 'Không thể tải dữ liệu lịch từ máy chủ.',
        requestId: err?.requestId || null,
      });
      return null;
    } finally {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
      if (requestSeqRef.current === seq) {
        setLoadingCalendar(false);
      }
    }
  }, [abortActiveSync]);

  // Chỉ gọi GET /api/v1/me/calendar khi người dùng thực sự mở màn hình Bảng lịch ở phiên thật
  useEffect(() => {
    if (!active || isDemo || !token || !userId) {
      abortActiveSync();
      setLoadingCalendar(false);
      if (!active || isDemo) {
        setCalendarError(null);
        setSyncWarning(null);
      }
      return undefined;
    }

    void syncCalendar();
    return () => {
      abortActiveSync();
    };
  }, [active, isDemo, token, userId, syncCalendar, abortActiveSync]);

  const addTask = useCallback(async (input) => {
    const currentUser = userRef.current;
    if (!currentUser?.id) return null;

    if (isDemoRef.current) {
      const newTask = createPersonalTaskInput(input);
      if (!newTask.title || !newTask.date) return null;
      setPersonalTasks((prev) => {
        const next = sortCalendarItems([...prev, newTask]);
        saveUserCalendarTasks(currentUser.id, next);
        return next;
      });
      return newTask;
    }

    const activeToken = tokenRef.current;
    if (!activeToken) return null;

    setMutating(true);
    try {
      const created = await coreApi.createCalendarEvent(activeToken, input);
      const mapped = mapPersonalEvent(created);
      setPersonalTasks((prev) => sortCalendarItems([...prev, mapped]));
      return mapped;
    } catch (err) {
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
        return null;
      }
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const updateTask = useCallback(async (taskId, patch) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !taskId) return null;

    if (isDemoRef.current) {
      let updatedItem = null;
      setPersonalTasks((prev) => {
        const next = sortCalendarItems(
          prev.map((task) => {
            if (task.id !== taskId) return task;
            updatedItem = {
              ...task,
              ...patch,
              title: typeof patch.title === 'string' ? patch.title.trim() || task.title : task.title,
              location:
                'location' in patch
                  ? typeof patch.location === 'string' && patch.location.trim()
                    ? patch.location.trim()
                    : null
                  : task.location,
              note:
                'note' in patch
                  ? typeof patch.note === 'string' && patch.note.trim()
                    ? patch.note.trim()
                    : null
                  : task.note,
            };
            return updatedItem;
          }),
        );
        saveUserCalendarTasks(currentUser.id, next);
        return next;
      });
      return updatedItem;
    }

    const activeToken = tokenRef.current;
    if (!activeToken) return null;

    setMutating(true);
    try {
      const updated = await coreApi.updateCalendarEvent(activeToken, taskId, patch);
      const mapped = mapPersonalEvent(updated);
      setPersonalTasks((prev) =>
        sortCalendarItems(prev.map((task) => (task.id === taskId ? mapped : task))),
      );
      return mapped;
    } catch (err) {
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
        return null;
      }
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const toggleTaskDone = useCallback(async (taskId) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !taskId) return;

    if (isDemoRef.current) {
      setPersonalTasks((prev) => {
        const next = prev.map((task) =>
          task.id === taskId ? { ...task, done: !task.done } : task,
        );
        saveUserCalendarTasks(currentUser.id, next);
        return next;
      });
      return;
    }

    const current = personalTasksRef.current.find((item) => item.id === taskId);
    if (!current) return;
    await updateTask(taskId, { done: !current.done });
  }, [updateTask]);

  const deleteTask = useCallback(async (taskId) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !taskId) return;

    if (isDemoRef.current) {
      setPersonalTasks((prev) => {
        const next = prev.filter((task) => task.id !== taskId);
        saveUserCalendarTasks(currentUser.id, next);
        return next;
      });
      return;
    }

    const activeToken = tokenRef.current;
    if (!activeToken) return;

    setMutating(true);
    try {
      await coreApi.deleteCalendarEvent(activeToken, taskId);
      setPersonalTasks((prev) => prev.filter((task) => task.id !== taskId));
    } catch (err) {
      if (err?.status === 401) {
        onSessionExpiredRef.current?.(err.message);
        return;
      }
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const createRoomReminder = useCallback(
    async (groupId, payload) => {
      const activeToken = tokenRef.current;
      if (isDemoRef.current || !activeToken) return null;

      setMutating(true);
      try {
        const result = await coreApi.createReminder(activeToken, groupId, payload);
        const synced = await syncCalendar();
        const createdItem =
          synced?.roomReminderItems?.find(
            (item) => item.reminderId === result.reminder.id,
          ) || null;
        return { reminder: result.reminder, calendarItem: createdItem };
      } catch (err) {
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return null;
        }
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [syncCalendar],
  );

  const rescheduleRoomReminder = useCallback(
    async (reminderItem, startsAt) => {
      const activeToken = tokenRef.current;
      if (isDemoRef.current || !activeToken || !reminderItem?.reminderId) return null;

      setMutating(true);
      try {
        const result = await coreApi.updateReminder(
          activeToken,
          reminderItem.groupId,
          reminderItem.reminderId,
          { version: reminderItem.version, startsAt },
        );
        await syncCalendar();
        return result;
      } catch (err) {
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return null;
        }
        if (err?.status === 412) {
          await syncCalendar();
        }
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [syncCalendar],
  );

  const cancelRoomReminder = useCallback(
    async (reminderItem) => {
      const activeToken = tokenRef.current;
      if (isDemoRef.current || !activeToken || !reminderItem?.reminderId) return null;

      setMutating(true);
      try {
        const result = await coreApi.updateReminder(
          activeToken,
          reminderItem.groupId,
          reminderItem.reminderId,
          { version: reminderItem.version, status: 'cancelled' },
        );
        await syncCalendar();
        return result;
      } catch (err) {
        if (err?.status === 401) {
          onSessionExpiredRef.current?.(err.message);
          return null;
        }
        if (err?.status === 412) {
          await syncCalendar();
        }
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [syncCalendar],
  );

  const resetDemoTasks = useCallback(() => {
    const currentUser = userRef.current;
    if (!currentUser?.id || !isDemoRef.current) return [];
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
    loadingCalendar,
    loadingReminders: loadingCalendar,
    mutating,
    calendarError,
    syncWarning,
    reloadCalendar: syncCalendar,
    reloadRoomReminders: syncCalendar,
    addTask,
    updateTask,
    toggleTaskDone,
    deleteTask,
    createRoomReminder,
    rescheduleRoomReminder,
    cancelRoomReminder,
    resetDemoTasks,
  };
}
