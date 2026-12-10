import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  addDaysPlainDate,
  addMonthsPlainDate,
  buildMonthGrid,
  formatPlainDateIso,
  formatRelativeDayLabel,
  formatVietnameseFullDate,
  formatVietnameseMonthYear,
  formatVietnameseShortDate,
  getDayOfWeekIso,
  getWeekdayHeaderLabels,
  isValidPlainDateIso,
  parsePlainDate,
} from '../utils/calendarDate.js';
import { computeReminderSchedule } from '../utils/reminderFormat.js';
import CalendarAiFromChatPanel from './CalendarAiFromChatPanel.jsx';
import CalendarManualForm from './CalendarManualForm.jsx';
import ReminderCancelDialog from './ReminderCancelDialog.jsx';
import ReminderEditForm from './ReminderEditForm.jsx';
import {
  AlertCircleIcon,
  BellIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EditIcon,
  FlagIcon,
  GlobeIcon,
  MapPinIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  TrashIcon,
  UserIcon,
  UsersIcon,
  getAvatarInitials,
  getAvatarTone,
} from './Icons.jsx';

const CATEGORY_META = Object.freeze({
  personal: { label: 'Cá nhân', tone: 'teal' },
  meeting: { label: 'Họp nhóm', tone: 'sky' },
  deadline: { label: 'Hạn nộp', tone: 'amber' },
  room_reminder: { label: 'Lịch phòng · Tự tạo', tone: 'indigo' },
  ai_room_reminder: { label: 'Lịch AI', tone: 'ai' },
});

const PRIORITY_META = Object.freeze({
  high: { label: 'Ưu tiên cao', tone: 'high' },
  medium: { label: 'Trung bình', tone: 'medium' },
  low: { label: 'Thấp', tone: 'low' },
});

const WEEKDAY_HEADERS = getWeekdayHeaderLabels();

function getCategoryIcon(category) {
  switch (category) {
    case 'meeting':
      return <UsersIcon size={12} />;
    case 'deadline':
      return <FlagIcon size={12} />;
    case 'ai_room_reminder':
      return <SparklesIcon size={12} />;
    case 'room_reminder':
      return <CalendarClockIcon size={12} />;
    default:
      return <UserIcon size={12} />;
  }
}

function matchesDayFilter(item, filter) {
  if (filter === 'todo') {
    return !item.done && item.status !== 'cancelled';
  }
  if (filter === 'done') {
    return Boolean(item.done);
  }
  if (filter === 'manual') {
    return item.source !== 'room_reminder' || item.origin === 'manual';
  }
  if (filter === 'ai') {
    return item.source === 'room_reminder' && item.origin === 'ai';
  }
  if (filter === 'room') {
    return item.source === 'room_reminder';
  }
  return true;
}

export default function UserCalendarPanel({
  user,
  token = null,
  isDemo = false,
  demoUsers = [],
  onSwitchDemoUser = null,
  groups = [],
  todayIso,
  initialDate = null,
  viewerTimeZone = null,
  analysisPollIntervalMs,
  itemsByDate = new Map(),
  allItems = [],
  loadingReminders = false,
  mutating = false,
  calendarError = null,
  syncWarning = null,
  onReloadRoomReminders = null,
  onAddTask = null,
  onUpdateTask = null,
  onToggleTaskDone = null,
  onDeleteTask = null,
  onCreateRoomReminder = null,
  onRescheduleRoomReminder = null,
  onCancelRoomReminder = null,
  onResetDemoTasks = null,
  onOpenGroup = null,
  onSessionExpired = null,
}) {
  const effectiveInitialDate =
    initialDate && isValidPlainDateIso(initialDate) ? initialDate : todayIso;
  const initialParsed =
    parsePlainDate(effectiveInitialDate) || { year: 2026, month: 12, day: 11, iso: todayIso };

  const [selectedDate, setSelectedDate] = useState(effectiveInitialDate);
  const [focusedDate, setFocusedDate] = useState(effectiveInitialDate);
  const [viewYear, setViewYear] = useState(initialParsed.year);
  const [viewMonth, setViewMonth] = useState(initialParsed.month);
  const [dayFilter, setDayFilter] = useState('all');
  const [groupFilter, setGroupFilter] = useState('all');

  const [showAddForm, setShowAddForm] = useState(false);
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState(null);
  const [editingReminderId, setEditingReminderId] = useState(null);
  const [cancelReminderTarget, setCancelReminderTarget] = useState(null);
  const [highlightedItemId, setHighlightedItemId] = useState(null);

  const [actionStatus, setActionStatus] = useState(null);
  const [actionError, setActionError] = useState(null);

  const gridRef = useRef(null);
  const pendingFocusDateRef = useRef(null);

  const dateJumpId = useId();
  const groupFilterId = useId();

  // Khi đổi user, đưa lựa chọn về ngày hôm nay (hoặc initialDate) của user mới
  useEffect(() => {
    const targetIso = initialDate && isValidPlainDateIso(initialDate) ? initialDate : todayIso;
    const parsed = parsePlainDate(targetIso);
    setSelectedDate(targetIso);
    setFocusedDate(targetIso);
    if (parsed) {
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    }
    setDayFilter('all');
    setGroupFilter('all');
    setShowAddForm(false);
    setShowAiPanel(false);
    setEditingTaskId(null);
    setEditingReminderId(null);
    setCancelReminderTarget(null);
    setHighlightedItemId(null);
    setActionStatus(null);
    setActionError(null);
  }, [user?.id, todayIso, initialDate]);

  // Di chuyển focus thực trên DOM sau khi React render xong ô ngày đích (cho spatial-navigation)
  useEffect(() => {
    const targetIso = pendingFocusDateRef.current;
    if (!targetIso || !gridRef.current) return;
    pendingFocusDateRef.current = null;
    const selector = `button[data-calendar-date="${targetIso}"]`;
    const targetBtn = gridRef.current.querySelector(selector);
    if (targetBtn && typeof targetBtn.focus === 'function') {
      targetBtn.focus();
      if (typeof targetBtn.scrollIntoView === 'function') {
        targetBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }, [focusedDate, viewYear, viewMonth]);

  const selectDateAndSyncMonth = useCallback((targetIso, { moveFocus = false } = {}) => {
    const parsed = parsePlainDate(targetIso);
    if (!parsed) return;
    setSelectedDate(parsed.iso);
    setFocusedDate(parsed.iso);
    setViewYear(parsed.year);
    setViewMonth(parsed.month);
    if (moveFocus) {
      pendingFocusDateRef.current = parsed.iso;
    }
  }, []);

  const stepMonth = useCallback(
    (delta) => {
      const anchorIso = formatPlainDateIso({ year: viewYear, month: viewMonth, day: 1 });
      const shiftedIso = addMonthsPlainDate(anchorIso, delta);
      const parsed = parsePlainDate(shiftedIso);
      if (!parsed) return;
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
      const nextFocused = formatPlainDateIso({ year: parsed.year, month: parsed.month, day: 1 });
      setFocusedDate(nextFocused);
    },
    [viewYear, viewMonth],
  );

  const monthCells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
  const monthWeeks = useMemo(() => {
    const rows = [];
    for (let i = 0; i < monthCells.length; i += 7) {
      rows.push(monthCells.slice(i, i + 7));
    }
    return rows;
  }, [monthCells]);

  // Giữ roving tabindex nằm trong lưới 42 ô đang hiển thị
  useEffect(() => {
    if (!monthCells.some((cell) => cell.iso === focusedDate)) {
      const preferred =
        monthCells.find((cell) => cell.iso === selectedDate) ||
        monthCells.find((cell) => cell.inCurrentMonth) ||
        monthCells[0];
      if (preferred) {
        setFocusedDate(preferred.iso);
      }
    }
  }, [monthCells, focusedDate, selectedDate]);

  const handleGridKeyDown = useCallback((event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    const rawTarget =
      typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
    if (!(rawTarget instanceof Element)) return;

    if (rawTarget.matches(':read-write, select, input[type="range"], [role="slider"]')) {
      return;
    }

    const currentDate = rawTarget.getAttribute('data-calendar-date');
    if (!currentDate || !isValidPlainDateIso(currentDate)) {
      return;
    }

    let nextDate = null;
    switch (event.key) {
      case 'ArrowLeft':
        nextDate = addDaysPlainDate(currentDate, -1);
        break;
      case 'ArrowRight':
        nextDate = addDaysPlainDate(currentDate, 1);
        break;
      case 'ArrowUp':
        nextDate = addDaysPlainDate(currentDate, -7);
        break;
      case 'ArrowDown':
        nextDate = addDaysPlainDate(currentDate, 7);
        break;
      case 'Home': {
        const dow = getDayOfWeekIso(currentDate);
        nextDate = addDaysPlainDate(currentDate, -(dow - 1));
        break;
      }
      case 'End': {
        const dow = getDayOfWeekIso(currentDate);
        nextDate = addDaysPlainDate(currentDate, 7 - dow);
        break;
      }
      case 'PageUp':
        nextDate = addMonthsPlainDate(currentDate, -1);
        break;
      case 'PageDown':
        nextDate = addMonthsPlainDate(currentDate, 1);
        break;
      default:
        return;
    }

    const parsed = parsePlainDate(nextDate);
    if (!parsed) return;

    event.preventDefault();
    pendingFocusDateRef.current = parsed.iso;
    setFocusedDate(parsed.iso);
    setViewYear(parsed.year);
    setViewMonth(parsed.month);
  }, []);

  const scopedItems = useMemo(() => {
    if (groupFilter === 'all') return allItems;
    if (groupFilter === 'personal') {
      return allItems.filter((item) => item.source !== 'room_reminder');
    }
    return allItems.filter((item) => item.groupId === groupFilter);
  }, [allItems, groupFilter]);

  const scopedItemsByDate = useMemo(() => {
    if (groupFilter === 'all') return itemsByDate;
    const map = new Map();
    scopedItems.forEach((item) => {
      if (!item?.date) return;
      const list = map.get(item.date);
      if (list) list.push(item);
      else map.set(item.date, [item]);
    });
    return map;
  }, [groupFilter, itemsByDate, scopedItems]);

  const todayTasks = scopedItemsByDate.get(todayIso) || [];
  const todayDoneCount = todayTasks.filter((item) => item.done).length;
  const todayPendingCount = todayTasks.filter(
    (item) => !item.done && item.status !== 'cancelled',
  ).length;

  const visibleMonthPrefix = `${String(viewYear).padStart(4, '0')}-${String(viewMonth).padStart(2, '0')}-`;
  const monthTaskCount = useMemo(
    () => scopedItems.filter((item) => String(item.date || '').startsWith(visibleMonthPrefix)).length,
    [scopedItems, visibleMonthPrefix],
  );

  const selectedDayTasks = scopedItemsByDate.get(selectedDate) || [];
  const filteredDayTasks = useMemo(
    () => selectedDayTasks.filter((item) => matchesDayFilter(item, dayFilter)),
    [selectedDayTasks, dayFilter],
  );

  const isViewingToday = selectedDate === todayIso;
  const relativeSelectedLabel = formatRelativeDayLabel(selectedDate, todayIso);
  const userAvatarTone = getAvatarTone(user?.id || user?.email || 'user');
  const userAvatarInitials = getAvatarInitials(user?.displayName || user?.email || 'U');

  function handleOpenAddForm() {
    setActionError(null);
    setEditingTaskId(null);
    setShowAddForm(true);
  }

  async function handleSubmitNewPersonal(payload) {
    const created = await onAddTask?.(payload);
    if (created) {
      setShowAddForm(false);
      setDayFilter('all');
      selectDateAndSyncMonth(created.date);
      setHighlightedItemId(created.id);
      setActionError(null);
      setActionStatus(
        `Đã thêm "${created.title}" vào ${formatVietnameseShortDate(created.date)} lúc ${created.time}.`,
      );
    }
  }

  async function handleSubmitEditPersonal(taskId, payload) {
    const updated = await onUpdateTask?.(taskId, payload);
    if (updated) {
      setEditingTaskId(null);
      selectDateAndSyncMonth(updated.date);
      setHighlightedItemId(updated.id);
      setActionError(null);
      setActionStatus(
        `Đã cập nhật "${updated.title}" (${formatVietnameseShortDate(updated.date)} lúc ${updated.time}).`,
      );
    }
  }

  async function handleSubmitNewRoomReminder(payload) {
    const { groupId, ...body } = payload;
    const res = await onCreateRoomReminder?.(groupId, body);
    if (res?.reminder) {
      setShowAddForm(false);
      setDayFilter('all');
      const targetDate = res.calendarItem?.date || selectedDate;
      selectDateAndSyncMonth(targetDate);
      if (res.calendarItem?.id) {
        setHighlightedItemId(res.calendarItem.id);
      }
      setActionError(null);
      setActionStatus(
        `Đã tạo lịch chung "${res.reminder.title}" cho nhóm và phát nhắc tự động.`,
      );
    }
  }

  async function handleToggleDone(taskId) {
    setActionError(null);
    try {
      await onToggleTaskDone?.(taskId);
    } catch (err) {
      setActionError(err?.message || 'Không thể cập nhật trạng thái hoàn thành.');
    }
  }

  async function handleDelete(taskId) {
    setActionError(null);
    try {
      await onDeleteTask?.(taskId);
      if (editingTaskId === taskId) {
        setEditingTaskId(null);
      }
      setActionStatus('Đã xóa công việc khỏi bảng lịch.');
    } catch (err) {
      setActionError(err?.message || 'Không thể xóa công việc.');
    }
  }

  async function handleRescheduleRoomReminder(item, startsAt) {
    setActionError(null);
    try {
      const res = await onRescheduleRoomReminder?.(item, startsAt);
      if (res?.reminder) {
        setEditingReminderId(null);
        const schedule = computeReminderSchedule(res.reminder);
        setActionStatus(
          `Đã đổi giờ lịch "${res.reminder.title}" sang ${schedule.meetingDateTime} (v${res.reminder.version}).`,
        );
      }
    } catch (err) {
      setEditingReminderId(null);
      setActionError(
        err?.status === 412
          ? 'Phiên bản lịch trên máy chủ vừa thay đổi (412). Bảng lịch đã được đồng bộ lại bản mới nhất, vui lòng kiểm tra và thao tác lại.'
          : err?.message || 'Không thể đổi giờ lịch phòng.',
      );
    }
  }

  async function handleConfirmCancelReminder(targetReminder) {
    setCancelReminderTarget(null);
    if (!targetReminder?.calendarItem) return;
    setActionError(null);
    try {
      const res = await onCancelRoomReminder?.(targetReminder.calendarItem);
      if (res?.reminder) {
        setEditingReminderId(null);
        setActionStatus(
          `Đã hủy lịch "${res.reminder.title}" (v${res.reminder.version}) cho toàn nhóm.`,
        );
      }
    } catch (err) {
      setActionError(
        err?.status === 412
          ? 'Phiên bản lịch trên máy chủ vừa thay đổi (412). Bảng lịch đã được đồng bộ lại bản mới nhất.'
          : err?.message || 'Không thể hủy lịch phòng.',
      );
    }
  }

  async function handleAiScheduled({ reminderId }) {
    const synced = await onReloadRoomReminders?.();
    const matched = synced?.roomReminderItems?.find(
      (item) => item.reminderId === reminderId,
    );
    if (matched) {
      setGroupFilter('all');
      setDayFilter('all');
      selectDateAndSyncMonth(matched.date);
      setHighlightedItemId(matched.id);
      setActionError(null);
      setActionStatus(
        `AI đã chốt lịch "${matched.title}" vào ${formatVietnameseShortDate(matched.date)} lúc ${matched.time} (${matched.groupName}).`,
      );
    }
  }

  function handleResetDemo() {
    onResetDemoTasks?.();
    setActionError(null);
    setActionStatus(`Đã khôi phục lịch mẫu riêng của ${user?.displayName || 'tài khoản này'}.`);
  }

  return (
    <section
      className="calendar-panel"
      aria-label="Bảng lịch cá nhân của người dùng"
      data-testid="user-calendar-panel"
      data-user-id={user?.id || ''}
    >
      {/* Banner thông tin ngày hôm nay & bộ điều hướng nhanh */}
      <div className="calendar-hero" data-testid="calendar-today-banner">
        <div className="calendar-hero-top">
          <div className="calendar-hero-date-block">
            <div className="calendar-today-eyebrow">
              <SparklesIcon size={13} />
              <span>Hôm nay</span>
              {isDemo && <span className="calendar-demo-pill">Chế độ Demo</span>}
            </div>
            <h2 className="calendar-today-heading" data-testid="calendar-today-date">
              {formatVietnameseFullDate(todayIso)}
            </h2>
            <div className="calendar-hero-meta">
              <span className="calendar-user-chip" data-testid="calendar-owner-badge">
                <span className={`avatar avatar-sm avatar-${userAvatarTone}`} aria-hidden="true">
                  {userAvatarInitials}
                </span>
                <span>
                  Lịch của <strong>{user?.displayName || 'Người dùng'}</strong>
                </span>
                <span className="muted">({user?.email})</span>
              </span>
              {viewerTimeZone && (
                <span className="calendar-tz-chip">
                  <GlobeIcon size={13} />
                  <span>{viewerTimeZone}</span>
                </span>
              )}
            </div>
          </div>

          <div className="calendar-hero-metrics" aria-label="Tổng quan công việc hôm nay">
            <div className="calendar-metric-box">
              <span className="calendar-metric-value" data-testid="calendar-today-total">
                {todayTasks.length}
              </span>
              <span className="calendar-metric-label">Việc hôm nay</span>
            </div>
            <div className="calendar-metric-box">
              <span className="calendar-metric-value" data-testid="calendar-today-pending">
                {todayPendingCount}
              </span>
              <span className="calendar-metric-label">Cần làm</span>
            </div>
            <div className="calendar-metric-box">
              <span className="calendar-metric-value" data-testid="calendar-today-done">
                {todayDoneCount}
              </span>
              <span className="calendar-metric-label">Đã xong</span>
            </div>
            <div className="calendar-metric-box">
              <span className="calendar-metric-value">{monthTaskCount}</span>
              <span className="calendar-metric-label">Trong tháng {viewMonth}</span>
            </div>
          </div>
        </div>

        <div className="calendar-hero-controls">
          <div className="calendar-date-jump-group">
            <label htmlFor={dateJumpId} className="field-label field-label-with-icon">
              <CalendarDaysIcon size={13} />
              <span>Đi tới ngày</span>
            </label>
            <input
              id={dateJumpId}
              type="date"
              value={selectedDate}
              onChange={(e) => {
                if (isValidPlainDateIso(e.target.value)) {
                  selectDateAndSyncMonth(e.target.value);
                }
              }}
              data-testid="calendar-date-picker"
              aria-label="Đi tới ngày bất kỳ"
            />
          </div>

          {!isDemo && groups.length > 0 && (
            <div className="calendar-date-jump-group">
              <label htmlFor={groupFilterId} className="field-label field-label-with-icon">
                <UsersIcon size={13} />
                <span>Nguồn lịch</span>
              </label>
              <select
                id={groupFilterId}
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                data-testid="calendar-group-filter"
              >
                <option value="all">Tất cả lịch</option>
                <option value="personal">Chỉ lịch cá nhân</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    Nhóm: {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="calendar-hero-buttons">
            <button
              type="button"
              className={isViewingToday ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
              onClick={() => selectDateAndSyncMonth(todayIso)}
              disabled={isViewingToday}
              data-testid="calendar-jump-today"
            >
              <CalendarDaysIcon size={14} />
              <span>Về hôm nay ({formatVietnameseShortDate(todayIso).split(', ')[1]})</span>
            </button>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleOpenAddForm}
              data-testid="calendar-hero-create-btn"
            >
              <PlusIcon size={14} />
              <span>Tự tạo lịch</span>
            </button>

            <button
              type="button"
              className={showAiPanel ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              aria-expanded={showAiPanel}
              onClick={() => setShowAiPanel((prev) => !prev)}
              data-testid="calendar-toggle-ai-panel-btn"
            >
              <SparklesIcon size={14} />
              <span>{showAiPanel ? 'Ẩn Lịch AI' : 'Lịch AI từ nhóm chat'}</span>
            </button>

            {!isDemo && onReloadRoomReminders && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onReloadRoomReminders}
                disabled={loadingReminders}
                data-testid="calendar-sync-rooms-btn"
              >
                <RefreshCwIcon size={14} className={loadingReminders ? 'spin-icon' : ''} />
                <span>{loadingReminders ? 'Đang đồng bộ...' : 'Đồng bộ lịch'}</span>
              </button>
            )}

            {isDemo && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleResetDemo}
                data-testid="calendar-reset-demo-btn"
              >
                <RotateCcwIcon size={14} />
                <span>Khôi phục lịch mẫu</span>
              </button>
            )}
          </div>
        </div>

        {isDemo && demoUsers.length > 0 && onSwitchDemoUser && (
          <div className="demo-switcher-bar" data-testid="demo-user-switcher">
            <span className="demo-switcher-label">
              Đổi user để xem bảng lịch riêng từng người:
            </span>
            <div className="demo-switcher-chips">
              {demoUsers.map((candidate) => {
                const isCurrent = candidate.id === user?.id;
                const candidateTone = getAvatarTone(candidate.id);
                const candidateInitials = getAvatarInitials(candidate.displayName);
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    aria-pressed={isCurrent}
                    className={isCurrent ? 'demo-user-btn active' : 'demo-user-btn'}
                    onClick={() => onSwitchDemoUser(candidate.id)}
                    data-testid={`demo-switch-user-${candidate.id}`}
                  >
                    <span className={`avatar avatar-sm avatar-${candidateTone}`} aria-hidden="true">
                      {candidateInitials}
                    </span>
                    <span>Xem lịch: {candidate.displayName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {showAiPanel && (
        <CalendarAiFromChatPanel
          token={token}
          currentUser={user}
          isDemo={isDemo}
          groups={groups}
          analysisPollIntervalMs={analysisPollIntervalMs}
          onAiScheduled={handleAiScheduled}
          onOpenGroup={onOpenGroup}
          onSwitchToManual={() => {
            setShowAiPanel(false);
            handleOpenAddForm();
          }}
          onSessionExpired={onSessionExpired}
          onClose={() => setShowAiPanel(false)}
        />
      )}

      {calendarError && (
        <div className="banner banner-error" role="alert" data-testid="calendar-load-error">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>
              Chưa tải được dữ liệu lịch ({calendarError.status || 'Mạng'} · {calendarError.code}):{' '}
              {calendarError.message}
            </div>
          </div>
          {onReloadRoomReminders && (
            <div className="ai-run-actions">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={onReloadRoomReminders}
              >
                Thử tải lại
              </button>
            </div>
          )}
        </div>
      )}

      {syncWarning && (
        <div className="banner banner-warning" role="status">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>{syncWarning}</div>
          </div>
        </div>
      )}

      {actionError && (
        <div className="banner banner-error" role="alert" data-testid="calendar-action-error">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>{actionError}</div>
          </div>
        </div>
      )}

      {actionStatus && (
        <div
          className="banner banner-success"
          role="status"
          aria-live="polite"
          data-testid="calendar-action-status"
        >
          <div className="banner-row">
            <CheckCircleIcon size={15} className="banner-icon" />
            <div>{actionStatus}</div>
          </div>
        </div>
      )}

      {/* Vùng làm việc chính: Bảng lịch tháng (trái) + Chi tiết công việc theo ngày (phải) */}
      <div className="calendar-workspace">
        <section className="calendar-grid-card" aria-label="Lịch tháng">
          <header className="calendar-month-header">
            <div className="calendar-month-title-group">
              <h3 data-testid="calendar-month-label">
                {formatVietnameseMonthYear(viewYear, viewMonth)}
              </h3>
              <span className="muted small">
                {monthTaskCount > 0
                  ? `${monthTaskCount} công việc & lịch hẹn`
                  : 'Chưa có công việc trong tháng này'}
              </span>
            </div>

            <div className="calendar-month-nav">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => stepMonth(-1)}
                aria-label="Tháng trước"
                data-testid="calendar-prev-month"
              >
                <ChevronLeftIcon size={14} />
                <span>Tháng trước</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => selectDateAndSyncMonth(todayIso)}
                data-testid="calendar-month-today"
              >
                Hôm nay
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => stepMonth(1)}
                aria-label="Tháng sau"
                data-testid="calendar-next-month"
              >
                <span>Tháng sau</span>
                <ChevronRightIcon size={14} />
              </button>
            </div>
          </header>

          <div
            ref={gridRef}
            className="calendar-grid"
            role="grid"
            aria-label="Bảng lịch tháng"
            data-testid="calendar-month-grid"
            onKeyDown={handleGridKeyDown}
          >
            <div className="calendar-weekdays" role="row">
              {WEEKDAY_HEADERS.map((label, idx) => (
                <div
                  key={label}
                  role="columnheader"
                  className={idx >= 5 ? 'calendar-weekday weekend' : 'calendar-weekday'}
                >
                  {label}
                </div>
              ))}
            </div>

            {monthWeeks.map((week, weekIdx) => (
              <div key={week[0]?.iso || weekIdx} className="calendar-week-row" role="row">
                {week.map((cell) => {
                  const dayTasks = scopedItemsByDate.get(cell.iso) || [];
                  const isToday = cell.iso === todayIso;
                  const isSelected = cell.iso === selectedDate;
                  const isFocused = cell.iso === focusedDate;
                  const pendingCount = dayTasks.filter(
                    (t) => !t.done && t.status !== 'cancelled',
                  ).length;
                  const previewTasks = dayTasks.slice(0, 2);
                  const overflowCount = Math.max(0, dayTasks.length - previewTasks.length);

                  const cellAriaLabel = [
                    formatVietnameseFullDate(cell.iso),
                    isToday ? 'hôm nay' : null,
                    dayTasks.length > 0 ? `${dayTasks.length} công việc` : 'không có công việc',
                  ]
                    .filter(Boolean)
                    .join(', ');

                  return (
                    <div
                      key={cell.iso}
                      role="gridcell"
                      aria-selected={isSelected}
                      className="calendar-gridcell"
                    >
                      <button
                        type="button"
                        data-calendar-date={cell.iso}
                        data-testid={`calendar-day-${cell.iso}`}
                        aria-label={cellAriaLabel}
                        aria-selected={isSelected}
                        aria-current={isToday ? 'date' : undefined}
                        tabIndex={isFocused ? 0 : -1}
                        onClick={() => selectDateAndSyncMonth(cell.iso)}
                        className={[
                          'calendar-day-cell',
                          cell.inCurrentMonth ? 'in-month' : 'out-month',
                          isToday ? 'today' : '',
                          isSelected ? 'selected' : '',
                          cell.dayOfWeek >= 6 ? 'weekend' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <div className="calendar-day-top">
                          <span className="calendar-day-num">{cell.day}</span>
                          {isToday && <span className="calendar-today-tag">Nay</span>}
                          {dayTasks.length > 0 && (
                            <span
                              className={
                                pendingCount > 0
                                  ? 'calendar-day-count pending'
                                  : 'calendar-day-count done'
                              }
                            >
                              {dayTasks.length}
                            </span>
                          )}
                        </div>

                        <div className="calendar-day-events" aria-hidden="true">
                          {previewTasks.map((task) => {
                            const catTone = CATEGORY_META[task.category]?.tone || 'teal';
                            return (
                              <span
                                key={task.id}
                                className={[
                                  'calendar-event-chip',
                                  `tone-${catTone}`,
                                  task.done || task.status === 'cancelled' ? 'muted-chip' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                              >
                                <span className="calendar-event-time">{task.time}</span>
                                <span className="calendar-event-title">{task.title}</span>
                              </span>
                            );
                          })}
                          {overflowCount > 0 && (
                            <span className="calendar-event-more">+{overflowCount} việc nữa</span>
                          )}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="calendar-legend" aria-hidden="true">
            <span className="legend-item">
              <span className="legend-dot tone-teal" />
              <span>Cá nhân</span>
            </span>
            <span className="legend-item">
              <span className="legend-dot tone-sky" />
              <span>Họp nhóm</span>
            </span>
            <span className="legend-item">
              <span className="legend-dot tone-amber" />
              <span>Hạn nộp</span>
            </span>
            <span className="legend-item">
              <span className="legend-dot tone-indigo" />
              <span>Lịch phòng · Tự tạo</span>
            </span>
            <span className="legend-item">
              <span className="legend-dot tone-ai" />
              <span>Lịch AI (Nhóm chat)</span>
            </span>
          </div>
        </section>

        {/* Bảng chi tiết công việc của ngày đang chọn */}
        <section
          className="calendar-agenda-card"
          aria-label="Chi tiết công việc trong ngày"
          data-testid="calendar-day-agenda"
        >
          <header className="calendar-agenda-header">
            <div className="calendar-agenda-title-block">
              <div className="calendar-agenda-badges">
                <span
                  className={isViewingToday ? 'relative-day-pill today' : 'relative-day-pill'}
                  data-testid="calendar-selected-relative"
                >
                  {relativeSelectedLabel}
                </span>
                <span className="muted small">
                  {selectedDayTasks.length} mục trong ngày
                </span>
              </div>
              <h3 className="calendar-selected-heading" data-testid="calendar-selected-date">
                {formatVietnameseFullDate(selectedDate)}
              </h3>
            </div>

            <div className="calendar-agenda-nav">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => selectDateAndSyncMonth(addDaysPlainDate(selectedDate, -1))}
                data-testid="calendar-prev-day"
              >
                <ChevronLeftIcon size={13} />
                <span>Ngày trước</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => selectDateAndSyncMonth(addDaysPlainDate(selectedDate, 1))}
                data-testid="calendar-next-day"
              >
                <span>Ngày sau</span>
                <ChevronRightIcon size={13} />
              </button>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                aria-expanded={showAddForm}
                onClick={() => {
                  if (showAddForm) {
                    setShowAddForm(false);
                  } else {
                    handleOpenAddForm();
                  }
                }}
                data-testid="calendar-toggle-add-task"
              >
                <PlusIcon size={13} />
                <span>{showAddForm ? 'Đóng form' : 'Thêm việc'}</span>
              </button>
            </div>
          </header>

          {/* Bộ lọc công việc trong ngày */}
          <div className="calendar-filter-strip" role="group" aria-label="Lọc công việc theo trạng thái">
            {[
              { id: 'all', label: `Tất cả (${selectedDayTasks.length})` },
              {
                id: 'todo',
                label: `Cần làm (${selectedDayTasks.filter((t) => !t.done && t.status !== 'cancelled').length})`,
              },
              {
                id: 'done',
                label: `Đã xong (${selectedDayTasks.filter((t) => t.done).length})`,
              },
              {
                id: 'manual',
                label: `Tự tạo (${selectedDayTasks.filter((t) => matchesDayFilter(t, 'manual')).length})`,
              },
              {
                id: 'ai',
                label: `Lịch AI (${selectedDayTasks.filter((t) => matchesDayFilter(t, 'ai')).length})`,
              },
              {
                id: 'room',
                label: `Lịch phòng (${selectedDayTasks.filter((t) => t.source === 'room_reminder').length})`,
              },
            ].map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={dayFilter === option.id}
                className={dayFilter === option.id ? 'chip-btn active' : 'chip-btn'}
                onClick={() => setDayFilter(option.id)}
                data-testid={`calendar-filter-${option.id}`}
              >
                {option.label}
              </button>
            ))}
          </div>

          {showAddForm && (
            <CalendarManualForm
              mode="create"
              defaultDate={selectedDate}
              viewerTimeZone={viewerTimeZone || 'Asia/Ho_Chi_Minh'}
              isDemo={isDemo}
              groups={groups}
              submitting={mutating}
              onSubmitPersonal={handleSubmitNewPersonal}
              onSubmitRoomReminder={handleSubmitNewRoomReminder}
              onCancel={() => setShowAddForm(false)}
            />
          )}

          <div className="calendar-agenda-body">
            {filteredDayTasks.length === 0 ? (
              <div className="calendar-agenda-empty" data-testid="calendar-agenda-empty">
                <CalendarDaysIcon size={28} />
                <p>
                  {selectedDayTasks.length === 0
                    ? `Không có công việc nào vào ${formatVietnameseShortDate(selectedDate)}.`
                    : 'Không có công việc nào khớp bộ lọc đang chọn.'}
                </p>
                {selectedDayTasks.length === 0 && !showAddForm && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleOpenAddForm}
                  >
                    <PlusIcon size={14} />
                    <span>Thêm công việc vào ngày này</span>
                  </button>
                )}
              </div>
            ) : (
              <ul className="calendar-agenda-list" data-testid="calendar-agenda-list">
                {filteredDayTasks.map((item) => {
                  const catInfo = CATEGORY_META[item.category] || CATEGORY_META.personal;
                  const priInfo = PRIORITY_META[item.priority] || PRIORITY_META.medium;
                  const isRoomReminder = item.source === 'room_reminder';
                  const isAiReminder = isRoomReminder && item.origin === 'ai';
                  const isCancelled = item.status === 'cancelled';
                  const isOwnerOfRoom = isRoomReminder && item.myRole === 'owner' && !isDemo;
                  const isEditingThisTask = !isRoomReminder && editingTaskId === item.id;
                  const isEditingThisReminder =
                    isOwnerOfRoom && !isCancelled && editingReminderId === item.reminderId;
                  const isHighlighted = highlightedItemId === item.id;
                  const evidenceCount = Array.isArray(item.evidenceMessageIds)
                    ? item.evidenceMessageIds.length
                    : 0;

                  return (
                    <li
                      key={item.id}
                      data-testid={`calendar-task-${item.id}`}
                      data-origin={isRoomReminder ? item.origin || 'ai' : 'manual'}
                      className={[
                        'calendar-task-card',
                        item.done ? 'is-done' : '',
                        isCancelled ? 'is-cancelled' : '',
                        isRoomReminder ? 'is-room-reminder' : '',
                        isAiReminder ? 'is-ai-reminder' : '',
                        isHighlighted ? 'is-highlighted' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <div className="calendar-task-time-col">
                        <ClockIcon size={13} />
                        <span className="calendar-task-time">{item.time}</span>
                      </div>

                      <div className="calendar-task-main">
                        <div className="calendar-task-top">
                          <div className="calendar-task-title-row">
                            {!isRoomReminder && (
                              <button
                                type="button"
                                className={
                                  item.done
                                    ? 'calendar-check-btn checked'
                                    : 'calendar-check-btn'
                                }
                                aria-label={
                                  item.done
                                    ? `Đánh dấu chưa xong: ${item.title}`
                                    : `Đánh dấu hoàn thành: ${item.title}`
                                }
                                aria-pressed={Boolean(item.done)}
                                onClick={() => void handleToggleDone(item.id)}
                                data-testid={`calendar-task-toggle-${item.id}`}
                              >
                                {item.done && <CheckIcon size={12} />}
                              </button>
                            )}
                            <h4 className="calendar-task-title">{item.title}</h4>
                          </div>

                          <div className="calendar-task-badges">
                            <span className={`calendar-cat-pill tone-${catInfo.tone}`}>
                              {getCategoryIcon(item.category)}
                              <span>{catInfo.label}</span>
                            </span>
                            {isRoomReminder ? (
                              <>
                                <span
                                  className={`reminder-status-pill ${isCancelled ? 'cancelled' : 'active'}`}
                                >
                                  {isCancelled ? 'Đã hủy' : 'Đang hoạt động'}
                                </span>
                                {item.version && (
                                  <span className="version-badge">v{item.version}</span>
                                )}
                              </>
                            ) : (
                              <span className={`calendar-priority-pill priority-${priInfo.tone}`}>
                                {priInfo.label}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="calendar-task-meta">
                          {item.groupName && (
                            <span className="calendar-meta-item">
                              <UsersIcon size={12} />
                              <span>{item.groupName}</span>
                            </span>
                          )}
                          {item.leadLabel && (
                            <span className="calendar-meta-item">
                              <BellIcon size={12} />
                              <span>Nhắc {item.leadLabel.toLowerCase()}</span>
                            </span>
                          )}
                          {item.location && (
                            <span className="calendar-meta-item">
                              <MapPinIcon size={12} />
                              <span>{item.location}</span>
                            </span>
                          )}
                          {isAiReminder && evidenceCount > 0 && (
                            <span className="calendar-meta-item">
                              <MessageSquareIcon size={12} />
                              <span>{evidenceCount} tin căn cứ</span>
                            </span>
                          )}
                        </div>

                        {item.note && <p className="calendar-task-note">{item.note}</p>}

                        <div className="calendar-task-actions">
                          {isRoomReminder && item.groupId && onOpenGroup && (
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => onOpenGroup(item.groupId)}
                              data-testid={`calendar-open-group-${item.groupId}`}
                            >
                              Mở phòng chat →
                            </button>
                          )}

                          {isOwnerOfRoom && !isCancelled && (
                            <>
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() =>
                                  setEditingReminderId((curr) =>
                                    curr === item.reminderId ? null : item.reminderId,
                                  )
                                }
                                data-testid={`calendar-reminder-edit-${item.reminderId}`}
                              >
                                <EditIcon size={12} />
                                <span>{isEditingThisReminder ? 'Ẩn đổi giờ' : 'Đổi giờ'}</span>
                              </button>
                              <button
                                type="button"
                                className="link-btn calendar-delete-btn"
                                onClick={() =>
                                  setCancelReminderTarget({
                                    id: item.reminderId,
                                    groupId: item.groupId,
                                    title: item.title,
                                    startsAt: item.startsAt,
                                    timezone: item.timezone,
                                    location: item.location,
                                    leadMinutes: item.leadMinutes,
                                    status: item.status,
                                    version: item.version,
                                    calendarItem: item,
                                  })
                                }
                                data-testid={`calendar-reminder-cancel-${item.reminderId}`}
                              >
                                <TrashIcon size={12} />
                                <span>Hủy lịch</span>
                              </button>
                            </>
                          )}

                          {!isRoomReminder && onUpdateTask && (
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => {
                                setShowAddForm(false);
                                setEditingTaskId((curr) => (curr === item.id ? null : item.id));
                              }}
                              data-testid={`calendar-task-edit-${item.id}`}
                            >
                              <EditIcon size={12} />
                              <span>{isEditingThisTask ? 'Đóng sửa' : 'Sửa'}</span>
                            </button>
                          )}

                          {!isRoomReminder && onDeleteTask && (
                            <button
                              type="button"
                              className="link-btn calendar-delete-btn"
                              onClick={() => void handleDelete(item.id)}
                              data-testid={`calendar-task-delete-${item.id}`}
                            >
                              <TrashIcon size={12} />
                              <span>Xóa</span>
                            </button>
                          )}
                        </div>

                        {isEditingThisTask && (
                          <div className="calendar-inline-edit-wrap">
                            <CalendarManualForm
                              mode="edit"
                              initialItem={item}
                              defaultDate={item.date}
                              viewerTimeZone={viewerTimeZone || 'Asia/Ho_Chi_Minh'}
                              isDemo={isDemo}
                              groups={groups}
                              submitting={mutating}
                              onSubmitPersonal={(patch) =>
                                handleSubmitEditPersonal(item.id, patch)
                              }
                              onCancel={() => setEditingTaskId(null)}
                            />
                          </div>
                        )}

                        {isEditingThisReminder && (
                          <div className="calendar-inline-edit-wrap">
                            <ReminderEditForm
                              formId={`calendar-reminder-edit-form-${item.reminderId}`}
                              reminder={{
                                id: item.reminderId,
                                groupId: item.groupId,
                                title: item.title,
                                startsAt: item.startsAt,
                                timezone: item.timezone,
                                location: item.location,
                                leadMinutes: item.leadMinutes,
                                status: item.status,
                                version: item.version,
                              }}
                              submitting={mutating}
                              onSubmit={(startsAt) =>
                                handleRescheduleRoomReminder(item, startsAt)
                              }
                              onCancel={() => setEditingReminderId(null)}
                            />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {!isDemo && (
        <ReminderCancelDialog
          reminder={cancelReminderTarget}
          onClose={() => setCancelReminderTarget(null)}
          onConfirm={handleConfirmCancelReminder}
        />
      )}
    </section>
  );
}
