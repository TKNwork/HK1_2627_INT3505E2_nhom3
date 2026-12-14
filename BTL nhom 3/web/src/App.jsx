import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  coreApi,
  loadStoredSession,
  saveStoredSession,
} from './api/client.js';
import { useRoomReminders } from './hooks/useRoomReminders.js';
import { useUserCalendar } from './hooks/useUserCalendar.js';
import {
  extractDateKeyFromReminder,
  formatVietnameseDayMonth,
  getTodayPlainDate,
  isValidPlainDateIso,
} from './utils/calendarDate.js';
import { getViewerTimeZone, scrollToTargetElement } from './utils/reminderFormat.js';
import {
  DEMO_CALENDAR_USERS,
  createDemoSession,
  getDemoGroupsForUser,
} from './utils/userCalendarStorage.js';
import AuthScreen from './components/AuthScreen.jsx';
import RoomSidebar from './components/RoomSidebar.jsx';
import ChatPanel, { resolveMessageSenderLabel } from './components/ChatPanel.jsx';
import RemindersPanel from './components/RemindersPanel.jsx';
import MembersPanel from './components/MembersPanel.jsx';
import UserCalendarPanel from './components/UserCalendarPanel.jsx';
import {
  BrandLogoIcon,
  CalendarDaysIcon,
  CopyIcon,
  InfoIcon,
  LogOutIcon,
  RefreshCwIcon,
  getAvatarInitials,
  getAvatarTone,
} from './components/Icons.jsx';

export function parseGroupIdFromPath(pathname = window.location.pathname) {
  const match = /^\/groups\/([^/]+)\/?$/.exec(pathname || '');
  return match ? decodeURIComponent(match[1]) : null;
}

export function parseViewFromPath(pathname = window.location.pathname) {
  return /^\/calendar\/?$/.test(pathname || '') ? 'calendar' : 'rooms';
}

function mergeUniqueById(existing, incoming) {
  const seen = new Set();
  const result = [];
  [...existing, ...incoming].forEach((item) => {
    if (item?.id && !seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
    }
  });
  return result;
}

export default function App({
  analysisPollIntervalMs,
  onAnalysisRunCompleted: onAnalysisRunCompletedProp,
} = {}) {
  const [session, setSession] = useState(() => loadStoredSession());
  const [verifyingSession, setVerifyingSession] = useState(() => Boolean(loadStoredSession()));
  const [sessionNotice, setSessionNotice] = useState(null);

  const [groups, setGroups] = useState([]);
  const [groupsNextCursor, setGroupsNextCursor] = useState(null);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsError, setGroupsError] = useState(null);

  const [selectedGroupId, setSelectedGroupId] = useState(() => parseGroupIdFromPath());
  const [activeView, setActiveView] = useState(() => parseViewFromPath());
  const [calendarFocusDate, setCalendarFocusDate] = useState(null);
  const [groupDetail, setGroupDetail] = useState(null);
  const [roomError, setRoomError] = useState(null);

  // The login screen may have been open across midnight or a system time zone change.
  const { viewerTimeZone, todayIso } = useMemo(() => {
    const timeZone = getViewerTimeZone();
    return { viewerTimeZone: timeZone, todayIso: getTodayPlainDate(timeZone).iso };
  }, [session]);
  const isDemoSession = Boolean(session?.isDemo);

  const [members, setMembers] = useState([]);
  const [membersNextCursor, setMembersNextCursor] = useState(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [membersError, setMembersError] = useState(null);

  const [headerNotice, setHeaderNotice] = useState(null);
  const [latestAnalysisRunByGroup, setLatestAnalysisRunByGroup] = useState({});
  const [completedAnalysisRunByGroup, setCompletedAnalysisRunByGroup] = useState({});

  const [chatEvidenceContext, setChatEvidenceContext] = useState({
    groupId: null,
    messagesById: new Map(),
    resolvedEvidenceById: new Map(),
    resolvingEvidenceIds: new Set(),
    unavailableEvidenceIds: new Set(),
  });
  const [evidenceJumpRequest, setEvidenceJumpRequest] = useState(null);
  const [highlightedReminderId, setHighlightedReminderId] = useState(null);

  const reminderScrollSeqRef = useRef(0);
  const reminderHighlightTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (reminderHighlightTimerRef.current !== null) {
        window.clearTimeout(reminderHighlightTimerRef.current);
        reminderHighlightTimerRef.current = null;
      }
    };
  }, []);

  const clearAuthState = useCallback((notice = null) => {
    saveStoredSession(null);
    setSession(null);
    setGroups([]);
    setGroupsNextCursor(null);
    setGroupsError(null);
    setGroupDetail(null);
    setRoomError(null);
    setMembers([]);
    setMembersNextCursor(null);
    setMembersError(null);
    setLatestAnalysisRunByGroup({});
    setCompletedAnalysisRunByGroup({});
    setEvidenceJumpRequest(null);
    setHighlightedReminderId(null);
    setActiveView('rooms');
    if (notice) {
      setSessionNotice(notice);
    }
  }, []);

  const handleSessionExpired = useCallback(
    async (fallbackMessage) => {
      try {
        const refreshed = await coreApi.refreshSession();
        saveStoredSession(refreshed);
        setSession(refreshed);
        setHeaderNotice('Đã tự động làm mới phiên đăng nhập.');
        return;
      } catch {
        clearAuthState(
          fallbackMessage || 'Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.',
        );
      }
    },
    [clearAuthState],
  );

  const {
    reminders,
    nextCursor: remindersNextCursor,
    statusFilter: reminderStatusFilter,
    setStatusFilter: setReminderStatusFilter,
    loading: loadingReminders,
    loadingMore: loadingMoreReminders,
    error: remindersError,
    mutatingById: reminderMutatingById,
    mutationNoticeById: reminderMutationNoticeById,
    mutationErrorById: reminderMutationErrorById,
    conflictById: reminderConflictById,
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
  } = useRoomReminders({
    token: verifyingSession || isDemoSession ? null : session?.accessToken || null,
    groupId: selectedGroupId,
    currentUserId: session?.user?.id,
    roomError,
    onSessionExpired: handleSessionExpired,
  });

  const {
    itemsByDate: calendarItemsByDate,
    allItems: calendarAllItems,
    todayItems: calendarTodayItems,
    loadingCalendar,
    mutating: calendarMutating,
    calendarError,
    syncWarning: calendarSyncWarning,
    reloadCalendar,
    addTask: addCalendarTask,
    updateTask: updateCalendarTask,
    toggleTaskDone: toggleCalendarTaskDone,
    deleteTask: deleteCalendarTask,
    createRoomReminder: createCalendarRoomReminder,
    rescheduleRoomReminder: rescheduleCalendarRoomReminder,
    cancelRoomReminder: cancelCalendarRoomReminder,
    resetDemoTasks: resetDemoCalendarTasks,
  } = useUserCalendar({
    user: verifyingSession ? null : session?.user || null,
    token: verifyingSession || isDemoSession ? null : session?.accessToken || null,
    isDemo: isDemoSession,
    active: activeView === 'calendar',
    todayIso,
    onSessionExpired: handleSessionExpired,
  });

  const handleAnalysisRunCreated = useCallback((runHandoff) => {
    if (!runHandoff?.groupId || !runHandoff?.location) return;
    setLatestAnalysisRunByGroup((prev) => ({
      ...prev,
      [runHandoff.groupId]: runHandoff,
    }));
  }, []);

  const handleAnalysisRunUpdated = useCallback((runSnapshot) => {
    if (!runSnapshot?.groupId || !runSnapshot?.runId) return;
    setLatestAnalysisRunByGroup((prev) => ({
      ...prev,
      [runSnapshot.groupId]: runSnapshot,
    }));
  }, []);

  const handleAnalysisRunCompleted = useCallback(
    (completedRun) => {
      if (!completedRun?.groupId || !completedRun?.runId) return;
      setLatestAnalysisRunByGroup((prev) => ({
        ...prev,
        [completedRun.groupId]: completedRun,
      }));
      setCompletedAnalysisRunByGroup((prev) => ({
        ...prev,
        [completedRun.groupId]: completedRun,
      }));

      // Chỉ tải & ghép lịch thật từ Core khi outcome === 'scheduled';
      // nhánh needs_clarification và no_action tuyệt đối không tạo thẻ lịch mới.
      if (completedRun.outcome === 'scheduled' && completedRun.reminderId) {
        void syncScheduledReminder(completedRun);
      }

      onAnalysisRunCompletedProp?.(completedRun);
    },
    [onAnalysisRunCompletedProp, syncScheduledReminder],
  );

  // Đồng bộ URL history popstate
  useEffect(() => {
    function onPopState() {
      setSelectedGroupId(parseGroupIdFromPath(window.location.pathname));
      setActiveView(parseViewFromPath(window.location.pathname));
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateToGroup = useCallback((nextGroupId) => {
    const normalized = nextGroupId || null;
    setActiveView('rooms');
    setCalendarFocusDate(null);
    setSelectedGroupId(normalized);
    setEvidenceJumpRequest(null);
    setHighlightedReminderId(null);
    const targetPath = normalized ? `/groups/${encodeURIComponent(normalized)}` : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }, []);

  const navigateToCalendar = useCallback((targetDateIso = null) => {
    const safeDate =
      typeof targetDateIso === 'string' && isValidPlainDateIso(targetDateIso)
        ? targetDateIso
        : null;
    setActiveView('calendar');
    setCalendarFocusDate(safeDate);
    setSelectedGroupId(null);
    setEvidenceJumpRequest(null);
    setHighlightedReminderId(null);
    if (window.location.pathname !== '/calendar') {
      window.history.pushState({}, '', '/calendar');
    }
  }, []);

  // Kiểm tra phiên lưu sẵn khi tải lại trang
  useEffect(() => {
    let cancelled = false;
    async function verifyInitialSession() {
      const initial = loadStoredSession();
      if (!initial?.accessToken) {
        setVerifyingSession(false);
        return;
      }
      if (initial.isDemo) {
        setVerifyingSession(false);
        return;
      }
      try {
        const me = await coreApi.getMe(initial.accessToken);
        if (cancelled) return;
        const updated = { ...initial, user: me };
        saveStoredSession(updated);
        setSession(updated);
      } catch (err) {
        if (cancelled) return;
        if (err.status === 401) {
          await handleSessionExpired();
        }
      } finally {
        if (!cancelled) {
          setVerifyingSession(false);
        }
      }
    }
    verifyInitialSession();
    return () => {
      cancelled = true;
    };
  }, [handleSessionExpired]);

  const fetchMyGroups = useCallback(
    async (activeToken, { cursor = null, append = false } = {}) => {
      if (!activeToken) return;
      if (isDemoSession) {
        setGroups(getDemoGroupsForUser(session?.user?.id));
        setGroupsNextCursor(null);
        setGroupsError(null);
        setLoadingGroups(false);
        return;
      }
      setLoadingGroups(true);
      setGroupsError(null);
      try {
        const page = await coreApi.listMyGroups(activeToken, { cursor, limit: 20 });
        const incoming = page?.items || [];
        setGroups((prev) => (append ? mergeUniqueById(prev, incoming) : incoming));
        setGroupsNextCursor(page?.nextCursor ?? null);
      } catch (err) {
        if (err.status === 401) {
          await handleSessionExpired(err.message);
          return;
        }
        setGroupsError({
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể tải danh sách phòng.',
        });
      } finally {
        setLoadingGroups(false);
      }
    },
    [handleSessionExpired, isDemoSession, session?.user?.id],
  );

  // Tải danh sách phòng ngay khi có accessToken
  useEffect(() => {
    if (!session?.accessToken || verifyingSession) return;
    if (isDemoSession) {
      setGroups(getDemoGroupsForUser(session.user?.id));
      setGroupsNextCursor(null);
      setGroupsError(null);
      return;
    }
    fetchMyGroups(session.accessToken);
  }, [session?.accessToken, session?.user?.id, verifyingSession, isDemoSession, fetchMyGroups]);

  const roomContext = useMemo(
    () => ({ token: session?.accessToken, groupId: selectedGroupId }),
    [session?.accessToken, selectedGroupId],
  );
  const activeRoomRef = useRef(roomContext);
  useLayoutEffect(() => {
    activeRoomRef.current = roomContext;
    return () => {
      activeRoomRef.current = null;
    };
  }, [roomContext]);

  const fetchMembers = useCallback(
    async (activeToken, activeGroupId, { cursor = null, append = false } = {}) => {
      const scope = activeRoomRef.current;
      if (!activeToken || !activeGroupId || scope?.token !== activeToken || scope.groupId !== activeGroupId) return;
      setLoadingMembers(true);
      setMembersError(null);
      try {
        const page = await coreApi.listGroupMembers(activeToken, activeGroupId, {
          cursor,
          limit: 50,
        });
        if (activeRoomRef.current !== scope) return;
        const incoming = page?.items || [];
        setMembers((prev) => (append ? mergeUniqueById(prev, incoming) : incoming));
        setMembersNextCursor(page?.nextCursor ?? null);
      } catch (err) {
        if (activeRoomRef.current !== scope) return;
        if (err.status === 401) {
          await handleSessionExpired(err.message);
          return;
        }
        // Nếu người ngoài phòng mở phòng (403/404), lỗi chính đã hiển thị ở vùng hội thoại
        if (err.status !== 403 && err.status !== 404) {
          setMembersError({
            status: err.status || 0,
            code: err.code || 'ERROR',
            message: err.message || 'Không thể tải thành viên.',
          });
        } else {
          setMembers([]);
          setMembersNextCursor(null);
        }
      } finally {
        if (activeRoomRef.current === scope) setLoadingMembers(false);
      }
    },
    [handleSessionExpired],
  );

  // Tải thông tin chi tiết phòng + thành viên khi đổi phòng đang chọn
  useEffect(() => {
    let cancelled = false;
    async function loadRoomContext() {
      setMembers([]);
      setMembersNextCursor(null);
      setMembersError(null);
      setLoadingMembers(false);
      if (!session?.accessToken || verifyingSession || !selectedGroupId) {
        setGroupDetail(null);
        setRoomError(null);
        setMembers([]);
        setMembersNextCursor(null);
        setMembersError(null);
        return;
      }

      const fallbackFromList = groups.find((g) => g.id === selectedGroupId) || null;
      setGroupDetail(fallbackFromList);
      setRoomError(null);

      if (isDemoSession) {
        setMembers([]);
        setMembersNextCursor(null);
        setMembersError(null);
        return;
      }

      try {
        const detail = await coreApi.getGroup(session.accessToken, selectedGroupId);
        if (cancelled) return;
        setGroupDetail(detail);
        await fetchMembers(session.accessToken, selectedGroupId);
      } catch (err) {
        if (cancelled) return;
        if (err.status === 401) {
          await handleSessionExpired(err.message);
          return;
        }
        setGroupDetail(null);
        setMembers([]);
        setMembersNextCursor(null);
        setRoomError({
          status: err.status || 0,
          code: err.code || 'ERROR',
          message: err.message || 'Không thể truy cập thông tin phòng.',
          requestId: err.requestId || null,
        });
      }
    }

    loadRoomContext();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.accessToken, verifyingSession, selectedGroupId, isDemoSession, fetchMembers, handleSessionExpired]);

  const membersByUserId = useMemo(() => {
    const map = new Map();
    (members || []).forEach((m) => {
      map.set(m.userId, m);
    });
    return map;
  }, [members]);

  const resolveSenderLabel = useCallback(
    (msg) =>
      resolveMessageSenderLabel(msg, {
        currentUser: session?.user || null,
        membersByUserId,
      }),
    [session?.user, membersByUserId],
  );

  const reminderEvidenceIds = useMemo(() => {
    const seen = new Set();
    const list = [];
    Object.values(reminderEvidenceById || {}).forEach((meta) => {
      (meta?.evidenceMessageIds || []).forEach((id) => {
        if (id && !seen.has(id)) {
          seen.add(id);
          list.push(id);
        }
      });
    });
    return list;
  }, [reminderEvidenceById]);

  const handleJumpToReminder = useCallback(async (reminderId) => {
    if (!reminderId) return;
    const scrollSeq = ++reminderScrollSeqRef.current;
    const element = document.getElementById(`reminder-${reminderId}`);

    if (element) {
      const completed = await scrollToTargetElement(element, {
        isCancelled: () => !isMountedRef.current || reminderScrollSeqRef.current !== scrollSeq,
      });
      if (!completed) return;
    } else if (!isMountedRef.current || reminderScrollSeqRef.current !== scrollSeq) {
      return;
    }

    setHighlightedReminderId(reminderId);
    if (reminderHighlightTimerRef.current !== null) {
      window.clearTimeout(reminderHighlightTimerRef.current);
    }
    reminderHighlightTimerRef.current = window.setTimeout(() => {
      reminderHighlightTimerRef.current = null;
      if (isMountedRef.current) {
        setHighlightedReminderId((curr) => (curr === reminderId ? null : curr));
      }
    }, 2500);
  }, []);

  const handleInspectEvidenceFromReminders = useCallback(
    (messageId) => {
      if (!selectedGroupId || !messageId) return;
      setEvidenceJumpRequest({
        groupId: selectedGroupId,
        messageId,
        nonce: Date.now() + Math.random(),
      });
    },
    [selectedGroupId],
  );

  function handleAuthenticated(newSession) {
    setSessionNotice(null);
    setHeaderNotice(null);
    saveStoredSession(newSession);
    setSession(newSession);
  }

  const handleStartDemoMode = useCallback(
    (userId = DEMO_CALENDAR_USERS[0].id) => {
      const demoSession = createDemoSession(userId);
      setSessionNotice(null);
      setHeaderNotice(
        `Đang xem bảng lịch của "${demoSession.user.displayName}" (chế độ Demo ngoại tuyến).`,
      );
      saveStoredSession(demoSession);
      setSession(demoSession);
      setGroups(getDemoGroupsForUser(demoSession.user.id));
      setGroupsNextCursor(null);
      setGroupsError(null);
      setGroupDetail(null);
      setRoomError(null);
      setMembers([]);
      setMembersNextCursor(null);
      navigateToCalendar();
    },
    [navigateToCalendar],
  );

  const handleSwitchDemoUser = useCallback(
    (userId) => {
      handleStartDemoMode(userId);
    },
    [handleStartDemoMode],
  );

  async function handleManualRefreshSession() {
    if (isDemoSession) return;
    setHeaderNotice(null);
    try {
      const refreshed = await coreApi.refreshSession();
      saveStoredSession(refreshed);
      setSession(refreshed);
      setHeaderNotice('Làm mới access token thành công.');
    } catch (err) {
      setHeaderNotice(`Không thể làm mới phiên (${err.code}): ${err.message}`);
    }
  }

  async function handleLogout() {
    if (!isDemoSession) {
      try {
        await coreApi.deleteCurrentSession();
      } catch {
        // Vẫn xóa phiên cục bộ ngay cả khi cookie đã hết hạn hoặc bị thu hồi trước đó
      }
    }
    navigateToGroup(null);
    clearAuthState('Đã đăng xuất khỏi phiên làm việc.');
  }

  async function handleCopyMyId() {
    if (!session?.user?.id) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(session.user.id);
      }
      setHeaderNotice('Đã sao chép User ID của bạn.');
      window.setTimeout(() => setHeaderNotice(null), 2000);
    } catch {
      // Bỏ qua nếu clipboard không khả dụng
    }
  }

  if (verifyingSession) {
    return (
      <main className="loading-screen">
        <div className="loading-card" role="status" aria-live="polite">
          <span className="brand-mark" aria-hidden="true">
            <BrandLogoIcon size={22} />
          </span>
          <p>Đang kiểm tra phiên đăng nhập...</p>
        </div>
      </main>
    );
  }

  if (!session?.accessToken) {
    return (
      <main>
        <AuthScreen
          onAuthenticated={handleAuthenticated}
          sessionNotice={sessionNotice}
        />
      </main>
    );
  }

  const evidenceContextForActiveRoom =
    chatEvidenceContext.groupId === selectedGroupId ? chatEvidenceContext : null;
  const userAvatarTone = getAvatarTone(session.user.id || session.user.email);
  const userAvatarInitials = getAvatarInitials(session.user.displayName || session.user.email);

  return (
    <div className="app-layout" data-testid="authenticated-app">
      <header className="topbar">
        <div className="topbar-brand">
          <button
            type="button"
            className="brand-home-btn"
            onClick={() => navigateToGroup(null)}
          >
            <span className="brand-mark" aria-hidden="true">
              <BrandLogoIcon size={18} />
            </span>
            <span>SmartSchedule</span>
          </button>
        </div>

        <div className="topbar-user">
          <div className="user-identity">
            <span
              className={`avatar avatar-md avatar-${userAvatarTone}`}
              aria-hidden="true"
            >
              {userAvatarInitials}
            </span>
            <div className="user-summary">
              <div className="user-primary-line">
                <strong data-testid="current-user-name">{session.user.displayName}</strong>
                <span className="muted small">{session.user.email}</span>
              </div>
              <div className="user-id-line">
                <span>User ID:</span>
                <code data-testid="current-user-id">{session.user.id}</code>
                <button type="button" className="link-btn icon-inline-btn" onClick={handleCopyMyId}>
                  <CopyIcon size={12} />
                  <span>Chép</span>
                </button>
              </div>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className={
                activeView === 'calendar'
                  ? 'btn btn-primary btn-sm'
                  : 'btn btn-secondary btn-sm'
              }
              onClick={navigateToCalendar}
              aria-current={activeView === 'calendar' ? 'page' : undefined}
              data-testid="topbar-calendar-btn"
            >
              <CalendarDaysIcon size={14} />
              <span>Bảng lịch</span>
            </button>
            {!isDemoSession && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleManualRefreshSession}
              >
                <RefreshCwIcon size={14} />
                <span>Làm mới phiên</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={handleLogout}
              data-testid="logout-btn"
            >
              <LogOutIcon size={14} />
              <span>Đăng xuất</span>
            </button>
          </div>
        </div>
      </header>

      {headerNotice && (
        <div className="topbar-notice" role="status" data-testid="topbar-notice">
          <InfoIcon size={15} />
          <span>{headerNotice}</span>
        </div>
      )}

      <main className="workspace-grid">
        <RoomSidebar
          token={session.accessToken}
          groups={groups}
          nextCursor={groupsNextCursor}
          loadingGroups={loadingGroups}
          groupsError={groupsError}
          selectedGroupId={selectedGroupId}
          activeView={activeView}
          onOpenCalendar={navigateToCalendar}
          todayTaskCount={calendarTodayItems.length}
          todayShortLabel={formatVietnameseDayMonth(todayIso)}
          isDemo={isDemoSession}
          onSelectGroup={navigateToGroup}
          onRefreshGroups={() => fetchMyGroups(session.accessToken)}
          onLoadMoreGroups={() =>
            fetchMyGroups(session.accessToken, { cursor: groupsNextCursor, append: true })
          }
          onGroupCreated={(created) => {
            setGroups((prev) => mergeUniqueById([created], prev));
            navigateToGroup(created.id);
          }}
          onGroupJoined={async (joinedGroupId) => {
            await fetchMyGroups(session.accessToken);
            navigateToGroup(joinedGroupId);
          }}
          onSessionExpired={handleSessionExpired}
        />

        {activeView === 'calendar' ? (
          <UserCalendarPanel
            user={session.user}
            token={isDemoSession ? null : session.accessToken}
            isDemo={isDemoSession}
            demoUsers={DEMO_CALENDAR_USERS}
            onSwitchDemoUser={handleSwitchDemoUser}
            groups={groups}
            todayIso={todayIso}
            initialDate={calendarFocusDate}
            viewerTimeZone={viewerTimeZone}
            analysisPollIntervalMs={analysisPollIntervalMs}
            itemsByDate={calendarItemsByDate}
            allItems={calendarAllItems}
            loadingReminders={loadingCalendar}
            mutating={calendarMutating}
            calendarError={calendarError}
            syncWarning={calendarSyncWarning}
            onReloadRoomReminders={reloadCalendar}
            onAddTask={addCalendarTask}
            onUpdateTask={updateCalendarTask}
            onToggleTaskDone={toggleCalendarTaskDone}
            onDeleteTask={deleteCalendarTask}
            onCreateRoomReminder={createCalendarRoomReminder}
            onRescheduleRoomReminder={rescheduleCalendarRoomReminder}
            onCancelRoomReminder={cancelCalendarRoomReminder}
            onResetDemoTasks={resetDemoCalendarTasks}
            onOpenGroup={isDemoSession ? null : navigateToGroup}
            onSessionExpired={handleSessionExpired}
          />
        ) : (
          <>
            <ChatPanel
              token={session.accessToken}
              currentUser={session.user}
              groupId={selectedGroupId}
              groupDetail={groupDetail}
              members={members}
              roomError={roomError}
              latestAnalysisRun={
                selectedGroupId ? latestAnalysisRunByGroup[selectedGroupId] || null : null
              }
              completedAnalysisRun={
                selectedGroupId ? completedAnalysisRunByGroup[selectedGroupId] || null : null
              }
              reminders={reminders}
              reminderEvidenceIds={reminderEvidenceIds}
              evidenceJumpRequest={evidenceJumpRequest}
              analysisPollIntervalMs={analysisPollIntervalMs}
              onAnalysisRunCreated={handleAnalysisRunCreated}
              onAnalysisRunUpdated={handleAnalysisRunUpdated}
              onAnalysisRunCompleted={handleAnalysisRunCompleted}
              onEvidenceContextChange={setChatEvidenceContext}
              onJumpToReminder={handleJumpToReminder}
              onOpenCalendar={navigateToCalendar}
              onGroupRenamed={(updatedGroup) => {
                setGroupDetail(updatedGroup);
                setGroups((prev) =>
                  prev.map((item) =>
                    item.id === updatedGroup.id ? { ...item, name: updatedGroup.name } : item,
                  ),
                );
                setHeaderNotice(`Đã đổi tên phòng thành "${updatedGroup.name}".`);
              }}
              isDemo={isDemoSession}
              onSessionExpired={handleSessionExpired}
            />

            {selectedGroupId && !roomError && !isDemoSession && (
              <aside className="room-side-column" aria-label="Lịch chung và thành viên phòng">
                <RemindersPanel
                  groupId={selectedGroupId}
                  myRole={groupDetail?.myRole || null}
                  reminders={reminders}
                  nextCursor={remindersNextCursor}
                  statusFilter={reminderStatusFilter}
                  loading={loadingReminders}
                  loadingMore={loadingMoreReminders}
                  error={remindersError}
                  mutatingById={reminderMutatingById}
                  mutationNoticeById={reminderMutationNoticeById}
                  mutationErrorById={reminderMutationErrorById}
                  conflictById={reminderConflictById}
                  matchedReminderId={matchedReminderId}
                  missingMatchedReminderId={missingMatchedReminderId}
                  highlightedReminderId={highlightedReminderId}
                  reminderEvidenceById={reminderEvidenceById}
                  messagesById={evidenceContextForActiveRoom?.messagesById || null}
                  resolvedEvidenceById={evidenceContextForActiveRoom?.resolvedEvidenceById || null}
                  resolvingEvidenceIds={evidenceContextForActiveRoom?.resolvingEvidenceIds || null}
                  unavailableEvidenceIds={evidenceContextForActiveRoom?.unavailableEvidenceIds || null}
                  resolveSenderLabel={resolveSenderLabel}
                  onChangeStatusFilter={setReminderStatusFilter}
                  onReloadReminders={reloadReminders}
                  onLoadMoreReminders={loadMoreReminders}
                  onInspectEvidenceMessage={handleInspectEvidenceFromReminders}
                  onRescheduleReminder={rescheduleReminder}
                  onCancelReminder={cancelReminder}
                  onRetryConflictReload={retryConflictReload}
                  onDismissConflict={dismissReminderConflict}
                  onDismissNotice={dismissReminderNotice}
                  onDismissError={dismissReminderError}
                  onOpenCalendarDate={(reminder) => {
                    const wall = extractDateKeyFromReminder(reminder);
                    navigateToCalendar(wall.valid ? wall.date : null);
                  }}
                />

                <MembersPanel
                  token={session.accessToken}
                  groupId={selectedGroupId}
                  groupDetail={groupDetail}
                  currentUserId={session.user.id}
                  members={members}
                  membersNextCursor={membersNextCursor}
                  loadingMembers={loadingMembers}
                  membersError={membersError}
                  onReloadMembers={() => fetchMembers(session.accessToken, selectedGroupId)}
                  onLoadMoreMembers={() =>
                    fetchMembers(session.accessToken, selectedGroupId, {
                      cursor: membersNextCursor,
                      append: true,
                    })
                  }
                  onOwnershipTransferred={async (_updatedMembership, targetMemberName) => {
                    const currentId = selectedGroupId;
                    if (activeRoomRef.current?.token !== roomContext.token) return;
                    setGroups((prev) =>
                      prev.map((item) => {
                        if (item.id !== currentId) return item;
                        const { inviteCode: _ignored, ...rest } = item;
                        return { ...rest, myRole: 'member' };
                      }),
                    );
                    if (activeRoomRef.current !== roomContext) return;
                    setGroupDetail((prev) => {
                      if (!prev || prev.id !== currentId) return prev;
                      const { inviteCode: _ignored, ...rest } = prev;
                      return { ...rest, myRole: 'member' };
                    });
                    setHeaderNotice(`Đã chuyển quyền chủ phòng cho ${targetMemberName}.`);
                    try {
                      const refreshedDetail = await coreApi.getGroup(session.accessToken, currentId);
                      if (activeRoomRef.current === roomContext) setGroupDetail(refreshedDetail);
                    } catch {
                      // Giữ vai trò đã cập nhật nếu chưa tải lại được phòng.
                    }
                    if (activeRoomRef.current !== roomContext) return;
                    await Promise.all([
                      fetchMembers(session.accessToken, currentId),
                      fetchMyGroups(session.accessToken),
                    ]);
                  }}
                  onMemberRemoved={async (result, removedMember) => {
                    const currentId = selectedGroupId;
                    if (result.groupDeleted) {
                      const removedName = removedMember?.displayName || 'thành viên';
                      setGroups((prev) => prev.filter((item) => item.id !== currentId));
                      setGroupDetail(null);
                      setRoomError(null);
                      setMembers([]);
                      setMembersNextCursor(null);
                      navigateToGroup(null);
                      setHeaderNotice(
                        `Đã xóa ${removedName} khỏi phòng. Vì phòng chỉ còn 1 người nên phòng đã tự động bị xóa.`,
                      );
                      await fetchMyGroups(session.accessToken);
                    } else {
                      await fetchMembers(session.accessToken, currentId);
                    }
                  }}
                  onGroupLeft={async () => {
                    const currentId = selectedGroupId;
                    const leftRoomName = groupDetail?.name || 'phòng chat';
                    setGroups((prev) => prev.filter((item) => item.id !== currentId));
                    setGroupDetail(null);
                    setRoomError(null);
                    setMembers([]);
                    setMembersNextCursor(null);
                    navigateToGroup(null);
                    setHeaderNotice(`Bạn đã rời khỏi "${leftRoomName}".`);
                    await fetchMyGroups(session.accessToken);
                  }}
                  onSessionExpired={handleSessionExpired}
                />
              </aside>
            )}
          </>
        )}
      </main>
    </div>
  );
}
