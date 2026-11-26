import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import type { ManualTaskView, Run } from '@radar/contracts';
import {
  COVERAGE_KEYS,
  COVERAGE_LABELS,
  VERIFY_LABELS,
  VERIFY_ORDER,
  formatClockSeconds,
  logText,
  verifyBucket,
  type VerifyBucket,
} from '../labels';
import { Card, Empty, Notice } from '../ui';
import type { TabId } from '../OpportunityView';

export function CoverageRows({ run }: { run: Run }) {
  return (
    <div>
      {COVERAGE_KEYS.map((k) => {
        const have = run.coverage[k];
        const need = run.config.targets[k];
        const met = have >= need;
        const pct = need ? Math.min(1, have / need) : 1;
        return (
          <div className="cov-row" key={k}>
            <span>{COVERAGE_LABELS[k]}</span>
            <div className={`bar ${met ? 'bar-green' : 'bar-amber'}`}>
              <span style={{ width: `${pct * 100}%` }} />
            </div>
            <span className="num" style={{ textAlign: 'right' }}>
              {have} / {need}
            </span>
            {met ? <Check size={16} className="t-green" /> : <span />}
          </div>
        );
      })}
    </div>
  );
}

export function verificationCounts(run: Run) {
  const counts = new Map<VerifyBucket, number>();
  for (const e of run.evidence) {
    const b = verifyBucket(e.assessment);
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  return VERIFY_ORDER.filter((b) => counts.get(b)).map((b) => ({
    bucket: b,
    count: counts.get(b)!,
  }));
}

export function OverviewTab({
  run,
  tasks,
  onTab,
  onManual,
}: {
  run: Run;
  tasks: ManualTaskView[];
  onTab: (t: TabId) => void;
  onManual: (taskId?: string) => void;
}) {
  const [logOpen, setLogOpen] = useState(true);
  const verify = verificationCounts(run);
  const research = run.research;
  const pending = tasks.filter((t) => t.status === 'pending');

  return (
    <div className="stack">
      <div className="grid-2">
        <Card title="覆盖情况">
          <CoverageRows run={run} />
          <p className="hint" style={{ marginTop: 8 }}>
            跨冲浪员去重后计数
          </p>
        </Card>

        <Card title="证据核验">
          {verify.length ? (
            <>
              <div className="seg-bar" role="img" aria-label="证据核验分布">
                {verify.map(({ bucket, count }) => (
                  <div
                    key={bucket}
                    className={`seg seg-${VERIFY_LABELS[bucket].tone}`}
                    style={{ flex: count }}
                    title={`${VERIFY_LABELS[bucket].label} ${count}`}
                  >
                    {count}
                  </div>
                ))}
              </div>
              <div className="legend">
                {verify.map(({ bucket, count }) => (
                  <span key={bucket}>
                    <i className={`dot dot-${VERIFY_LABELS[bucket].tone}`} />
                    {VERIFY_LABELS[bucket].label} {count}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <Empty>还没有提交的证据</Empty>
          )}
        </Card>

        <Card title="圆桌结论">
          {research ? (
            <>
              <div className="totals">
                <div>
                  <div>交叉支持</div>
                  <div className="big t-green">{research.claim_totals.corroborated}</div>
                </div>
                <div>
                  <div>推断</div>
                  <div className="big t-amber">{research.claim_totals.inferred}</div>
                </div>
                <div>
                  <div>争议</div>
                  <div className="big t-red">{research.claim_totals.disputed}</div>
                </div>
              </div>
              {research.conflicts.length > 0 && (
                <button
                  className="notice notice-amber"
                  style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
                  onClick={() => onTab('roundtable')}
                >
                  <CircleAlert size={16} />
                  <span>{research.conflicts.length} 条关键冲突已保留，见圆桌页</span>
                </button>
              )}
            </>
          ) : (
            <Empty>圆桌尚未开始</Empty>
          )}
        </Card>

        <Card title="人工补料">
          {pending.length ? (
            <>
              <ul className="bullets">
                {pending.slice(0, 3).map((t) => (
                  <li key={t.task_id}>
                    {t.platform}：{t.instruction}
                  </li>
                ))}
              </ul>
              {pending.length > 3 && <p className="hint">另有 {pending.length - 3} 条</p>}
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                <button className="btn btn-primary" onClick={() => onManual(pending[0]?.task_id)}>
                  上传截图
                </button>
              </div>
            </>
          ) : (
            <Empty>没有待处理的补料</Empty>
          )}
        </Card>
      </div>

      {run.surf_result && !run.surf_result.coverage_met && (
        <Notice tone="amber" icon={<CircleAlert size={16} />}>
          冲浪已结束但覆盖未达标（{run.surf_result.outcome}）。缺口已记录，结论会标注证据不足。
        </Notice>
      )}

      <section className="card">
        <button
          className="collapse-head"
          onClick={() => setLogOpen((v) => !v)}
          aria-expanded={logOpen}
        >
          {logOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
          运行日志
        </button>
        {logOpen && (
          <div className="log" style={{ marginTop: 10 }}>
            {run.logs.slice(-5).map((l, i) => (
              <div className="log-row" key={i}>
                <span>{formatClockSeconds(l.at)}</span>
                <span>{logText(l.message)}</span>
              </div>
            ))}
            {!run.logs.length && <span className="muted">暂无日志</span>}
          </div>
        )}
      </section>
    </div>
  );
}
