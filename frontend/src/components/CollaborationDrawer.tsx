import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Clock,
  MessageSquare,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { InfoTip } from './InfoTip';

const ROLE_LABEL: Record<string, string> = {
  admin: '管理员',
  editor: '编辑者',
  reviewer: '审校员',
  viewer: '只读访客',
};

const VIEW_LABEL: Record<string, string> = {
  home: '首页',
  'smart-ops': '智能运营',
  workspace: '工作空间',
  marketplace: '应用市场',
  research: '调研与数据',
  settings: '系统设置',
  // Legacy & workspace sub-tool aliases
  matrix: '批量任务',
  batch: '批量任务',
  brands: '品牌套件',
  canvas: '工作流',
  workflow: '工作流',
  studio: '图像精修',
  video: '视频导演',
  assets: '调研与数据',
  commerce: '智能运营',
  intel: '智能运营',
};

export function CollaborationDrawer() {
  const {
    isCollabDrawerOpen,
    collabTargetNodeId,
    setCollabDrawerOpen,
    skus,
    selectedSkuId,
    onlinePresence,
    comments,
    activityLog,
    currentUser,
    addCollabComment,
    toggleCommentResolved,
    deleteCollabComment,
    setAuthModalOpen,
  } = useWorkbenchStore();

  const [tab, setTab] = useState<'comments' | 'activity'>('comments');
  const [draft, setDraft] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [sending, setSending] = useState(false);

  const activeSku = useMemo(
    () => skus.find((s) => s.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const skuComments = useMemo(() => {
    if (!activeSku) return [];
    return comments.filter((c) => {
      if (c.sku_id !== activeSku.id) return false;
      if (!showResolved && c.resolved) return false;
      if (collabTargetNodeId && c.node_id && c.node_id !== collabTargetNodeId) {
        return false;
      }
      return true;
    });
  }, [comments, activeSku, showResolved, collabTargetNodeId]);

  const uniqueOnline = useMemo(() => {
    const map = new Map<string, (typeof onlinePresence)[number]>();
    for (const p of onlinePresence) {
      map.set(p.client_id, p);
    }
    return Array.from(map.values());
  }, [onlinePresence]);

  useEffect(() => {
    if (!isCollabDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCollabDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCollabDrawerOpen, setCollabDrawerOpen]);

  if (!isCollabDrawerOpen) return null;

  const canComment =
    currentUser && ['admin', 'editor', 'reviewer'].includes(currentUser.role);

  const handleSubmit = async () => {
    if (!activeSku || !draft.trim() || sending) return;
    setSending(true);
    try {
      const ok = await addCollabComment({
        sku_id: activeSku.id,
        node_id: collabTargetNodeId || null,
        content: draft.trim(),
      });
      if (ok) setDraft('');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-[360px] flex-col border-l border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]">
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[var(--ef-ink)]" />
          <span className="text-xs font-semibold text-[var(--ef-ink)]">团队协作</span>
          <InfoTip
            content="实时同步在线成员、节点批注与操作记录。"
            title="团队协作"
          />
        </div>
        <button
          type="button"
          onClick={() => setCollabDrawerOpen(false)}
          className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          aria-label="关闭协作面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Live Online Presence Strip */}
      <div className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--ef-ink-muted)]">
          <span>在线协作者</span>
          <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[var(--ef-ink-secondary)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
            {uniqueOnline.length} 在线
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {uniqueOnline.length === 0 ? (
            <span className="text-[11px] text-[var(--ef-ink-muted)]">仅当前会话在线</span>
          ) : (
            uniqueOnline.map((p) => (
              <div
                key={p.client_id}
                className="flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[11px]"
              >
                <span
                  className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ef-primary)] text-[9px] font-bold text-[var(--ef-primary-ink)]"
                >
                  {p.name.slice(0, 1)}
                </span>
                <span className="max-w-[96px] truncate text-[var(--ef-ink)]">{p.name}</span>
                <span className="text-[10px] text-[var(--ef-ink-muted)]">
                  {VIEW_LABEL[p.active_view] || p.active_view}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-2">
        <div className="flex items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
          <button
            type="button"
            onClick={() => setTab('comments')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
              tab === 'comments'
                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <MessageSquare className="h-3 w-3" />
            批注 ({skuComments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('activity')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
              tab === 'activity'
                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Clock className="h-3 w-3" />
            动态 ({activityLog.length})
          </button>
        </div>

        {tab === 'comments' && (
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[var(--ef-ink-muted)]">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
              className="accent-[var(--ef-primary)]"
            />
            已解决
          </label>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-4 text-xs">
        {tab === 'comments' ? (
          <>
            {collabTargetNodeId && (
              <div className="flex items-center justify-between rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-2.5 py-1.5 text-[11px] text-[var(--ef-accent)]">
                <span className="truncate font-mono-tabular">
                  筛选节点：{collabTargetNodeId}
                </span>
                <button
                  type="button"
                  onClick={() => setCollabDrawerOpen(true, null)}
                  className="text-[10px] font-medium underline hover:opacity-80"
                >
                  全部
                </button>
              </div>
            )}

            {skuComments.length === 0 ? (
              <div className="py-12 text-center text-[11px] text-[var(--ef-ink-muted)]">
                当前 SKU 暂无待处理批注
              </div>
            ) : (
              skuComments.map((c) => (
                <div
                  key={c.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    c.resolved
                      ? 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] opacity-65'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-sm)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                        style={{ backgroundColor: c.author_color }}
                      >
                        {c.author_name.slice(0, 1)}
                      </span>
                      <span className="truncate font-medium text-[var(--ef-ink)]">
                        {c.author_name}
                      </span>
                      <span className="text-[10px] text-[var(--ef-ink-muted)]">
                        {ROLE_LABEL[c.author_role] || c.author_role}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void toggleCommentResolved(c.id)}
                        title={c.resolved ? '重新打开' : '标记已解决'}
                        className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[#16A34A]"
                      >
                        {c.resolved ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#16A34A]" />
                        ) : (
                          <Circle className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {(currentUser?.role === 'admin' ||
                        currentUser?.id === c.author_id) && (
                        <button
                          type="button"
                          onClick={() => void deleteCollabComment(c.id)}
                          title="删除批注"
                          className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-blocked)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {c.node_id && (
                    <div className="mt-1 font-mono-tabular text-[10px] text-[var(--ef-accent)]">
                      @{c.node_id}
                    </div>
                  )}
                  <p className="mt-1.5 whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {c.content}
                  </p>
                  <div className="mt-1.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {new Date(c.created_at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              ))
            )}
          </>
        ) : (
          <div className="space-y-2">
            {activityLog.length === 0 ? (
              <div className="py-12 text-center text-[11px] text-[var(--ef-ink-muted)]">
                暂无团队操作记录
              </div>
            ) : (
              activityLog.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-2 border-b border-[var(--ef-border)] pb-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--ef-ink)]">
                      <span className="font-medium text-[var(--ef-ink)]">
                        {item.actor_name}
                      </span>{' '}
                      <span className="text-[var(--ef-ink-secondary)]">{item.action}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {item.target_label}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {new Date(item.created_at).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Composer */}
      {tab === 'comments' && (
        <div className="border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
          {canComment ? (
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={
                  collabTargetNodeId
                    ? `针对 ${collabTargetNodeId} 写下修改意见...`
                    : `给 ${activeSku?.sku_code || '当前项目'} 添加批注...`
                }
                className="flex-1 resize-none rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSubmit()}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-40"
                aria-label="发送批注"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
            >
              登录具备批注权限的账号
            </button>
          )}
        </div>
      )}
    </div>
  );
}
