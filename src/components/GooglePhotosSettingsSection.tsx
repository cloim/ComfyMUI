import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Info,
  KeyRound,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import {
  disconnectGooglePhotos,
  saveGooglePhotosConfig,
  startGooglePhotosAuth,
  useGooglePhotosStatus,
} from '../google-photos';
import { useStudioSelector } from '../studio';
import { FieldError, GoogleLogoIcon, Section, Spinner, Status } from './ui';
import { copyText } from '../clipboard';

export function GooglePhotosSettingsSection() {
  const notify = useStudioSelector((s) => s.notify);
  const { status, loading, error: loadError, refresh } = useGooglePhotosStatus();
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState('');
  const initializedRef = useRef(false);
  const clientIdInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!status || initializedRef.current) return;
    initializedRef.current = true;
    setClientId(status.clientId || '');
    setRedirectUri(status.redirectUri || '');
    if (!status.configured) setConfigOpen(true);
  }, [status]);

  // Handle OAuth callback query parameters (?tab=connection&gphotos=connected|error).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('gphotos');
    if (!result) return;
    const message = params.get('message');
    if (result === 'connected') {
      notify('Google 포토 계정을 연결했어요. 이제 Google 포토에서 사진을 바로 불러올 수 있어요');
      void refresh();
    } else if (result === 'error') {
      const msg = message || 'Google 포토 연결에 실패했어요';
      setLocalError(msg);
      notify(msg);
    }
    params.delete('gphotos');
    params.delete('message');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [notify, refresh]);

  const effectiveRedirectUri =
    redirectUri.trim() ||
    status?.suggestedRedirectUri ||
    `${window.location.origin}/api/google-photos/callback`;
  const errorMessage = localError || loadError;
  const busy = saving || connecting || disconnecting;

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setLocalError('');
    setSaving(true);
    try {
      const next = await saveGooglePhotosConfig({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        redirectUri: redirectUri.trim(),
      });
      setClientId(next.clientId);
      setClientSecret('');
      setRedirectUri(next.redirectUri);
      notify('Google 포토 OAuth 설정을 저장했어요');
      if (next.configured) setConfigOpen(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleConnect() {
    setLocalError('');
    setConnecting(true);
    try {
      if (
        configOpen &&
        (clientId.trim() !== (status?.clientId || '') ||
          clientSecret.trim() ||
          redirectUri.trim() !== (status?.redirectUri || ''))
      ) {
        await saveGooglePhotosConfig({
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim() || undefined,
          redirectUri: redirectUri.trim(),
        });
        setClientSecret('');
      }
      const authUrl = await startGooglePhotosAuth('/settings?tab=connection');
      window.location.assign(authUrl);
    } catch (err) {
      setLocalError((err as Error).message);
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    setLocalError('');
    setDisconnecting(true);
    try {
      await disconnectGooglePhotos(false);
      notify('Google 포토 연결을 해제했어요');
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setDisconnecting(false);
    }
  }

  async function copyRedirectUri() {
    try {
      await copyText(effectiveRedirectUri);
      setCopied(true);
      notify('Redirect URI를 복사했어요');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify('클립보드 복사에 실패했어요. 주소를 직접 복사해 주세요');
    }
  }

  const badgeDot = status?.connected
    ? 'bg-olive'
    : status?.configured
      ? 'bg-amber-500'
      : 'bg-stone-400';
  const badgeLabel = loading
    ? '확인 중'
    : status?.connected
      ? '연결됨'
      : status?.configured
        ? '연결 안 됨'
        : '앱 설정 필요';

  return (
    <Section
      title="Google 포토 연결"
      icon={GoogleLogoIcon}
      action={
        <div className="-my-1 flex items-center">
          <Status>
            <span className={`h-1.5 w-1.5 rounded-full ${badgeDot}`} />
            {badgeLabel}
          </Status>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs leading-relaxed text-muted">
          Google 공식 <strong className="text-ink">Photos Picker API</strong>로 연결해요. 만들기
          화면에서 Google 포토 창을 열어 앨범·검색·즐겨찾기 사진을 고르면 원본(HEIC 자동 변환
          포함)을 바로 참조 이미지로 불러옵니다.
        </p>

        {status?.connected && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl bg-lime/20 p-4 text-xs text-olive"
          >
            <div className="flex min-w-0 items-center gap-3">
              {status.user?.picture ? (
                <img
                  src={status.user.picture}
                  alt={status.user.name || 'Google 프로필'}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 shrink-0 rounded-full border border-olive/20 object-cover"
                />
              ) : (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-olive/15 text-olive">
                  <Check size={16} />
                </span>
              )}
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="flex items-center gap-1.5 font-semibold">
                  <Check size={15} className="shrink-0" />
                  <span className="truncate">
                    {status.user?.email
                      ? `${status.user.name ? `${status.user.name} (` : ''}${status.user.email}${status.user.name ? ')' : ''}`
                      : 'Google 포토 계정에 연결했어요'}
                  </span>
                </p>
                <p className="text-2xs text-olive/80">
                  Google Photos Picker API 연결됨 · 선택한 사진만 안전하게 읽기
                </p>
              </div>
            </div>
          </div>
        )}

        {status?.needsHttpsWarning && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
            <div className="flex flex-col gap-1 leading-relaxed">
              <p className="font-semibold">원격 접속에서는 HTTPS Redirect URI가 필요해요</p>
              <p>
                Google OAuth는 <code>http://localhost</code> 외의 원격 HTTP 주소(예: Tailscale IP)를
                허용하지 않아요. <code>tailscale serve</code> HTTPS 주소로 접속하거나 아래{' '}
                <strong>OAuth 앱 설정</strong>에 Tailscale HTTPS 주소를 입력해 주세요.
              </p>
            </div>
          </div>
        )}

        <div data-ui-audit-row className="flex flex-wrap items-center gap-2">
          {!status?.connected ? (
            <button
              type="button"
              disabled={busy || loading || (!status?.configured && !clientId.trim())}
              onClick={() => void handleConnect()}
              className="btn-primary"
            >
              {connecting ? <Spinner /> : <ExternalLink size={15} />}
              Google 포토 연결
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConnect()}
                className="btn-secondary"
              >
                {connecting ? <Spinner /> : <RefreshCw size={15} />}
                다시 연결
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                className="btn-secondary text-red-700"
              >
                {disconnecting ? <Spinner /> : <LogOut size={15} />}
                연결 해제
              </button>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((v) => !v)}
            className="btn-secondary"
          >
            <KeyRound size={15} />
            OAuth 앱 설정
            <ChevronDown
              size={14}
              className={`transition-transform ${configOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        <FieldError anchor={clientIdInput} message={errorMessage} id="google-photos-error" />

        {configOpen && (
          <form
            onSubmit={(e) => void handleSaveConfig(e)}
            className="flex flex-col gap-3 rounded-xl border border-line bg-paper p-4"
          >
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-ink">Google Cloud OAuth 클라이언트 정보</span>
              <span className="text-2xs text-muted">
                Client Secret은 서버 DB에만 보관되며 브라우저로 다시 전송되지 않아요
                {status?.source === 'env' ? ' · 현재 환경변수(.env) 값 사용 중' : ''}
              </span>
            </div>

            <label className="flex flex-col gap-1.5 text-xs font-semibold">
              Client ID
              <input
                ref={clientIdInput}
                type="text"
                aria-label="Google Client ID"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="field font-mono"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="예: 1234567890-xxxx.apps.googleusercontent.com"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-semibold">
              Client Secret
              <input
                type="password"
                aria-label="Google Client Secret"
                autoComplete="new-password"
                className="field font-mono"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={
                  status?.hasSecret
                    ? '저장됨 (변경할 때만 새 시크릿 입력)'
                    : 'GOCSPX-... 형태의 Client Secret 입력'
                }
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-1.5 text-xs font-semibold">
                Redirect URI (선택 · 비우면 현재 접속 주소 사용)
                <input
                  type="text"
                  inputMode="url"
                  aria-label="Google Redirect URI"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="field font-mono"
                  value={redirectUri}
                  onChange={(e) => setRedirectUri(e.target.value)}
                  placeholder={
                    status?.suggestedRedirectUri ||
                    'https://my-host.tailnet.ts.net/api/google-photos/callback'
                  }
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-2xs text-muted">
                <span className="min-w-0 truncate font-mono" title={effectiveRedirectUri}>
                  등록할 리디렉션 URI: <strong className="text-ink">{effectiveRedirectUri}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => void copyRedirectUri()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-semibold text-ink hover:bg-paper"
                >
                  {copied ? <Check size={12} className="text-olive" /> : <Copy size={12} />}
                  {copied ? '복사됨' : '복사'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="submit" disabled={busy || !clientId.trim()} className="btn-primary">
                {saving ? <Spinner /> : <Check size={15} />}
                앱 설정 저장
              </button>
            </div>
          </form>
        )}

        <details
          open={guideOpen}
          onToggle={(e) => setGuideOpen(e.currentTarget.open)}
          className="rounded-xl bg-paper p-4"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-ink">
            <span className="flex items-center gap-2">
              <Info size={16} className="shrink-0 text-muted" />
              최초 1회 Google Cloud 설정 안내
            </span>
            <ChevronDown
              size={14}
              className={`shrink-0 text-muted transition-transform ${guideOpen ? 'rotate-180' : ''}`}
            />
          </summary>
          <ol className="mt-3 flex list-decimal flex-col gap-1.5 pl-4 text-xs leading-relaxed text-muted">
            <li>
              <a
                href="https://console.cloud.google.com/apis/library/photospicker.googleapis.com"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-ink underline underline-offset-2"
              >
                Google Cloud Console
              </a>
              에서 프로젝트를 고르고 <strong>Google Photos Picker API</strong>를 사용 설정해요.
            </li>
            <li>
              <strong>Google Auth Platform &gt; 대상(Audience)</strong>에서 본인 Gmail을{' '}
              <strong>테스트 사용자</strong>로 추가해요 (개인용 Testing 모드에서는 별도 Google 심사
              없이 바로 동작하며, 7일마다 한 번만 다시 연결하면 돼요).
            </li>
            <li>
              <strong>클라이언트 &gt; OAuth 클라이언트 만들기 &gt; 웹 애플리케이션</strong>을 선택하고{' '}
              <strong>승인된 리디렉션 URI</strong>에 아래 주소를 등록해요.
              <br />
              개발용: <code>http://localhost:5173/api/google-photos/callback</code>
              <br />
              Docker + Tailscale 운영용:{' '}
              <code>https://&lt;기기명&gt;.&lt;테일넷&gt;.ts.net/api/google-photos/callback</code>
            </li>
            <li>
              발급된 <strong>Client ID</strong>와 <strong>Client Secret</strong>을 위에 저장(또는{' '}
              <code>.env</code>에 <code>GOOGLE_PHOTOS_CLIENT_ID</code>,{' '}
              <code>GOOGLE_PHOTOS_CLIENT_SECRET</code> 설정)한 뒤 <strong>Google 포토 연결</strong>
              을 누르면 완료돼요.
            </li>
          </ol>
        </details>
      </div>
    </Section>
  );
}
