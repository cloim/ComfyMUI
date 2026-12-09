import { useState, useRef, useId } from 'react';
import {
  Link2,
  Check,
  Wifi,
  Info,
  Smartphone,
  ShieldCheck,
  Bell,
  Bot,
  type LucideIcon,
} from 'lucide-react';
import { useStudioSelector } from '../studio';
import { usePwa } from '../pwa';
import { SyncConflicts } from '../components/SyncConflicts';
import { AiSettingsSection } from '../components/AiSettingsSection';
import { ReferenceClipperSettingsSection } from '../components/ReferenceClipperSettingsSection';
import { GooglePhotosSettingsSection } from '../components/GooglePhotosSettingsSection';
import { Section, Spinner, Status, FieldError } from '../components/ui';

type SettingsCategory = 'connection' | 'ai' | 'app';

// `short` is shown on phone widths so the tabs fit; the full label stays the tab's name.
const SETTINGS_TABS: { id: SettingsCategory; label: string; short: string; icon: LucideIcon }[] = [
  { id: 'connection', label: '연결 설정', short: '연결', icon: Link2 },
  { id: 'ai', label: 'AI 텍스트 모델', short: 'AI', icon: Bot },
  { id: 'app', label: '앱 및 알림', short: '앱·알림', icon: Smartphone },
];

export default function Settings() {
  const {
    connection,
    connect,
    connectionState,
    connectionError,
    info,
    notify,
    socketState,
    online,
    jobCount,
    notificationsEnabled,
    toggleNotifications,
    power,
    setPower,
  } = useStudioSelector((s) => ({
    connection: s.connection,
    connect: s.connect,
    connectionState: s.connectionState,
    connectionError: s.connectionError,
    info: s.info,
    notify: s.notify,
    socketState: s.socketState,
    online: s.online,
    jobCount: s.jobs.length,
    notificationsEnabled: s.notificationsEnabled,
    toggleNotifications: s.toggleNotifications,
    power: s.power,
    setPower: s.setPower,
  }));
  const [activeTab, setActiveTab] = useState<SettingsCategory>(() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    return SETTINGS_TABS.some((t) => t.id === param) ? (param as SettingsCategory) : 'connection';
  });
  const panelId = useId();
  const [base, setBase] = useState(connection.base);
  const [localError, setLocalError] = useState('');
  const [installing, setInstalling] = useState(false);
  const pwa = usePwa();
  const busy = connectionState === 'connecting';
  const addressInput = useRef<HTMLInputElement>(null);
  const errorMessage = localError || (connectionState === 'error' ? connectionError : '');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4 sm:px-5 lg:px-6 lg:py-5">
      <div
        role="tablist"
        aria-label="설정 카테고리"
        className="flex gap-1.5 rounded-2xl border border-line bg-white p-1.5"
      >
        {SETTINGS_TABS.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-label={t.label}
            aria-selected={activeTab === t.id}
            aria-controls={panelId}
            tabIndex={activeTab === t.id ? 0 : -1}
            onClick={() => setActiveTab(t.id)}
            onKeyDown={(e) => {
              const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              const idx =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? SETTINGS_TABS.length - 1
                    : (i + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length;
              if (!delta && !['Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              setActiveTab(SETTINGS_TABS[idx].id);
              (
                e.currentTarget.parentElement!.querySelectorAll('[role=tab]')[
                  idx
                ] as HTMLButtonElement
              ).focus();
            }}
            className={`flex min-h-9 flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors sm:px-4 ${
              activeTab === t.id ? 'bg-ink text-lime' : 'text-muted hover:bg-paper'
            }`}
          >
            <t.icon size={15} className="hidden shrink-0 sm:inline" />
            <span className="sm:hidden">{t.short}</span>
            <span className="hidden sm:inline">{t.label}</span>
          </button>
        ))}
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-label={SETTINGS_TABS.find((t) => t.id === activeTab)?.label}
        className="flex flex-col gap-4"
      >
        {activeTab === 'connection' && (
          <>
            <Section
              title="ComfyUI 연결"
              icon={Link2}
              action={
                <div className="-my-1 flex items-center">
                  <Status>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${connectionState === 'connected' ? 'bg-olive' : 'bg-red-600'}`}
                    />
                    {connectionState === 'connected'
                      ? '연결됨'
                      : busy
                        ? '연결 확인 중'
                        : '연결 확인 필요'}
                  </Status>
                </div>
              }
            >
              <div className="flex flex-col gap-4">
                <p className="text-xs leading-relaxed text-muted">
                  이미지를 생성할 ComfyUI 서버에 연결해 주세요
                </p>
                <label className="flex flex-col gap-2 text-xs font-semibold">
                  서버 주소
                  <input
                    ref={addressInput}
                    aria-invalid={Boolean(errorMessage)}
                    aria-describedby={errorMessage ? 'connection-error' : undefined}
                    type="text"
                    inputMode="url"
                    aria-label="ComfyUI 서버 주소"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className="field font-mono"
                    value={base}
                    onChange={(e) => setBase(e.target.value)}
                    placeholder="/comfy 또는 https://example.com"
                  />
                </label>
                <div data-ui-audit-row className="flex flex-wrap gap-2">
                  <button
                    disabled={busy}
                    onClick={() => {
                      try {
                        connect(base);
                        setLocalError('');
                      } catch (e) {
                        setLocalError((e as Error).message);
                      }
                    }}
                    className="btn-primary"
                  >
                    {busy ? <Spinner /> : <Wifi size={16} />}저장하고 연결 확인
                  </button>
                </div>
                <FieldError anchor={addressInput} message={errorMessage} id="connection-error" />
                {connectionState === 'connected' && (
                  <div
                    role="status"
                    className="flex flex-col gap-2 rounded-xl bg-lime/20 p-4 text-xs text-olive"
                  >
                    <p className="flex items-center gap-2 font-semibold">
                      <Check size={16} />
                      서버에 연결했어요
                    </p>
                    <p>
                      {Object.keys(info || {}).length}개 노드 | {socketState}
                    </p>
                  </div>
                )}
                <div className="flex items-start gap-3 rounded-xl bg-paper p-4">
                  <Info size={17} className="mt-0.5 shrink-0 text-muted" />
                  <p className="text-xs leading-relaxed text-muted">
                    <strong className="text-ink">같은 서버 연결</strong>에는 기본값{' '}
                    <code>/comfy</code>를 사용하세요
                    <br />
                    앱 서버가 ComfyUI로 요청을 전달해요
                    <br />
                    <br />
                    직접 주소를 쓸 때는 같은 네트워크와 CORS 허용이 필요해요
                    <br />
                    HTTPS 앱에는 HTTPS 서버 주소를 사용하세요
                  </p>
                </div>
              </div>
            </Section>
            <ReferenceClipperSettingsSection />
            <GooglePhotosSettingsSection />
          </>
        )}

        {activeTab === 'ai' && <AiSettingsSection />}

        {activeTab === 'app' && (
          <>
            <Section title="앱 설치와 업데이트" icon={Smartphone}>
              <div className="flex flex-col gap-4">
                <p className="text-xs leading-relaxed text-muted">
                  홈 화면에 작업실을 두고, 앱처럼 가볍게 열어 보세요
                </p>
                <div data-ui-audit-row className="flex flex-wrap gap-2">
                  <button
                    disabled={installing || busy}
                    className="btn-secondary"
                    onClick={async () => {
                      setInstalling(true);
                      try {
                        if (!(await pwa.install()))
                          notify(
                            pwa.installed
                              ? '이미 앱으로 실행 중이에요'
                              : '브라우저 메뉴의 앱 설치 또는 홈 화면에 추가를 사용해 주세요. HTTPS 연결이 필요해요',
                          );
                      } finally {
                        setInstalling(false);
                      }
                    }}
                  >
                    {installing ? <Spinner /> : <Smartphone size={16} />}
                    {pwa.installed ? '설치된 앱' : '홈 화면에 추가'}
                  </button>
                  {pwa.waiting && (
                    <button className="btn-primary" onClick={pwa.update}>
                      새 버전 적용
                    </button>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-muted">
                  iPhone은 Safari 공유 메뉴에서 ‘홈 화면에 추가’를 선택하세요
                  <br />
                  저장한 입력과 프리셋은 오프라인에서도 열 수 있어요
                </p>
              </div>
            </Section>
            <Section title="화면 유지와 완료 알림" icon={Bell}>
              <div className="flex flex-col gap-4">
                <p className="text-xs leading-relaxed text-muted">
                  서버에 등록된 작업은 화면을 꺼도 계속 생성돼요
                  <br />
                  앱이 종료되면 완료 알림은 전달되지 않을 수 있어요
                </p>
                <label className="flex min-h-11 items-center justify-between gap-3 text-xs font-semibold">
                  절전 모드
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="절전 모드"
                    checked={power.saving}
                    onChange={(e) => setPower({ ...power, saving: e.target.checked })}
                    className="h-5 w-5 accent-olive"
                  />
                </label>
                <p className="text-xs leading-relaxed text-muted">
                  절전 중에는 화면 유지와 백그라운드 오디오를 끄고 실시간 생성 미리보기와 진행 확인
                  빈도를 줄여요
                </p>
                <label className="flex min-h-11 items-center justify-between gap-3 text-xs font-semibold">
                  생성 중 화면 유지
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="생성 중 화면 유지"
                    checked={power.keepScreen}
                    disabled={power.saving}
                    onChange={(e) => setPower({ ...power, keepScreen: e.target.checked })}
                    className="h-5 w-5 accent-olive disabled:opacity-40"
                  />
                </label>
                <label className="flex min-h-11 items-center justify-between gap-3 text-xs font-semibold">
                  백그라운드 연결 유지용 오디오
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="백그라운드 연결 유지용 오디오"
                    checked={power.backgroundAudio}
                    disabled={power.saving}
                    onChange={(e) => setPower({ ...power, backgroundAudio: e.target.checked })}
                    className="h-5 w-5 accent-olive disabled:opacity-40"
                  />
                </label>
                <p className="text-xs leading-relaxed text-muted">
                  오디오는 선택 사항이며 배터리를 더 사용할 수 있어요. 느린 통신에서는 절전 설정과
                  관계없이 실시간 생성 미리보기 빈도를 낮춰요
                </p>
                <div data-ui-audit-row className="flex flex-wrap items-center gap-2">
                  <button
                    className={notificationsEnabled ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => toggleNotifications()}
                  >
                    <Bell size={16} />
                    {notificationsEnabled ? '완료 알림 켜짐' : '완료 알림 켜기'}
                  </button>
                  <Status>
                    {'wakeLock' in navigator ? '화면 유지 지원됨' : '화면 유지 미지원'}
                  </Status>
                </div>
                <p className="text-xs leading-relaxed text-muted">
                  알림 권한을 허용하면 다른 탭이나 앱을 보는 동안 생성이 끝나도 바로 알 수 있어요
                  <br />
                  설치된 PWA에서는 읽지 않은 완료 개수도 배지로 표시돼요
                </p>
              </div>
            </Section>
            <Section title="이 기기의 데이터" icon={ShieldCheck}>
              <div className="flex flex-col gap-4">
                <SyncConflicts recovery />
                <div className="flex flex-wrap gap-2">
                  <Status>생성 기록 {jobCount}개</Status>
                  <Status>{online ? '온라인' : '오프라인'}</Status>
                </div>
                <p className="text-xs leading-relaxed text-muted">
                  프롬프트, 설정과 최근 500개 기록을 IndexedDB에 안전하게 보관해요
                  <br />
                  이미지 원본은 ComfyUI 서버에서 불러옵니다
                  <br />
                  <br />
                  공유 기기에서는 프롬프트와 서버 주소가 남는 점을 확인해 주세요
                </p>
              </div>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
