import { useCallback, useEffect, useState } from 'react';
import type {
  EconomicsHistoryEntry,
  OperatingParameter,
  ParameterSnapshot,
  RadarApi,
  Run,
} from '@radar/contracts';
import { formatClock } from '../labels';
import { Card, Chip } from '../ui';

type Key = OperatingParameter['param_id'];
type Basis = OperatingParameter['basis'];
type Unit = OperatingParameter['unit'];

const GROUPS: { title: string; unit: Unit; hint: string; fields: [Key, string][] }[] = [
  {
    title: '每单金额',
    unit: 'fen',
    hint: '单位：元，最多两位小数',
    fields: [
      ['price_fen', '试验报价'],
      ['refund_fen', '退款'],
      ['platform_fee_fen', '平台实际扣费'],
      ['direct_cost_fen', '材料、工具等直接成本'],
    ],
  },
  {
    title: '每单人工',
    unit: 'minutes',
    hint: '单位：分钟',
    fields: [
      ['acquisition_min', '获客（含未成交线索分摊）'],
      ['communication_min', '沟通确认'],
      ['production_min', '制作与交付'],
      ['rework_min', '返工'],
      ['aftercare_min', '售后'],
    ],
  },
  {
    title: '观察期产能',
    unit: 'orders',
    hint: '需求量单位：单；时间单位：分钟',
    fields: [
      ['reachable_demand', '可触达的去重需求量'],
      ['available_minutes', '可用于这项服务的总时间'],
    ],
  },
];
const UNIT_OF: Record<Key, Unit> = {
  price_fen: 'fen',
  refund_fen: 'fen',
  platform_fee_fen: 'fen',
  direct_cost_fen: 'fen',
  acquisition_min: 'minutes',
  communication_min: 'minutes',
  production_min: 'minutes',
  rework_min: 'minutes',
  aftercare_min: 'minutes',
  reachable_demand: 'orders',
  available_minutes: 'minutes',
};

type Field = { text: string; basis: Basis };
type Form = {
  fields: Record<Key, Field>;
  pricing_unit: string;
  deliverable: string;
  observation_days: string;
};

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Exact yuan → fen, no floating point. Returns undefined for anything malformed. */
export function yuanToFen(text: string): number | undefined {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return undefined;
  const fen = BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
  return fen <= BigInt(MAX_SAFE) ? Number(fen) : undefined;
}
export function fenToYuan(fen: number): string {
  const s = String(fen).padStart(3, '0');
  const yuan = s.slice(0, -2).replace(/^0+(?=\d)/, '');
  const cents = s.slice(-2);
  return cents === '00' ? yuan : `${yuan}.${cents.replace(/0$/, '')}`;
}
function wholeNumber(text: string): number | undefined {
  if (!/^\d+$/.test(text.trim())) return undefined;
  const n = Number(text.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

function toForm(s: ParameterSnapshot): Form {
  const fields = {} as Record<Key, Field>;
  for (const key of Object.keys(UNIT_OF) as Key[]) {
    const p = s.params.find((x) => x.param_id === key);
    fields[key] = {
      text: p ? (p.unit === 'fen' ? fenToYuan(p.value) : String(p.value)) : '',
      basis: p?.basis ?? 'estimate',
    };
  }
  return {
    fields,
    pricing_unit: s.scope?.pricing_unit ?? '',
    deliverable: s.scope?.deliverable ?? '',
    observation_days: s.scope?.observation_days ? String(s.scope.observation_days) : '',
  };
}

/** Builds the snapshot to save, or the list of fields that could not be parsed. */
export function fromForm(
  form: Form,
  version: string | null,
): { snapshot: ParameterSnapshot } | { errors: string[] } {
  const errors: string[] = [];
  const params: OperatingParameter[] = [];
  for (const group of GROUPS)
    for (const [key, label] of group.fields) {
      const { text, basis } = form.fields[key];
      if (!text.trim()) continue;
      const unit = UNIT_OF[key];
      const value = unit === 'fen' ? yuanToFen(text) : wholeNumber(text);
      if (value === undefined) errors.push(label);
      else params.push({ param_id: key, unit, value, basis });
    }
  const days = form.observation_days.trim() ? wholeNumber(form.observation_days) : null;
  if (days === undefined || days === 0) errors.push('观察天数');
  if (errors.length) return { errors };
  const text = (s: string) => (s.trim() ? s.trim() : null);
  const scope = {
    pricing_unit: text(form.pricing_unit),
    deliverable: text(form.deliverable),
    observation_days: days ?? null,
  };
  const empty = !scope.pricing_unit && !scope.deliverable && !scope.observation_days;
  return { snapshot: { version, params, scope: empty ? null : scope } };
}

const OUTCOME: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'gray' }> = {
  running: { label: '计算中', tone: 'amber' },
  completed: { label: '完成', tone: 'green' },
  invalid: { label: '交卷无效', tone: 'red' },
  failed: { label: '失败', tone: 'red' },
  policy_violation: { label: '违反策略', tone: 'red' },
  limited: { label: '额度受限', tone: 'gray' },
  interrupted: { label: '已中断', tone: 'gray' },
  stopped: { label: '已停止', tone: 'gray' },
  aborted: { label: '已中止', tone: 'gray' },
  blocked: { label: '受阻', tone: 'gray' },
  unknown: { label: '状态未知', tone: 'gray' },
};

function entryText(e: EconomicsHistoryEntry) {
  if (e.outcome !== 'completed' || !e.output) return null;
  const done = e.metrics.filter((m) => m.kind !== 'unavailable').length;
  return e.output.status === 'completed'
    ? `五项指标全部算出`
    : `输入不足，算出 ${done} / ${e.metrics.length || 5} 项`;
}

export function EconomicsPanel({ api, run }: { api: RadarApi; run: Run }) {
  const opportunityId = run.config.opportunity_id;
  const [saved, setSaved] = useState<ParameterSnapshot | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [dirty, setDirty] = useState(false);
  const [history, setHistory] = useState<EconomicsHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!opportunityId) return;
    let live = true;
    api.getOperatingParameters(opportunityId).then((s) => {
      if (!live) return;
      setSaved(s);
      setForm(toForm(s));
      setDirty(false);
    });
    return () => {
      live = false;
    };
  }, [api, opportunityId]);

  const loadHistory = useCallback(async () => {
    setHistory(await api.getEconomicsHistory(run.run_id));
  }, [api, run.run_id]);
  // `run` is re-read on every backend event, so this also follows a recalculation.
  useEffect(() => {
    loadHistory();
  }, [loadHistory, run]);

  if (!opportunityId || !form || !saved) return null;
  const eligible =
    (run.state === 'awaiting-decision' || run.state === 'completed') &&
    run.research?.card?.launch?.d1.status === 'completed';
  const running = history.some((h) => h.outcome === 'running');

  function edit(update: (f: Form) => Form) {
    setForm((f) => (f ? update(f) : f));
    setDirty(true);
    setNotice(null);
  }

  async function save() {
    const built = fromForm(form!, saved!.version);
    if ('errors' in built) {
      setError(`这些项的格式不对：${built.errors.join('、')}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api.saveOperatingParameters(opportunityId!, built.snapshot);
      setSaved(next);
      setForm(toForm(next));
      setDirty(false);
      setNotice('参数已保存。');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function recalculate() {
    setBusy(true);
    setError(null);
    try {
      await api.recalculateEconomics(run.run_id, saved!.version);
      setNotice('已开始重算单位经济，只会重跑 D2。');
      await loadHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const recalcBlocked = !eligible
    ? '运行到达决策阶段、且公开调研完成后才能重算'
    : dirty
      ? '先保存参数'
      : running
        ? '正在计算'
        : undefined;

  return (
    <>
      <Card title="经营参数">
        <p className="secondary" style={{ marginBottom: 12 }}>
          只填你知道的数，不知道的留空，程序不会代填。这些数只发给单位经济（D2）一步，不会出现在其他角色的材料里。每项注明是估计还是实测，界面和卡片上不会把估计当作观测。
        </p>
        <div className="params-scope">
          <label>
            <span>计价单位</span>
            <input
              value={form.pricing_unit}
              placeholder="如：每单、每张海报、每千行"
              onChange={(e) => edit((f) => ({ ...f, pricing_unit: e.target.value }))}
            />
          </label>
          <label>
            <span>交付物</span>
            <input
              value={form.deliverable}
              placeholder="这个报价包含什么"
              onChange={(e) => edit((f) => ({ ...f, deliverable: e.target.value }))}
            />
          </label>
          <label>
            <span>观察天数</span>
            <input
              inputMode="numeric"
              value={form.observation_days}
              onChange={(e) => edit((f) => ({ ...f, observation_days: e.target.value }))}
            />
          </label>
        </div>
        {GROUPS.map((g) => (
          <fieldset className="params-group" key={g.title}>
            <legend>
              {g.title}
              <span className="secondary"> · {g.hint}</span>
            </legend>
            {g.fields.map(([key, label]) => (
              <div className="param-row" key={key}>
                <label htmlFor={`param-${key}`}>{label}</label>
                <input
                  id={`param-${key}`}
                  inputMode={UNIT_OF[key] === 'fen' ? 'decimal' : 'numeric'}
                  value={form.fields[key].text}
                  placeholder="未知"
                  onChange={(e) =>
                    edit((f) => ({
                      ...f,
                      fields: { ...f.fields, [key]: { ...f.fields[key], text: e.target.value } },
                    }))
                  }
                />
                <select
                  aria-label={`${label}的依据`}
                  value={form.fields[key].basis}
                  onChange={(e) =>
                    edit((f) => ({
                      ...f,
                      fields: {
                        ...f.fields,
                        [key]: { ...f.fields[key], basis: e.target.value as Basis },
                      },
                    }))
                  }
                >
                  <option value="estimate">估计</option>
                  <option value="measured">实测</option>
                </select>
              </div>
            ))}
          </fieldset>
        ))}
        <div className="params-actions">
          <button className="btn" disabled={busy || !dirty} onClick={save}>
            保存参数
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || recalcBlocked !== undefined}
            title={recalcBlocked}
            onClick={recalculate}
          >
            用这组参数重算单位经济
          </button>
          {saved.version && (
            <span className="secondary">已保存版本 {saved.version.slice(0, 8)}</span>
          )}
        </div>
        {notice && <p className="secondary">{notice}</p>}
        {error && <p className="error">{error}</p>}
      </Card>
      {history.length > 0 && (
        <Card title="单位经济计算记录">
          <ul className="econ-history">
            {history.map((h) => {
              const o = OUTCOME[h.outcome] ?? OUTCOME.unknown!;
              return (
                <li key={h.attempt_id}>
                  <span className="num">{formatClock(h.started_at)}</span>
                  <Chip tone={o.tone}>{o.label}</Chip>
                  <span className="secondary">
                    {h.version ? `参数版本 ${h.version.slice(0, 8)}` : '无经营参数'}
                  </span>
                  {entryText(h) && <span>{entryText(h)}</span>}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
