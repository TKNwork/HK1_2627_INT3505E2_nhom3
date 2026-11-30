import React, { useState } from 'react';
import { coreApi } from '../api/client.js';

const DEMO_ACCOUNTS = [
  { label: 'Chủ phòng demo', email: 'owner@smartschedule.example.com' },
  { label: 'Thành viên demo', email: 'member@smartschedule.example.com' },
  { label: 'Người ngoài phòng', email: 'outsider@smartschedule.example.com' },
];

export default function AuthScreen({ onAuthenticated, sessionNotice = null }) {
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
      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-brand">
          <span className="brand-badge">SmartSchedule</span>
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
            {sessionNotice}
          </div>
        )}

        {infoMessage && (
          <div className="banner banner-success" role="status">
            {infoMessage}
          </div>
        )}

        {error && (
          <div className="banner banner-error" role="alert" data-testid="auth-error">
            <div className="banner-title">
              {error.status ? `Lỗi ${error.status} (${error.code})` : error.code}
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
      </section>
    </div>
  );
}
