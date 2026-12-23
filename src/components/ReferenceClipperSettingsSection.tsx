import { useCallback, useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Info,
  Puzzle,
  RefreshCw,
} from 'lucide-react';
import {
  fetchReferenceToken,
  rotateReferenceToken,
  type ReferenceTokenInfo,
} from '../references';
import { useStudioSelector } from '../studio';
import { ReferencePickerModal } from './ReferencePickerModal';
import { Section, Spinner, Status } from './ui';
import { copyText as copyToClipboard } from '../clipboard';

export function ReferenceClipperSettingsSection() {
  const notify = useStudioSelector((s) => s.notify);
  const [info, setInfo] = useState<ReferenceTokenInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchReferenceToken(signal);
      setInfo(data);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError((err as Error).message || '레퍼런스 보관함 정보를 불러오지 못했어요');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const serverUrl = info?.serverUrl || window.location.origin;
  const token = info?.token || '';
  const maskedToken = token ? `${token.slice(0, 10)}${'•'.repeat(16)}${token.slice(-4)}` : '';
  const bundleJson = JSON.stringify({ serverUrl, token });

  async function copyText(key: string, value: string, message: string) {
    try {
      await copyToClipboard(value);
      setCopiedKey(key);
      notify(message);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? '' : cur)), 1800);
    } catch {
      notify('클립보드 복사에 실패했어요. 직접 선택해 복사해 주세요');
    }
  }

  async function handleRotate() {
    if (rotating) return;
    setRotating(true);
    setError('');
    try {
      const next = await rotateReferenceToken();
      setInfo(next);
      setShowToken(true);
      notify('새 연결 토큰을 발급했어요. 브라우저 확장의 토큰도 새로 붙여넣어 주세요');
    } catch (err) {
      setError((err as Error).message || '토큰을 재발급하지 못했어요');
    } finally {
      setRotating(false);
    }
  }

  return (
    <Section
      title="레퍼런스 보관함 · 브라우저 확장"
      icon={Bookmark}
      action={
        <div className="-my-1 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setManageOpen(true)}
            className="btn-secondary py-1 text-xs"
          >
            보관함 관리
          </button>
          <Status>
            <span className="h-1.5 w-1.5 rounded-full bg-olive" />
            {loading ? '확인 중' : `${info?.total ?? 0}장 보관됨`}
          </Status>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs leading-relaxed text-muted">
          Instagram 북마크, Pinterest, 웹 어디서든 <strong className="text-ink">Chrome 확장</strong>
          이나 <strong className="text-ink">모바일 공유</strong>로 마음에 드는 사진을 ComfyMUI
          보관함에 모아두고, 만들기 화면에서 클릭 한 번으로 참조 이미지로 불러올 수 있어요.
          서버에서 계정을 스크래핑하지 않아 <strong className="text-ink">계정 정지 위험이 없어요</strong>.
        </p>

        {error && (
          <p role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-paper p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Puzzle size={15} className="text-olive" />
              Chrome 확장 · 단축어 연결 정보
            </span>
            <button
              type="button"
              disabled={!token || loading}
              onClick={() =>
                void copyText(
                  'bundle',
                  bundleJson,
                  '확장 연결 설정을 복사했어요. Chrome 확장 팝업에 그대로 붙여넣으세요',
                )
              }
              className="btn-primary py-1.5 text-xs"
            >
              {copiedKey === 'bundle' ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === 'bundle' ? '복사됨' : '확장 설정 한 번에 복사'}
            </button>
          </div>

          <div className="flex flex-col gap-2 text-2xs">
            <div className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2">
              <span className="min-w-0 truncate text-muted">
                서버 주소:{' '}
                <code className="font-mono font-semibold text-ink">{serverUrl}</code>
              </span>
              <button
                type="button"
                onClick={() => void copyText('server', serverUrl, '서버 주소를 복사했어요')}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-semibold text-ink hover:bg-paper"
              >
                {copiedKey === 'server' ? <Check size={12} className="text-olive" /> : <Copy size={12} />}
                {copiedKey === 'server' ? '복사됨' : '복사'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2">
              <span className="min-w-0 truncate text-muted">
                연결 토큰:{' '}
                <code className="font-mono font-semibold text-ink">
                  {loading ? '불러오는 중...' : showToken ? token : maskedToken}
                </code>
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={showToken ? '토큰 숨기기' : '토큰 보기'}
                  onClick={() => setShowToken((v) => !v)}
                  className="inline-flex items-center rounded-md p-1 text-muted hover:bg-paper hover:text-ink"
                >
                  {showToken ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
                <button
                  type="button"
                  disabled={!token}
                  onClick={() => void copyText('token', token, '연결 토큰을 복사했어요')}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-ink hover:bg-paper"
                >
                  {copiedKey === 'token' ? <Check size={12} className="text-olive" /> : <Copy size={12} />}
                  {copiedKey === 'token' ? '복사됨' : '복사'}
                </button>
                <button
                  type="button"
                  disabled={rotating || loading}
                  onClick={() => void handleRotate()}
                  title="토큰 재발급"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-muted hover:bg-paper hover:text-ink"
                >
                  {rotating ? <Spinner /> : <RefreshCw size={12} />}
                  재발급
                </button>
              </div>
            </div>
          </div>

          {info && info.collections.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {info.collections.map((col) => (
                <span
                  key={col.name}
                  className="rounded-full bg-white px-2.5 py-0.5 text-2xs font-medium text-muted"
                >
                  {col.name} · {col.count}
                </span>
              ))}
            </div>
          )}
        </div>

        <details
          open={guideOpen}
          onToggle={(e) => setGuideOpen(e.currentTarget.open)}
          className="rounded-xl bg-paper p-4"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-ink">
            <span className="flex items-center gap-2">
              <Info size={16} className="shrink-0 text-muted" />
              Chrome 확장 설치 및 Instagram 북마크 활용 방법
            </span>
            <ChevronDown
              size={14}
              className={`shrink-0 text-muted transition-transform ${guideOpen ? 'rotate-180' : ''}`}
            />
          </summary>
          <ol className="mt-3 flex list-decimal flex-col gap-1.5 pl-4 text-xs leading-relaxed text-muted">
            <li>
              Chrome 주소창에 <code>chrome://extensions</code>를 열고 우측 상단{' '}
              <strong>개발자 모드</strong>를 켜세요.
            </li>
            <li>
              <strong>압축해제된 확장 프로그램을 로드합니다</strong>를 눌러 프로젝트의{' '}
              <code>extensions/comfymui-clipper</code> 폴더를 선택하세요.
            </li>
            <li>
              확장 아이콘을 열고 위 <strong>확장 설정 한 번에 복사</strong> 버튼을 눌러 복사한
              내용을 붙여넣고 저장하세요.
            </li>
            <li>
              <strong>Instagram 북마크 가져오기</strong>: Chrome에서 내 Instagram 저장됨(
              <code>instagram.com/내아이디/saved/</code>) 페이지를 열고 확장 아이콘을 누르면 화면에
              보이는 사진들이 자동 인식돼요. 원하는 사진을 골라 한 번에 ComfyMUI 보관함으로 보낼 수
              있고, 이미 보낸 사진은 자동 중복 제거됩니다.
            </li>
            <li>
              <strong>개별 저장 &amp; 모바일 공유</strong>: PC에서는 아무 이미지나 우클릭 →{' '}
              <em>ComfyMUI 레퍼런스 보관함에 저장</em>, Android PWA에서는 이미지 공유 →{' '}
              <em>ComfyMUI</em>를 선택하면 바로 보관함에 들어옵니다.
            </li>
          </ol>
        </details>
      </div>
      <ReferencePickerModal
        open={manageOpen}
        mode="manage"
        onClose={() => setManageOpen(false)}
        onChanged={() => void load()}
      />
    </Section>
  );
}
