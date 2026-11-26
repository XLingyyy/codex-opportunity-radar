import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Clock, Upload, User, X } from 'lucide-react';
import type { ManualMaterial, ManualTaskView, RadarApi } from '@radar/contracts';
import { PRICE_KINDS, formatDue } from './labels';
import { Card, Chip, Empty, Notice } from './ui';

const MAX_BYTES = 6 * 1024 * 1024;
const ACCEPT = ['image/png', 'image/jpeg'] as const;

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function fileToBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function ManualView({
  api,
  tasks,
  initialTaskId,
  onChanged,
}: {
  api: RadarApi;
  tasks: ManualTaskView[];
  initialTaskId?: string;
  onChanged: () => Promise<void>;
}) {
  const sorted = useMemo(
    () =>
      [...tasks].sort(
        (a, b) => Number(a.status === 'submitted') - Number(b.status === 'submitted'),
      ),
    [tasks],
  );
  const [picked, setSelectedId] = useState<string | null>(initialTaskId ?? null);
  // Tasks may arrive after mount; fall back to the first (pending-first) task.
  const selectedId = picked ?? sorted[0]?.task_id ?? null;
  const selected = tasks.find((t) => t.task_id === selectedId) ?? null;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>人工补料</h1>
        <p>AI 无法访问的内容，由你查看后提供脱敏材料</p>
      </div>
      <div className="manual">
        <Card title="待办清单">
          {sorted.length ? (
            sorted.map((t) => (
              <button
                key={t.task_id}
                className="task"
                aria-current={t.task_id === selectedId}
                onClick={() => setSelectedId(t.task_id)}
              >
                <span className="task-top">
                  <Chip tone="gray">{t.platform}</Chip>
                  <Chip tone={t.status === 'pending' ? 'amber' : 'green'}>
                    {t.status === 'pending' ? '待处理' : '已提交'}
                  </Chip>
                </span>
                <span className="task-text">{t.instruction}</span>
                <span className="task-meta">
                  <span>
                    <User size={14} />
                    来源：冲浪员 {t.worker_id}
                  </span>
                  <span>
                    <Clock size={14} />
                    截止 {formatDue(t.due_at)}
                  </span>
                </span>
              </button>
            ))
          ) : (
            <Empty>没有需要人工补料的任务</Empty>
          )}
        </Card>
        <Card title="提交材料">
          {!selected ? (
            <Empty>从左侧选择一个任务</Empty>
          ) : selected.material ? (
            <Submitted task={selected} />
          ) : (
            <MaterialForm key={selected.task_id} api={api} task={selected} onDone={onChanged} />
          )}
        </Card>
      </div>
    </div>
  );
}

function Submitted({ task }: { task: ManualTaskView }) {
  const m = task.material!;
  const kind = PRICE_KINDS.find((k) => k.value === m.price_kind)?.label;
  return (
    <div className="stack">
      <Chip tone="green">已提交 · 人工确认</Chip>
      {m.screenshot && (
        <div className="preview">
          <img
            src={`data:${m.screenshot.media_type};base64,${m.screenshot.data_base64}`}
            alt="已提交的截图"
          />
        </div>
      )}
      <div className="form-row">
        <label>观察时间</label>
        <span>
          {new Date(m.observed_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
        </span>
      </div>
      <div className="form-row">
        <label>可见原话摘录</label>
        <span style={{ whiteSpace: 'pre-wrap' }}>{m.excerpt}</span>
      </div>
      <div className="form-row">
        <label>价格性质</label>
        <span>{kind}</span>
      </div>
    </div>
  );
}

function MaterialForm({
  api,
  task,
  onDone,
}: {
  api: RadarApi;
  task: ManualTaskView;
  onDone: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [observed, setObserved] = useState(() => toLocalInput(new Date()));
  const [excerpt, setExcerpt] = useState('');
  const [priceKind, setPriceKind] = useState<ManualMaterial['price_kind']>('offer');
  const [regions, setRegions] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  function pick(f: File | undefined) {
    setError(null);
    if (!f) return;
    if (!ACCEPT.includes(f.type as (typeof ACCEPT)[number]))
      return setError('只支持 PNG 或 JPEG 截图。');
    if (f.size > MAX_BYTES) return setError('截图不能超过 6 MB。');
    setFile(f);
    setPreview(URL.createObjectURL(f));
  }

  async function submit() {
    setError(null);
    if (!excerpt.trim()) return setError('请填写可见原话摘录。');
    if (!confirmed) return setError('请先确认已去除个人信息。');
    const at = new Date(observed);
    if (Number.isNaN(at.getTime())) return setError('观察时间无效。');
    setBusy(true);
    try {
      await api.submitMaterial({
        task_id: task.task_id,
        observed_at: at.toISOString(),
        excerpt: excerpt.trim(),
        price_kind: priceKind,
        redacted: true,
        screenshot: file
          ? {
              name: file.name.slice(0, 200) || 'screenshot',
              media_type: file.type as (typeof ACCEPT)[number],
              data_base64: await fileToBase64(file),
              redacted_regions: regions,
            }
          : null,
      });
      await onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {preview ? (
        <div className="preview">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="secondary" style={{ flex: 1 }}>
              {file?.name}
            </span>
            <button
              className="icon-btn"
              aria-label="移除截图"
              onClick={() => {
                setFile(null);
                setPreview(null);
              }}
            >
              <X size={16} />
            </button>
          </div>
          <img src={preview} alt="待提交的截图预览" />
        </div>
      ) : (
        <div
          className={`drop${drag ? ' active' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files[0]);
          }}
        >
          <Upload size={28} />
          拖入截图或点击上传
          <span className="hint">可选。PNG / JPEG，不超过 6 MB</span>
          <input
            ref={input}
            type="file"
            accept={ACCEPT.join(',')}
            hidden
            onChange={(e) => pick(e.target.files?.[0])}
          />
        </div>
      )}
      {file && (
        <Notice tone="amber" icon={<CircleAlert size={16} />}>
          工作台不会自动打码。请先在截图里遮住昵称、头像、电话、订单号等信息，再填写打码的区域数。
          <div style={{ marginTop: 8 }}>
            <label className="field" style={{ color: 'inherit' }}>
              已打码区域数
              <input
                className="stepper"
                type="number"
                min={0}
                max={99}
                value={regions}
                onChange={(e) =>
                  setRegions(Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))))
                }
              />
            </label>
          </div>
        </Notice>
      )}
      <div className="form-row">
        <label htmlFor="observed">观察时间</label>
        <input
          id="observed"
          className="input"
          type="datetime-local"
          value={observed}
          onChange={(e) => setObserved(e.target.value)}
        />
      </div>
      <div className="form-row" style={{ alignItems: 'start' }}>
        <label htmlFor="excerpt">可见原话摘录</label>
        <textarea
          id="excerpt"
          className="input"
          maxLength={4000}
          placeholder="逐字摘录页面上可见的原话"
          value={excerpt}
          onChange={(e) => setExcerpt(e.target.value)}
        />
      </div>
      <div className="form-row">
        <label htmlFor="price">价格性质</label>
        <select
          id="price"
          className="dropdown"
          value={priceKind}
          onChange={(e) => setPriceKind(e.target.value as ManualMaterial['price_kind'])}
        >
          {PRICE_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      <label className="confirm-box">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        我已去除电话、订单号、私聊内容和个人身份信息
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy} onClick={submit}>
        提交为人工材料
      </button>
      <p className="hint" style={{ textAlign: 'center' }}>
        人工材料单独标记为“人工确认”，不会与程序自动核验混同。
      </p>
    </div>
  );
}
