import React, { useCallback, useEffect, useState } from 'react';
import {
  coreApi,
  loadStoredSession,
  saveStoredSession,
} from './api/client.js';
import AuthScreen from './components/AuthScreen.jsx';
import RoomSidebar from './components/RoomSidebar.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import MembersPanel from './components/MembersPanel.jsx';

export function parseGroupIdFromPath(pathname = window.location.pathname) {
  const match = /^\/groups\/([^/]+)\/?$/.exec(pathname || '');
  return match ? decodeURIComponent(match[1]) : null;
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
  const [groupDetail, setGroupDetail] = useState(null);
  const [roomError, setRoomError] = useState(null);

  const [members, setMembers] = useState([]);
  const [membersNextCursor, setMembersNextCursor] = useState(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [membersError, setMembersError] = useState(null);

  const [headerNotice, setHeaderNotice] = useState(null);
  const [latestAnalysisRunByGroup, setLatestAnalysisRunByGroup] = useState({});
  const [completedAnalysisRunByGroup, setCompletedAnalysisRunByGroup] = useState({});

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
    if (notice) {
      setSessionNotice(notice);
    }
  }, []);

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
      onAnalysisRunCompletedProp?.(completedRun);
    },
    [onAnalysisRunCompletedProp],
  );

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

  // Đồng bộ URL history popstate
  useEffect(() => {
    function onPopState() {
      setSelectedGroupId(parseGroupIdFromPath(window.location.pathname));
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateToGroup = useCallback((nextGroupId) => {
    const normalized = nextGroupId || null;
    setSelectedGroupId(normalized);
    const targetPath = normalized ? `/groups/${encodeURIComponent(normalized)}` : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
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
    [handleSessionExpired],
  );

  // Tải danh sách phòng ngay khi có accessToken
  useEffect(() => {
    if (!session?.accessToken || verifyingSession) return;
    fetchMyGroups(session.accessToken);
  }, [session?.accessToken, verifyingSession, fetchMyGroups]);

  const fetchMembers = useCallback(
    async (activeToken, activeGroupId, { cursor = null, append = false } = {}) => {
      if (!activeToken || !activeGroupId) return;
      setLoadingMembers(true);
      setMembersError(null);
      try {
        const page = await coreApi.listGroupMembers(activeToken, activeGroupId, {
          cursor,
          limit: 50,
        });
        const incoming = page?.items || [];
        setMembers((prev) => (append ? mergeUniqueById(prev, incoming) : incoming));
        setMembersNextCursor(page?.nextCursor ?? null);
      } catch (err) {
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
        setLoadingMembers(false);
      }
    },
    [handleSessionExpired],
  );

  // Tải thông tin chi tiết phòng + thành viên khi đổi phòng đang chọn
  useEffect(() => {
    let cancelled = false;
    async function loadRoomContext() {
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
  }, [session?.accessToken, verifyingSession, selectedGroupId, fetchMembers, handleSessionExpired]);

  function handleAuthenticated(newSession) {
    setSessionNotice(null);
    setHeaderNotice(null);
    saveStoredSession(newSession);
    setSession(newSession);
  }

  async function handleManualRefreshSession() {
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
    try {
      await coreApi.deleteCurrentSession();
    } catch {
      // Vẫn xóa phiên cục bộ ngay cả khi cookie đã hết hạn hoặc bị thu hồi trước đó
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
        <p>Đang kiểm tra phiên đăng nhập...</p>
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

  return (
    <div className="app-layout" data-testid="authenticated-app">
      <header className="topbar">
        <div className="topbar-brand">
          <button
            type="button"
            className="brand-home-btn"
            onClick={() => navigateToGroup(null)}
          >
            SmartSchedule
          </button>
          <span className="topbar-tag">Web · Tuần 13</span>
        </div>

        <div className="topbar-user">
          <div className="user-summary">
            <strong data-testid="current-user-name">{session.user.displayName}</strong>
            <span className="muted small">{session.user.email}</span>
            <div className="user-id-line">
              <span>User ID:</span>
              <code data-testid="current-user-id">{session.user.id}</code>
              <button type="button" className="link-btn" onClick={handleCopyMyId}>
                Chép
              </button>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleManualRefreshSession}
            >
              Làm mới phiên
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={handleLogout}
              data-testid="logout-btn"
            >
              Đăng xuất
            </button>
          </div>
        </div>
      </header>

      {headerNotice && (
        <div className="topbar-notice" role="status">
          {headerNotice}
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
          analysisPollIntervalMs={analysisPollIntervalMs}
          onAnalysisRunCreated={handleAnalysisRunCreated}
          onAnalysisRunUpdated={handleAnalysisRunUpdated}
          onAnalysisRunCompleted={handleAnalysisRunCompleted}
          onSessionExpired={handleSessionExpired}
        />

        {selectedGroupId && !roomError && (
          <MembersPanel
            token={session.accessToken}
            groupId={selectedGroupId}
            groupDetail={groupDetail}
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
            onSessionExpired={handleSessionExpired}
          />
        )}
      </main>
    </div>
  );
}
