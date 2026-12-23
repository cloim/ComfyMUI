import { useState, useEffect } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, Link } from 'react-router-dom';
import { Sparkles, Images, Settings2, WifiOff, Check, Box } from 'lucide-react';
import { StudioProvider, useStudio } from './studio';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HeaderSlotProvider } from './components/HeaderActions';
import Create, { QueueControls } from './screens/Create';
import Gallery from './screens/Gallery';
import ModelLibrary from './screens/ModelLibrary';
import Settings from './screens/Settings';
import { usePwa } from './pwa';
import { SyncConflicts } from './components/SyncConflicts';
import { DatabaseStateProvider, useDatabaseStatus } from './db-state';
const nav = [
  { path: '/create', label: '만들기', icon: Sparkles },
  { path: '/models', label: '모델', icon: Box },
  { path: '/gallery', label: '기록', icon: Images },
  { path: '/settings', label: '설정', icon: Settings2 },
];
export default function App() {
  return (
    <DatabaseStateProvider>
      <StudioProvider>
        <Shell />
      </StudioProvider>
    </DatabaseStateProvider>
  );
}
// Server status. Shown beside the sidebar brand; the header keeps it only on widths
// where the sidebar is hidden but there is still room.
function ConnectionBadge({ state, className }: { state: string; className: string }) {
  const { reconnect, notify } = useStudio();
  const label = state === 'connected' ? '연결됨' : state === 'connecting' ? '연결 중' : '다시 연결';
  const dotColor =
    state === 'connected'
      ? 'bg-olive'
      : state === 'connecting'
        ? 'bg-amber-500 animate-pulse'
        : 'bg-red-600';

  if (state === 'error') {
    return (
      <button
        type="button"
        onClick={() => {
          reconnect();
          notify('ComfyUI 서버에 다시 연결을 시도해요');
        }}
        title="클릭하여 서버에 다시 연결"
        className={`${className} shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-red-300 bg-red-50/50 px-2 py-0.5 text-2xs text-red-600 hover:bg-red-100/50`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
        {label}
      </button>
    );
  }

  return (
    <Link
      to="/settings"
      title={label}
      className={`${className} shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-line bg-paper px-2 py-0.5 text-2xs text-muted hover:text-ink`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
      {label}
    </Link>
  );
}
function Shell() {
  const location = useLocation();
  const page = nav.find((n) => n.path === location.pathname);
  const { connectionState, online, notice, active, notify } = useStudio();
  const { error: storageError } = useDatabaseStatus();
  const pwa = usePwa();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const shared = params.get('shared');
    if (!shared) return;
    if (shared === 'ok') {
      const saved = Number(params.get('saved') || 0);
      const skipped = Number(params.get('skipped') || 0);
      const failed = Number(params.get('failed') || 0);
      if (saved > 0) {
        notify(
          (skipped > 0
            ? `레퍼런스 보관함에 ${saved}장 저장했어요 (중복 ${skipped}장 건너뜀)`
            : `레퍼런스 보관함에 ${saved}장 저장했어요`) +
            (failed > 0 ? `\n${failed}장은 저장하지 못했어요` : ''),
        );
      } else if (skipped > 0) {
        notify(
          '이미 레퍼런스 보관함에 저장된 이미지예요' +
            (failed > 0 ? `\n${failed}장은 저장하지 못했어요` : ''),
        );
      }
    } else if (shared === 'error') {
      notify(params.get('message') || '공유된 이미지를 보관함에 저장하지 못했어요');
    }
    params.delete('shared');
    params.delete('saved');
    params.delete('skipped');
    params.delete('failed');
    params.delete('message');
    const nextSearch = params.toString();
    window.history.replaceState(
      null,
      '',
      `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash}`,
    );
  }, [location.hash, location.pathname, location.search, notify]);
  useEffect(() => {
    const viewport = window.visualViewport;
    let baseWidth = window.innerWidth;
    let baseHeight = Math.max(window.innerHeight, viewport?.height ?? 0);
    const isEditableFocused = () => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return false;
      if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
      if (el.tagName === 'INPUT') {
        const type = (el as HTMLInputElement).type;
        return ![
          'button',
          'checkbox',
          'color',
          'file',
          'hidden',
          'image',
          'radio',
          'range',
          'reset',
          'submit',
        ].includes(type);
      }
      return false;
    };
    const sync = () => {
      if (viewport && viewport.scale !== 1) return;
      const width = window.innerWidth;
      const height = viewport ? viewport.height : window.innerHeight;
      const offsetTop = viewport ? Math.max(0, viewport.offsetTop) : 0;
      if (width !== baseWidth || height > baseHeight) {
        baseWidth = width;
        baseHeight = Math.max(window.innerHeight, height);
      }
      document.documentElement.style.setProperty('--app-height', `${height}px`);
      document.documentElement.style.setProperty('--app-offset-top', `${offsetTop}px`);
      const visualShrink = window.innerHeight - height > 140;
      const layoutShrink = isEditableFocused() && baseHeight - height > 140;
      setKeyboardOpen(visualShrink || layoutShrink);
    };
    sync();
    viewport?.addEventListener('resize', sync);
    viewport?.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('focusin', sync);
    window.addEventListener('focusout', sync);
    return () => {
      viewport?.removeEventListener('resize', sync);
      viewport?.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('focusin', sync);
      window.removeEventListener('focusout', sync);
      document.documentElement.style.removeProperty('--app-height');
      document.documentElement.style.removeProperty('--app-offset-top');
    };
  }, []);
  return (
    <div className="fixed inset-x-0 top-[var(--app-offset-top,0px)] flex h-[var(--app-height,100dvh)] min-h-0 bg-paper text-ink">
      <a
        href="#main"
        className="sr-only z-[2000] rounded-lg bg-ink p-3 text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        본문으로 이동
      </a>
      <aside className="hidden w-[224px] shrink-0 flex-col border-r border-line bg-white px-3 py-4 md:flex xl:w-[232px]">
        <div className="mb-5 flex items-center justify-between gap-1.5 pl-2.5">
          <Link to="/create" className="flex min-w-0 items-center gap-1.5" aria-label="ComfyMUI 홈">
            <img src="/icon.svg" className="h-7 w-7 shrink-0" alt="" />
            <span className="font-display text-base font-extrabold tracking-tight">
              Comfy<span className="font-medium">MUI</span>
            </span>
          </Link>
          <ConnectionBadge state={connectionState} className="flex" />
        </div>
        <nav aria-label="주요 메뉴" className="flex flex-col gap-1">
          {nav.map((n) => (
            <NavLink
              key={n.path}
              to={n.path}
              className={({ isActive }) =>
                `flex min-h-9 items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${isActive ? 'bg-ink text-lime' : 'text-muted hover:bg-paper'}`
              }
            >
              <n.icon size={16} />
              {n.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="z-20 flex h-14 shrink-0 items-center justify-between gap-2.5 border-b border-line bg-paper px-4 pt-[env(safe-area-inset-top)] sm:px-5 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link to="/create" aria-label="ComfyMUI 홈" className="md:hidden">
              <img src="/icon.svg" alt="" className="h-7 w-7" />
            </Link>
            <h1
              data-ui-audit-context-title
              data-ui-audit-contrast
              className="text-base font-bold tracking-tight"
            >
              {page?.label || '만들기'}
            </h1>
            {active && location.pathname !== '/create' && (
              <Link to="/create" className="chip text-olive">
                생성 {active.progress}%
              </Link>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <ConnectionBadge state={connectionState} className="hidden sm:flex md:hidden" />
            {location.pathname === '/create' && <QueueControls />}
            <div
              ref={setHeaderSlot}
              data-header-actions
              className="flex items-center gap-1.5 empty:hidden"
            />
          </div>
        </header>
        <SyncConflicts />
        {(!online || storageError) && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-center gap-2 bg-[#ece4c9] px-4 py-1.5 text-xs text-[#69521e]"
          >
            {!online ? (
              <>
                <WifiOff size={14} />
                오프라인 | 변경 사항은 연결 복구 후 DB에 저장합니다
              </>
            ) : (
              '서버 DB 연결을 확인해 주세요. 저장 대기 중인 변경 사항은 현재 화면에 유지됩니다'
            )}
          </div>
        )}
        {pwa.waiting && (
          <div
            role="status"
            className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-line bg-lime/30 px-4 py-1.5 text-xs text-olive"
          >
            새 버전이 준비됐어요
            <button
              type="button"
              className="rounded-md border border-olive/40 px-2 py-0.5 font-semibold"
              onClick={pwa.update}
            >
              새로고침
            </button>
          </div>
        )}
        <main
          id="main"
          tabIndex={-1}
          className={`min-h-0 flex-1 outline-none ${['/gallery', '/models'].includes(location.pathname) ? 'overflow-hidden' : 'overflow-y-auto'}`}
          data-ui-audit-scroll-root={
            !['/gallery', '/models'].includes(location.pathname) ? '' : undefined
          }
        >
          <HeaderSlotProvider value={headerSlot}>
            <ErrorBoundary resetKey={location.pathname}>
              <Routes>
                <Route path="/create" element={<Create />} />
                <Route path="/video" element={<Navigate to="/create" replace />} />
                <Route path="/models" element={<ModelLibrary />} />
                <Route path="/loras" element={<Navigate to="/models?tab=lora" replace />} />
                <Route path="/gallery" element={<Gallery />} />
                <Route path="/presets" element={<Navigate to="/create" replace />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Navigate to="/create" replace />} />
              </Routes>
            </ErrorBoundary>
          </HeaderSlotProvider>
        </main>
        <nav
          aria-label="모바일 메뉴"
          className={`${keyboardOpen ? 'hidden' : 'flex'} shrink-0 items-stretch justify-around border-t border-line bg-white px-1.5 pb-[max(4px,env(safe-area-inset-bottom))] pt-1 md:hidden`}
        >
          {nav.map((n) => (
            <NavLink
              key={n.path}
              to={n.path}
              className={({ isActive }) =>
                `flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1 text-2xs font-semibold ${isActive ? 'text-olive' : 'text-muted'}`
              }
            >
              <n.icon size={17} />
              {n.label}
            </NavLink>
          ))}
        </nav>
      </div>
      {notice && (
        <div
          data-ui-audit-overlay
          role="status"
          className="fixed left-1/2 top-[68px] z-[2000] flex w-max max-w-[calc(100%-32px)] -translate-x-1/2 items-start gap-2 rounded-xl bg-ink px-4 py-2.5 text-xs leading-relaxed text-white shadow-xl"
        >
          <Check size={14} className="mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{notice}</span>
        </div>
      )}
    </div>
  );
}
