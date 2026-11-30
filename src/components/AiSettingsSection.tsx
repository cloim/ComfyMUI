import { Bot, Info } from 'lucide-react';
import { useStudioSelector } from '../studio';
import { assistEncoder, textEncoders } from '../assist';
import { SelectControl, Section, Status } from './ui';

// Picks the ComfyUI text encoder that writes prompts on the create screen and in scenarios.
export function AiSettingsSection() {
  const { info, textEncoder, setTextEncoder } = useStudioSelector((s) => ({
    info: s.info,
    textEncoder: s.textEncoder,
    setTextEncoder: s.setTextEncoder,
  }));
  const list = textEncoders(info);
  const inUse = assistEncoder(info, textEncoder);
  const missing = Boolean(textEncoder) && !list.some((e) => e.clip === textEncoder);
  const label = (clip: string) => {
    const entry = list.find((e) => e.clip === clip);
    return entry ? `${entry.label} · ${clip}` : clip;
  };

  return (
    <Section
      title="AI 텍스트 모델"
      icon={Bot}
      action={
        <div className="-my-1 flex items-center">
          <Status>
            <span className={`h-1.5 w-1.5 rounded-full ${inUse ? 'bg-olive' : 'bg-amber-500'}`} />
            {!info ? '불러오는 중' : inUse ? '사용 가능' : '인코더 없음'}
          </Status>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs leading-relaxed text-muted">
          만들기의 <b>무엇을 만들까요?</b>와 시나리오의 AI 프롬프트 작성에 사용할 텍스트 인코더를
          골라 주세요. ComfyUI에 설치된 인코더가 직접 프롬프트를 씁니다
        </p>
        <label className="flex flex-col gap-2 text-xs font-semibold">
          텍스트 인코더
          <SelectControl
            aria-label="AI 텍스트 인코더"
            value={textEncoder}
            disabled={!info}
            onChange={(e) => setTextEncoder(e.target.value)}
          >
            <option value="">자동{inUse && !textEncoder ? ` (${label(inUse.clip)})` : ''}</option>
            {list.map((e) => (
              <option key={e.clip} value={e.clip}>
                {e.label} · {e.clip}
              </option>
            ))}
            {missing && <option value={textEncoder}>{textEncoder} (설치되지 않음)</option>}
          </SelectControl>
          {missing && (
            <span className="font-normal text-amber-700">
              고른 인코더가 서버에 없어서 {inUse ? label(inUse.clip) : '다른 인코더'}를 대신 써요
            </span>
          )}
        </label>
        {info && !list.length && (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs text-red-700">
            글을 쓸 수 있는 텍스트 인코더가 없어요. Qwen3-VL(Krea2용 qwen3vl 4b 또는 Qwen 2.1용
            qwen3vl 8b) 같은 인코더를 ComfyUI에 설치해 주세요
          </p>
        )}
        <div className="flex items-start gap-3 rounded-xl bg-paper p-4">
          <Info size={17} className="mt-0.5 shrink-0 text-muted" />
          <p className="text-xs leading-relaxed text-muted">
            쓸 수 있는 인코더는 Qwen3-VL 4B/8B와 Qwen3.5예요. LTX의 Gemma 인코더는 글을 제대로 쓰지
            못해 목록에 없어요
            <br />
            자동은 Qwen3-VL 4B, Qwen3-VL 8B, Qwen3.5 순으로 설치된 것을 골라요
            <br />
            사진을 읽는 기능(사진으로 다시 만들기, 사진 고치기, 영상으로 만들기)은 Qwen3-VL이 가장
            잘 맞아요
            <br />
            <br />
            프롬프트 작성은 ComfyUI 대기열 맨 앞에서 실행되고 외부 서버로 아무것도 보내지 않아요
          </p>
        </div>
      </div>
    </Section>
  );
}
