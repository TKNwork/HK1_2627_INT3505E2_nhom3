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
  FlagIcon,
  GlobeIcon,
  MapPinIcon,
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
  room_reminder: { label: 'Lịch phòng', tone: 'indigo' },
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
  if (filter === 'room') {
    return item.source === 'room_reminder';
  }
  return true;
}

export default function UserCalendarPanel({
  user,
  isDemo = false,
  demoUsers = [],
  onSwitchDemoUser = null,
  todayIso,
  viewerTimeZone = null,
  itemsByDate = new Map(),
  allItems = [],
  loadingReminders = false,
  syncWarning = null,
  onReloadRoomReminders = null,
  onAddTask = null,
  onToggleTaskDone = null,
  onDeleteTask = null,
  onResetDemoTasks = null,
  onOpenGroup = null,
}) {
  const initialParsed = parsePlainDate(todayIso) || { year: 2026, month: 12, day: 11, iso: todayIso };

  const [selectedDate, setSelectedDate] = useState(todayIso);
  const [focusedDate, setFocusedDate] = useState(todayIso);
  const [viewYear, setViewYear] = useState(initialParsed.year);
  const [viewMonth, setViewMonth] = useState(initialParsed.month);
  const [dayFilter, setDayFilter] = useState('all');

  const [showAddForm, setShowAddForm] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskTime, setTaskTime] = useState('09:00');
  const [taskCategory, setTaskCategory] = useState('personal');
  const [taskPriority, setTaskPriority] = useState('medium');
  const [taskLocation, setTaskLocation] = useState('');
  const [taskNote, setTaskNote] = useState('');
  const [formError, setFormError] = useState(null);
  const [actionStatus, setActionStatus] = useState(null);

  const gridRef = useRef(null);
  const pendingFocusDateRef = useRef(null);
  const titleInputRef = useRef(null);

  const titleInputId = useId();
  const timeInputId = useId();
  const categorySelectId = useId();
  const prioritySelectId = useId();
  const locationInputId = useId();
  const noteInputId = useId();
  const dateJumpId = useId();

  // Khi đổi user, đưa lựa chọn về ngày hôm nay của user mới
  useEffect(() => {
    const parsed = parsePlainDate(todayIso);
    setSelectedDate(todayIso);
    setFocusedDate(todayIso);
    if (parsed) {
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    }
    setDayFilter('all');
    setShowAddForm(false);
    setFormError(null);
    setActionStatus(null);
  }, [user?.id, todayIso]);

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

  const stepMonth = useCallback((delta) => {
    const anchorIso = formatPlainDateIso({ year: viewYear, month: viewMonth, day: 1 });
    const shiftedIso = addMonthsPlainDate(anchorIso, delta);
    const parsed = parsePlainDate(shiftedIso);
    if (!parsed) return;
    setViewYear(parsed.year);
    setViewMonth(parsed.month);
    const nextFocused = formatPlainDateIso({ year: parsed.year, month: parsed.month, day: 1 });
    setFocusedDate(nextFocused);
  }, [viewYear, viewMonth]);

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
      const preferred = monthCells.find((cell) => cell.iso === selectedDate)
        || monthCells.find((cell) => cell.inCurrentMonth)
        || monthCells[0];
      if (preferred) {
        setFocusedDate(preferred.iso);
      }
    }
  }, [monthCells, focusedDate, selectedDate]);

  const handleGridKeyDown = useCallback(
    (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }

      const rawTarget = typeof event.composedPath === 'function'
        ? event.composedPath()[0]
        : event.target;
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
    },
    [],
  );

  const todayTasks = itemsByDate.get(todayIso) || [];
  const todayDoneCount = todayTasks.filter((item) => item.done).length;
  const todayPendingCount = todayTasks.filter(
    (item) => !item.done && item.status !== 'cancelled',
  ).length;

  const visibleMonthPrefix = `${String(viewYear).padStart(4, '0')}-${String(viewMonth).padStart(2, '0')}-`;
  const monthTaskCount = useMemo(
    () => allItems.filter((item) => String(item.date || '').startsWith(visibleMonthPrefix)).length,
    [allItems, visibleMonthPrefix],
  );

  const selectedDayTasks = itemsByDate.get(selectedDate) || [];
  const filteredDayTasks = useMemo(
    () => selectedDayTasks.filter((item) => matchesDayFilter(item, dayFilter)),
    [selectedDayTasks, dayFilter],
  );

  const isViewingToday = selectedDate === todayIso;
  const relativeSelectedLabel = formatRelativeDayLabel(selectedDate, todayIso);
  const userAvatarTone = getAvatarTone(user?.id || user?.email || 'user');
  const userAvatarInitials = getAvatarInitials(user?.displayName || user?.email || 'U');

  function handleOpenAddForm() {
    setFormError(null);
    setShowAddForm(true);
    window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 0);
  }

  function handleAddSubmit(event) {
    event.preventDefault();
    const trimmed = taskTitle.trim();
    if (!trimmed) {
      setFormError('Vui lòng nhập tên công việc.');
      titleInputRef.current?.focus();
      return;
    }

    const created = onAddTask?.({
      date: selectedDate,
      time: taskTime || '09:00',
      title: trimmed,
      category: taskCategory,
      priority: taskPriority,
      location: taskLocation,
      note: taskNote,
    });

    if (created) {
      setTaskTitle('');
      setTaskTime('09:00');
      setTaskLocation('');
      setTaskNote('');
      setFormError(null);
      setShowAddForm(false);
      setDayFilter('all');
      setActionStatus(
        `Đã thêm "${created.title}" vào ${formatVietnameseShortDate(selectedDate)} lúc ${created.time}.`,
      );
    }
  }

  function handleResetDemo() {
    onResetDemoTasks?.();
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

            {!isDemo && onReloadRoomReminders && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onReloadRoomReminders}
                disabled={loadingReminders}
                data-testid="calendar-sync-rooms-btn"
              >
                <RefreshCwIcon size={14} className={loadingReminders ? 'spin-icon' : ''} />
                <span>{loadingReminders ? 'Đang đồng bộ...' : 'Đồng bộ lịch phòng'}</span>
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleResetDemo}
              data-testid="calendar-reset-demo-btn"
            >
              <RotateCcwIcon size={14} />
              <span>Khôi phục lịch mẫu</span>
            </button>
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

      {syncWarning && (
        <div className="banner banner-warning" role="status">
          <div className="banner-row">
            <AlertCircleIcon size={15} className="banner-icon" />
            <div>{syncWarning}</div>
          </div>
        </div>
      )}

      {actionStatus && (
        <div className="banner banner-success" role="status" aria-live="polite" data-testid="calendar-action-status">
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
                  const dayTasks = itemsByDate.get(cell.iso) || [];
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
              <span>Lịch phòng (@AI)</span>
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
                    setFormError(null);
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
            <form
              className="calendar-add-form"
              onSubmit={handleAddSubmit}
              noValidate
              data-testid="calendar-add-task-form"
            >
              <div className="calendar-add-form-title">
                Thêm công việc cho <strong>{formatVietnameseShortDate(selectedDate)}</strong>
              </div>

              {formError && (
                <div className="banner banner-error" role="alert">
                  <div className="banner-row">
                    <AlertCircleIcon size={15} className="banner-icon" />
                    <div>{formError}</div>
                  </div>
                </div>
              )}

              <label className="field" htmlFor={titleInputId}>
                <span>Tên công việc</span>
                <input
                  ref={titleInputRef}
                  id={titleInputId}
                  type="text"
                  placeholder="Ví dụ: Họp review sprint, nộp báo cáo..."
                  value={taskTitle}
                  aria-invalid={Boolean(formError)}
                  onChange={(e) => {
                    setTaskTitle(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  data-testid="calendar-task-title-input"
                />
              </label>

              <div className="calendar-form-row">
                <label className="field" htmlFor={timeInputId}>
                  <span>Giờ bắt đầu</span>
                  <input
                    id={timeInputId}
                    type="time"
                    value={taskTime}
                    onChange={(e) => setTaskTime(e.target.value)}
                    data-testid="calendar-task-time-input"
                  />
                </label>

                <label className="field" htmlFor={categorySelectId}>
                  <span>Phân loại</span>
                  <select
                    id={categorySelectId}
                    value={taskCategory}
                    onChange={(e) => setTaskCategory(e.target.value)}
                    data-testid="calendar-task-category-select"
                  >
                    <option value="personal">Công việc cá nhân</option>
                    <option value="meeting">Họp nhóm</option>
                    <option value="deadline">Hạn nộp</option>
                  </select>
                </label>

                <label className="field" htmlFor={prioritySelectId}>
                  <span>Mức ưu tiên</span>
                  <select
                    id={prioritySelectId}
                    value={taskPriority}
                    onChange={(e) => setTaskPriority(e.target.value)}
                    data-testid="calendar-task-priority-select"
                  >
                    <option value="high">Ưu tiên cao</option>
                    <option value="medium">Trung bình</option>
                    <option value="low">Thấp</option>
                  </select>
                </label>
              </div>

              <div className="calendar-form-row two-col">
                <label className="field" htmlFor={locationInputId}>
                  <span>Địa điểm (tùy chọn)</span>
                  <input
                    id={locationInputId}
                    type="text"
                    placeholder="Phòng họp hoặc link Meet..."
                    value={taskLocation}
                    onChange={(e) => setTaskLocation(e.target.value)}
                    data-testid="calendar-task-location-input"
                  />
                </label>

                <label className="field" htmlFor={noteInputId}>
                  <span>Ghi chú (tùy chọn)</span>
                  <input
                    id={noteInputId}
                    type="text"
                    placeholder="Chi tiết cần chuẩn bị..."
                    value={taskNote}
                    onChange={(e) => setTaskNote(e.target.value)}
                    data-testid="calendar-task-note-input"
                  />
                </label>
              </div>

              <div className="calendar-add-form-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setShowAddForm(false);
                    setFormError(null);
                  }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  data-testid="calendar-task-submit-btn"
                >
                  <PlusIcon size={14} />
                  <span>Lưu vào lịch</span>
                </button>
              </div>
            </form>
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
                  const isCancelled = item.status === 'cancelled';

                  return (
                    <li
                      key={item.id}
                      data-testid={`calendar-task-${item.id}`}
                      className={[
                        'calendar-task-card',
                        item.done ? 'is-done' : '',
                        isCancelled ? 'is-cancelled' : '',
                        isRoomReminder ? 'is-room-reminder' : '',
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
                                onClick={() => onToggleTaskDone?.(item.id)}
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
                              <span
                                className={`reminder-status-pill ${isCancelled ? 'cancelled' : 'active'}`}
                              >
                                {isCancelled ? 'Đã hủy' : 'Đang hoạt động'}
                              </span>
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
                          {!isRoomReminder && onDeleteTask && (
                            <button
                              type="button"
                              className="link-btn calendar-delete-btn"
                              onClick={() => onDeleteTask(item.id)}
                              data-testid={`calendar-task-delete-${item.id}`}
                            >
                              <TrashIcon size={12} />
                              <span>Xóa</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
