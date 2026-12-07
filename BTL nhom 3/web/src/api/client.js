/**
 * HTTP client cho SmartSchedule Web.
 * Luôn gọi đường dẫn tương đối /api/v1/... qua proxy Vite hoặc Gateway.
 */

const API_BASE = '/api/v1';
const SESSION_STORAGE_KEY = 'smartschedule.session.v1';
const AI_MENTION_PATTERN = /(?:^|[\s([{"'“‘])@ai(?=$|[\s,:;!?)\]}"'”’\u2026]|\.(?=$|\s))/iu;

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
  constructor({ status, code, message, requestId = null, details = null }) {
    super(message);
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
    case 422:
      return 'Dữ liệu đầu vào không hợp lệ.';
    default:
      return 'Không thể hoàn tất yêu cầu tới máy chủ.';
  }
}

export async function apiRequestWithResponse(
  path,
  { method = 'GET', token = null, body = undefined, headers = {} } = {},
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
    });
  } catch {
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Không thể kết nối tới API Gateway. Vui lòng kiểm tra kết nối hoặc máy chủ.',
    });
  }

  if (response.status === 204) {
    return { status: response.status, headers: response.headers, data: null };
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Mất phản hồi từ API Gateway. Vui lòng thử lại thao tác này.',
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

  // Hội thoại và trả lời tin nhắn (Issue #24)
  listMessages(token, groupId, { after, limit = 20 } = {}) {
    return apiRequest(
      `/groups/${encodeURIComponent(groupId)}/messages${buildQuery({ after, limit })}`,
      { token },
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
};
