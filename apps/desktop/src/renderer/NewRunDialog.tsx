import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import {
  runConfigSchema,
  capabilityEnabled,
  deliveryModeFor,
  type CapabilityReport,
  type DeliveryMode,
  type DiscoveryLens,
  type MarketPreference,
  type Opportunity,
  type RadarApi,
  type RunConfigInput,
} from '@radar/contracts';
import {
  COVERAGE_KEYS,
  COVERAGE_LABELS,
  MODEL_OPTIONS,
  REASONING_OPTIONS,
  ROLE_LABELS,
  ROLE_ORDER,
} from './labels';
import { Dialog, Stepper } from './ui';
import {
  DeliveryChoice,
  MarketFields,
  marketForm,
  marketSummary,
  parseMarket,
  withDelivery,
  type MarketForm,
} from './Market';

export interface NewRunPreset {
  mode: 'deep_dive' | 'discovery';
  opportunityId: string | null;
}

type Profiles = RunConfigInput['profiles'];

const DEFAULT_PROFILES: Profiles = {
  surfer: { model: 'gpt-6.2-sol', reasoning: 'medium' },
  host: { model: 'gpt-6.2-astra', reasoning: 'high' },
  reviewer: { model: 'gpt-6.2-astra', reasoning: 'high' },
  editor: { model: 'gpt-6.2-sol', reasoning: 'medium' },
  researcher: { model: 'gpt-6.2-astra', reasoning: 'high' },
};

function capabilityState(report: CapabilityReport | null) {
  if (!report) return null;
  const failed = report.checks.filter((c) => c.result === 'fail' || c.result === 'failed');
  // Historical demo reports contain display labels and predate the enabled flags.
  const research = report.enabled ? capabilityEnabled(report, 'research') : failed.length === 0;
  const isPass = (re: RegExp) =>
    report.checks.some((c) => re.test(c.name) && (c.result === 'pass' || c.result === 'passed'));
  return {
    ok: research,
    summary: [
      ['只读隔离', isPass(/写隔离|^write$/)],
      ['提交通道', isPass(/提交通道|^submit$/)],
      ['盲审隔离', isPass(/盲审|^review_scope$/)],
    ] as const,
    failed,
  };
}

export function NewRunDialog({
  api,
  preset,
  opportunities,
  onClose,
  onCreated,
  onOpenCapabilities,
}: {
  api: RadarApi;
  preset: NewRunPreset;
  opportunities: Opportunity[];
  onClose: () => void;
  onCreated: (opportunityId: string | null) => void;
  onOpenCapabilities: () => void;
}) {
  const [mode, setMode] = useState(preset.mode);
  const [opportunityId, setOpportunityId] = useState(
    preset.opportunityId ?? opportunities[0]?.opportunity_id ?? '',
  );
  const [topic, setTopic] = useState('');
  const [lens, setLens] = useState<DiscoveryLens>('combined');
  // default: inherit the workspace preference; custom: override for this run; none: no market.
  const [marketMode, setMarketMode] = useState<'default' | 'custom' | 'none'>('default');
  const [workspaceMarket, setWorkspaceMarket] = useState<MarketPreference | null>(null);
  const [market, setMarket] = useState<MarketForm>(marketForm(null));
  const [delivery, setDelivery] = useState<DeliveryMode>('unrestricted');
  useEffect(() => {
    api.getMarketPreference().then(
      (p) => {
        setWorkspaceMarket(p);
        setMarket(marketForm(p));
        setDelivery(deliveryModeFor(p));
      },
      () => setWorkspaceMarket(null),
    );
  }, [api]);
  const [surfers, setSurfers] = useState(3);
  const [targets, setTargets] = useState({
    sources: 5,
    channels: 2,
    buyers: 1,
    counterevidence: 1,
  });
  const [maxRounds, setMaxRounds] = useState(3);
  const [stagnant, setStagnant] = useState(2);
  const [minutes, setMinutes] = useState(45);
  const [concurrency, setConcurrency] = useState(3);
  const [profiles, setProfiles] = useState<Profiles>(DEFAULT_PROFILES);
  const [report, setReport] = useState<CapabilityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getCapabilityReport().then(setReport, () => setReport(null));
  }, [api]);
  const cap = capabilityState(report);

  async function submit() {
    setError(null);
    // Delivery is chosen apart from the market fields, so "不限市场" can still mean online only.
    let marketField: { market?: MarketPreference | null } = {};
    if (marketMode === 'default' && delivery !== deliveryModeFor(workspaceMarket))
      marketField = { market: withDelivery(workspaceMarket, delivery) };
    if (marketMode === 'none') marketField = { market: withDelivery(null, delivery) };
    if (marketMode === 'custom') {
      const parsedMarket = parseMarket(market);
      if ('error' in parsedMarket) {
        setError(parsedMarket.error);
        return;
      }
      marketField = { market: withDelivery(parsedMarket.value, delivery) };
    }
    const common = {
      ...marketField,
      surfers,
      targets,
      max_rounds: maxRounds,
      max_stagnant_rounds: stagnant,
      max_minutes: minutes,
      concurrency,
      profiles,
    };
    const input: RunConfigInput =
      mode === 'deep_dive'
        ? { mode, opportunity_id: opportunityId, ...common }
        : {
            mode,
            ...(topic.trim() ? { topic: topic.trim() } : {}),
            discovery_lens: lens,
            ...common,
          };
    const parsed = runConfigSchema.safeParse(input);
    if (!parsed.success) {
      setError('参数不完整或超出范围。');
      return;
    }
    setBusy(true);
    try {
      const run = await api.createRun(parsed.data);
      // A discovery run is filed under a topic opportunity registered by the backend.
      onCreated(
        run.config.mode === 'deep_dive' ? opportunityId : (run.config.opportunity_id ?? null),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="新建运行"
      width={740}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || cap?.ok === false} onClick={submit}>
            开始运行
          </button>
        </>
      }
    >
      <div className="group">
        <h4>模式</h4>
        <div className="stack" style={{ gap: 10 }}>
          <div className="segmented" role="group" aria-label="模式">
            <button aria-pressed={mode === 'deep_dive'} onClick={() => setMode('deep_dive')}>
              深挖已有机会
            </button>
            <button aria-pressed={mode === 'discovery'} onClick={() => setMode('discovery')}>
              发现新机会
            </button>
          </div>
          {mode === 'deep_dive' ? (
            <select
              className="dropdown"
              aria-label="机会"
              value={opportunityId}
              onChange={(e) => setOpportunityId(e.target.value)}
            >
              {opportunities.map((o) => (
                <option key={o.opportunity_id} value={o.opportunity_id}>
                  机会：{o.title}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="input"
              placeholder="选填。留空表示开放探索，例如：小微商家节日营销物料"
              value={topic}
              maxLength={500}
              onChange={(e) => setTopic(e.target.value)}
            />
          )}
          {mode === 'discovery' && (
            <>
              <div className="segmented" role="group" aria-label="发现视角">
                {(
                  [
                    ['combined', '综合'],
                    ['trend', '热点驱动'],
                    ['demand', '需求驱动'],
                  ] as const
                ).map(([id, label]) => (
                  <button key={id} aria-pressed={lens === id} onClick={() => setLens(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <p className="secondary">
                {lens === 'trend'
                  ? '优先找最近两周的新发布、新游戏、社会事件等热点，以及围绕它冒出来的付费需求。'
                  : lens === 'demand'
                    ? '只按求购、痛点、竞争、替代等常规线索找需求，不专门找热点。'
                    : '常规需求线索加上最近两周的热点，两者都看。'}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="group">
        <h4>市场</h4>
        <div className="stack" style={{ gap: 10 }}>
          <div className="segmented" role="group" aria-label="市场">
            <button
              aria-pressed={marketMode === 'default'}
              onClick={() => setMarketMode('default')}
            >
              沿用工作区默认
            </button>
            <button aria-pressed={marketMode === 'custom'} onClick={() => setMarketMode('custom')}>
              本次自定义
            </button>
            <button aria-pressed={marketMode === 'none'} onClick={() => setMarketMode('none')}>
              不限市场
            </button>
          </div>
          {marketMode === 'default' && (
            <p className="hint">
              {workspaceMarket
                ? marketSummary(workspaceMarket)
                : '工作区还没有设置调研偏好，本次不限市场。可在“设置 → 调研偏好”中设置。'}
            </p>
          )}
          {marketMode === 'custom' && <MarketFields form={market} onChange={setMarket} />}
        </div>
      </div>

      <div className="group">
        <h4>交付方式</h4>
        <DeliveryChoice value={delivery} onChange={setDelivery} />
      </div>

      <div className="group">
        <h4>冲浪</h4>
        <div className="stack" style={{ gap: 10 }}>
          <div className="field-row">
            <label className="field">
              冲浪员数量{' '}
              <Stepper label="冲浪员数量" value={surfers} max={64} onChange={setSurfers} />
            </label>
          </div>
          <div className="field-row">
            {COVERAGE_KEYS.map((k) => (
              <label className="field" key={k}>
                {COVERAGE_LABELS[k]} ≥
                <Stepper
                  label={COVERAGE_LABELS[k]}
                  value={targets[k]}
                  min={0}
                  onChange={(v) => setTargets((t) => ({ ...t, [k]: v }))}
                />
              </label>
            ))}
          </div>
          <div className="field-row">
            <label className="field">
              最多轮次{' '}
              <Stepper label="最多轮次" value={maxRounds} max={10} onChange={setMaxRounds} />
            </label>
            <label className="field">
              连续无新增即停{' '}
              <Stepper label="连续无新增即停" value={stagnant} max={10} onChange={setStagnant} /> 轮
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              时长上限 <Stepper label="时长上限" value={minutes} max={600} onChange={setMinutes} />{' '}
              分钟
            </label>
          </div>
          <span className="hint">按覆盖达标收工，时长只是上限</span>
        </div>
      </div>

      <div className="group">
        <h4>模型</h4>
        <table className="table" style={{ border: '1px solid var(--border)' }}>
          <thead>
            <tr>
              <th>角色</th>
              <th>模型</th>
              <th>推理强度</th>
            </tr>
          </thead>
          <tbody>
            {ROLE_ORDER.map((role) => (
              <tr key={role}>
                <td>{ROLE_LABELS[role]}</td>
                <td>
                  <select
                    className="dropdown"
                    aria-label={`${ROLE_LABELS[role]}模型`}
                    value={profiles[role].model}
                    onChange={(e) =>
                      setProfiles((p) => ({ ...p, [role]: { ...p[role], model: e.target.value } }))
                    }
                  >
                    {[...new Set([...MODEL_OPTIONS, profiles[role].model])].map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    className="dropdown"
                    aria-label={`${ROLE_LABELS[role]}推理强度`}
                    value={profiles[role].reasoning}
                    onChange={(e) =>
                      setProfiles((p) => ({
                        ...p,
                        [role]: {
                          ...p[role],
                          reasoning: e.target.value as Profiles[typeof role]['reasoning'],
                        },
                      }))
                    }
                  >
                    {REASONING_OPTIONS.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="group">
        <h4>运行</h4>
        <div className="field-row">
          <label className="field">
            全局并发{' '}
            <Stepper label="全局并发" value={concurrency} max={16} onChange={setConcurrency} />
          </label>
        </div>
      </div>

      {cap && (
        <div
          className={`notice ${cap.ok ? 'notice-green' : 'notice-red'}`}
          style={{ alignItems: 'center' }}
        >
          {cap.ok ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
          <div style={{ flex: 1 }}>
            {cap.ok
              ? `能力检查通过：${cap.summary.map(([n, ok]) => `${n} ${ok ? '✓' : '△'}`).join(' · ')}`
              : `能力检查未通过，研究阶段已停用：${cap.failed.map((c) => c.name).join('、') || '见详情'}`}
          </div>
          <button className="link" onClick={onOpenCapabilities}>
            查看详情
          </button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </Dialog>
  );
}
