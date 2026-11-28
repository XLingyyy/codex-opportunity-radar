import { useState } from 'react';
import { Ban, CircleHelp, Flame, Lightbulb, MessageSquareQuote, Truck } from 'lucide-react';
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

type Boundary = NonNullable<OpportunityCard['delivery_boundary']>;
type Assessment = Boundary['assessment'];
type Exclusion = NonNullable<NonNullable<Run['research']>['discovery_exclusion']>;
const DELIVERY_STATUS = {
  fully_online: { label: '可完全线上交付', tone: 'green' },
  requires_offline: { label: '需要线下环节', tone: 'red' },
  unknown: { label: '交付方式未知', tone: 'amber' },
} as const;

function AssessmentLine({ assessment, run }: { assessment: Assessment; run: Run }) {
  const status = DELIVERY_STATUS[assessment.status];
  return (
    <div className="delivery-assessment">
      <div className="chips">
        <Chip tone={status.tone}>{status.label}</Chip>
        <Chip tone="amber" dashed>
          模型推断
        </Chip>
      </div>
      <p>{assessment.reason}</p>
      {assessment.evidence_refs.length > 0 && (
        <ul className="delivery-refs secondary">
          {assessment.evidence_refs.map((ref) => {
            const row = run.evidence.find((e) => e.evidence_id === ref);
            return (
              <li key={ref}>
                <span className="mono">{ref}</span>
                {row && ` · ${row.title}（${row.domain}）`}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CandidateList({ candidates, run }: { candidates: Boundary['candidates']; run: Run }) {
  if (candidates.length === 0) return null;
  return (
    <>
      <h4>主持人列出的候选</h4>
      <ul className="delivery-candidates">
        {candidates.map((c, i) => (
          <li key={i} className={c.excluded ? 'excluded' : undefined}>
            <div className="variant-head">
              <strong>{c.title}</strong>
              {c.excluded && <Chip tone="red">超出交付边界</Chip>}
            </div>
            {c.assessment ? (
              <AssessmentLine assessment={c.assessment} run={run} />
            ) : (
              <p className="muted">这个候选没有交付判断（旧版运行）。</p>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The delivery judgment on a card; blocked cards get the same weight as a compliance veto. */
export function DeliveryNotice({ boundary, run }: { boundary: Boundary; run: Run }) {
  const selected =
    boundary.selected_candidate_index === null
      ? null
      : boundary.candidates[boundary.selected_candidate_index];
  if (!boundary.blocked)
    return (
      <section>
        <h3>交付方式</h3>
        <AssessmentLine assessment={boundary.assessment} run={run} />
      </section>
    );
  const outside = boundary.outcome === 'outside_boundary';
  return (
    <section className={outside ? 'veto' : 'veto veto-amber'}>
      <div className="veto-head">
        {outside ? <Truck size={18} /> : <CircleHelp size={18} />}
        <strong>{boundary.message ?? '交付边界未通过'}</strong>
      </div>
      <p>
        {outside
          ? '本次运行设定为只做线上交付，这门生意需要线下环节，所以没有做落地调研，也不能批准试验。'
          : '本次运行设定为只做线上交付，但还不能确定这门生意能否完全线上交付，所以没有做落地调研。可以在“补证”页签查清交付步骤，或登记暂停、放弃。'}
      </p>
      {selected && <p className="secondary">主线候选：{selected.title}</p>}
      <AssessmentLine assessment={boundary.assessment} run={run} />
      {boundary.candidates.length > 1 && (
        <CandidateList candidates={boundary.candidates} run={run} />
      )}
    </section>
  );
}

/** Discovery result when every candidate needs offline delivery: no main line, no card. */
export function DiscoveryExclusion({
  api,
  run,
  exclusion,
  onOpenOpportunity,
}: {
  api: RadarApi;
  run: Run;
  exclusion: Exclusion;
  onOpenOpportunity: (opportunityId: string) => void;
}) {
  return (
    <article className="report">
      <section className="veto">
        <div className="veto-head">
          <Truck size={18} />
          <strong>{exclusion.message}</strong>
        </div>
        <p>
          本次运行设定为只做线上交付。主持人列出的候选都需要线下环节，程序没有选主线，也没有生成机会卡和评分。可以登记放弃，或换个主题再跑一次发现。
        </p>
        <CandidateList candidates={exclusion.candidates} run={run} />
      </section>
      {exclusion.compliance_veto && <VetoNotice veto={exclusion.compliance_veto} />}
      {exclusion.compliant_variants.length > 0 && (
        <CompliantVariants
          api={api}
          run={run}
          variants={exclusion.compliant_variants}
          onOpenOpportunity={onOpenOpportunity}
        />
      )}
    </article>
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
