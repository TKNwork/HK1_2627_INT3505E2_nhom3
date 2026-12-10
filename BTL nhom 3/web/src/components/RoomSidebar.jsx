import React, { useState } from 'react';
import { coreApi } from '../api/client.js';
import {
  AlertCircleIcon,
  CalendarDaysIcon,
  CheckCircleIcon,
  HashIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  getAvatarInitials,
  getAvatarTone,
} from './Icons.jsx';

export default function RoomSidebar({
  token,
  groups,
  nextCursor,
  loadingGroups,
  groupsError,
  selectedGroupId,
  activeView = 'rooms',
  onOpenCalendar = null,
  todayTaskCount = 0,
  todayShortLabel = '',
  isDemo = false,
  onSelectGroup,
  onRefreshGroups,
  onLoadMoreGroups,
  onGroupCreated,
  onGroupJoined,
  onSessionExpired,
}) {
  const [newRoomName, setNewRoomName] = useState('');
  const [creating, setCreating] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [directGroupId, setDirectGroupId] = useState('');
  const [actionError, setActionError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  async function handleCreateGroup(event) {
    event.preventDefault();
    if (!newRoomName.trim()) return;
    setActionError(null);
    setActionSuccess(null);
    setCreating(true);
    try {
      const created = await coreApi.createGroup(token, { name: newRoomName });
      setNewRoomName('');
      setActionSuccess(`Đã tạo phòng "${created.name}".`);
      onGroupCreated(created);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setActionError(`${err.status ? `[${err.status}] ` : ''}${err.message}`);
    } finally {
      setCreating(false);
    }
  }

  async function handleJoinByInvite(event) {
    event.preventDefault();
    if (!inviteCode.trim()) return;
    setActionError(null);
    setActionSuccess(null);
    setJoining(true);
    try {
      const membership = await coreApi.joinGroupByInvite(token, { inviteCode });
      setInviteCode('');
      setActionSuccess('Đã tham gia phòng bằng mã mời.');
      await onGroupJoined(membership.groupId);
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setActionError(`${err.status ? `[${err.status}] ` : ''}${err.message}`);
    } finally {
      setJoining(false);
    }
  }

  function handleOpenById(event) {
    event.preventDefault();
    const trimmed = directGroupId.trim();
    if (!trimmed) return;
    setActionError(null);
    onSelectGroup(trimmed);
  }

  return (
    <aside className="sidebar" aria-label="Danh sách phòng chat">
      {onOpenCalendar && (
        <div className="sidebar-nav-section">
          <button
            type="button"
            className={
              activeView === 'calendar'
                ? 'sidebar-calendar-btn active'
                : 'sidebar-calendar-btn'
            }
            onClick={onOpenCalendar}
            aria-current={activeView === 'calendar' ? 'page' : undefined}
            data-testid="nav-my-calendar"
          >
            <span className="sidebar-calendar-icon" aria-hidden="true">
              <CalendarDaysIcon size={18} />
            </span>
            <span className="sidebar-calendar-body">
              <strong>Bảng lịch của tôi</strong>
              <span className="sidebar-calendar-sub">
                {todayShortLabel ? `Hôm nay · ${todayShortLabel}` : 'Xem lịch theo ngày'}
              </span>
            </span>
            <span className="count-pill" aria-hidden="true">
              {todayTaskCount}
            </span>
          </button>
        </div>
      )}

      <div className="sidebar-header">
        <div>
          <div className="sidebar-title-row">
            <h2>Phòng của tôi</h2>
            <span className="count-pill" aria-hidden="true">
              {groups.length}
            </span>
          </div>
          <p className="muted small">Chọn phòng để mở hội thoại</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefreshGroups}
          disabled={loadingGroups || isDemo}
          title={
            isDemo
              ? 'Chế độ Demo ngoại tuyến sử dụng danh sách phòng mẫu'
              : 'Tải lại danh sách phòng từ GET /api/v1/me/groups'
          }
        >
          <RefreshCwIcon size={13} className={loadingGroups ? 'spin-icon' : ''} />
          <span>{loadingGroups ? 'Đang tải...' : 'Làm mới'}</span>
        </button>
      </div>

      {groupsError && (
        <div className="banner banner-error" role="alert" data-testid="groups-error">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>
              <strong>Lỗi tải phòng ({groupsError.status || groupsError.code}):</strong>{' '}
              {groupsError.message}
            </div>
          </div>
        </div>
      )}

      {actionError && (
        <div className="banner banner-error" role="alert">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>{actionError}</div>
          </div>
        </div>
      )}

      {actionSuccess && (
        <div className="banner banner-success" role="status">
          <div className="banner-row">
            <CheckCircleIcon size={15} className="banner-icon" />
            <div>{actionSuccess}</div>
          </div>
        </div>
      )}

      <div className="room-list-container">
        {loadingGroups && groups.length === 0 ? (
          <p className="empty-hint">Đang tải danh sách phòng...</p>
        ) : groups.length === 0 ? (
          <p className="empty-hint" data-testid="empty-groups">
            Bạn chưa tham gia phòng nào. Hãy tạo phòng mới, nhập mã mời hoặc nhờ chủ phòng thêm bằng User ID.
          </p>
        ) : (
          <ul className="room-list" data-testid="room-list">
            {groups.map((group) => {
              const isSelected = group.id === selectedGroupId;
              const tone = getAvatarTone(group.id || group.name);
              const initials = getAvatarInitials(group.name || 'P');
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    className={isSelected ? 'room-item active' : 'room-item'}
                    onClick={() => onSelectGroup(group.id)}
                    aria-current={isSelected ? 'page' : undefined}
                    data-testid={`room-item-${group.id}`}
                  >
                    <span className={`room-avatar avatar-${tone}`} aria-hidden="true">
                      {initials}
                    </span>
                    <div className="room-item-body">
                      <div className="room-item-top">
                        <span className="room-name" title={group.name}>
                          {group.name}
                        </span>
                        <span
                          className={
                            group.myRole === 'owner' ? 'role-pill owner' : 'role-pill member'
                          }
                        >
                          {group.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'}
                        </span>
                      </div>
                      <div className="room-item-meta">ID: {group.id}</div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor && (
          <button
            type="button"
            className="btn btn-secondary btn-block btn-sm"
            onClick={onLoadMoreGroups}
            disabled={loadingGroups}
            data-testid="load-more-groups"
          >
            {loadingGroups ? 'Đang tải...' : 'Tải thêm phòng'}
          </button>
        )}
      </div>

      <div className="sidebar-actions">
        {isDemo && (
          <p className="muted small">
            Đang ở chế độ Demo ngoại tuyến. Thao tác tạo hoặc vào phòng qua API cần kết nối máy chủ.
          </p>
        )}
        <form onSubmit={handleCreateGroup} className="compact-form">
          <label className="field-label field-label-with-icon" htmlFor="create-group-name">
            <PlusIcon size={13} />
            <span>Tạo phòng mới</span>
          </label>
          <div className="inline-row">
            <input
              id="create-group-name"
              type="text"
              placeholder="Tên phòng nhóm..."
              value={newRoomName}
              disabled={isDemo}
              onChange={(e) => setNewRoomName(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isDemo || creating || !newRoomName.trim()}
            >
              {creating ? '...' : 'Tạo'}
            </button>
          </div>
        </form>

        <form onSubmit={handleJoinByInvite} className="compact-form">
          <label className="field-label field-label-with-icon" htmlFor="join-invite-code">
            <KeyRoundIcon size={13} />
            <span>Tham gia bằng mã mời</span>
          </label>
          <div className="inline-row">
            <input
              id="join-invite-code"
              type="text"
              placeholder="Nhập inviteCode..."
              value={inviteCode}
              disabled={isDemo}
              onChange={(e) => setInviteCode(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={isDemo || joining || !inviteCode.trim()}
            >
              {joining ? '...' : 'Vào'}
            </button>
          </div>
        </form>

        <form onSubmit={handleOpenById} className="compact-form">
          <label className="field-label field-label-with-icon" htmlFor="open-group-id">
            <HashIcon size={13} />
            <span>Mở phòng theo Group ID</span>
          </label>
          <div className="inline-row">
            <input
              id="open-group-id"
              type="text"
              placeholder="UUID phòng cần mở..."
              value={directGroupId}
              disabled={isDemo}
              onChange={(e) => setDirectGroupId(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={isDemo || !directGroupId.trim()}
            >
              Mở
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
