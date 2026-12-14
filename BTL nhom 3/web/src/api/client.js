/**
 * HTTP client cho SmartSchedule Web.
 * Luôn gọi đường dẫn tương đối /api/v1/... qua proxy Vite hoặc Gateway.
 */

import { canonicalizeIanaTimeZone } from '../utils/reminderFormat.js';

const API_BASE = '/api/v1';
const SESSION_STORAGE_KEY = 'smartschedule.session.v1';
const AI_MENTION_PATTERN = /(?:^|[\s([{"'“‘])@ai(?=$|[\s,:;!?)\]}"'”’\u2026]|\.(?=$|\s))/iu;
const ANALYSIS_RUN_PATH_PATTERN = /^\/api\/v1\/groups\/([^/]+)\/analysis-runs\/([^/]+)\/?$/;
const REMINDER_ETAG_PATTERN = /^"v([1-9][0-9]*)"$/;
const ISO_DATETIME_WITH_OFFSET_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export const ANALYSIS_RUN_PENDING_STATUSES = Object.freeze(['queued', 'processing']);
export const ANALYSIS_RUN_TERMINAL_STATUSES = Object.freeze(['completed', 'failed']);
export const ANALYSIS_RUN_OUTCOMES = Object.freeze([
  'scheduled',
  'needs_clarification',
  'no_action',
]);
export const REMINDER_STATUSES = Object.freeze(['active', 'cancelled']);
export const CALENDAR_CATEGORIES = Object.freeze(['personal', 'meeting', 'deadline']);
export const CALENDAR_PRIORITIES = Object.freeze(['high', 'medium', 'low']);
export const CALENDAR_ORIGINS = Object.freeze(['ai', 'manual']);
const PLAIN_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PLAIN_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function formatReminderETag(version) {
  const numericVersion = Number(version);
  if (!Number.isInteger(numericVersion) || numericVersion < 1) {
    throw new ApiRequestError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Phiên bản lịch (Reminder.version) không hợp lệ để tạo header If-Match.',
    });
  }
  return `"v${numericVersion}"`;
}

export function parseReminderETag(etag) {
  if (typeof etag !== 'string') return null;
  const match = REMINDER_ETAG_PATTERN.exec(etag.trim());
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function hasExplicitDateTimeOffset(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!ISO_DATETIME_WITH_OFFSET_PATTERN.test(trimmed)) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

export function isAnalysisRunPending(status) {
  return status === 'queued' || status === 'processing';
}

export function isAnalysisRunTerminal(status) {
  return status === 'completed' || status === 'failed';
}

export function isAbortError(err) {
  return Boolean(err && err.name === 'AbortError');
}

export function resolveAnalysisRunLocation(location) {
  const raw = typeof location === 'string' ? location.trim() : '';
  if (!raw || raw.startsWith('//')) {
    throw new ApiRequestError({
      status: 422,
      code: 'INVALID_LOCATION',
      message: 'Đường dẫn Location của lần phân tích không hợp lệ.',
    });
  }

  let parsedUrl;
  try {
    if (raw.startsWith(`${API_BASE}/`)) {
      parsedUrl = new URL(raw, 'http://localhost');
    } else if (raw.startsWith('/groups/')) {
      parsedUrl = new URL(`${API_BASE}${raw}`, 'http://localhost');
    } else if (/^https?:\/\//i.test(raw)) {
      parsedUrl = new URL(raw);
      const currentOrigin =
        typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : null;
      if (currentOrigin && parsedUrl.origin !== currentOrigin) {
        throw new ApiRequestError({
          status: 422,
          code: 'INVALID_LOCATION',
          message: 'Location trỏ sang nguồn khác nên bị từ chối để bảo vệ phiên đăng nhập.',
        });
      }
    } else {
      throw new ApiRequestError({
        status: 422,
        code: 'INVALID_LOCATION',
        message: 'Đường dẫn Location của lần phân tích không hợp lệ.',
      });
    }
  } catch (err) {
    if (err instanceof ApiRequestError) throw err;
    throw new ApiRequestError({
      status: 422,
      code: 'INVALID_LOCATION',
      message: 'Không thể phân tích đường dẫn Location của lần phân tích.',
      cause: err,
    });
  }

  const match = ANALYSIS_RUN_PATH_PATTERN.exec(parsedUrl.pathname);
  if (!match) {
    throw new ApiRequestError({
      status: 422,
      code: 'INVALID_LOCATION',
      message: 'Location không trỏ đúng tài nguyên analysis-runs.',
    });
  }

  let groupId;
  let runId;
  try {
    groupId = decodeURIComponent(match[1]);
    runId = decodeURIComponent(match[2]);
  } catch (err) {
    throw new ApiRequestError({
      status: 422,
      code: 'INVALID_LOCATION',
      message: 'Location chứa tham số mã hóa không hợp lệ.',
      cause: err,
    });
  }

  const normalizedPathname = parsedUrl.pathname.endsWith('/')
    ? parsedUrl.pathname.slice(0, -1)
    : parsedUrl.pathname;
  const search = parsedUrl.search || '';

  return {
    apiPath: `${normalizedPathname.slice(API_BASE.length)}${search}`,
    location: `${normalizedPathname}${search}`,
    groupId,
    runId,
  };
}

export function normalizeAnalysisRun(data, context = {}) {
  if (!data || typeof data !== 'object') {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Phản hồi trạng thái phân tích AI không đúng định dạng JSON.',
    });
  }

  const normalizedId = typeof data.id === 'string' ? data.id.trim() : '';
  const status = typeof data.status === 'string' ? data.status.trim() : '';

  if (!normalizedId || (!isAnalysisRunPending(status) && !isAnalysisRunTerminal(status))) {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Phản hồi trạng thái phân tích AI thiếu id hoặc status hợp lệ.',
    });
  }

  const rawOutcome = typeof data.outcome === 'string' ? data.outcome.trim() : null;
  if (status === 'completed' && !ANALYSIS_RUN_OUTCOMES.includes(rawOutcome)) {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Lần phân tích hoàn tất nhưng thiếu outcome hợp lệ từ máy chủ.',
    });
  }

  const evidenceMessageIds = Array.isArray(data.evidenceMessageIds)
    ? data.evidenceMessageIds.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : [];

  return {
    id: normalizedId,
    runId: normalizedId,
    groupId: context.groupId ?? null,
    location: context.location ?? null,
    status,
    outcome: rawOutcome,
    evidenceMessageIds,
    reminderId:
      typeof data.reminderId === 'string' && data.reminderId.trim()
        ? data.reminderId.trim()
        : null,
    question:
      typeof data.question === 'string' && data.question.trim() ? data.question.trim() : null,
    errorCode:
      typeof data.errorCode === 'string' && data.errorCode.trim() ? data.errorCode.trim() : null,
  };
}

export function normalizeReminder(data) {
  if (!data || typeof data !== 'object') {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Phản hồi lịch nhắc từ máy chủ không đúng định dạng JSON.',
    });
  }

  const id = typeof data.id === 'string' ? data.id.trim() : '';
  const groupId = typeof data.groupId === 'string' ? data.groupId.trim() : '';
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const startsAt = typeof data.startsAt === 'string' ? data.startsAt.trim() : '';
  const timezone = typeof data.timezone === 'string' ? data.timezone.trim() : '';
  const status = typeof data.status === 'string' ? data.status.trim() : '';
  const leadMinutes = Number(data.leadMinutes);
  const version = Number(data.version);

  if (
    !id ||
    !groupId ||
    !title ||
    !startsAt ||
    !timezone ||
    !REMINDER_STATUSES.includes(status) ||
    !Number.isInteger(leadMinutes) ||
    leadMinutes < 0 ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Dữ liệu lịch nhắc từ máy chủ thiếu trường bắt buộc hoặc sai định dạng.',
    });
  }

  const location =
    typeof data.location === 'string' && data.location.trim().length > 0
      ? data.location.trim()
      : null;

  return {
    id,
    groupId,
    title,
    startsAt,
    timezone,
    location,
    leadMinutes,
    status,
    version,
  };
}

export function normalizeCalendarEvent(data) {
  if (!data || typeof data !== 'object') {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Dữ liệu lịch cá nhân từ máy chủ không đúng định dạng JSON.',
    });
  }

  const id = typeof data.id === 'string' ? data.id.trim() : '';
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const date = typeof data.date === 'string' ? data.date.trim() : '';
  const time = typeof data.time === 'string' ? data.time.trim() : '';
  const timezone = typeof data.timezone === 'string' ? data.timezone.trim() : '';
  const category = typeof data.category === 'string' ? data.category.trim() : '';
  const priority = typeof data.priority === 'string' ? data.priority.trim() : '';
  const leadMinutes = Number(data.leadMinutes);

  if (
    !id ||
    !title ||
    !PLAIN_DATE_PATTERN.test(date) ||
    !PLAIN_TIME_PATTERN.test(time) ||
    !timezone ||
    !CALENDAR_CATEGORIES.includes(category) ||
    !CALENDAR_PRIORITIES.includes(priority) ||
    typeof data.done !== 'boolean' ||
    !Number.isInteger(leadMinutes) ||
    leadMinutes < 0
  ) {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Sự kiện lịch cá nhân từ máy chủ thiếu trường bắt buộc hoặc sai định dạng.',
    });
  }

  return {
    id,
    source: 'manual',
    title,
    date,
    time,
    timezone,
    category,
    priority,
    done: data.done,
    location:
      typeof data.location === 'string' && data.location.trim().length > 0
        ? data.location.trim()
        : null,
    note:
      typeof data.note === 'string' && data.note.trim().length > 0
        ? data.note.trim()
        : null,
    leadMinutes,
    groupId:
      typeof data.groupId === 'string' && data.groupId.trim().length > 0
        ? data.groupId.trim()
        : null,
    groupName:
      typeof data.groupName === 'string' && data.groupName.trim().length > 0
        ? data.groupName.trim()
        : null,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : null,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
  };
}

export function normalizeCalendarRoomReminder(data) {
  const base = normalizeReminder(data);
  const groupName = typeof data.groupName === 'string' ? data.groupName.trim() : '';
  const myRole = data.myRole === 'owner' || data.myRole === 'member' ? data.myRole : null;
  const origin = typeof data.origin === 'string' ? data.origin.trim() : '';

  if (!groupName || !myRole || !CALENDAR_ORIGINS.includes(origin)) {
    throw new ApiRequestError({
      status: 502,
      code: 'INVALID_RESPONSE',
      message: 'Dữ liệu lịch chung trên bảng lịch thiếu groupName, myRole hoặc origin hợp lệ.',
    });
  }

  const evidenceMessageIds = Array.isArray(data.evidenceMessageIds)
    ? data.evidenceMessageIds.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : [];

  return {
    ...base,
    groupName,
    myRole,
    origin,
    analysisRunId:
      typeof data.analysisRunId === 'string' && data.analysisRunId.trim().length > 0
        ? data.analysisRunId.trim()
        : null,
    evidenceMessageIds,
  };
}

export function hasAiMention(text) {
  if (typeof text !== 'string') return false;
  return AI_MENTION_PATTERN.test(text);
}

export function createIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `ai-${globalThis.crypto.randomUUID()}`;
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `ai-${hex}`;
  }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function createAnalysisRunOperation({
  groupId,
  triggerMessageId,
  focusMessageId = null,
  idempotencyKey = createIdempotencyKey(),
}) {
  const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
  const normalizedTriggerId = typeof triggerMessageId === 'string' ? triggerMessageId.trim() : '';
  const normalizedFocusId = typeof focusMessageId === 'string' ? focusMessageId.trim() : '';
  const normalizedKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';

  if (!normalizedGroupId) {
    throw new ApiRequestError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Thiếu groupId của phòng để tạo lần phân tích AI.',
    });
  }
  if (!normalizedTriggerId) {
    throw new ApiRequestError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Thiếu triggerMessageId của tin nhắn @AI đã lưu.',
    });
  }
  if (!normalizedKey || normalizedKey.length > 128) {
    throw new ApiRequestError({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Idempotency-Key phải là chuỗi dài từ 1 đến 128 ký tự.',
    });
  }

  const payload = { triggerMessageId: normalizedTriggerId };
  if (normalizedFocusId) {
    payload.focusMessageId = normalizedFocusId;
  }

  return {
    groupId: normalizedGroupId,
    idempotencyKey: normalizedKey,
    payload,
  };
}

export class ApiRequestError extends Error {
  constructor({ status, code, message, requestId = null, details = null, cause = undefined }) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code || `HTTP_${status}`;
    this.requestId = requestId;
    this.details = details;
  }
}

export function loadStoredSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.user?.id) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredSession(session) {
  try {
    if (!session) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        accessToken: session.accessToken,
        tokenType: session.tokenType || 'Bearer',
        expiresIn: session.expiresIn || 900,
        user: session.user,
        ...(session.isDemo ? { isDemo: true } : {}),
      }),
    );
  } catch {
    // Bỏ qua lỗi lưu trữ trình duyệt ở chế độ riêng tư hạn chế
  }
}

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  });
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

function fallbackErrorMessage(status) {
  switch (status) {
    case 400:
      return 'Tham số truy vấn không hợp lệ.';
    case 401:
      return 'Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.';
    case 403:
      return 'Bạn không có quyền thực hiện thao tác này.';
    case 404:
      return 'Không tìm thấy tài nguyên yêu cầu.';
    case 409:
      return 'Dữ liệu bị trùng hoặc xung đột trạng thái.';
    case 412:
      return 'Phiên bản lịch đã thay đổi do một cập nhật khác.';
    case 422:
      return 'Dữ liệu đầu vào không hợp lệ.';
    case 428:
      return 'Yêu cầu cần header If-Match hợp lệ để cập nhật lịch.';
    default:
      return 'Không thể hoàn tất yêu cầu tới máy chủ.';
  }
}

export async function apiRequestWithResponse(
  path,
  { method = 'GET', token = null, body = undefined, headers = {}, signal = undefined } = {},
) {
  const requestHeaders = { ...headers };
  if (token) {
    requestHeaders.Authorization = `Bearer ${token}`;
  }
  let serializedBody;
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: requestHeaders,
      body: serializedBody,
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    if (err?.name === 'TimeoutError') {
      throw new ApiRequestError({
        status: 0,
        code: 'TIMEOUT_ERROR',
        message: 'Hết thời gian chờ phản hồi từ API Gateway. Bạn có thể thử kiểm tra lại.',
        cause: err,
      });
    }
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Không thể kết nối tới API Gateway. Vui lòng kiểm tra kết nối hoặc máy chủ.',
      cause: err,
    });
  }

  if (response.status === 204) {
    return { status: response.status, headers: response.headers, data: null };
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    if (err?.name === 'TimeoutError') {
      throw new ApiRequestError({
        status: 0,
        code: 'TIMEOUT_ERROR',
        message: 'Hết thời gian đọc phản hồi từ API Gateway. Vui lòng thử lại.',
        cause: err,
      });
    }
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Mất phản hồi từ API Gateway. Vui lòng thử lại thao tác này.',
      cause: err,
    });
  }

  let payload = null;
  if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    throw new ApiRequestError({
      status: response.status,
      code: payload?.code || `HTTP_${response.status}`,
      message: payload?.message || fallbackErrorMessage(response.status),
      requestId: payload?.requestId || null,
      details: payload?.details || null,
    });
  }

  return { status: response.status, headers: response.headers, data: payload };
}

export async function apiRequest(path, options = {}) {
  const result = await apiRequestWithResponse(path, options);
  return result.data;
}

export const coreApi = {
  // Tài khoản và phiên (Issue #22)
  registerUser({ displayName, email, password }) {
    return apiRequest('/users', {
      method: 'POST',
      body: {
        displayName: displayName.trim(),
        email: email.trim(),
        password,
      },
    });
  },

  createSession({ email, password }) {
    return apiRequest('/sessions', {
      method: 'POST',
      body: {
        email: email.trim(),
        password,
      },
    });
  },

  refreshSession() {
    return apiRequest('/sessions/refresh', {
      method: 'POST',
    });
  },

  deleteCurrentSession() {
    return apiRequest('/sessions/current', {
      method: 'DELETE',
    });
  },

  getMe(token) {
    return apiRequest('/me', { token });
  },

  // Phòng chat và điều hướng (Issue #23)
  listMyGroups(token, { cursor, limit = 20 } = {}) {
    return apiRequest(`/me/groups${buildQuery({ cursor, limit })}`, { token });
  },

  createGroup(token, { name }) {
    return apiRequest('/groups', {
      method: 'POST',
      token,
      body: { name: name.trim() },
    });
  },

  joinGroupByInvite(token, { inviteCode }) {
    return apiRequest('/memberships', {
      method: 'POST',
      token,
      body: { inviteCode: inviteCode.trim() },
    });
  },

  getGroup(token, groupId) {
    return apiRequest(`/groups/${encodeURIComponent(groupId)}`, { token });
  },

  updateGroup(token, groupId, { name }) {
    return apiRequest(`/groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      token,
      body: { name: name.trim() },
    });
  },

  // Thành viên phòng & thêm bằng userId (Issue #25)
  listGroupMembers(token, groupId, { cursor, limit = 50 } = {}) {
    return apiRequest(
      `/groups/${encodeURIComponent(groupId)}/memberships${buildQuery({ cursor, limit })}`,
      { token },
    );
  },

  addGroupMember(token, groupId, { userId }) {
    return apiRequest(`/groups/${encodeURIComponent(groupId)}/memberships`, {
      method: 'POST',
      token,
      body: { userId: userId.trim() },
    });
  },

  removeGroupMember(token, groupId, userId) {
    return apiRequest(
      `/groups/${encodeURIComponent(groupId)}/memberships/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        token,
      },
    );
  },

  leaveGroup(token, groupId) {
    return apiRequest(`/groups/${encodeURIComponent(groupId)}/memberships/me`, {
      method: 'DELETE',
      token,
    });
  },

  transferGroupOwnership(token, groupId, { userId }) {
    return apiRequest(`/groups/${encodeURIComponent(groupId)}/owner`, {
      method: 'PATCH',
      token,
      body: { userId: userId.trim() },
    });
  },

  // Hội thoại và trả lời tin nhắn (Issue #24)
  listMessages(token, groupId, { after, limit = 20 } = {}, { signal = undefined } = {}) {
    return apiRequest(
      `/groups/${encodeURIComponent(groupId)}/messages${buildQuery({ after, limit })}`,
      { token, signal },
    );
  },

  createMessage(token, groupId, { text, replyToId = null }) {
    const body = { text: text.trim() };
    if (replyToId) {
      body.replyToId = replyToId;
    }
    return apiRequest(`/groups/${encodeURIComponent(groupId)}/messages`, {
      method: 'POST',
      token,
      body,
    });
  },

  // Gọi AI phân tích hội thoại (T14-W01 · Issue #54)
  async createAnalysisRun(
    token,
    groupId,
    { triggerMessageId, focusMessageId = null, idempotencyKey = undefined } = {},
  ) {
    const operation = createAnalysisRunOperation({
      groupId,
      triggerMessageId,
      focusMessageId,
      idempotencyKey: idempotencyKey === undefined ? createIdempotencyKey() : idempotencyKey,
    });

    const { status, headers, data } = await apiRequestWithResponse(
      `/groups/${encodeURIComponent(operation.groupId)}/analysis-runs`,
      {
        method: 'POST',
        token,
        body: operation.payload,
        headers: {
          'Idempotency-Key': operation.idempotencyKey,
        },
      },
    );

    const headerLocation = headers.get('location')?.trim() || null;
    const fallbackLocation = data?.id
      ? `${API_BASE}/groups/${encodeURIComponent(operation.groupId)}/analysis-runs/${encodeURIComponent(data.id)}`
      : null;

    return {
      id: data?.id ?? null,
      runId: data?.id ?? null,
      status: data?.status ?? 'queued',
      location: headerLocation || fallbackLocation,
      hasLocationHeader: Boolean(headerLocation),
      httpStatus: status,
      groupId: operation.groupId,
      triggerMessageId: operation.payload.triggerMessageId,
      focusMessageId: operation.payload.focusMessageId ?? null,
      idempotencyKey: operation.idempotencyKey,
    };
  },

  // Theo dõi trạng thái lần phân tích theo Location (T14-W02 · Issue #55)
  async getAnalysisRunByLocation(token, location, { signal = undefined, timeoutMs = 0 } = {}) {
    const resolved = resolveAnalysisRunLocation(location);

    let effectiveSignal = signal;
    if (
      typeof timeoutMs === 'number' &&
      timeoutMs > 0 &&
      typeof AbortSignal !== 'undefined' &&
      typeof AbortSignal.timeout === 'function'
    ) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      effectiveSignal =
        signal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([signal, timeoutSignal])
          : signal || timeoutSignal;
    }

    const { status, data } = await apiRequestWithResponse(resolved.apiPath, {
      method: 'GET',
      token,
      signal: effectiveSignal,
    });

    const normalized = normalizeAnalysisRun(data, {
      groupId: resolved.groupId,
      location: resolved.location,
    });

    return {
      ...normalized,
      httpStatus: status,
    };
  },

  getAnalysisRun(token, groupId, runId, options = {}) {
    const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    const normalizedRunId = typeof runId === 'string' ? runId.trim() : '';
    if (!normalizedGroupId || !normalizedRunId) {
      return Promise.reject(
        new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Thiếu groupId hoặc runId để đọc trạng thái phân tích AI.',
        }),
      );
    }
    const location = `${API_BASE}/groups/${encodeURIComponent(normalizedGroupId)}/analysis-runs/${encodeURIComponent(normalizedRunId)}`;
    return this.getAnalysisRunByLocation(token, location, options);
  },

  // Lịch chung của phòng (T14-C04 · #49 / T14-W03 · #56)
  async listReminders(
    token,
    groupId,
    { status, from, to, cursor, limit = 20 } = {},
    { signal = undefined } = {},
  ) {
    const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    if (!normalizedGroupId) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Thiếu groupId của phòng để tải danh sách lịch nhắc.',
      });
    }

    const data = await apiRequest(
      `/groups/${encodeURIComponent(normalizedGroupId)}/reminders${buildQuery({
        status,
        from,
        to,
        cursor,
        limit,
      })}`,
      { token, signal },
    );

    const rawItems = Array.isArray(data?.items) ? data.items : [];
    const items = rawItems.map((item) => normalizeReminder(item));

    return {
      items,
      nextCursor:
        typeof data?.nextCursor === 'string' && data.nextCursor.trim().length > 0
          ? data.nextCursor.trim()
          : null,
    };
  },

  // Đổi giờ hoặc hủy lịch với If-Match ETag mạnh (T14-C05 · #50 / T14-W04 · #57)
  async updateReminder(
    token,
    groupId,
    reminderId,
    { version, startsAt = undefined, status = undefined } = {},
    { signal = undefined } = {},
  ) {
    const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    const normalizedReminderId = typeof reminderId === 'string' ? reminderId.trim() : '';
    if (!normalizedGroupId || !normalizedReminderId) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Thiếu groupId hoặc reminderId để cập nhật lịch nhắc.',
      });
    }

    const ifMatch = formatReminderETag(version);
    const hasStartsAt = startsAt !== undefined && startsAt !== null;
    const hasStatus = status !== undefined && status !== null;

    if (hasStartsAt === hasStatus) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Yêu cầu PATCH lịch phải gửi đúng một trong hai trường: startsAt hoặc status="cancelled".',
      });
    }

    let body;
    if (hasStartsAt) {
      const normalizedStartsAt = typeof startsAt === 'string' ? startsAt.trim() : '';
      if (!hasExplicitDateTimeOffset(normalizedStartsAt)) {
        throw new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Giờ họp mới (startsAt) phải đúng định dạng date-time có offset múi giờ.',
        });
      }
      body = { startsAt: normalizedStartsAt };
    } else {
      const normalizedStatus = typeof status === 'string' ? status.trim() : '';
      if (normalizedStatus !== 'cancelled') {
        throw new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Cập nhật trạng thái lịch chỉ hỗ trợ status="cancelled".',
        });
      }
      body = { status: 'cancelled' };
    }

    const { status: httpStatus, headers, data } = await apiRequestWithResponse(
      `/groups/${encodeURIComponent(normalizedGroupId)}/reminders/${encodeURIComponent(normalizedReminderId)}`,
      {
        method: 'PATCH',
        token,
        body,
        headers: {
          'If-Match': ifMatch,
        },
        signal,
      },
    );

    const reminder = normalizeReminder(data);
    const etag = headers.get('etag')?.trim() || null;
    const etagVersion = parseReminderETag(etag);

    return {
      reminder,
      etag,
      etagVersion,
      ifMatch,
      httpStatus,
    };
  },

  async createReminder(
    token,
    groupId,
    { title, startsAt, timezone = 'Asia/Ho_Chi_Minh', location = null, leadMinutes = 15 } = {},
    { signal = undefined } = {},
  ) {
    const normalizedGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    const normalizedTitle = typeof title === 'string' ? title.trim() : '';
    const normalizedStartsAt = typeof startsAt === 'string' ? startsAt.trim() : '';
    const normalizedTimezone = canonicalizeIanaTimeZone(timezone);
    const normalizedLead = Number(leadMinutes);

    if (!normalizedGroupId) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Vui lòng chọn nhóm chat để tạo lịch chung.',
      });
    }
    if (!normalizedTitle) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Vui lòng nhập tiêu đề lịch nhắc.',
      });
    }
    if (!hasExplicitDateTimeOffset(normalizedStartsAt)) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Thời điểm bắt đầu (startsAt) phải có định dạng RFC 3339 kèm offset múi giờ.',
      });
    }
    if (!normalizedTimezone) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Vui lòng chọn múi giờ IANA hợp lệ.',
      });
    }
    if (!Number.isInteger(normalizedLead) || normalizedLead < 0) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Thời gian nhắc trước phải là số nguyên không âm.',
      });
    }

    const body = {
      title: normalizedTitle,
      startsAt: normalizedStartsAt,
      timezone: normalizedTimezone,
      leadMinutes: normalizedLead,
    };
    if (typeof location === 'string' && location.trim().length > 0) {
      body.location = location.trim();
    }

    const { status: httpStatus, headers, data } = await apiRequestWithResponse(
      `/groups/${encodeURIComponent(normalizedGroupId)}/reminders`,
      {
        method: 'POST',
        token,
        body,
        signal,
      },
    );

    const reminder = normalizeReminder(data);
    const etag = headers.get('etag')?.trim() || null;
    const etagVersion = parseReminderETag(etag);

    return {
      reminder,
      etag,
      etagVersion,
      httpStatus,
    };
  },

  // Lịch cá nhân & lịch tổng hợp của user
  async getMyCalendar(
    token,
    { from, to, source, groupId } = {},
    { signal = undefined } = {},
  ) {
    const data = await apiRequest(
      `/me/calendar${buildQuery({ from, to, source, groupId })}`,
      { token, signal },
    );

    const personalEvents = Array.isArray(data?.personalEvents)
      ? data.personalEvents.map((item) => normalizeCalendarEvent(item))
      : [];
    const roomReminders = Array.isArray(data?.roomReminders)
      ? data.roomReminders.map((item) => normalizeCalendarRoomReminder(item))
      : [];

    return {
      personalEvents,
      roomReminders,
    };
  },

  async listMyCalendarEvents(
    token,
    { from, to, category, done, cursor, limit = 50 } = {},
    { signal = undefined } = {},
  ) {
    const data = await apiRequest(
      `/me/calendar-events${buildQuery({ from, to, category, done, cursor, limit })}`,
      { token, signal },
    );

    const rawItems = Array.isArray(data?.items) ? data.items : [];
    return {
      items: rawItems.map((item) => normalizeCalendarEvent(item)),
      nextCursor:
        typeof data?.nextCursor === 'string' && data.nextCursor.trim().length > 0
          ? data.nextCursor.trim()
          : null,
    };
  },

  async createCalendarEvent(
    token,
    {
      title,
      date,
      time = '09:00',
      timezone = 'Asia/Ho_Chi_Minh',
      category = 'personal',
      priority = 'medium',
      location = null,
      note = null,
      leadMinutes = 15,
      groupId = null,
    } = {},
  ) {
    const normalizedTitle = typeof title === 'string' ? title.trim() : '';
    const normalizedDate = typeof date === 'string' ? date.trim() : '';
    const normalizedTime = typeof time === 'string' ? time.trim() : '';
    const normalizedTimezone = canonicalizeIanaTimeZone(timezone);

    if (!normalizedTitle) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Vui lòng nhập tên công việc.',
      });
    }
    if (!PLAIN_DATE_PATTERN.test(normalizedDate)) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Ngày lịch phải theo định dạng YYYY-MM-DD.',
      });
    }
    if (!PLAIN_TIME_PATTERN.test(normalizedTime)) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Giờ bắt đầu phải theo định dạng HH:MM.',
      });
    }

    const body = {
      title: normalizedTitle,
      date: normalizedDate,
      time: normalizedTime,
      timezone: normalizedTimezone || 'Asia/Ho_Chi_Minh',
      category,
      priority,
      leadMinutes: Number.isInteger(Number(leadMinutes)) ? Number(leadMinutes) : 15,
      location: typeof location === 'string' && location.trim() ? location.trim() : null,
      note: typeof note === 'string' && note.trim() ? note.trim() : null,
      groupId: typeof groupId === 'string' && groupId.trim() ? groupId.trim() : null,
    };

    const data = await apiRequest('/me/calendar-events', {
      method: 'POST',
      token,
      body,
    });
    return normalizeCalendarEvent(data);
  },

  async updateCalendarEvent(token, eventId, patch = {}) {
    const normalizedEventId = typeof eventId === 'string' ? eventId.trim() : '';
    if (!normalizedEventId) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Thiếu eventId để cập nhật sự kiện lịch.',
      });
    }
    if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
      throw new ApiRequestError({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Cần ít nhất một trường để cập nhật lịch.',
      });
    }

    const body = {};
    if ('title' in patch) {
      const normalizedTitle = typeof patch.title === 'string' ? patch.title.trim() : '';
      if (!normalizedTitle) {
        throw new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Tên công việc không được để trống.',
        });
      }
      body.title = normalizedTitle;
    }
    if ('date' in patch) {
      const normalizedDate = typeof patch.date === 'string' ? patch.date.trim() : '';
      if (!PLAIN_DATE_PATTERN.test(normalizedDate)) {
        throw new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Ngày lịch phải theo định dạng YYYY-MM-DD.',
        });
      }
      body.date = normalizedDate;
    }
    if ('time' in patch) {
      const normalizedTime = typeof patch.time === 'string' ? patch.time.trim() : '';
      if (!PLAIN_TIME_PATTERN.test(normalizedTime)) {
        throw new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Giờ bắt đầu phải theo định dạng HH:MM.',
        });
      }
      body.time = normalizedTime;
    }
    if ('timezone' in patch) {
      body.timezone =
        typeof patch.timezone === 'string'
          ? canonicalizeIanaTimeZone(patch.timezone)
          : patch.timezone;
    }
    if ('category' in patch) body.category = patch.category;
    if ('priority' in patch) body.priority = patch.priority;
    if ('done' in patch) body.done = Boolean(patch.done);
    if ('leadMinutes' in patch) body.leadMinutes = Number(patch.leadMinutes);
    if ('location' in patch) {
      body.location =
        typeof patch.location === 'string' && patch.location.trim()
          ? patch.location.trim()
          : null;
    }
    if ('note' in patch) {
      body.note =
        typeof patch.note === 'string' && patch.note.trim() ? patch.note.trim() : null;
    }
    if ('groupId' in patch) {
      body.groupId =
        typeof patch.groupId === 'string' && patch.groupId.trim() ? patch.groupId.trim() : null;
    }

    const data = await apiRequest(`/me/calendar-events/${encodeURIComponent(normalizedEventId)}`, {
      method: 'PATCH',
      token,
      body,
    });
    return normalizeCalendarEvent(data);
  },

  deleteCalendarEvent(token, eventId) {
    const normalizedEventId = typeof eventId === 'string' ? eventId.trim() : '';
    if (!normalizedEventId) {
      return Promise.reject(
        new ApiRequestError({
          status: 422,
          code: 'VALIDATION_ERROR',
          message: 'Thiếu eventId để xóa sự kiện lịch.',
        }),
      );
    }
    return apiRequest(`/me/calendar-events/${encodeURIComponent(normalizedEventId)}`, {
      method: 'DELETE',
      token,
    });
  },
};
