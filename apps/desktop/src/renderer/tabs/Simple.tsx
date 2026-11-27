import { Info } from 'lucide-react';
import type { Run } from '@radar/contracts';
import { formatClockSeconds, logText } from '../labels';
import { Card, Empty, Notice } from '../ui';

export function LaunchTab({ run }: { run: Run }) {
  const plan = run.research?.card?.launch_plan;
  const stage = run.stages['launch-research'];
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
