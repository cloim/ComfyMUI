import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bookmark,
  Check,
  Link2,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteReference,
  downloadReferenceFile,
  fetchReferences,
  referenceThumbUrl,
  saveReferenceFile,
  saveReferenceUrl,
  type ReferenceCollection,
  type ReferenceItem,
} from '../references';
import { Modal, SelectControl, Spinner } from './ui';

export function ReferencePickerModal({
  open,
  onClose,
  onSelectFile,
  multiAdd = false,
  remainingSlots,
  title = '레퍼런스 보관함에서 선택',
}: {
  open: boolean;
  onClose: () => void;
  onSelectFile: (file: File) => Promise<boolean>;
  multiAdd?: boolean;
  remainingSlots?: number;
  title?: string;
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState<ReferenceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [collections, setCollections] = useState<ReferenceCollection[]>([]);
  const [selectedCollection, setSelectedCollection] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [selectingId, setSelectingId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState('');

  const load = useCallback(
    async (opts: { collection: string; query: string; offset?: number; append?: boolean }) => {
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError('');
      try {
        const res = await fetchReferences({
          collection: opts.collection,
          query: opts.query,
          limit: 48,
          offset: opts.offset || 0,
        });
        setItems((prev) => (opts.append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        setCollections(res.collections);
      } catch (err) {
        setError((err as Error).message || '레퍼런스 보관함을 불러오지 못했어요');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      setSelectingId('');
      setDeletingId('');
      setAddedIds(new Set());
      setLinkOpen(false);
      setLinkUrl('');
      setError('');
      return;
    }
    void load({ collection: selectedCollection, query: activeQuery });
  }, [open, selectedCollection, activeQuery, load]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setActiveQuery(searchInput.trim());
  }

  function clearSearch() {
    setSearchInput('');
    setActiveQuery('');
  }

  async function handleUploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    setUploading(true);
    setError('');
    try {
      for (const file of files) {
        await saveReferenceFile(file, {
          collection: selectedCollection || '기본',
        });
      }
      await load({ collection: selectedCollection, query: activeQuery });
    } catch (err) {
      setError((err as Error).message || '보관함에 이미지를 저장하지 못했어요');
    } finally {
      setUploading(false);
    }
  }

  async function handleSaveLink(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = linkUrl.trim();
    if (!trimmed || uploading) return;
    setUploading(true);
    setError('');
    try {
      await saveReferenceUrl({
        url: trimmed,
        collection: selectedCollection || undefined,
      });
      setLinkUrl('');
      setLinkOpen(false);
      await load({ collection: selectedCollection, query: activeQuery });
    } catch (err) {
      setError((err as Error).message || '링크 이미지를 보관함에 저장하지 못했어요');
    } finally {
      setUploading(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    if (uploading) return;
    const files = Array.from(e.clipboardData?.items || [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (files.length) {
      e.preventDefault();
      void handleUploadFiles(files);
    }
  }

  async function handlePick(item: ReferenceItem) {
    if (selectingId || deletingId) return;
    if (multiAdd && remainingSlots !== undefined && remainingSlots <= 0) return;
    setSelectingId(item.id);
    setError('');
    try {
      const file = await downloadReferenceFile(item);
      const ok = await onSelectFile(file);
      if (ok) {
        if (multiAdd) {
          setAddedIds((prev) => new Set(prev).add(item.id));
        } else {
          onClose();
        }
      }
    } catch (err) {
      setError((err as Error).message || '이미지를 불러오지 못했어요');
    } finally {
      setSelectingId('');
    }
  }

  async function handleDelete(e: React.MouseEvent, item: ReferenceItem) {
    e.stopPropagation();
    if (deletingId || selectingId) return;
    setDeletingId(item.id);
    setError('');
    try {
      await deleteReference(item.id);
      setItems((prev) => prev.filter((candidate) => candidate.id !== item.id));
      setTotal((prev) => Math.max(0, prev - 1));
      setCollections((prev) =>
        prev
          .map((col) =>
            col.name === item.collection ? { ...col, count: Math.max(0, col.count - 1) } : col,
          )
          .filter((col) => col.count > 0),
      );
    } catch (err) {
      setError((err as Error).message || '삭제하지 못했어요');
    } finally {
      setDeletingId('');
    }
  }

  const limitReached = multiAdd && remainingSlots !== undefined && remainingSlots <= 0;
  const hasMore = items.length < total;

  return (
    <Modal
      title={title}
      open={open}
      onClose={onClose}
      size="xl"
      confirmOnEnter={false}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-2xs text-muted">
            {multiAdd
              ? addedIds.size > 0
                ? `${addedIds.size}개 추가했어요${remainingSlots !== undefined ? ` · 남은 슬롯 ${remainingSlots}개` : ''}`
                : '사진을 클릭하면 참조 이미지로 바로 추가돼요 · Ctrl+V로 보관함에 바로 저장'
              : '사진을 클릭하면 원본을 바로 참조 이미지에 넣어요 · Ctrl+V로 보관함에 추가'}
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            닫기
          </button>
        </div>
      }
    >
      <div onPaste={handlePaste} className="flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <SelectControl
              aria-label="레퍼런스 컬렉션 선택"
              value={selectedCollection}
              onChange={(e) => setSelectedCollection(e.target.value)}
              className="min-w-0 flex-1"
            >
              <option value="">전체 보관함</option>
              {collections.map((col) => (
                <option key={col.name} value={col.name}>
                  {col.name} ({col.count})
                </option>
              ))}
            </SelectControl>
            <button
              type="button"
              aria-label="보관함 새로고침"
              title="새로고침"
              disabled={loading}
              onClick={() => void load({ collection: selectedCollection, query: activeQuery })}
              className="btn-secondary shrink-0 px-2.5"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          <form
            onSubmit={handleSearchSubmit}
            className="flex min-w-0 flex-1 items-center gap-1.5"
          >
            <div className="relative min-w-0 flex-1">
              <input
                type="search"
                aria-label="보관함 검색"
                placeholder="제목·컬렉션·사이트 검색..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="field w-full pr-7 text-xs"
              />
              {(searchInput || activeQuery) && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  onClick={clearSearch}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <button type="submit" disabled={loading} className="btn-secondary shrink-0">
              <Search size={14} />
              검색
            </button>
          </form>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <label
              className={`btn-secondary flex cursor-pointer items-center gap-1.5 text-xs ${uploading ? 'opacity-60' : ''}`}
            >
              {uploading ? <Spinner /> : <Upload size={14} />}
              보관함에 올리기
              <input
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                disabled={uploading}
                onChange={(e) => {
                  if (e.target.files) void handleUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              aria-expanded={linkOpen}
              disabled={uploading}
              onClick={() => setLinkOpen((v) => !v)}
              className="btn-secondary flex items-center gap-1.5 text-xs"
            >
              <Link2 size={14} />
              링크 저장
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              onClose();
              navigate('/settings?tab=connection');
            }}
            className="inline-flex items-center gap-1 text-2xs font-semibold text-muted hover:text-ink"
          >
            <Settings size={12} />
            Chrome 확장 연결 설정
          </button>
        </div>

        {linkOpen && (
          <form onSubmit={(e) => void handleSaveLink(e)} className="flex items-center gap-1.5">
            <input
              type="text"
              inputMode="url"
              aria-label="보관함에 저장할 이미지 링크"
              placeholder="이미지 URL 또는 공유 링크 입력"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              disabled={uploading}
              className="field min-w-0 flex-1 text-xs"
              autoFocus
            />
            <button
              type="submit"
              disabled={uploading || !linkUrl.trim()}
              className="btn-primary shrink-0"
            >
              {uploading ? <Spinner /> : '저장'}
            </button>
          </form>
        )}

        {error && (
          <div role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {limitReached && (
          <div className="rounded-xl bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
            참조 이미지는 최대 10장까지 추가할 수 있어요.
          </div>
        )}

        {loading ? (
          <div className="flex min-h-56 items-center justify-center gap-2 text-xs text-muted">
            <Spinner />
            레퍼런스 보관함을 불러오는 중이에요
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-56 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-paper text-ink">
              <Bookmark size={22} />
            </span>
            <div className="flex max-w-md flex-col gap-1">
              <p className="text-sm font-semibold text-ink">
                {activeQuery || selectedCollection
                  ? '조건에 맞는 레퍼런스 이미지가 없어요'
                  : '아직 보관된 레퍼런스 이미지가 없어요'}
              </p>
              <p className="text-xs leading-relaxed text-muted">
                Chrome 확장으로 Instagram 북마크·웹 이미지를 1클릭 저장하거나, 여기서 이미지를 바로
                올리거나 Ctrl+V로 붙여넣을 수 있어요.
              </p>
            </div>
            {!activeQuery && !selectedCollection && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  onClose();
                  navigate('/settings?tab=connection');
                }}
              >
                <Settings size={14} />
                설정 &gt; 연결에서 Chrome 확장 연결하기
              </button>
            )}
          </div>
        ) : (
          <div className="flex max-h-[58vh] flex-col gap-3 overflow-y-auto pr-1">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
              {items.map((item) => {
                const isPicking = selectingId === item.id;
                const isDeleting = deletingId === item.id;
                const isAdded = addedIds.has(item.id);
                const label = item.title || item.sourceSite || item.collection || '레퍼런스';
                return (
                  <div
                    key={item.id}
                    className={`group relative flex flex-col overflow-hidden rounded-xl border transition-all ${
                      isAdded
                        ? 'border-olive ring-2 ring-olive/40'
                        : 'border-line bg-white hover:border-ink/40'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={Boolean(selectingId) || Boolean(deletingId) || limitReached}
                      onClick={() => void handlePick(item)}
                      className="flex flex-1 flex-col text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ink disabled:opacity-60"
                    >
                      <div className="relative aspect-[3/4] w-full overflow-hidden bg-paper">
                        <img
                          src={referenceThumbUrl(item.id)}
                          alt={label}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                        />
                        {item.collection && (
                          <span className="absolute left-1.5 top-1.5 max-w-[70%] truncate rounded-md bg-ink/75 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                            {item.collection}
                          </span>
                        )}
                        <span className="absolute bottom-1.5 right-1.5 rounded-md bg-ink/70 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-xs">
                          {item.width}×{item.height}
                        </span>
                        {isAdded && (
                          <span className="absolute bottom-1.5 left-1.5 flex items-center gap-0.5 rounded-full bg-olive px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                            <Check size={11} />
                            추가됨
                          </span>
                        )}
                        {(isPicking || isDeleting) && (
                          <div className="absolute inset-0 flex items-center justify-center bg-ink/45 text-white backdrop-blur-[1px]">
                            <Spinner />
                          </div>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
                        <span className="truncate text-2xs font-medium text-ink" title={label}>
                          {label}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`${label} 삭제`}
                      title="보관함에서 삭제"
                      disabled={Boolean(selectingId) || Boolean(deletingId)}
                      onClick={(e) => void handleDelete(e, item)}
                      className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-ink/70 text-white opacity-0 transition-opacity hover:bg-red-600 focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
            </div>

            {hasMore && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() =>
                    void load({
                      collection: selectedCollection,
                      query: activeQuery,
                      offset: items.length,
                      append: true,
                    })
                  }
                  className="btn-secondary"
                >
                  {loadingMore ? <Spinner /> : null}
                  더 불러오기 ({items.length}/{total})
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
