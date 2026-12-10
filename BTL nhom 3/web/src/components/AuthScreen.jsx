import React, { useState } from 'react';
import { coreApi } from '../api/client.js';
import {
  AlertCircleIcon,
  BrandLogoIcon,
  CalendarClockIcon,
  CheckCircleIcon,
  InfoIcon,
  MessageSquareIcon,
  SparklesIcon,
} from './Icons.jsx';

const DEMO_ACCOUNTS = [
  { label: 'Chủ phòng demo', email: 'owner@smartschedule.example.com' },
  { label: 'Thành viên demo', email: 'member@smartschedule.example.com' },
  { label: 'Người ngoài phòng', email: 'outsider@smartschedule.example.com' },
];

export default function AuthScreen({
  onAuthenticated,
  onStartDemoMode = null,
  sessionNotice = null,
}) {
  const [mode, setMode] = useState('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [infoMessage, setInfoMessage] = useState(null);

  function switchMode(nextMode) {
    setMode(nextMode);
    setError(null);
    setInfoMessage(null);
  }

  function fillDemoAccount(demoEmail) {
    setMode('login');
    setEmail(demoEmail);
    setPassword('SmartSchedule-demo-13');
    setError(null);
    setInfoMessage(null);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'register') {
        await coreApi.registerUser({ displayName, email, password });
        const session = await coreApi.createSession({ email, password });
        onAuthenticated(session);
        return;
      }

      const session = await coreApi.createSession({ email, password });
      onAuthenticated(session);
    } catch (err) {
      setError({
        status: err.status || 0,
        code: err.code || 'ERROR',
        message: err.message || 'Đăng nhập thất bại.',
        requestId: err.requestId || null,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-layout">
        <aside className="auth-showcase" aria-hidden="true">
          <div className="auth-showcase-inner">
            <div className="auth-showcase-brand">
              <span className="auth-showcase-logo">
                <BrandLogoIcon size={20} />
              </span>
              <span>SmartSchedule Workspace</span>
            </div>

            <div className="auth-showcase-hero">
              <p className="auth-showcase-eyebrow">Trợ lý lịch nhắc nhóm thông minh</p>
              <h2 className="auth-showcase-title">
                Biến hội thoại nhóm thành lịch nhắc rõ ràng
              </h2>
              <p className="auth-showcase-lead">
                Trao đổi tự nhiên ngay trong phòng chat, gắn ngữ cảnh tin nhắn và gọi{' '}
                <code>@AI</code> để chốt lịch chung minh bạch với đầy đủ căn cứ.
              </p>
            </div>

            <ul className="auth-feature-list">
              <li>
                <span className="auth-feature-icon">
                  <MessageSquareIcon size={16} />
                </span>
                <div>
                  <strong>Hội thoại gắn ngữ cảnh</strong>
                  <span>Trả lời theo chuỗi và chọn tin làm ngữ cảnh cho trợ lý AI.</span>
                </div>
              </li>
              <li>
                <span className="auth-feature-icon">
                  <SparklesIcon size={16} />
                </span>
                <div>
                  <strong>Phân tích @AI minh bạch</strong>
                  <span>Theo dõi tiến trình xử lý, câu hỏi làm rõ và trích dẫn tin căn cứ.</span>
                </div>
              </li>
              <li>
                <span className="auth-feature-icon">
                  <CalendarClockIcon size={16} />
                </span>
                <div>
                  <strong>Lịch chung đồng bộ phiên bản</strong>
                  <span>Chủ phòng đổi giờ hoặc hủy lịch an toàn với kiểm tra xung đột.</span>
                </div>
              </li>
            </ul>

            <div className="auth-preview-card">
              <div className="auth-preview-top">
                <span className="auth-preview-pill">
                  <SparklesIcon size={12} />
                  <span>Đã chốt lịch từ @AI</span>
                </span>
                <span className="auth-preview-ver">v1</span>
              </div>
              <div className="auth-preview-title">Họp chốt kiến trúc tuần 14</div>
              <div className="auth-preview-meta">
                <span>10:00 · Asia/Ho_Chi_Minh</span>
                <span>Nhắc trước 15 phút</span>
              </div>
            </div>
          </div>
        </aside>

        <section className="auth-card" aria-labelledby="auth-heading">
          <div className="auth-brand">
            <span className="brand-badge">
              <BrandLogoIcon size={14} />
              <span>SmartSchedule</span>
            </span>
            <h1 id="auth-heading">
              {mode === 'login' ? 'Đăng nhập hệ thống' : 'Tạo tài khoản mới'}
            </h1>
            <p className="muted">
              Không gian hội thoại nhóm và trợ lý lịch nhắc thông minh (Tuần 13).
            </p>
          </div>

          <div className="auth-tabs" role="tablist" aria-label="Chế độ xác thực">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => switchMode('login')}
            >
              Đăng nhập
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => switchMode('register')}
            >
              Đăng ký
            </button>
          </div>

          {sessionNotice && !error && (
            <div className="banner banner-info" role="status">
              <div className="banner-row">
                <InfoIcon size={16} className="banner-icon" />
                <div>{sessionNotice}</div>
              </div>
            </div>
          )}

          {infoMessage && (
            <div className="banner banner-success" role="status">
              <div className="banner-row">
                <CheckCircleIcon size={16} className="banner-icon" />
                <div>{infoMessage}</div>
              </div>
            </div>
          )}

          {error && (
            <div className="banner banner-error" role="alert" data-testid="auth-error">
              <div className="banner-title banner-title-row">
                <AlertCircleIcon size={16} />
                <span>{error.status ? `Lỗi ${error.status} (${error.code})` : error.code}</span>
              </div>
              <div>{error.message}</div>
              {error.requestId && (
                <div className="banner-meta">Mã yêu cầu: {error.requestId}</div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack-form" noValidate>
            {mode === 'register' && (
              <label className="field">
                <span>Tên hiển thị</span>
                <input
                  type="text"
                  name="displayName"
                  placeholder="Ví dụ: Nguyễn Văn A"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  autoComplete="name"
                  required
                />
              </label>
            )}

            <label className="field">
              <span>Email</span>
              <input
                type="email"
                name="email"
                placeholder="name@smartschedule.example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </label>

            <label className="field">
              <span>Mật khẩu</span>
              <input
                type="password"
                name="password"
                placeholder="Nhập mật khẩu"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={submitting || !email.trim() || !password || (mode === 'register' && !displayName.trim())}
            >
              {submitting
                ? 'Đang xử lý...'
                : mode === 'login'
                  ? 'Đăng nhập'
                  : 'Đăng ký và vào ứng dụng'}
            </button>
          </form>

          <div className="demo-box">
            <div className="demo-box-title">Điền nhanh tài khoản demo (seed):</div>
            <div className="demo-chips">
              {DEMO_ACCOUNTS.map((item) => (
                <button
                  key={item.email}
                  type="button"
                  className="chip-btn"
                  onClick={() => fillDemoAccount(item.email)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {onStartDemoMode && (
            <div className="demo-calendar-entry">
              <div className="demo-box-title">
                Hoặc dùng thử nhanh bảng lịch theo từng user (không cần backend):
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-block btn-sm"
                onClick={() => onStartDemoMode()}
                data-testid="start-calendar-demo-btn"
              >
                <CalendarClockIcon size={15} />
                <span>Mở Demo bảng lịch (không cần backend)</span>
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
