import { useState } from 'react';
import { CircleAlert, Info, Lock, LockOpen } from 'lucide-react';
import type { Run } from '@radar/contracts';
import { CLAIM_STATUS, formatClock } from '../labels';
import { Card, Chip, Empty, Notice } from '../ui';

type Research = NonNullable<Run['research']>;
type Claim = Research['claims'][number];

function scopeText(scope: Claim['proposed']['scope']) {
  const parts = [scope.region, scope.time_window, scope.currency, scope.basis].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}
const refs = (ids: string[]) => (ids.length ? ids.join(', ') : '—');

export function RoundtableTab({ run }: { run: Run }) {
  const research = run.research;
  const [selected, setSelected] = useState<string | null>(null);
  if (!research)
    return (
      <Empty>
        {run.stages.roundtable === 'running'
          ? '主持人正在根据冻结的证据快照整理主张表…'
          : '圆桌尚未开始。冲浪结束并冻结证据快照后才会生成主张表。'}
      </Empty>
    );
  const current = research.claims.find((c) => c.program.claim_id === selected);

  return (
    <div className="stack">
      <div className="info-bar">
        <span>
          证据快照 <span className="mono">{research.snapshot_id}</span>
        </span>
        <span className="bullet">冻结于 {formatClock(research.frozen_at)}</span>
        <span className="bullet">主持人 {research.host_model}</span>
      </div>
      <div className="rt-layout">
        <div className="stack">
          <Card title="主张表" className="flush">
            <div style={{ overflowX: 'auto', margin: '0 -18px' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>主张</th>
                    <th>状态</th>
                    <th>支持</th>
                    <th>反对</th>
                    <th>范围</th>
                  </tr>
                </thead>
                <tbody>
                  {research.claims.map((c, i) => {
                    const s = CLAIM_STATUS[c.proposed.status] ?? CLAIM_STATUS.unknown!;
                    const id = c.program.claim_id;
                    return (
                      <tr
                        key={id}
                        className="selectable"
                        aria-selected={selected === id}
                        tabIndex={0}
                        onClick={() => setSelected(selected === id ? null : id)}
                        onKeyDown={(e) =>
                          e.key === 'Enter' && setSelected(selected === id ? null : id)
                        }
                      >
                        <td>
                          {i + 1}. {c.proposed.statement}
                        </td>
                        <td>
                          <Chip tone={s.tone}>{s.label}</Chip>
                          {c.relay_evidence_ids && c.relay_evidence_ids.length > 0 && (
                            <Chip
                              tone="amber"
                              dashed
                              title="引用了外部代理转交的证据，程序未核实，最多支撑 E2"
                            >
                              含转交证据
                            </Chip>
                          )}
                        </td>
                        <td className="mono">{refs(c.proposed.support)}</td>
                        <td className="mono">{refs(c.proposed.opposition)}</td>
                        <td>{scopeText(c.proposed.scope)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {current && (
              <div className="stack" style={{ gap: 6, marginTop: 12 }}>
                <span className="hint mono">
                  {current.program.claim_id} · 快照 {current.program.snapshot_id}
                </span>
                <span>
                  <b>假设：</b>
                  {current.proposed.assumptions.join('；') || '无'}
                </span>
                <span>
                  <b>缺口：</b>
                  {current.proposed.gaps.join('；') || '无'}
                </span>
              </div>
            )}
          </Card>

          <Card title="冲突表">
            {research.conflicts.length ? (
              research.conflicts.map((c, i) => {
                const hard = c.relation === '真矛盾';
                return (
                  <div className="conflict" key={i}>
                    <CircleAlert size={20} className={hard ? 't-red' : 't-amber'} />
                    <div>
                      <h4>
                        {c.claim_id} ↔ {c.other_id}
                      </h4>
                      <div>关系：{c.relation}</div>
                      <div>处理：{c.resolution}</div>
                    </div>
                  </div>
                );
              })
            ) : (
              <Empty>没有冲突</Empty>
            )}
          </Card>
        </div>
        <ReviewPanel research={research} />
      </div>
    </div>
  );
}

export function ReviewPanel({
  research,
  standalone,
}: {
  research: Research | null;
  standalone?: boolean;
}) {
  if (!research) return <Empty>盲审尚未开始。</Empty>;
  const { review } = research;
  if (!review)
    return research.review_status === 'failed' ? (
      <Card title="盲审对照">
        <Notice tone="red" icon={<CircleAlert size={16} />}>
          审查员的输出没有通过程序校验，盲审失败。主持人的主张表不受影响；可以在页面上方重试失败的阶段。
        </Notice>
      </Card>
    ) : (
      <Card title="盲审对照">
        <Empty>审查员正在基于同一份证据快照独立判断，交卷之后才会揭盲对照。</Empty>
      </Card>
    );
  const independent = review.mode === 'independent';
  return (
    <Card title="盲审对照">
      <div className="review-top">
        <Chip tone={independent ? 'green' : 'amber'}>
          {independent ? '独立盲审' : '普通复核'} · 已于 {formatClock(review.submitted_at)} 先行提交
        </Chip>
        <span
          className="secondary"
          style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
        >
          {review.revealed ? <LockOpen size={16} /> : <Lock size={16} />}
          {review.revealed ? '已揭盲' : '未揭盲'}
        </span>
      </div>
      {review.revealed ? (
        <div className="compare">
          <div className="h">主持人结论</div>
          <div className="h">审查员结论</div>
          {review.comparison.flatMap((row, i) => [
            <div key={`h${i}`} className={row.differs ? 'differs' : ''}>
              {row.host}
            </div>,
            <div key={`r${i}`} className={row.differs ? 'differs' : ''}>
              {row.reviewer}
            </div>,
          ])}
        </div>
      ) : (
        <Empty>双方都提交之后才会揭盲对照。</Empty>
      )}
      <p className="hint" style={{ marginTop: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
        <Info size={14} />
        {independent
          ? `审查员仅读取证据快照 ${research.snapshot_id}，未接触主张表。`
          : '盲审读取隔离未通过能力检查，本次只能算普通复核。'}
      </p>
      {standalone && (
        <p className="hint" style={{ marginTop: 6 }}>
          标黄的行表示双方结论不一致。不一致不会被平均或删除，会原样传给整理阶段。
        </p>
      )}
    </Card>
  );
}
