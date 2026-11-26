import { useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert, FileText, Square, Tag } from 'lucide-react';
import type { Run } from '@radar/contracts';
import {
  COVERAGE_KEYS,
  COVERAGE_LABELS,
  VERIFY_LABELS,
  formatDuration,
  verifyBucket,
  type Tone,
} from '../labels';
import { Card, Chip, Dialog, Empty, Notice } from '../ui';

type Worker = Run['workers'][number];

function workerStatus(w: Worker, maxRounds: number): { label: string; tone: Tone } {
  switch (w.status) {
    case 'running':
      return { label: `第 ${w.round} / ${maxRounds} 轮 · 进行中`, tone: 'amber' };
    case 'completed':
      return { label: w.message ?? '已完成', tone: 'green' };
    case 'blocked':
      return { label: '受阻', tone: 'red' };
    case 'failed':
      return { label: '失败', tone: 'red' };
    case 'pending':
      return { label: '排队中', tone: 'gray' };
    case 'paused':
      return { label: '已暂停', tone: 'gray' };
    case 'cancelled':
      return { label: '已取消', tone: 'gray' };
    default:
      return { label: '状态未知', tone: 'gray' };
  }
}

export function SurfTab({
  run,
  onManual,
  onStop,
}: {
  run: Run;
  onManual: () => void;
  onStop: () => Promise<void>;
}) {
  const [gapsOpen, setGapsOpen] = useState(true);
  const [confirmStop, setConfirmStop] = useState(false);
  const evidence = new Map(run.evidence.map((e) => [e.evidence_id, e]));
  const surfing = run.stages.surfing === 'running';

  return (
    <div className="stack">
      <div className="summary-bar">
        <strong>总覆盖：</strong>
        {COVERAGE_KEYS.map((k) => (
          <span key={k}>
            {COVERAGE_LABELS[k]}{' '}
            <b className="num">
              {run.coverage[k]} / {run.config.targets[k]}
            </b>
          </span>
        ))}
        <span className="spacer" />
        <span className="secondary">
          已用时 <span className="num">{formatDuration(run.elapsed_seconds)}</span> / 上限{' '}
          <span className="num">{formatDuration(run.config.max_minutes * 60)}</span>
        </span>
        <button
          className="btn btn-primary"
          disabled={!surfing}
          onClick={() => setConfirmStop(true)}
        >
          <Square size={14} />
          停止本轮
        </button>
      </div>

      {run.workers.length ? (
        <div className="grid-3">
          {run.workers.map((w) => {
            const status = workerStatus(w, run.config.max_rounds);
            const dims = COVERAGE_KEYS.filter((k) => w.coverage[k] > 0).length;
            return (
              <Card key={w.worker_id}>
                <div className="worker-head">
                  <h3>冲浪员 {w.worker_id}</h3>
                  <span className="secondary">· {w.model}</span>
                  <Chip tone={status.tone}>{status.label}</Chip>
                </div>
                <div className="worker-meta">
                  <Tag size={15} />
                  分工：{w.assignment}
                </div>
                {w.status === 'blocked' ? (
                  <div className="stack" style={{ gap: 12 }}>
                    <Notice tone="red" icon={<CircleAlert size={16} />}>
                      {w.message ?? '访问受阻'}
                    </Notice>
                    <button className="btn" style={{ justifySelf: 'center' }} onClick={onManual}>
                      查看补料清单
                    </button>
                  </div>
                ) : (
                  <>
                    <div
                      className="mini-cov"
                      title="按独立来源、渠道、买方证据、反证四个维度，已有贡献的维度数"
                    >
                      <span className="secondary" style={{ marginRight: 4 }}>
                        覆盖：
                      </span>
                      {COVERAGE_KEYS.map((k) => (
                        <i key={k} className={w.coverage[k] > 0 ? 'on' : ''} />
                      ))}
                      <span className="num secondary" style={{ marginLeft: 6 }}>
                        ({dims} / 4)
                      </span>
                    </div>
                    <h4 style={{ fontSize: 14, marginBottom: 6 }}>
                      已提交证据（{w.evidence_ids.length}）
                    </h4>
                    <ul className="ev-list">
                      {w.evidence_ids.map((id) => {
                        const e = evidence.get(id);
                        const v = e ? VERIFY_LABELS[verifyBucket(e.assessment)] : null;
                        return (
                          <li className="ev-row" key={id}>
                            <FileText size={17} />
                            <div style={{ minWidth: 0 }}>
                              <div className="ev-title" title={e?.title}>
                                {e?.title ?? id}
                              </div>
                              <div className="ev-domain">{e?.domain ?? '—'}</div>
                            </div>
                            {v && <Chip tone={v.tone}>{v.label}</Chip>}
                          </li>
                        );
                      })}
                    </ul>
                    <p className="hint" style={{ marginTop: 10 }}>
                      本轮新增合格证据 {w.new_qualified}
                    </p>
                  </>
                )}
              </Card>
            );
          })}
        </div>
      ) : (
        <Empty>还没有冲浪员开始工作</Empty>
      )}

      <section className="card" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px' }}>
          <button
            className="collapse-head"
            onClick={() => setGapsOpen((v) => !v)}
            aria-expanded={gapsOpen}
          >
            {gapsOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
            缺口
          </button>
        </div>
        {gapsOpen &&
          (run.gaps.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>缺口</th>
                  <th className="center" style={{ width: 140 }}>
                    负责冲浪员
                  </th>
                  <th>下一轮动作</th>
                </tr>
              </thead>
              <tbody>
                {run.gaps.map((g, i) => (
                  <tr key={i}>
                    <td>
                      <span className="gap-cell">
                        <CircleAlert size={17} />
                        {g.description}
                      </span>
                    </td>
                    <td className="center">{g.worker_id}</td>
                    <td>{g.next_action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>没有记录的缺口</Empty>
          ))}
      </section>

      {confirmStop && (
        <Dialog
          title="停止本轮冲浪"
          width={460}
          onClose={() => setConfirmStop(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmStop(false)}>
                继续冲浪
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  setConfirmStop(false);
                  await onStop();
                }}
              >
                停止
              </button>
            </>
          }
        >
          <p className="secondary">
            已经提交的证据会保留。正在进行的会话会先收到中断请求，超过宽限期后强制结束。
          </p>
        </Dialog>
      )}
    </div>
  );
}
