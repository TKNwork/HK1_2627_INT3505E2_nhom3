import React, { useState } from 'react';
import { coreApi } from '../api/client.js';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CopyIcon,
  InfoIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  UsersIcon,
  getAvatarInitials,
  getAvatarTone,
} from './Icons.jsx';

function formatAddMemberError(err) {
  switch (err.status) {
    case 403:
      return `Thiếu quyền chủ phòng (403 · ${err.code}): ${err.message}`;
    case 409:
      return `Thêm trùng thành viên (409 · ${err.code}): ${err.message}`;
    case 404:
      return `Không tìm thấy người dùng hoặc phòng (404 · ${err.code}): ${err.message}`;
    case 422:
      return `User ID không đúng định dạng UUID (422 · ${err.code}): ${err.message}`;
    default:
      return `Lỗi ${err.status || ''} (${err.code}): ${err.message}`;
  }
}

export default function MembersPanel({
  token,
  groupId,
  groupDetail,
  members,
  membersNextCursor,
  loadingMembers,
  membersError,
  onReloadMembers,
  onLoadMoreMembers,
  onSessionExpired,
}) {
  const [targetUserId, setTargetUserId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [addError, setAddError] = useState(null);
  const [addSuccess, setAddSuccess] = useState(null);
  const [copiedText, setCopiedText] = useState(null);

  if (!groupId) {
    return null;
  }

  const isOwner = groupDetail?.myRole === 'owner';

  async function handleCopy(label, value) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedText(`Đã chép ${label}`);
      window.setTimeout(() => setCopiedText(null), 1800);
    } catch {
      setCopiedText(null);
    }
  }

  async function handleAddMember(event) {
    event.preventDefault();
    if (!targetUserId.trim() || submitting) return;

    setSubmitting(true);
    setAddError(null);
    setAddSuccess(null);
    try {
      const created = await coreApi.addGroupMember(token, groupId, {
        userId: targetUserId,
      });
      setTargetUserId('');
      setAddSuccess(
        `Đã thêm thành viên (User ID: ${created.userId}) với vai trò ${created.role}.`,
      );
      await onReloadMembers();
    } catch (err) {
      if (err.status === 401) {
        onSessionExpired?.(err.message);
        return;
      }
      setAddError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: formatAddMemberError(err),
        requestId: err.requestId || null,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="members-panel" aria-label="Thành viên và quyền phòng">
      {isOwner && groupDetail?.inviteCode && (
        <div className="invite-box" data-testid="owner-invite-box">
          <div className="invite-box-header">
            <div className="section-heading-with-icon">
              <KeyRoundIcon size={15} />
              <strong>Mã mời phòng (Chủ phòng)</strong>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => handleCopy('mã mời', groupDetail.inviteCode)}
            >
              <CopyIcon size={12} />
              <span>Sao chép</span>
            </button>
          </div>
          <code className="mono-code">{groupDetail.inviteCode}</code>
        </div>
      )}

      {copiedText && (
        <div className="banner banner-info" role="status">
          <div className="banner-row">
            <InfoIcon size={15} className="banner-icon" />
            <div>{copiedText}</div>
          </div>
        </div>
      )}

      <div className="add-member-box">
        <div className="section-title-row">
          <div className="section-heading-with-icon">
            <PlusIcon size={15} />
            <h3>Thêm thành viên bằng User ID</h3>
          </div>
          <span className={isOwner ? 'role-pill owner' : 'role-pill member'}>
            {isOwner ? 'Chủ phòng' : 'Thành viên'}
          </span>
        </div>

        {!isOwner && (
          <p className="muted small" data-testid="non-owner-hint">
            Chỉ chủ phòng mới có quyền thêm thành viên. Nếu gửi yêu cầu khi không phải chủ phòng,
            Core sẽ từ chối với mã 403 Forbidden.
          </p>
        )}

        <form onSubmit={handleAddMember} className="stack-form compact" data-testid="add-member-form">
          <label className="field">
            <span>User ID (UUID)</span>
            <input
              type="text"
              name="targetUserId"
              placeholder="Ví dụ: bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={submitting || !targetUserId.trim()}
            data-testid="add-member-submit"
          >
            <PlusIcon size={13} />
            <span>{submitting ? 'Đang thêm...' : 'Thêm vào phòng'}</span>
          </button>
        </form>

        {addSuccess && (
          <div className="banner banner-success" role="status" data-testid="add-member-success">
            <div className="banner-row">
              <CheckCircleIcon size={15} className="banner-icon" />
              <div>{addSuccess}</div>
            </div>
          </div>
        )}

        {addError && (
          <div
            className="banner banner-error"
            role="alert"
            data-testid="add-member-error"
            data-error-status={addError.status}
            data-error-code={addError.code}
          >
            <div className="banner-row">
              <AlertCircleIcon size={15} className="banner-icon" />
              <div>
                <div>{addError.message}</div>
                {addError.requestId && (
                  <div className="banner-meta">Mã yêu cầu: {addError.requestId}</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="members-list-section">
        <div className="section-title-row">
          <div className="section-heading-with-icon">
            <UsersIcon size={15} />
            <h3>Thành viên ({members.length})</h3>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={onReloadMembers}
            disabled={loadingMembers}
          >
            <RefreshCwIcon size={12} className={loadingMembers ? 'spin-icon' : ''} />
            <span>{loadingMembers ? '...' : 'Tải lại'}</span>
          </button>
        </div>

        {membersError && (
          <div className="banner banner-error" role="alert">
            <div className="banner-row">
              <AlertCircleIcon size={15} className="banner-icon" />
              <div>
                Lỗi tải thành viên ({membersError.status || membersError.code}): {membersError.message}
              </div>
            </div>
          </div>
        )}

        {loadingMembers && members.length === 0 ? (
          <p className="empty-hint">Đang tải danh sách thành viên...</p>
        ) : (
          <ul className="members-list" data-testid="members-list">
            {members.map((member) => {
              const memberName = member.displayName || 'Người dùng ứng dụng';
              const memberTone = getAvatarTone(member.userId || memberName);
              const memberInitials = getAvatarInitials(memberName);
              return (
                <li key={member.id} className="member-item">
                  <div className="member-main">
                    <div className="member-identity">
                      <span
                        className={`avatar avatar-sm avatar-${memberTone}`}
                        aria-hidden="true"
                      >
                        {memberInitials}
                      </span>
                      <strong>{memberName}</strong>
                    </div>
                    <span
                      className={
                        member.role === 'owner' ? 'role-pill owner' : 'role-pill member'
                      }
                    >
                      {member.role === 'owner' ? 'Chủ phòng' : 'Thành viên'}
                    </span>
                  </div>
                  <div className="member-sub">
                    <code className="mono-small">{member.userId}</code>
                    <button
                      type="button"
                      className="link-btn icon-inline-btn"
                      onClick={() => handleCopy('User ID', member.userId)}
                    >
                      <CopyIcon size={11} />
                      <span>Chép ID</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {membersNextCursor && (
          <button
            type="button"
            className="btn btn-secondary btn-block btn-sm"
            onClick={onLoadMoreMembers}
            disabled={loadingMembers}
          >
            {loadingMembers ? 'Đang tải...' : 'Tải thêm thành viên'}
          </button>
        )}
      </div>
    </section>
  );
}
