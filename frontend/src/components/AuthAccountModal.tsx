import { useEffect, useState } from 'react';
import { KeyRound, LogIn, LogOut, ShieldCheck, X } from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const ROLE_LABEL: Record<string, string> = {
  admin: '管理员',
  editor: '编辑者',
  reviewer: '审校员',
  viewer: '只读访客',
};

function rememberedEmail(): string {
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem('ecomflow-auth-email') || '';
}

export function AuthAccountModal() {
  const {
    isAuthModalOpen,
    setAuthModalOpen,
    currentUser,
    users,
    adminClaimed,
    adminClaimAllowed,
    authReady,
    authError,
    loginUser,
    claimAdminPassword,
    changePassword,
    logoutUser,
    fetchAuthMe,
  } = useWorkbenchStore();

  const [email, setEmail] = useState(
    () => currentUser?.email || users[0]?.email || rememberedEmail()
  );
  const [password, setPassword] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (isAuthModalOpen) {
      setError('');
      setSuccess('');
      setShowPasswordForm(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      void fetchAuthMe();
    }
  }, [fetchAuthMe, isAuthModalOpen]);

  if (!isAuthModalOpen) return null;

  const handleLogin = async () => {
    if (!email.trim() || !password) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const ok = await loginUser(email.trim(), password);
      if (ok) {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('ecomflow-auth-email', email.trim());
        }
        setPassword('');
      } else {
        setError(useWorkbenchStore.getState().notice?.text || '登录失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    if (claimPassword.length < 6) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const ok = await claimAdminPassword(claimPassword, email.trim() || undefined);
      if (ok) setClaimPassword('');
      else setError(useWorkbenchStore.getState().notice?.text || '初始化失败');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordChange = async () => {
    if (
      !currentPassword ||
      newPassword.length < 8 ||
      confirmPassword.length < 8
    ) {
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const ok = await changePassword(
        currentPassword,
        newPassword,
        confirmPassword
      );
      if (ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setShowPasswordForm(false);
        setSuccess('密码已更新，其他设备的登录会话已失效');
      } else {
        setError(useWorkbenchStore.getState().notice?.text || '修改密码失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const fieldClass =
    'w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none transition-colors';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={() => {
        if (currentUser) setAuthModalOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && currentUser) setAuthModalOpen(false);
      }}
    >
      <div
        className="grid w-full max-w-[680px] grid-cols-1 overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-float)] sm:grid-cols-12"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Minimal Architectural Studio Frame */}
        <div
          data-photo-scrim="true"
          className="relative hidden flex-col justify-between overflow-hidden bg-[#141518] p-5 sm:col-span-5 sm:flex sm:min-h-[380px]"
        >
          <img
            src="/studio-assets/ecomflow-empty-studio.png"
            alt="EcomFlow Studio"
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/25"
          />

          <div className="relative flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-white text-[#111315]"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                className="h-3.5 w-3.5"
                aria-hidden="true"
              >
                <rect
                  x="4.25"
                  y="4.25"
                  width="7.5"
                  height="7.5"
                  rx="1.75"
                  stroke="currentColor"
                  strokeWidth="1.75"
                />
              </svg>
            </span>
            <span className="font-display text-xs font-semibold tracking-tight text-white">
              EcomFlow Studio
            </span>
          </div>

          <div className="relative font-display text-sm font-medium text-white/90">
            Visual & Video Studio
          </div>
        </div>

        {/* Right Clean Monochrome Account Form */}
        <div className="flex flex-col sm:col-span-7">
          <div className="flex items-center justify-between border-b border-[var(--ef-divider)] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[var(--ef-ink-secondary)]" />
              <span
                id="auth-account-modal-title"
                className="font-display text-sm font-semibold text-[var(--ef-ink)]"
              >
                账号与会话
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAuthModalOpen(false)}
              className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-4 p-5 text-xs">
            {currentUser && (
              <div className="flex items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-xs font-semibold text-[var(--ef-ink)]">
                    {currentUser.name.slice(0, 1)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--ef-ink)]">
                      {currentUser.name}
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {currentUser.email} · {ROLE_LABEL[currentUser.role]}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void logoutUser()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-blocked-border)] hover:text-[var(--ef-blocked)]"
                >
                  <LogOut className="h-3 w-3" />
                  退出
                </button>
              </div>
            )}

            {currentUser && showPasswordForm && (
              <div className="space-y-2.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--ef-ink)]">
                  <KeyRound className="h-3.5 w-3.5" />
                  修改登录密码
                </div>
                <input
                  type="password"
                  autoComplete="current-password"
                  aria-label="当前密码"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="输入当前密码"
                  className={fieldClass}
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  aria-label="新密码"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="新密码（至少 8 位）"
                  className={fieldClass}
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  aria-label="确认新密码"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handlePasswordChange();
                  }}
                  placeholder="再次输入新密码"
                  className={fieldClass}
                />
                <div className="flex justify-end gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPasswordForm(false);
                      setCurrentPassword('');
                      setNewPassword('');
                      setConfirmPassword('');
                      setError('');
                    }}
                    className="rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !currentPassword ||
                      newPassword.length < 8 ||
                      confirmPassword.length < 8
                    }
                    onClick={() => void handlePasswordChange()}
                    className="rounded-full bg-[var(--ef-primary)] px-3.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                  >
                    保存新密码
                  </button>
                </div>
              </div>
            )}

            {currentUser && !showPasswordForm && (
              <button
                type="button"
                onClick={() => {
                  setShowPasswordForm(true);
                  setError('');
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] py-2 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                修改登录密码
              </button>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-blocked)]"
              >
                {error}
              </div>
            )}

            {success && (
              <div
                role="status"
                className="rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-verified)]"
              >
                {success}
              </div>
            )}

            {!authReady && (
              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-ink-muted)]">
                正在核对登录状态…
              </div>
            )}

            {authReady && authError && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-blocked)]">
                <span>{authError}</span>
                <button
                  type="button"
                  onClick={() => void fetchAuthMe()}
                  className="shrink-0 rounded-full border border-[var(--ef-blocked-border)] bg-[var(--ef-surface)] px-2.5 py-0.5 text-[11px] font-medium"
                >
                  重试
                </button>
              </div>
            )}

            {authReady && !adminClaimed && !adminClaimAllowed && (
              <p
                role="status"
                className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-ink-muted)]"
              >
                生产环境首次使用请联系运维人员初始化管理员账号。
              </p>
            )}

            {authReady && !adminClaimed && adminClaimAllowed && (
              <div className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--ef-ink)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
                  首次安全初始化：认领管理员密码
                </div>
                <div className="mt-2.5 flex gap-2">
                  <input
                    id="claim-admin-password"
                    type="password"
                    autoComplete="new-password"
                    aria-label="设置管理员密码"
                    value={claimPassword}
                    onChange={(e) => setClaimPassword(e.target.value)}
                    placeholder="设置 6 位以上管理员密码"
                    className={`flex-1 ${fieldClass}`}
                  />
                  <button
                    type="button"
                    disabled={busy || claimPassword.length < 6}
                    onClick={() => void handleClaim()}
                    className="rounded-full bg-[var(--ef-primary)] px-3.5 py-2 text-xs font-medium text-[var(--ef-primary-ink)] whitespace-nowrap shrink-0 hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                  >
                    认领管理员
                  </button>
                </div>
              </div>
            )}

            {authReady && adminClaimed && !currentUser && (
              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-ink-muted)]">
                管理员已完成初始化，请输入已有账号密码登录。
              </div>
            )}

            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy && email.trim() && password.length >= 6) {
                  void handleLogin();
                }
              }}
            >
              <div>
                <label
                  htmlFor="login-email"
                  className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]"
                >
                  成员邮箱
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="username"
                  list="workspace-user-emails"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className={fieldClass}
                />
                <datalist id="workspace-user-emails">
                  {users.map((u) => (
                    <option key={u.id} value={u.email}>
                      {u.name} ({ROLE_LABEL[u.role]})
                    </option>
                  ))}
                </datalist>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]"
                >
                  密码
                </label>
                <input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位密码"
                  className={fieldClass}
                />
              </div>

              <button
                type="submit"
                disabled={busy || !email.trim() || password.length < 6}
                className="ef-spring inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--ef-primary)] py-2.5 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
              >
                <LogIn className="h-3.5 w-3.5" />
                登录 / 切换成员账号
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
