import { CircleAlert, Info } from 'lucide-react';
import type { RadarApi, Run } from '@radar/contracts';
import { formatClockSeconds, logText } from '../labels';
import { Card, Empty, Notice } from '../ui';
import { NumberTile } from './Card';
import { EconomicsPanel } from './Economics';

export function LaunchTab({ api, run }: { api: RadarApi; run: Run }) {
  const plan = run.research?.card?.launch_plan;
  const launch = run.research?.card?.launch;
  const stage = run.stages['launch-research'];
  // blocked + no D2: both unit-economics submissions failed validation; D1 still stands.
  const d2Rejected = stage === 'blocked' && launch !== undefined && launch.d2 === null;
  if (!plan) {
    return (
      <Empty>
        {stage === 'skipped'
          ? '因证据不足，落地调查没有运行。'
          : '落地方案尚未生成。整理完成后由落地员调查原材料、获客渠道、定价和自动化程度。'}
      </Empty>
    );
  }
  return (
    <div className="stack">
      <Card title="落地方案">
        <p className="lead" style={{ whiteSpace: 'pre-wrap' }}>
          {plan}
        </p>
      </Card>
      {d2Rejected && (
        <Notice tone="amber" icon={<CircleAlert size={16} />}>
          单位经济（D2）两次交卷都没有通过程序校验，本次没有单位经济结果。落地调研（D1）的结论保留，不影响登记决策。
        </Notice>
      )}
      {launch?.d2 && (
        <Card title="单位经济">
          {launch.d2.status === 'insufficient_inputs' && (
            <p className="secondary" style={{ marginBottom: 10 }}>
              输入不足，程序不会代填缺失的数字。
              {launch.d2.missing_user_inputs.length > 0 &&
                `需要你提供：${launch.d2.missing_user_inputs.join('、')}。`}
              可以在下方“经营参数”里填写后重算。
            </p>
          )}
          {launch.metrics.length > 0 && (
            <div className="numbers">
              {launch.metrics.map((m, i) => (
                <NumberTile key={i} record={m} />
              ))}
            </div>
          )}
        </Card>
      )}
      {launch && <EconomicsPanel api={api} run={run} />}
      <Notice tone="gray" icon={<Info size={16} />}>
        落地方案只是调查结论。采购、发布、联系客户和付款都不会由工作台执行，需要你亲自完成并登记。
      </Notice>
    </div>
  );
}

export function LogTab({ run }: { run: Run }) {
  return (
    <Card title="运行日志">
      {run.logs.length ? (
        <div className="log">
          {run.logs.map((l, i) => (
            <div className="log-row" key={i}>
              <span>{formatClockSeconds(l.at)}</span>
              <span>{logText(l.message)}</span>
            </div>
          ))}
        </div>
      ) : (
        <Empty>暂无日志</Empty>
      )}
    </Card>
  );
}
