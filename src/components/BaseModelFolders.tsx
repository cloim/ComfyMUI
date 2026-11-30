import { useEffect, useState } from 'react';
import { FolderInput } from 'lucide-react';
import { Modal, SelectControl, Spinner } from './ui';
import {
  cleanFolderName,
  identifierFolders,
  planOrganize,
  targetDir,
  type OrganizeItem,
  type OrganizeMove,
} from '../base-model-folders';
import { families } from '../models';

const CUSTOM = '__custom__';

// Existing identifiers first, then the supported family folders not created yet.
export function identifierOptions(folders: readonly string[]): string[] {
  const tops = identifierFolders(folders);
  const known = new Set(tops.map((f) => f.toLowerCase()));
  return [...tops, ...families.map((f) => f.folder).filter((f) => !known.has(f.toLowerCase()))];
}

function IdentifierPicker({
  value,
  onChange,
  options,
  label,
  allowSkip = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  label: string;
  allowSkip?: boolean;
}) {
  const listed = value === '' || options.includes(value);
  const [custom, setCustom] = useState(!listed);
  return (
    <div className="flex flex-col gap-1.5">
      <SelectControl
        aria-label={label}
        value={custom ? CUSTOM : value}
        onChange={(e) => {
          const next = e.target.value;
          setCustom(next === CUSTOM);
          onChange(next === CUSTOM ? '' : next);
        }}
      >
        <option value="">{allowSkip ? '이동하지 않음' : '베이스 모델 선택'}</option>
        {options.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
        <option value={CUSTOM}>직접 입력</option>
      </SelectControl>
      {custom && (
        <input
          type="text"
          aria-label={`${label} 직접 입력`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="예: SDXL 1.0"
          className="field"
        />
      )}
    </div>
  );
}

// Asks for the identifier when a download's base model is unknown.
export function BaseModelPrompt({
  open,
  name,
  root,
  folders,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  name: string;
  root: string;
  folders: readonly string[];
  onCancel: () => void;
  onConfirm: (identifier: string) => void;
}) {
  const [value, setValue] = useState('');
  useEffect(() => {
    if (open) setValue('');
  }, [open]);
  const clean = cleanFolderName(value);
  return (
    <Modal
      title="베이스 모델 확인"
      open={open}
      onClose={onCancel}
      confirmOnEnter={false}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            취소
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!clean}
            onClick={() => onConfirm(clean)}
          >
            이 폴더에 다운로드
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed text-muted">
          <strong className="text-ink">{name}</strong>의 베이스 모델을 CivitAI에서 알 수 없어요.
          저장할 베이스 모델 폴더를 골라 주세요
        </p>
        <IdentifierPicker
          value={value}
          onChange={setValue}
          options={identifierOptions(folders)}
          label="베이스 모델 폴더"
        />
        {clean && (
          <p className="break-all font-mono text-2xs text-muted">{targetDir(root, clean)}/</p>
        )}
      </div>
    </Modal>
  );
}

// Moves existing files into `{root}/{identifier}/`.
export function OrganizeDialog({
  open,
  kindLabel,
  roots,
  folders,
  loadItems,
  move,
  onClose,
  onDone,
}: {
  open: boolean;
  kindLabel: string;
  roots: readonly string[];
  folders: readonly string[];
  loadItems: () => Promise<OrganizeItem[]>;
  move: (filePath: string, target: string) => Promise<{ success: boolean }>;
  onClose: () => void;
  onDone: (moved: number, failed: number) => void;
}) {
  const [plan, setPlan] = useState<OrganizeMove[] | null>(null);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPlan(null);
    setError('');
    setChoices({});
    setProgress(0);
    loadItems()
      .then((items) => alive && setPlan(planOrganize(items, roots, folders)))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [open]);

  const unknown = plan?.filter((m) => !m.identifier) || [];
  const resolved = (plan || [])
    .map((m) => ({
      ...m,
      identifier: m.identifier || cleanFolderName(choices[m.item.file_path] || '') || null,
    }))
    .filter((m): m is OrganizeMove & { identifier: string } => Boolean(m.identifier));

  async function run() {
    setRunning(true);
    let moved = 0;
    let failed = 0;
    for (const m of resolved) {
      try {
        const res = await move(m.item.file_path, targetDir(m.root, m.identifier));
        if (res.success) moved++;
        else failed++;
      } catch {
        failed++;
      }
      setProgress(moved + failed);
    }
    setRunning(false);
    onDone(moved, failed);
  }

  const options = identifierOptions(folders);
  return (
    <Modal
      title={`${kindLabel} 베이스 모델별 정리`}
      open={open}
      onClose={() => !running && onClose()}
      size="lg"
      confirmOnEnter={false}
      footer={
        <>
          <button type="button" className="btn-secondary" disabled={running} onClick={onClose}>
            닫기
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={running || !resolved.length}
            onClick={() => void run()}
          >
            {running ? <Spinner /> : <FolderInput size={16} />}
            {running ? `${progress}/${resolved.length} 이동 중` : `${resolved.length}개 이동`}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed text-muted">
          모든 파일을 <span className="font-mono">{'{모델 경로}/{베이스 모델}/{파일명}'}</span>{' '}
          위치로 옮겨요. 하위 폴더에 있던 파일도 베이스 모델 폴더 바로 아래로 옮기고, 같은 파일명이
          있으면 이름을 바꿔 저장해요
        </p>
        {error ? (
          <p className="rounded-xl bg-red-50 p-3 text-xs text-red-700">{error}</p>
        ) : !plan ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : !plan.length ? (
          <p className="rounded-xl bg-paper p-4 text-xs text-muted">
            모든 {kindLabel} 파일이 이미 베이스 모델 폴더에 있어요
          </p>
        ) : (
          <>
            {unknown.length > 0 && (
              <p className="text-xs font-semibold text-red-700">
                베이스 모델을 알 수 없는 파일 {unknown.length}개는 폴더를 직접 골라 주세요
              </p>
            )}
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
              {plan.map((m) => (
                <li key={m.item.file_path} className="flex flex-col gap-1.5 p-3 text-xs">
                  <span className="break-all font-semibold">
                    {m.item.model_name || m.item.file_name}
                  </span>
                  <span className="break-all font-mono text-2xs text-muted">
                    {m.from || '(루트)'} → {m.identifier || '?'}
                    {m.item.base_model ? ` (${m.item.base_model})` : ''}
                  </span>
                  {!m.identifier && (
                    <IdentifierPicker
                      value={choices[m.item.file_path] || ''}
                      onChange={(v) => setChoices((prev) => ({ ...prev, [m.item.file_path]: v }))}
                      options={options}
                      label={`${m.item.file_name} 베이스 모델 폴더`}
                      allowSkip
                    />
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
