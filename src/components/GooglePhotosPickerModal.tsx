import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ExternalLink, RefreshCw, Settings } from 'lucide-react';
import {
  createGooglePhotosSession,
  deleteGooglePhotosSession,
  downloadGooglePhotosMediaFile,
  fetchGooglePhotosMediaItems,
  fetchGooglePhotosSession,
  googlePhotosThumbUrl,
  useGooglePhotosStatus,
  type GooglePhotosMediaItem,
  type GooglePhotosSession,
} from '../google-photos';
import { GoogleLogoIcon, Modal, Spinner } from './ui';

type Phase = 'idle' | 'creating' | 'waiting' | 'importing' | 'review';

export function GooglePhotosPickerModal({
  open,
  onClose,
  onSelectFiles,
  maxItems = 1,
  title = 'Google 포토에서 이미지 선택',
}: {
  open: boolean;
  onClose: () => void;
  onSelectFiles: (files: File[]) => Promise<boolean>;
  maxItems?: number;
  title?: string;
}) {
  const navigate = useNavigate();
  const { status, loading: statusLoading, refresh: refreshStatus } = useGooglePhotosStatus();
  const [phase, setPhase] = useState<Phase>('idle');
  const [session, setSession] = useState<GooglePhotosSession | null>(null);
  const [pickerOpened, setPickerOpened] = useState(false);
  const [items, setItems] = useState<GooglePhotosMediaItem[]>([]);
  const [skippedVideos, setSkippedVideos] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState('');
  const sessionRef = useRef<GooglePhotosSession | null>(null);
  const importingRef = useRef(false);
  // Changes when the dialog closes or starts over, so work begun before that stops quietly.
  const runRef = useRef(0);
  // A failed start waits for the user instead of asking Google again at once.
  const startedRef = useRef(false);
  // The parent passes new functions on every render; they must not restart the session.
  const callbacks = useRef({ onClose, onSelectFiles });
  callbacks.current = { onClose, onSelectFiles };

  const connected = Boolean(status?.connected);

  const cleanupSession = useCallback(() => {
    const active = sessionRef.current;
    sessionRef.current = null;
    if (active?.id) {
      void deleteGooglePhotosSession(active.id);
    }
  }, []);

  const importPickedItems = useCallback(
    async (sessionId: string, picked: GooglePhotosMediaItem[]) => {
      if (importingRef.current) return;
      importingRef.current = true;
      const run = runRef.current;
      setPhase('importing');
      setError('');
      try {
        const photos = picked.filter((item) => item.type !== 'VIDEO');
        const videos = picked.length - photos.length;
        setSkippedVideos(videos);
        setItems(photos);

        if (!photos.length) {
          setError('동영상은 참조 이미지로 사용할 수 없어요. 사진 항목을 선택해 주세요');
          setPhase('review');
          return;
        }

        const targets = photos.slice(0, Math.max(1, maxItems));
        const files: File[] = [];
        for (let i = 0; i < targets.length; i++) {
          setProgressText(
            targets.length > 1
              ? `Google 포토에서 사진 불러오는 중 (${i + 1}/${targets.length})...`
              : 'Google 포토에서 원본 사진을 불러오는 중이에요...',
          );
          const file = await downloadGooglePhotosMediaFile(sessionId, targets[i].id);
          if (run !== runRef.current) return;
          files.push(file);
        }

        setProgressText('ComfyUI에 업로드하는 중이에요...');
        const ok = await callbacks.current.onSelectFiles(files);
        if (run !== runRef.current) return;
        if (ok) {
          cleanupSession();
          callbacks.current.onClose();
        } else {
          setPhase('review');
        }
      } catch (err) {
        if (run !== runRef.current) return;
        setError((err as Error).message || '선택한 Google 포토 이미지를 불러오지 못했어요');
        setPhase('review');
      } finally {
        if (run === runRef.current) {
          setProgressText('');
          importingRef.current = false;
        }
      }
    },
    [cleanupSession, maxItems],
  );

  const startNewSession = useCallback(async () => {
    cleanupSession();
    const run = ++runRef.current;
    startedRef.current = true;
    importingRef.current = false;
    setError('');
    setItems([]);
    setSkippedVideos(0);
    setPickerOpened(false);
    setPhase('creating');
    try {
      const created = await createGooglePhotosSession(Math.max(1, maxItems));
      if (run !== runRef.current) {
        void deleteGooglePhotosSession(created.id);
        return;
      }
      sessionRef.current = created;
      setSession(created);
      setPhase('waiting');
    } catch (err) {
      if (run !== runRef.current) return;
      setError((err as Error).message || 'Google 포토 피커 세션을 시작하지 못했어요');
      setPhase('idle');
    }
  }, [cleanupSession, maxItems]);

  useEffect(() => {
    if (!open) {
      runRef.current++;
      startedRef.current = false;
      cleanupSession();
      setSession(null);
      setPhase('idle');
      setPickerOpened(false);
      setItems([]);
      setSkippedVideos(0);
      setProgressText('');
      setError('');
      importingRef.current = false;
      return;
    }
    void refreshStatus();
  }, [open, refreshStatus, cleanupSession]);

  useEffect(() => {
    if (!open || !connected || phase !== 'idle' || startedRef.current) return;
    void startNewSession();
  }, [open, connected, phase, startNewSession]);

  const checkSessionOnce = useCallback(async () => {
    const active = sessionRef.current;
    if (!active?.id || importingRef.current) return;
    const run = runRef.current;
    try {
      const next = await fetchGooglePhotosSession(active.id);
      if (run !== runRef.current) return;
      setSession(next);
      if (next.mediaItemsSet) {
        const res = await fetchGooglePhotosMediaItems(next.id, { pageSize: 50 });
        if (run !== runRef.current) return;
        await importPickedItems(next.id, res.items);
      }
    } catch (err) {
      if (run !== runRef.current) return;
      setError((err as Error).message || 'Google 포토 선택 상태를 확인하지 못했어요');
    }
  }, [importPickedItems]);

  // Poll session status while waiting for the user to finish picking in Google Photos.
  useEffect(() => {
    if (!open || phase !== 'waiting' || !session?.id) return;
    let cancelled = false;
    const intervalMs = Math.max(2000, Math.round((session.pollIntervalSeconds || 3) * 1000));
    const timer = window.setInterval(() => {
      if (!cancelled) void checkSessionOnce();
    }, intervalMs);

    const onFocus = () => {
      if (!cancelled && document.visibilityState === 'visible') {
        void checkSessionOnce();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [open, phase, session?.id, session?.pollIntervalSeconds, checkSessionOnce]);

  function openGooglePickerWindow() {
    if (!session?.pickerUri) return;
    const targetUrl = session.pickerAutocloseUri || session.pickerUri;
    window.open(targetUrl, '_blank', 'noopener');
    setPickerOpened(true);
  }

  return (
    <Modal
      title={title}
      open={open}
      onClose={onClose}
      size="lg"
      confirmOnEnter={false}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-2xs text-muted">
            {connected && maxItems > 1
              ? `최대 ${maxItems}장까지 한 번에 선택할 수 있어요`
              : connected
                ? 'Google 포토에서 사진을 고르고 완료를 누르면 자동으로 불러와요'
                : ''}
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            닫기
          </button>
        </div>
      }
    >
      {statusLoading && !status ? (
        <div className="flex min-h-48 items-center justify-center gap-2 text-xs text-muted">
          <Spinner />
          Google 포토 연결 상태를 확인하는 중이에요
        </div>
      ) : !connected ? (
        <div className="flex flex-col items-center justify-center gap-4 px-4 py-10 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-paper text-ink">
            <GoogleLogoIcon size={24} />
          </span>
          <div className="flex max-w-sm flex-col gap-1.5">
            <p className="text-sm font-semibold text-ink">Google 포토가 연결되어 있지 않아요</p>
            <p className="text-xs leading-relaxed text-muted">
              설정 &gt; 연결에서 Google 포토를 연결하면 Google 공식 피커에서 앨범·검색·즐겨찾기
              사진을 골라 바로 참조 이미지로 넣을 수 있어요.
            </p>
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              onClose();
              navigate('/settings?tab=connection');
            }}
          >
            <Settings size={15} />
            설정 &gt; 연결로 이동
          </button>
        </div>
      ) : phase === 'creating' ? (
        <div className="flex min-h-48 items-center justify-center gap-2 text-xs text-muted">
          <Spinner />
          Google 포토 선택 창을 준비하는 중이에요
        </div>
      ) : phase === 'importing' ? (
        <div className="flex min-h-48 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
          <Spinner />
          <p className="text-xs font-semibold text-ink">
            {progressText || '선택한 사진을 불러오는 중이에요...'}
          </p>
          {skippedVideos > 0 && (
            <p className="text-2xs text-muted">동영상 {skippedVideos}개는 제외했어요</p>
          )}
        </div>
      ) : phase === 'review' ? (
        <div className="flex flex-col gap-3">
          {error && (
            <div role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}
          {items.length > 0 && session?.id && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void importPickedItems(session.id, [item])}
                  className="group flex flex-col overflow-hidden rounded-xl border border-line bg-white text-left hover:border-ink/40"
                >
                  <div className="relative aspect-square w-full overflow-hidden bg-paper">
                    <img
                      src={googlePhotosThumbUrl(session.id, item.id)}
                      alt={item.filename || 'Google 포토'}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <span className="truncate px-2 py-1.5 text-2xs font-medium text-ink">
                    {item.filename || '선택한 사진'}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {items.length > 0 && session?.id && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => void importPickedItems(session.id, items)}
              >
                <Check size={15} />
                선택한 사진 다시 불러오기
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void startNewSession()}
            >
              <RefreshCw size={14} />
              다시 선택하기
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-4 px-4 py-8 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-paper text-ink">
            <GoogleLogoIcon size={24} />
          </span>
          <div className="flex max-w-md flex-col gap-1.5">
            <p className="text-sm font-semibold text-ink">
              {pickerOpened
                ? 'Google 포토에서 사진 선택을 기다리고 있어요'
                : 'Google 포토에서 사진을 선택해 주세요'}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              {pickerOpened
                ? '열린 Google 포토 탭에서 사진을 고르고 완료를 누르면 이 화면에 자동으로 반영돼요.'
                : '아래 버튼을 누르면 Google 공식 포토 피커가 새 탭으로 열려요. 앨범·검색·즐겨찾기에서 사진을 바로 고를 수 있습니다.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="w-full max-w-md rounded-xl bg-red-50 px-3.5 py-2.5 text-left text-xs text-red-700"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2">
            {session?.pickerUri ? (
              <button
                type="button"
                className="btn-primary"
                onClick={openGooglePickerWindow}
              >
                <ExternalLink size={15} />
                {pickerOpened ? 'Google 포토 다시 열기' : 'Google 포토 열기'}
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                onClick={() => void startNewSession()}
              >
                <RefreshCw size={15} />
                세션 다시 시작
              </button>
            )}
            {pickerOpened && session?.id && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void checkSessionOnce()}
              >
                <RefreshCw size={14} />
                선택 완료 확인
              </button>
            )}
          </div>

          {pickerOpened && (
            <div className="flex items-center gap-2 text-2xs text-muted">
              <Spinner />
              <span>선택 완료 자동 감지 중...</span>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
