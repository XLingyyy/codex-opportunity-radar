import { ArrowRight, Calendar, CircleAlert } from 'lucide-react';
import type {
  DecisionAction,
  NumberRecord,
  OpportunityCard,
  RadarApi,
  Run,
} from '@radar/contracts';
import { NUMBER_KIND } from '../labels';
import { Chip, Empty } from '../ui';
import type { TabId } from '../OpportunityView';
import {
  BuyerMotives,
  CompliantVariants,
  DeliveryNotice,
  DiscoveryExclusion,
  TrendWindow,
  VetoNotice,
} from './Insights';

/** Why approval is refused for a run's research, mirroring the backend check; null when allowed. */
export function approvalBlock(research: Run['research'] | undefined) {
  if (research?.discovery_exclusion) return '所有候选都超出交付边界，没有可批准的做法';
  const card = research?.card;
  if (card?.compliance_veto) return '这个做法被合规否决，不能批准试验';
  const boundary = card?.delivery_boundary;
  if (boundary?.blocked)
    return boundary.outcome === 'outside_boundary'
      ? '这门生意超出交付边界（需要线下环节），不能批准试验'
      : '交付方式待补证，查清能否线上交付后才能批准试验';
  return null;
}

const fmt = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

function numberValue(r: NumberRecord) {
  if (r.kind === 'unavailable') return null;
  const unit = r.unit.replace(/\/.*$/, '') === '%' ? '%' : ` ${r.unit.replace(/\/.*$/, '')}`;
  if (r.interval) return `${fmt(r.interval[0])}–${fmt(r.interval[1])}${unit}`;
  if (r.estimate !== null) return `${fmt(r.estimate)}${unit}`;
  return null;
}

function numberNote(r: NumberRecord) {
  if (r.kind === 'unavailable') return `缺少：${r.missing_inputs.join('、')}`;
  if (r.kind === 'scenario' && r.assumptions.length)
    return `基于假设（${r.assumptions.map((a) => a.source).join('、')}）`;
  const parts: string[] = [];
  if (r.evidence_refs.length) parts.push(`依据 ${r.evidence_refs.join(', ')}`);
  if (r.limitations.length) parts.push(r.limitations.join('；'));
  if (r.kind === 'empirical_estimate' && r.sample.eligible_completed_trials)
    parts.push(`样本 ${r.sample.successes ?? '?'} / ${r.sample.eligible_completed_trials}`);
  return parts.join(' · ');
}

export function NumberTile({ record }: { record: NumberRecord }) {
  const kind = NUMBER_KIND[record.kind] ?? NUMBER_KIND.unavailable!;
  const value = numberValue(record);
  return (
    <div className={`number${record.kind === 'unavailable' ? ' number-unavailable' : ''}`}>
      <span className="kind">
        <Chip tone={kind.tone} dashed={record.kind === 'unavailable'}>
          {kind.label}
        </Chip>
      </span>
      <div className="value">
        {record.metric}
        <span className="muted"> | </span>
        {value ? <span className="num">{value}</span> : <span className="unknown">无法估计</span>}
      </div>
      <div className="sub">{numberNote(record)}</div>
    </div>
  );
}

const DIMENSION_LABEL: Record<string, string> = {
  demand: '需求',
  timing: '时效',
  competition: '竞争',
  hourly_return: '时薪回报',
  acquisition: '获客',
  delivery: '交付',
  automation: '自动化',
  aftercare: '售后',
};

export function ScoreBreakdown({
  dimensions,
  deferred,
  basis,
}: {
  dimensions: NonNullable<OpportunityCard['dimensions']>;
  deferred: string[];
  basis?: OpportunityCard['score_basis'];
}) {
  return (
    <>
      <ul className="score-dims">
        {Object.entries(dimensions).map(([id, d]) => {
          const isDeferred = deferred.includes(id) || d.points === null;
          return (
            <li key={id} className={isDeferred ? 'dim-deferred' : undefined}>
              <span className="dim-name">{DIMENSION_LABEL[id] ?? id}</span>
              {isDeferred ? (
                <Chip tone="gray" dashed>
                  未评
                </Chip>
              ) : d.tier === null ? (
                <Chip tone="amber">未知 · 按 0 分计</Chip>
              ) : (
                <span className="num">{d.points} 分</span>
              )}
              <span className="secondary dim-reason">{d.reason}</span>
            </li>
          );
        })}
      </ul>
      {basis && basis.possible !== 100 && (
        <p className="secondary" style={{ marginTop: 8 }}>
          参评维度共 {basis.possible} 分，本机会得 {basis.earned}{' '}
          分，折算为百分制。“未评”的维度不计入总分，等补证带回数据后再评。
        </p>
      )}
    </>
  );
}

export function CardTab({
  api,
  run,
  title,
  canApprove,
  currentDecision,
  onDecision,
  onTab,
  onOpenOpportunity,
}: {
  api: RadarApi;
  run: Run;
  title: string;
  canApprove: boolean;
  currentDecision: DecisionAction | null;
  onDecision: (a: DecisionAction) => void;
  onTab: (t: TabId) => void;
  onOpenOpportunity: (opportunityId: string) => void;
}) {
  const card = run.research?.card;
  const exclusion = run.research?.discovery_exclusion;
  if (!card && exclusion)
    return (
      <DiscoveryExclusion
        api={api}
        run={run}
        exclusion={exclusion}
        onOpenOpportunity={onOpenOpportunity}
      />
    );
  if (!card) return <Empty>机会卡还没有生成。整理阶段完成后会出现在这里。</Empty>;
  const passed = card.score >= card.recommendation_threshold;
  const boundary = card.delivery_boundary;
  const blockReason = approvalBlock(run.research);

  return (
    <article className="report">
      <section>
        <h2>{title}</h2>
        <div className="chips">
          <Chip tone="green">评级 {card.grade}</Chip>
          <Chip tone="gray">
            总分 <span className="num">{card.score} / 100</span> · {card.score_band}
          </Chip>
          <Chip tone={passed ? 'green' : 'amber'}>
            {passed ? '达到推荐线' : '未达推荐线'} {card.recommendation_threshold}
          </Chip>
          {boundary?.blocked && (
            <Chip tone={boundary.outcome === 'outside_boundary' ? 'red' : 'amber'}>
              {boundary.message ?? '交付边界未通过'}
            </Chip>
          )}
        </div>
      </section>
      {card.relay_evidence_ids && card.relay_evidence_ids.length > 0 && (
        <p className="secondary">
          本卡引用了 {card.relay_evidence_ids.length}{' '}
          条外部代理转交的证据。它们由浏览器插件带回、经你确认导入，程序无法核实，最多支撑 E2。
        </p>
      )}
      {card.compliance_veto && <VetoNotice veto={card.compliance_veto} />}
      {boundary?.blocked && <DeliveryNotice boundary={boundary} run={run} />}
      <section>
        <h3>一句话</h3>
        <p className="lead">{card.summary}</p>
      </section>
      {boundary && !boundary.blocked && <DeliveryNotice boundary={boundary} run={run} />}
      {card.buyer_motives && <BuyerMotives groups={card.buyer_motives} />}
      {card.trend && <TrendWindow trend={card.trend} />}
      {card.dimensions && (
        <section>
          <h3>评分明细</h3>
          <ScoreBreakdown
            dimensions={card.dimensions}
            deferred={card.deferred_dimensions ?? []}
            basis={card.score_basis}
          />
        </section>
      )}
      <section>
        <h3>关键数字</h3>
        <div className="numbers">
          {card.numbers.map((n, i) => (
            <NumberTile key={i} record={n} />
          ))}
        </div>
      </section>
      <section>
        <h3>时间窗口信号</h3>
        <ul className="signals">
          {card.signals.map((s, i) => (
            <li key={i}>
              <Calendar size={18} />
              {s}
            </li>
          ))}
          <li>
            <Calendar size={18} />
            下次复查：{card.next_review}
          </li>
        </ul>
      </section>
      {card.compliant_variants && card.compliant_variants.length > 0 && (
        <CompliantVariants
          api={api}
          run={run}
          variants={card.compliant_variants}
          onOpenOpportunity={onOpenOpportunity}
        />
      )}
      <section>
        <h3>最关键的缺口与最便宜的验证</h3>
        <div className="notice notice-amber">
          <CircleAlert size={18} />
          <div>
            {card.gap}验证方式：{card.cheapest_test}
          </div>
        </div>
      </section>
      <footer className="report-foot">
        {card.launch_plan ? (
          <button className="link" onClick={() => onTab('launch')}>
            落地方案：已生成，点击查看 <ArrowRight size={16} />
          </button>
        ) : (
          <span className="muted" style={{ marginRight: 'auto' }}>
            {card.compliance_veto
              ? '落地方案：因合规否决未调研'
              : boundary?.blocked
                ? `落地方案：因${boundary.outcome === 'outside_boundary' ? '超出交付边界' : '交付待补证'}未调研`
                : '落地方案：尚未生成'}
          </span>
        )}
        <button
          className="btn"
          disabled={currentDecision === 'pause'}
          title={currentDecision === 'pause' ? '已登记为暂停' : undefined}
          onClick={() => onDecision('pause')}
        >
          暂停
        </button>
        <button
          className="btn"
          disabled={currentDecision === 'abandon'}
          title={currentDecision === 'abandon' ? '已登记为放弃' : undefined}
          onClick={() => onDecision('abandon')}
        >
          放弃
        </button>
        <button
          className="btn btn-primary"
          disabled={!canApprove || currentDecision === 'approve' || !!blockReason}
          title={
            currentDecision === 'approve'
              ? '已登记为批准'
              : blockReason
                ? blockReason
                : canApprove
                  ? undefined
                  : '最近一次运行走到“决策”阶段后才能批准'
          }
          onClick={() => onDecision('approve')}
        >
          批准试验…
        </button>
      </footer>
    </article>
  );
}
