import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  CheckCircle2,
  FolderTree,
  Images,
  Loader2,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import { uploadAsset } from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { BrandPreset } from '../types/workbench';
import {
  groupFilesBySkuFolder,
  parseSellingPoints,
} from '../utils/board';

interface BatchFolderImportModalProps {
  open: boolean;
  initialFiles: File[];
  brands: BrandPreset[];
  onClose: () => void;
}

function imageFiles(files: File[]): File[] {
  return files.filter((file) => file.type.startsWith('image/'));
}

export function BatchFolderImportModal({
  open,
  initialFiles,
  brands,
  onClose,
}: BatchFolderImportModalProps) {
  const createSkusBatch = useWorkbenchStore((state) => state.createSkusBatch);
  const setNotice = useWorkbenchStore((state) => state.setNotice);
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [brandId, setBrandId] = useState(brands[0]?.id || '');
  const [sellingPointsText, setSellingPointsText] = useState(
    '精工品质 · 旗舰体验、全场景长效耐用'
  );
  const [autoPlan, setAutoPlan] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [completedFiles, setCompletedFiles] = useState(0);

  useEffect(() => {
    if (!open) return;
    setFiles(imageFiles(initialFiles));
    setBrandId((current) => current || brands[0]?.id || '');
    setCompletedFiles(0);
  }, [open, initialFiles, brands]);

  useEffect(() => {
    inputRef.current?.setAttribute('webkitdirectory', '');
    inputRef.current?.setAttribute('directory', '');
  }, [open]);

  const groups = useMemo(() => groupFilesBySkuFolder(files), [files]);
  const importableGroups = groups.filter((group) => group.files.length > 0);
  const totalFiles = importableGroups.reduce(
    (total, group) => total + group.files.length + group.competitors.length,
    0
  );
  const previews = useMemo(
    () =>
      groups.map((group) => {
        const source = group.files[0] || group.competitors[0];
        return source ? URL.createObjectURL(source) : null;
      }),
    [groups]
  );

  useEffect(
    () => () => {
      for (const preview of previews) {
        if (preview) URL.revokeObjectURL(preview);
      }
    },
    [previews]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !importing) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, importing, onClose]);

  if (!open) return null;

  const addFiles = (incoming: File[]) => {
    const accepted = imageFiles(incoming);
    if (accepted.length === 0) {
      setNotice({
        type: 'error',
        text: '没有找到可导入的图片。请拖入按 SKU 子目录整理的文件夹。',
      });
      return;
    }
    setFiles(accepted);
    setCompletedFiles(0);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const handleImport = async () => {
    if (importableGroups.length === 0) {
      setNotice({ type: 'error', text: '请先选择包含图片的 SKU 文件夹。' });
      return;
    }

    setImporting(true);
    setCompletedFiles(0);
    try {
      const items: Array<{
        sku_code: string;
        brand_id: string;
        product_name: string;
        selling_points: string[];
        source_image_url?: string;
        source_images: string[];
        competitor_image_url?: string;
        competitor_images: string[];
      }> = [];

      for (const group of importableGroups) {
        const sourceImages: string[] = [];
        const competitorImages: string[] = [];
        for (const file of group.files) {
          sourceImages.push(await uploadAsset(file));
          setCompletedFiles((count) => count + 1);
        }
        for (const file of group.competitors) {
          competitorImages.push(await uploadAsset(file));
          setCompletedFiles((count) => count + 1);
        }
        items.push({
          sku_code: group.skuCode,
          product_name: group.skuCode,
          brand_id: brandId,
          selling_points: parseSellingPoints(sellingPointsText),
          source_images: sourceImages,
          competitor_images: competitorImages,
        });
      }

      const result = await createSkusBatch(items, autoPlan);
      if (!result) return;
      setNotice({
        type: 'info',
        text: `已从文件夹创建 ${result.created} 个 SKU${
          importableGroups.length < groups.length
            ? `，跳过 ${groups.length - importableGroups.length} 个仅有竞品图的目录`
            : ''
        }${autoPlan ? '，并开始 VLM 策划' : ''}`,
      });
      onClose();
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '文件夹导入失败',
      });
    } finally {
      setImporting(false);
    }
  };

  const progress = totalFiles > 0 ? Math.round((completedFiles / totalFiles) * 100) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-import-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!importing) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--ef-border)] px-5 py-4">
          <div>
            <h2
              id="batch-import-title"
              className="flex items-center gap-2 text-sm font-semibold text-[var(--ef-ink)]"
            >
              <FolderTree className="h-4 w-4 text-[var(--ef-ink)]" />
              按 SKU 文件夹批量建档
            </h2>
            <p className="mt-1 text-xs text-[var(--ef-ink-muted)]">
              每个子目录生成一个 SKU；目录中「竞品」自动归入参考图。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            aria-label="关闭文件夹导入"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDragging(false);
              }
            }}
            onDrop={handleDrop}
            className={`flex min-h-36 flex-col items-center justify-center rounded-xl border border-dashed px-5 py-6 text-center transition-colors ${
              dragging
                ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                : 'border-[var(--ef-border-strong)] bg-[var(--ef-bg)] hover:border-[var(--ef-ink)]'
            }`}
          >
            <UploadCloud
              className={`h-7 w-7 ${dragging ? 'text-[var(--ef-accent)]' : 'text-[var(--ef-ink-muted)]'}`}
            />
            <p className="mt-2 text-xs font-medium text-[var(--ef-ink)]">
              {groups.length > 0
                ? `已识别 ${groups.length} 个 SKU · ${totalFiles} 张图片`
                : '拖入商品文件夹，或选择本地目录'}
            </p>
            <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">
              示例：batch/CUP-01/hero.png、batch/CUP-01/竞品/ref.jpg
            </p>
            <button
              type="button"
              disabled={importing}
              onClick={() => inputRef.current?.click()}
              className="mt-3 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-50"
            >
              选择文件夹
            </button>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept="image/*"
              className="hidden"
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                addFiles(event.target.files ? Array.from(event.target.files) : []);
                event.target.value = '';
              }}
            />
          </div>

          {groups.length > 0 && (
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {groups.map((group, index) => (
                <div
                  key={group.skuCode}
                  className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
                >
                  <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)]">
                    {previews[index] ? (
                      <img
                        src={previews[index] || ''}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Images className="m-3 h-5 w-5 text-[var(--ef-ink-muted)]" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono-tabular text-xs font-semibold text-[var(--ef-ink)]">
                      {group.skuCode}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--ef-ink-muted)]">
                      货源 {group.files.length} · 竞品 {group.competitors.length}
                    </div>
                  </div>
                  {group.files.length > 0 ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ef-verified)]" />
                  ) : (
                    <span className="shrink-0 text-[10px] text-[var(--ef-blocked)]">缺少货源图</span>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[11px] text-[var(--ef-ink-muted)]">
              绑定品牌基因
              <select
                value={brandId}
                onChange={(event) => setBrandId(event.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
              >
                {brands.map((brand) => (
                  <option key={brand.id} value={brand.id}>
                    {brand.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] text-[var(--ef-ink-muted)]">
              默认卖点
              <input
                value={sellingPointsText}
                onChange={(event) => setSellingPointsText(event.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
              />
            </label>
          </div>

          <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-xs text-[var(--ef-ink)]">
            <input
              type="checkbox"
              checked={autoPlan}
              onChange={(event) => setAutoPlan(event.target.checked)}
            />
            <Sparkles className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
            建档后自动执行 VLM 策划与图片入队
          </label>

          {importing && (
            <div className="mt-4 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
              <div className="flex items-center justify-between text-[11px] text-[var(--ef-ink-muted)]">
                <span>{progress < 100 ? '正在上传素材' : '正在创建批次'}</span>
                <span className="font-mono-tabular">
                  {completedFiles}/{totalFiles}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--ef-border)]">
                <div
                  className="h-full rounded-full bg-[var(--ef-primary)] transition-[width] duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-5 py-3.5">
          <p className="text-[11px] text-[var(--ef-ink-muted)]">
            PNG / JPG / WebP / GIF · 单文件 ≤ 15MB
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={importing}
              className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-xs text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleImport()}
              disabled={importing || importableGroups.length === 0}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UploadCloud className="h-3.5 w-3.5" />
              )}
              {importing
                ? '导入中...'
                : `创建 ${importableGroups.length} 个 SKU`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
