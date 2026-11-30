import { useMemo, useState } from 'react';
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
  matrix: '批量矩阵',
  canvas: '节点画布',
  studio: '精修排版',
  brands: '品牌基因',
  assets: '调研与素材',
  settings: '系统设置',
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
    <div className="fixed inset-y-0 right-0 z-40 flex w-[360px] flex-col border-l border-white/[0.08] bg-[#101219]/98 shadow-[0_20px_60px_rgba(0,0,0,0.65)] backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[#E5A93C]" />
          <span className="text-xs font-semibold text-[#F3F4F6]">团队协作</span>
          <InfoTip
            content="实时同步在线成员位置、节点审校批注与团队操作记录；只读访客角色不可发表或修改批注。"
            title="实时多用户协作"
          />
        </div>
        <button
          type="button"
          onClick={() => setCollabDrawerOpen(false)}
          className="rounded-lg p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-white"
          aria-label="关闭协作面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Live Online Presence Strip */}
      <div className="border-b border-white/[0.07] bg-[#0B0D12] px-4 py-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#7C8496]">
          <span>在线协作者</span>
          <span className="font-mono-tabular text-[#D1D5DB]">
            {uniqueOnline.length} 在线
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {uniqueOnline.length === 0 ? (
            <span className="text-[11px] text-[#6B7280]">仅当前会话在线</span>
          ) : (
            uniqueOnline.map((p) => (
              <div
                key={p.client_id}
                className="flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#13151C] px-2 py-1 text-[11px]"
              >
                <span
                  className="flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-[#090A0D]"
                  style={{ backgroundColor: p.avatar_color }}
                >
                  {p.name.slice(0, 1)}
                </span>
                <span className="max-w-[96px] truncate text-[#E5E7EB]">{p.name}</span>
                <span className="text-[10px] text-[#6B7280]">
                  {VIEW_LABEL[p.active_view] || p.active_view}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2">
        <div className="flex items-center gap-1 rounded-lg bg-[#090A0D] p-0.5">
          <button
            type="button"
            onClick={() => setTab('comments')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              tab === 'comments'
                ? 'bg-[#191C26] text-[#F3F4F6]'
                : 'text-[#7C8496] hover:text-[#D1D5DB]'
            }`}
          >
            <MessageSquare className="h-3 w-3" />
            批注 ({skuComments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('activity')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              tab === 'activity'
                ? 'bg-[#191C26] text-[#F3F4F6]'
                : 'text-[#7C8496] hover:text-[#D1D5DB]'
            }`}
          >
            <Clock className="h-3 w-3" />
            动态 ({activityLog.length})
          </button>
        </div>

        {tab === 'comments' && (
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[#7C8496]">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
              className="accent-[#E5A93C]"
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
              <div className="flex items-center justify-between rounded-lg border border-[#E5A93C]/30 bg-[#E5A93C]/10 px-2.5 py-1.5 text-[11px] text-[#FDE68A]">
                <span className="truncate font-mono-tabular">
                  筛选节点：{collabTargetNodeId}
                </span>
                <button
                  type="button"
                  onClick={() => setCollabDrawerOpen(true, null)}
                  className="text-[10px] underline hover:text-white"
                >
                  全部
                </button>
              </div>
            )}

            {skuComments.length === 0 ? (
              <div className="py-12 text-center text-[11px] text-[#6B7280]">
                当前 SKU 暂无待处理批注
              </div>
            ) : (
              skuComments.map((c) => (
                <div
                  key={c.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    c.resolved
                      ? 'border-white/[0.05] bg-[#0B0D12] opacity-65'
                      : 'border-white/[0.08] bg-[#151822]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-[#090A0D]"
                        style={{ backgroundColor: c.author_color }}
                      >
                        {c.author_name.slice(0, 1)}
                      </span>
                      <span className="truncate font-medium text-[#F3F4F6]">
                        {c.author_name}
                      </span>
                      <span className="text-[10px] text-[#7C8496]">
                        {ROLE_LABEL[c.author_role] || c.author_role}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void toggleCommentResolved(c.id)}
                        title={c.resolved ? '重新打开' : '标记已解决'}
                        className="rounded p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#22C55E]"
                      >
                        {c.resolved ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#22C55E]" />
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
                          className="rounded p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#EF4444]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {c.node_id && (
                    <div className="mt-1 font-mono-tabular text-[10px] text-[#E5A93C]">
                      @{c.node_id}
                    </div>
                  )}
                  <p className="mt-1.5 whitespace-pre-wrap text-[12px] leading-relaxed text-[#D1D5DB]">
                    {c.content}
                  </p>
                  <div className="mt-1.5 font-mono-tabular text-[10px] text-[#6B7280]">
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
              <div className="py-12 text-center text-[11px] text-[#6B7280]">
                暂无团队操作记录
              </div>
            ) : (
              activityLog.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-2 border-b border-white/[0.05] pb-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#E5E7EB]">
                      <span className="font-medium text-[#F3F4F6]">
                        {item.actor_name}
                      </span>{' '}
                      <span className="text-[#9CA3AF]">{item.action}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[#E5A93C]">
                      {item.target_label}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[#6B7280]">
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
        <div className="border-t border-white/[0.07] bg-[#0B0D12] p-3">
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
                    : `给 ${activeSku?.sku_code || '当前项目'} 添加审校批注...`
                }
                className="flex-1 resize-none rounded-lg border border-white/[0.09] bg-[#13151C] px-2.5 py-2 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
              />
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSubmit()}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#E5A93C] text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:opacity-40"
                aria-label="发送批注"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="w-full rounded-lg border border-white/[0.1] bg-[#151822] py-2 text-xs text-[#D1D5DB] hover:border-[#E5A93C]/50 hover:text-white"
            >
              登录具备批注权限的账号
            </button>
          )}
        </div>
      )}
    </div>
  );
}
