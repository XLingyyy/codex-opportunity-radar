import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import {
  runConfigSchema,
  type CapabilityReport,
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

export interface NewRunPreset {
  mode: 'deep_dive' | 'discovery';
  opportunityId: string | null;
}

type Profiles = Record<
  (typeof ROLE_ORDER)[number],
  { model: string; reasoning: (typeof REASONING_OPTIONS)[number] }
>;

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
  const research = report.enabled?.research ?? failed.length === 0;
  const isPass = (re: RegExp) =>
    report.checks.some((c) => re.test(c.name) && (c.result === 'pass' || c.result === 'passed'));
  return {
    ok: research,
    summary: [
      ['只读隔离', isPass(/写隔离|^write$/)],
      ['提交通道', isPass(/提交通道|^submit$/)],
      ['盲审隔离', isPass(/盲审/)],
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
    const common = {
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
        : { mode, topic: topic.trim(), ...common };
    const parsed = runConfigSchema.safeParse(input);
    if (!parsed.success) {
      setError(
        mode === 'discovery' && !topic.trim() ? '请填写调研主题。' : '参数不完整或超出范围。',
      );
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
              placeholder="调研主题或方向，例如：小微商家节日营销物料"
              value={topic}
              maxLength={500}
              onChange={(e) => setTopic(e.target.value)}
            />
          )}
        </div>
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
