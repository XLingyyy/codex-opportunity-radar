import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  CircleHelp,
  CirclePause,
  CircleX,
  Hand,
  RefreshCw,
} from 'lucide-react';
import {
  decisionLabels,
  decisionSchema,
  type DecisionAction,
  type ManualTaskView,
  type OpportunityDetail,
  type RadarApi,
  type Run,
} from '@radar/contracts';
import { ROLE_LABELS, STAGES, formatClock, type StageId } from './labels';
import { marketSummary } from './Market';
import { Chip, Dialog, Empty, Notice } from './ui';
import { OverviewTab } from './tabs/Overview';
import { SurfTab } from './tabs/Surf';
import { RoundtableTab, ReviewPanel } from './tabs/Roundtable';
import { CardTab } from './tabs/Card';
import { LaunchTab, LogTab } from './tabs/Simple';
import { RelayTab } from './tabs/Relay';

export type TabId =
  'overview' | 'surf' | 'roundtable' | 'review' | 'card' | 'launch' | 'relay' | 'log';
const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'surf', label: '冲浪' },
  { id: 'roundtable', label: '圆桌' },
  { id: 'review', label: '盲审' },
  { id: 'card', label: '机会卡' },
  { id: 'launch', label: '落地方案' },
  { id: 'relay', label: '补证' },
  { id: 'log', label: '日志' },
];

const DECISION_TEXT: Record<DecisionAction, { title: string; body: string; button: string }> = {
  approve: {
    title: '批准试验',
    body: '批准只会登记一条决策记录。工作台不会代你发布、联系客户或付款，后续的对外动作仍由你亲自完成。',
    button: '登记批准',
  },
  pause: {
    title: '暂停这个机会',
    body: '登记一条暂停决策。已有的证据和结论都会保留，之后可以重新发起运行。',
    button: '登记暂停',
  },
  abandon: {
    title: '放弃这个机会',
    body: '登记一条放弃决策。历史记录不会被删除。',
    button: '登记放弃',
  },
};

export function OpportunityView({
  api,
  opportunityId,
  tasks,
  onManual,
  onChanged,
  onOpenOpportunity,
  initialTab,
  initialRunId,
}: {
  api: RadarApi;
  opportunityId: string;
  tasks: ManualTaskView[];
  onManual: (taskId?: string) => void;
  onChanged: () => Promise<void>;
  onOpenOpportunity: (opportunityId: string) => void;
  initialTab?: TabId;
  initialRunId?: string;
}) {
  const [detail, setDetail] = useState<OpportunityDetail | null | undefined>(undefined);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [tab, setTab] = useState<TabId>(
    initialTab && TABS.some((t) => t.id === initialTab) ? initialTab : 'overview',
  );
  const [decision, setDecision] = useState<DecisionAction | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.getOpportunity(opportunityId).then((d) => {
      if (!live) return;
      setDetail(d);
      const linked = d?.runs.find((r) => r.run_id === initialRunId)?.run_id;
      setRunId(linked ?? d?.opportunity.latest_run_id ?? d?.runs[0]?.run_id ?? null);
    });
    return () => {
      live = false;
    };
  }, [api, opportunityId]);

  const loadRun = useCallback(async () => {
    if (!runId) return setRun(null);
    setRun(await api.getRun(runId));
  }, [api, runId]);

  // Re-read the run whenever the backend reports an event for it.
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => {
    loadRun();
    if (!runId) return;
    const unsubscribe = api.subscribeRun(runId, (event) => {
      window.clearTimeout(pending.current);
      pending.current = window.setTimeout(() => {
        loadRun();
        if (event.event_type === 'StageChanged') onChanged();
      }, 150);
    });
    return () => {
      window.clearTimeout(pending.current);
      unsubscribe();
    };
  }, [api, runId, loadRun, onChanged]);

  async function openRun(id: string) {
    setDetail(await api.getOpportunity(opportunityId));
    setRunId(id);
    setTab('overview');
    await onChanged();
  }

  if (detail === undefined) return <Empty>加载中…</Empty>;
  if (detail === null) return <Empty>找不到这个机会。</Empty>;
  const { opportunity } = detail;

  async function submitDecision() {
    if (!decision) return;
    setBusy(true);
    setError(null);
    try {
      await api.recordDecision({
        opportunity_id: opportunity.opportunity_id,
        action: decision,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setDecision(null);
      setReason('');
      setDetail(await api.getOpportunity(opportunityId));
      await loadRun();
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Approval follows the opportunity's latest run, whichever run is being viewed.
  const latestRun = detail.runs.find((r) => r.run_id === opportunity.latest_run_id);
  const decisionStage = latestRun?.stages['awaiting-decision'];
  const vetoed = !!latestRun?.research?.card?.compliance_veto;
  const canApprove = (decisionStage === 'running' || decisionStage === 'completed') && !vetoed;
  const latestDecision = detail.decisions.at(-1);

  return (
    <div>
      <header className="op-head">
        <h1>{opportunity.title}</h1>
        <span className="op-code">{opportunity.short_code}</span>
        <div className="actions">
          {decisionSchema.shape.action.options.map((action) => {
            const current = latestDecision?.action === action;
            const blocked = action === 'approve' && !canApprove;
            return (
              <button
                key={action}
                className="btn"
                disabled={current || blocked}
                title={
                  current
                    ? `已登记为${decisionLabels[action].action}`
                    : blocked
                      ? vetoed
                        ? '这个做法被合规否决，不能批准试验'
                        : '最近一次运行走到“决策”阶段后才能批准'
                      : undefined
                }
                onClick={() => setDecision(action)}
              >
                {decisionLabels[action].action}
              </button>
            );
          })}
        </div>
      </header>
      {latestDecision && (
        <div className="decision-banner">
          <Chip tone={DECISION_TONE[latestDecision.action]}>
            {decisionLabels[latestDecision.action].status}
          </Chip>
          <span className="secondary">登记于 {formatClock(latestDecision.recorded_at)}</span>
          {latestDecision.reason && <span className="secondary">· {latestDecision.reason}</span>}
        </div>
      )}

      {run ? (
        <>
          <Pipeline run={run} />
          {run.run_id === opportunity.latest_run_id && decisionStage === 'running' && (
            <Notice tone="amber" icon={<Hand size={16} />}>
              {latestDecision
                ? '流水线已跑完。可以在右上角改登记的决策，历史会保留。'
                : '流水线已跑完，正在等你决策：在右上角选择批准、暂停或放弃。程序不会替你决定。'}
              {run.research?.card && ' 证据有缺口时，可以在“补证”页签让浏览器插件帮忙查证。'}
            </Notice>
          )}
          {run.state === 'failed' && (
            <FailedStage
              api={api}
              run={run}
              onRetried={async () => {
                await loadRun();
                await onChanged();
              }}
            />
          )}
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                className="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <RunInfo run={run} runs={detail.runs} onSelectRun={setRunId} />
          <div style={{ marginTop: 14 }}>
            {tab === 'overview' && (
              <OverviewTab
                run={run}
                tasks={tasks.filter((t) => t.run_id === run.run_id)}
                onTab={setTab}
                onManual={onManual}
              />
            )}
            {tab === 'surf' && (
              <SurfTab
                run={run}
                onManual={() => onManual()}
                onStop={async () => {
                  await api.cancelRun(run.run_id);
                  await loadRun();
                }}
              />
            )}
            {tab === 'roundtable' && <RoundtableTab run={run} />}
            {tab === 'review' && <ReviewPanel research={run.research} standalone />}
            {tab === 'card' && (
              <CardTab
                api={api}
                run={run}
                title={opportunity.title}
                canApprove={canApprove}
                currentDecision={latestDecision?.action ?? null}
                onDecision={setDecision}
                onTab={setTab}
                onOpenOpportunity={onOpenOpportunity}
              />
            )}
            {tab === 'launch' && <LaunchTab run={run} />}
            {tab === 'relay' && <RelayTab api={api} run={run} onOpenRun={openRun} />}
            {tab === 'log' && <LogTab run={run} />}
          </div>
        </>
      ) : (
        <Empty>这个机会还没有运行记录。点击左下角“深挖运行”开始第一轮调研。</Empty>
      )}

      {detail.decisions.length > 0 && <DecisionHistory decisions={detail.decisions} />}

      {decision && (
        <Dialog
          title={DECISION_TEXT[decision].title}
          width={480}
          onClose={() => setDecision(null)}
          footer={
            <>
              <button className="btn" onClick={() => setDecision(null)}>
                取消
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={submitDecision}>
                {DECISION_TEXT[decision].button}
              </button>
            </>
          }
        >
          <p className="secondary">{DECISION_TEXT[decision].body}</p>
          <textarea
            className="input"
            placeholder="原因（可选）"
            value={reason}
            maxLength={4000}
            onChange={(e) => setReason(e.target.value)}
          />
          {error && <p className="error">{error}</p>}
        </Dialog>
      )}
    </div>
  );
}

function StepIcon({ state }: { state: string }) {
  switch (state) {
    case 'completed':
      return <Check size={16} strokeWidth={3} />;
    case 'running':
      return <RefreshCw size={15} strokeWidth={2.5} />;
    case 'waiting':
      return <Hand size={15} strokeWidth={2.5} />;
    case 'failed':
      return <CircleX size={16} />;
    case 'blocked':
      return <CircleAlert size={16} />;
    case 'paused':
      return <CirclePause size={16} />;
    case 'unknown':
      return <CircleHelp size={16} />;
    default:
      return null;
  }
}

const STATE_TEXT: Record<string, string> = {
  completed: '已完成',
  running: '进行中',
  waiting: '等你决策',
  pending: '未开始',
  failed: '失败',
  blocked: '受阻',
  paused: '已暂停',
  unknown: '状态未知',
  cancelled: '已取消',
  skipped: '已跳过',
};

const LENS_LABEL = { combined: '综合', trend: '热点驱动', demand: '需求驱动' } as const;
const DECISION_TONE = { approve: 'green', pause: 'gray', abandon: 'red' } as const;

/** Full history, oldest first; consecutive repeats (recorded before T05f) are folded. */
function DecisionHistory({ decisions }: { decisions: OpportunityDetail['decisions'] }) {
  const rows: { first: (typeof decisions)[number]; count: number }[] = [];
  for (const d of decisions) {
    const last = rows.at(-1);
    if (last && last.first.action === d.action && (last.first.reason ?? '') === (d.reason ?? ''))
      last.count++;
    else rows.push({ first: d, count: 1 });
  }
  return (
    <section className="decision-history">
      <h4>决策记录</h4>
      <ul>
        {rows.map(({ first, count }) => (
          <li key={first.event_id}>
            <span className="mono">{formatClock(first.recorded_at)}</span>
            <span>{decisionLabels[first.action].action}</span>
            {count > 1 && <span className="muted">（连续登记 {count} 次）</span>}
            {first.reason && <span className="secondary">{first.reason}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function FailedStage({
  api,
  run,
  onRetried,
}: {
  api: RadarApi;
  run: Run;
  onRetried: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = STAGES.find((s) => run.stages[s.id as StageId] === 'failed');
  const failure = run.failure;
  const blocked = failure?.kind === 'policy_violation';
  const who = failure
    ? (ROLE_LABELS[failure.role] ?? failure.role) +
      (failure.variant ? ' ' + failure.variant.toUpperCase() : '')
    : null;
  // invalid_output details are program-generated validation items, one per line.
  const details = failure
    ? failure.kind === 'invalid_output'
      ? failure.detail.split('\n').filter(Boolean).slice(0, 3)
      : [failure.detail]
    : [];
  async function retry() {
    setBusy(true);
    setError(null);
    try {
      await api.retryStage(run.run_id);
      await onRetried();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ marginTop: 12 }}>
      <Notice tone="red" icon={<CircleX size={16} />}>
        <div className="failed-stage">
          <span>
            运行在{failed ? `“${failed.label}”` : ''}
            阶段失败。已完成阶段的结果和冻结的证据快照都会保留，重试只重新运行失败的阶段。
          </span>
          <button
            className="btn btn-sm"
            onClick={retry}
            disabled={busy || blocked}
            title={blocked ? '策略违规的阶段不能直接重试，请先在“能力与权限”中重新检查' : undefined}
          >
            <RefreshCw size={14} />
            {busy ? '正在重试…' : '重试失败的阶段'}
          </button>
        </div>
        {failure && (
          <div className="failure-detail">
            <div>
              {who}于 {formatClock(failure.at)} 失败：
            </div>
            <ul>
              {details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </div>
        )}
        {error && <div style={{ marginTop: 6 }}>{error}</div>}
      </Notice>
    </div>
  );
}

function Pipeline({ run }: { run: Run }) {
  const review = run.research?.review?.mode;
  return (
    <ol className="pipeline" aria-label="流水线进度" style={{ listStyle: 'none', padding: 0 }}>
      {STAGES.map((s, i) => {
        const raw = run.stages[s.id as StageId] ?? 'pending';
        // The decision stage "runs" while it waits for the human; nothing is computing.
        const state = s.id === 'awaiting-decision' && raw === 'running' ? 'waiting' : raw;
        const next = STAGES[i + 1];
        const nextState = next ? run.stages[next.id] : undefined;
        return (
          <li key={s.id} style={{ display: 'contents' }}>
            <span className={`step step-${state}`} title={STATE_TEXT[state]}>
              <span className="step-icon">
                <StepIcon state={state} />
              </span>
              {s.label}
              {state === 'completed' && <Check size={14} className="step-tick" />}
              {s.id === 'blind-review' && review && (
                <Chip tone={review === 'independent' ? 'green' : 'amber'}>
                  {review === 'independent' ? '独立盲审' : '普通复核'}
                </Chip>
              )}
            </span>
            {next && (
              <span
                className={`connector${
                  state === 'completed' && nextState === 'running'
                    ? ' connector-active'
                    : state === 'completed'
                      ? ' connector-done'
                      : ''
                }`}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

function RunInfo({
  run,
  runs,
  onSelectRun,
}: {
  run: Run;
  runs: Run[];
  onSelectRun: (id: string) => void;
}) {
  return (
    <div className="info-bar">
      <span>
        运行{' '}
        {runs.length > 1 ? (
          <select
            aria-label="切换运行"
            value={run.run_id}
            onChange={(e) => onSelectRun(e.target.value)}
          >
            {runs.map((r) => (
              <option key={r.run_id} value={r.run_id}>
                {r.run_id}
              </option>
            ))}
          </select>
        ) : (
          <span className="mono">{run.run_id}</span>
        )}
      </span>
      <span className="bullet">
        {run.config.mode === 'deep_dive'
          ? '深挖模式'
          : `发现模式 · ${LENS_LABEL[run.config.discovery_lens ?? 'combined']}`}
      </span>
      {run.relay && (
        <span className="bullet" title="证据为原运行的冻结快照加上导入的外部代理证据">
          补证运行 · 来自 <span className="mono">{run.relay.source_run_id}</span>
        </span>
      )}
      {run.trend_window && (
        <span className="bullet" title="本次运行固定的热点窗口（北京时间）">
          热点窗口 {run.trend_window.start_date} 至 {run.trend_window.end_date}
        </span>
      )}
      <span className="bullet">开始于 {formatClock(run.started_at)}</span>
      <span className="bullet" title="本次运行固定使用的调研偏好">
        市场：{marketSummary(run.config.market)}
      </span>
      <span className="bullet">冲浪员 {run.config.surfers}</span>
      <span className="bullet">并发 {run.config.concurrency}</span>
    </div>
  );
}
