import React, { useState } from 'react';
import { coreApi } from '../api/client.js';

export default function RoomSidebar({
  token,
  groups,
  nextCursor,
  loadingGroups,
  groupsError,
  selectedGroupId,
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
      <div className="sidebar-header">
        <div>
          <h2>Phòng của tôi</h2>
          <p className="muted small">Chọn phòng để mở hội thoại</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefreshGroups}
          disabled={loadingGroups}
          title="Tải lại danh sách phòng từ GET /api/v1/me/groups"
        >
          {loadingGroups ? 'Đang tải...' : 'Làm mới'}
        </button>
      </div>

      {groupsError && (
        <div className="banner banner-error" role="alert" data-testid="groups-error">
          <div>
            <strong>Lỗi tải phòng ({groupsError.status || groupsError.code}):</strong>{' '}
            {groupsError.message}
          </div>
        </div>
      )}

      {actionError && (
        <div className="banner banner-error" role="alert">
          {actionError}
        </div>
      )}

      {actionSuccess && (
        <div className="banner banner-success" role="status">
          {actionSuccess}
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
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    className={isSelected ? 'room-item active' : 'room-item'}
                    onClick={() => onSelectGroup(group.id)}
                    aria-current={isSelected ? 'page' : undefined}
                    data-testid={`room-item-${group.id}`}
                  >
                    <div className="room-item-top">
                      <span className="room-name">{group.name}</span>
                      <span
                        className={
                          group.myRole === 'owner' ? 'role-pill owner' : 'role-pill member'
                        }
                      >
                        {group.myRole === 'owner' ? 'Chủ phòng' : 'Thành viên'}
                      </span>
                    </div>
                    <div className="room-item-meta">ID: {group.id}</div>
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
        <form onSubmit={handleCreateGroup} className="compact-form">
          <label className="field-label" htmlFor="create-group-name">
            Tạo phòng mới
          </label>
          <div className="inline-row">
            <input
              id="create-group-name"
              type="text"
              placeholder="Tên phòng nhóm..."
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={creating || !newRoomName.trim()}
            >
              {creating ? '...' : 'Tạo'}
            </button>
          </div>
        </form>

        <form onSubmit={handleJoinByInvite} className="compact-form">
          <label className="field-label" htmlFor="join-invite-code">
            Tham gia bằng mã mời
          </label>
          <div className="inline-row">
            <input
              id="join-invite-code"
              type="text"
              placeholder="Nhập inviteCode..."
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={joining || !inviteCode.trim()}
            >
              {joining ? '...' : 'Vào'}
            </button>
          </div>
        </form>

        <form onSubmit={handleOpenById} className="compact-form">
          <label className="field-label" htmlFor="open-group-id">
            Mở phòng theo Group ID
          </label>
          <div className="inline-row">
            <input
              id="open-group-id"
              type="text"
              placeholder="UUID phòng cần mở..."
              value={directGroupId}
              onChange={(e) => setDirectGroupId(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              disabled={!directGroupId.trim()}
            >
              Mở
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
