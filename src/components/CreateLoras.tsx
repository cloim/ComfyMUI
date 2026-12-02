import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useStudioSelector } from '../studio';
import { useDatabaseState } from '../db-state';
import { compatibleAssets } from '../models';
import { saveLoraCombination, type LoraCombination } from '../create-task';
import { LoraPicker, type LoraFilter } from './LoraPicker';
import { HelpTip, IconButton, SelectControl, Slider } from './ui';

export function CreateLoras() {
  const { settings, setSettings, info, familyAssignments, notify } = useStudioSelector((s) => ({
    settings: s.settings,
    setSettings: s.setSettings,
    info: s.info,
    familyAssignments: s.familyAssignments,
    notify: s.notify,
  }));
  const [filter, setFilter] = useState<LoraFilter | null>(null);
  const [name, setName] = useState('');
  const [combinations, setCombinations] = useDatabaseState<LoraCombination[]>(
    'cm-lora-combinations',
    [],
  );
  const available = compatibleAssets(info, 'lora', settings.architecture, familyAssignments);
  const matching = combinations.filter((item) => item.family === settings.architecture);
  const selected = settings.loras;
  const compatible = selected.every((lora) => available.includes(lora.name));
  const clip = settings.architecture === 'flux';

  function save() {
    if (!name.trim() || !selected.length || !compatible) return;
    setCombinations((all) => saveLoraCombination(all, name, settings));
    setName('');
    notify('LoRA 조합을 저장했어요');
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-semibold">LoRA</span>
        <button type="button" className="btn-secondary" onClick={() => setFilter('all')}>
          <Plus size={14} aria-hidden="true" /> 추가
        </button>
        <button type="button" className="btn-secondary" onClick={() => setFilter('recent')}>
          최근
        </button>
        <button type="button" className="btn-secondary" onClick={() => setFilter('favorites')}>
          즐겨찾기
        </button>
        {matching.length > 0 && (
          <SelectControl
            aria-label="저장한 LoRA 조합"
            className="min-w-[128px] flex-1"
            value=""
            onChange={(event) => {
              const item = matching.find((combination) => combination.id === event.target.value);
              if (!item || !item.loras.every((lora) => available.includes(lora.name))) return;
              setSettings((prev) => ({ ...prev, loras: item.loras.map((lora) => ({ ...lora })) }));
              notify(`${item.name} 조합을 불러왔어요`);
            }}
          >
            <option value="" disabled>
              저장한 조합 불러오기
            </option>
            {matching.map((item) => {
              const installed = item.loras.every((lora) => available.includes(lora.name));
              return (
                <option key={item.id} value={item.id} disabled={!installed}>
                  {item.name} ({item.loras.length}개){!installed && ' | 파일 확인'}
                </option>
              );
            })}
          </SelectControl>
        )}
      </div>
      <details open={selected.length > 0 || undefined} className="rounded-lg bg-paper p-2.5">
        <summary className="cursor-pointer text-xs font-semibold">
          LoRA <span className="ml-1 font-normal text-muted">{selected.length}개 적용</span>
        </summary>
        <div className="mt-2.5 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <HelpTip label="LoRA 강도">
              <div className="flex flex-col gap-1.5 break-keep">
                <p>
                  <b>모델 강도</b>는 생성 결과에 LoRA의 스타일과 특징을 반영하는 정도예요.
                </p>
                <p>
                  <b>CLIP 강도</b>는 Flux의 텍스트 해석에 LoRA를 반영하며, 텍스트 인코더 가중치가
                  있는 LoRA에 적용돼요.
                </p>
                <p>0은 효과를 끄고, 1은 기본 강도로 적용해요.</p>
              </div>
            </HelpTip>
          </div>
          {selected.map((lora, index) => (
            <div
              key={`${lora.name}-${index}`}
              className="min-w-0 rounded-lg border border-line bg-white p-2.5"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-xs font-semibold" title={lora.name}>
                  {lora.name}
                </p>
                <IconButton
                  icon={Trash2}
                  danger
                  className="-my-1.5 -mr-1"
                  label={`LoRA ${index + 1} 제거`}
                  onClick={() =>
                    setSettings((prev) => ({
                      ...prev,
                      loras: prev.loras.filter((_, i) => i !== index),
                    }))
                  }
                />
              </div>
              {!available.includes(lora.name) && (
                <p role="status" className="mb-2 text-xs text-red-700">
                  현재 모델에서 사용할 LoRA 파일을 확인해 주세요.
                </p>
              )}
              <div className={`grid gap-2.5 ${clip ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <Slider
                  label={`LoRA ${index + 1} 모델 강도`}
                  value={lora.model}
                  onChange={(model) =>
                    setSettings((prev) => ({
                      ...prev,
                      loras: prev.loras.map((item, i) => (i === index ? { ...item, model } : item)),
                    }))
                  }
                />
                {clip && (
                  <Slider
                    label={`LoRA ${index + 1} CLIP 강도`}
                    value={lora.clip}
                    onChange={(clip) =>
                      setSettings((prev) => ({
                        ...prev,
                        loras: prev.loras.map((item, i) =>
                          i === index ? { ...item, clip } : item,
                        ),
                      }))
                    }
                  />
                )}
              </div>
            </div>
          ))}
          {selected.length > 0 && (
            <form
              className="flex min-w-0 flex-wrap items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <input
                aria-label="LoRA 조합 이름"
                placeholder="LoRA 조합 이름"
                className="field min-w-[120px] flex-1"
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <button
                type="submit"
                className="btn-secondary"
                disabled={!name.trim() || !compatible}
              >
                조합 저장
              </button>
            </form>
          )}
        </div>
      </details>
      <LoraPicker
        open={filter !== null}
        initialFilter={filter ?? 'all'}
        onClose={() => setFilter(null)}
      />
    </div>
  );
}
