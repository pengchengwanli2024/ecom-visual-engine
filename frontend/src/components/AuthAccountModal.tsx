import { useEffect, useState } from 'react';
import { KeyRound, LogIn, LogOut, ShieldCheck, X } from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { InfoTip } from './InfoTip';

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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => {
        if (currentUser) setAuthModalOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && currentUser) setAuthModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#12141C] shadow-[0_24px_70px_rgba(0,0,0,0.65)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#E5A93C]" />
            <span id="auth-account-modal-title" className="text-sm font-semibold text-[#F3F4F6]">账号与会话</span>
            <InfoTip
              title="安全会话机制"
              content="密码在服务端采用 PBKDF2 加盐哈希校验；会话令牌的哈希保存在 PostgreSQL，并通过 HttpOnly Cookie 或 Bearer 请求头鉴权。"
            />
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            className="rounded-lg p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-white"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          {currentUser && (
            <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#0B0D12] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-[#090A0D]"
                  style={{ backgroundColor: currentUser.avatar_color }}
                >
                  {currentUser.name.slice(0, 1)}
                </span>
                <div>
                  <div className="font-medium text-[#F3F4F6]">{currentUser.name}</div>
                  <div className="text-[11px] text-[#7C8496]">
                    {currentUser.email} · {ROLE_LABEL[currentUser.role]}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void logoutUser()}
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-[#D1D5DB] hover:border-[#EF4444]/50 hover:text-[#FCA5A5]"
              >
                <LogOut className="h-3 w-3" />
                退出
              </button>
            </div>
          )}

          {currentUser && showPasswordForm && (
            <div className="space-y-3 rounded-xl border border-[#E5A93C]/25 bg-[#E5A93C]/[0.06] p-3">
              <div className="flex items-center gap-1.5 font-medium text-[#FDE68A]">
                <KeyRound className="h-3.5 w-3.5 text-[#E5A93C]" />
                修改登录密码
              </div>
              <input
                type="password"
                autoComplete="current-password"
                aria-label="当前密码"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="输入当前密码"
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              />
              <input
                type="password"
                autoComplete="new-password"
                aria-label="新密码"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="新密码（至少 8 位）"
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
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
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowPasswordForm(false);
                    setCurrentPassword('');
                    setNewPassword('');
                    setConfirmPassword('');
                    setError('');
                  }}
                  className="rounded-lg border border-white/[0.1] px-3 py-1.5 text-[11px] text-[#D1D5DB] hover:bg-white/[0.05]"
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
                  className="rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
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
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] py-2 text-[11px] text-[#D1D5DB] hover:border-[#E5A93C]/40 hover:text-[#FDE68A]"
            >
              <KeyRound className="h-3.5 w-3.5" />
              修改登录密码
            </button>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2.5 text-[11px] leading-5 text-[#FCA5A5]"
            >
              {error}
            </div>
          )}

          {success && (
            <div
              role="status"
              className="rounded-lg border border-[#22C55E]/35 bg-[#22C55E]/10 px-3 py-2.5 text-[11px] leading-5 text-[#86EFAC]"
            >
              {success}
            </div>
          )}

          {!authReady && (
            <div className="rounded-lg border border-white/[0.08] bg-white/[0.035] px-3 py-2.5 text-[11px] leading-5 text-[#9CA3AF]">
              正在核对登录状态…
            </div>
          )}

          {authReady && authError && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2.5 text-[11px] leading-5 text-[#FCA5A5]">
              <span>{authError}</span>
              <button
                type="button"
                onClick={() => void fetchAuthMe()}
                className="shrink-0 rounded border border-[#EF4444]/40 px-2 py-1 text-[11px] hover:bg-[#EF4444]/10"
              >
                重试
              </button>
            </div>
          )}

          {authReady && !adminClaimed && !adminClaimAllowed && (
            <p role="status" className="rounded-lg border border-white/[0.08] bg-white/[0.035] px-3 py-2.5 text-[11px] leading-5 text-[#9CA3AF]">
              生产环境首次使用请联系运维人员初始化管理员账号。
            </p>
          )}

          {authReady && !adminClaimed && adminClaimAllowed && (
            <div className="rounded-xl border border-[#E5A93C]/35 bg-[#E5A93C]/10 p-3">
              <div className="flex items-center gap-1.5 font-medium text-[#FDE68A]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#E5A93C]" />
                首次安全初始化：认领管理员密码
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  id="claim-admin-password"
                  type="password"
                  autoComplete="new-password"
                  aria-label="设置管理员密码"
                  value={claimPassword}
                  onChange={(e) => setClaimPassword(e.target.value)}
                  placeholder="设置 6 位以上管理员密码"
                  className="flex-1 rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busy || claimPassword.length < 6}
                  onClick={() => void handleClaim()}
                  className="rounded-lg bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 hover:bg-[#EEB854] disabled:opacity-45"
                >
                  认领管理员
                </button>
              </div>
            </div>
          )}

          {authReady && adminClaimed && !currentUser && (
            <div className="rounded-lg border border-white/[0.08] bg-white/[0.035] px-3 py-2.5 text-[11px] leading-5 text-[#9CA3AF]">
              管理员已完成初始化。请输入已有账号密码登录；如密码遗失，请由本机管理员运行
              `reset_admin_password.py` 重置。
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
                className="mb-1 block text-[11px] text-[#9CA3AF]"
              >
                选择或输入成员邮箱
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="username"
                list="workspace-user-emails"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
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
                className="mb-1 block text-[11px] text-[#9CA3AF]"
              >
                密码
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码（至少 6 位）"
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={busy || !email.trim() || password.length < 6}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:opacity-45"
            >
              <LogIn className="h-3.5 w-3.5" />
              登录 / 切换成员账号
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
