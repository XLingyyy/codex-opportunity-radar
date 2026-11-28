import { useState } from 'react';
import { Ban, Flame, Lightbulb, MessageSquareQuote } from 'lucide-react';
import type { OpportunityCard, RadarApi, Run } from '@radar/contracts';
import { formatClock } from '../labels';
import { Chip } from '../ui';

export const VETO_LABEL: Record<string, string> = {
  legality: '合法性',
  privacy: '隐私',
  ip: '知识产权',
  platform: '平台规则',
  honesty: '诚实宣传',
};
const MOTIVE_LABEL: Record<string, string> = {
  curiosity: '好奇',
  convenience: '省事、懒得动手',
  urgency: '赶时间、怕错过',
  reassurance: '求安心',
  social: '社交谈资',
  nostalgia: '怀旧',
  other: '其他',
};
const ROLE_LABEL = { host: '主持人', reviewer: '审查员（盲审）' } as const;
const WINDOW_LABEL = {
  possibly_open: '窗口可能仍开着',
  possibly_over: '窗口可能已过',
  unknown: '窗口未知',
} as const;
const WINDOW_TONE = { possibly_open: 'green', possibly_over: 'red', unknown: 'gray' } as const;

export function VetoNotice({ veto }: { veto: NonNullable<OpportunityCard['compliance_veto']> }) {
  return (
    <section className="veto">
      <div className="veto-head">
        <Ban size={18} />
        <strong>{veto.message}</strong>
      </div>
      <ul>
        {veto.items.map((item) => (
          <li key={item.key}>
            <Chip tone="red">{VETO_LABEL[item.key] ?? item.key}</Chip>
            <span>{item.reason ?? item.rule}</span>
            {item.reason && <span className="secondary">检查标准：{item.rule}</span>}
          </li>
        ))}
      </ul>
      <p className="secondary">
        被否决的做法不能登记为“批准试验”，可以登记暂停或放弃。下方如有合规变体，可以另立新运行重新调研。
      </p>
    </section>
  );
}

export function BuyerMotives({
  groups,
}: {
  groups: NonNullable<OpportunityCard['buyer_motives']>;
}) {
  const filled = groups.filter((g) => g.motives.length > 0);
  return (
    <section>
      <h3>为什么有人买</h3>
      <p className="secondary" style={{ marginBottom: 8 }}>
        主持人和审查员各自独立给出判断。“买家原话”表示买家自己说出了理由；“推断”是从行为推出的，附有假设。动机推断不能代替付费证据。
      </p>
      {filled.length === 0 ? (
        <p className="muted">证据中没有足够的买家原话，暂无动机判断。</p>
      ) : (
        <div className="motive-groups">
          {filled.map((g, i) => (
            <div className="motive-group" key={i}>
              <h4>
                {ROLE_LABEL[g.role]}
                {g.candidate && <span className="secondary"> · {g.candidate}</span>}
              </h4>
              <ul>
                {g.motives.map((m, j) => (
                  <li key={j}>
                    <div className="chips">
                      <Chip tone="gray">{MOTIVE_LABEL[m.category] ?? m.category}</Chip>
                      {m.status === 'source_statement_checked' ? (
                        <Chip tone="green">买家原话</Chip>
                      ) : (
                        <Chip tone="amber" dashed>
                          推断
                        </Chip>
                      )}
                    </div>
                    <blockquote>
                      <MessageSquareQuote size={14} /> “{m.quote}”
                      <span className="mono secondary"> {m.evidence_id}</span>
                    </blockquote>
                    {m.assumption && <p className="secondary">假设：{m.assumption}</p>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function TrendWindow({ trend }: { trend: NonNullable<OpportunityCard['trend']> }) {
  return (
    <section>
      <h3>热点触发与窗口</h3>
      <div className="trend">
        <Flame size={18} />
        <div>
          <p>{trend.trigger}</p>
          <p className="secondary">
            {trend.time_source === 'page_claimed' ? '页面显示时间' : '程序收到证据的时间'}：
            {formatClock(trend.visible_at)} · <span className="mono">{trend.evidence_id}</span>
          </p>
          <div className="chips">
            <Chip tone={WINDOW_TONE[trend.window_status]}>{WINDOW_LABEL[trend.window_status]}</Chip>
            <Chip tone="amber" dashed>
              推断
            </Chip>
          </div>
        </div>
      </div>
    </section>
  );
}

export function CompliantVariants({
  api,
  run,
  variants,
  onOpenOpportunity,
}: {
  api: RadarApi;
  run: Run;
  variants: NonNullable<OpportunityCard['compliant_variants']>;
  onOpenOpportunity: (opportunityId: string) => void;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function start(index: number) {
    setBusy(index);
    setError(null);
    try {
      const child = await api.createVariantRun(run.run_id, index);
      if (child.config.opportunity_id) onOpenOpportunity(child.config.opportunity_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section>
      <h3>合规变体（未经验证）</h3>
      <p className="secondary" style={{ marginBottom: 8 }}>
        这些是设想，不继承原做法的证据、等级或评分。以它新建的深挖运行从零开始收集证据，并重新审查合规。
      </p>
      <ul className="variants">
        {variants.map((v, i) => (
          <li key={i}>
            <div className="variant-head">
              <Lightbulb size={16} />
              <strong>{v.offering}</strong>
              <Chip tone="gray" dashed>
                未验证
              </Chip>
            </div>
            <p className="secondary">谁付钱：{v.payer}</p>
            <p className="secondary">
              避开：{v.avoids.map((k) => VETO_LABEL[k] ?? k).join('、')} · {v.rationale}
            </p>
            <button className="btn" disabled={busy !== null} onClick={() => start(i)}>
              {busy === i ? '正在创建…' : '以此新建深挖运行'}
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
