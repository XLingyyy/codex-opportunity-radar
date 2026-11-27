import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RadarApi, Run, WorkspaceInfo } from '@radar/contracts';
import { createMockApi } from '@radar/mock-api';
import { App } from './App';
import { fenToYuan, yuanToFen } from './tabs/Economics';

afterEach(() => {
  cleanup();
  window.location.hash = '';
  delete window.radar;
});

const synthetic: WorkspaceInfo = {
  workspace_id: 'ws-synthetic',
  name: '合成工作区',
  display_path: '~/合成工作区',
  last_opened_at: '2026-11-26T08:00:00.000Z',
};

describe('renderer with the synthetic mock API', () => {
  it('lists opportunities and opens the first one with its pipeline', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: '独立开发者产品演示短片' })).toBeTruthy();
    expect(screen.getByText('宠物店节日海报')).toBeTruthy();
    // The opportunity header renders before its run data arrives.
    const pipeline = await screen.findByRole('list', { name: '流水线进度' });
    expect(within(pipeline).getByText('独立盲审')).toBeTruthy();
    expect(await screen.findByText('覆盖情况')).toBeTruthy();
  });

  it('never shows a made-up number for unavailable metrics', async () => {
    window.location.hash = '#op/OR-7F3A/card';
    render(<App />);
    expect(await screen.findByText('一句话')).toBeTruthy();
    expect(screen.getAllByText('无法估计').length).toBe(2);
    expect(screen.getByText('缺少：完整尝试记录')).toBeTruthy();
  });

  it('keeps approval disabled until the decision stage', async () => {
    render(<App />);
    const approve = await screen.findByRole('button', { name: '批准' });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
  });

  it('requires the redaction confirmation before submitting manual material', async () => {
    window.location.hash = '#manual';
    render(<App />);
    const submit = await screen.findByRole('button', { name: '提交为人工材料' });
    fireEvent.change(screen.getByLabelText('可见原话摘录'), { target: { value: '合成摘录' } });
    fireEvent.click(submit);
    expect(await screen.findByText('请先确认已去除个人信息。')).toBeTruthy();
  });

  it('shows probe results on the capabilities page', async () => {
    window.location.hash = '#settings/capabilities';
    render(<App />);
    expect(await screen.findByText('盲审读取隔离')).toBeTruthy();
    expect(screen.getByText('盲审降级为普通复核')).toBeTruthy();
  });

  it('asks for a workspace first and opens the workbench after one is chosen', async () => {
    const base = createMockApi();
    const calls: string[] = [];
    let current: WorkspaceInfo | null = null;
    const api: RadarApi = {
      ...base,
      getWorkspace: async () => current,
      listRecentWorkspaces: async () => [synthetic],
      openWorkspace: async (input) => {
        calls.push(input.kind === 'recent' ? 'recent:' + input.workspace_id : input.kind);
        current = synthetic;
        return synthetic;
      },
    };
    window.radar = api;
    render(<App />);
    expect(await screen.findByRole('heading', { name: '打开或新建工作区' })).toBeTruthy();
    expect(await screen.findByText('~/合成工作区')).toBeTruthy();
    fireEvent.click(screen.getByText('合成工作区'));
    expect(await screen.findByRole('heading', { name: '独立开发者产品演示短片' })).toBeTruthy();
    expect(calls).toEqual(['recent:ws-synthetic']);
    expect((screen.getByLabelText('工作区') as HTMLSelectElement).value).toBe('ws-synthetic');
  });

  it('runs the real probe only when the user asks for a recheck', async () => {
    const base = createMockApi();
    let probes = 0;
    window.radar = {
      ...base,
      runCapabilityCheck: async () => {
        probes++;
        return base.runCapabilityCheck();
      },
    };
    window.location.hash = '#settings/capabilities';
    render(<App />);
    const button = await screen.findByRole('button', { name: '重新检查' });
    expect(probes).toBe(0);
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: '重新检查' })).toBeTruthy();
    expect(probes).toBe(1);
  });

  it('keeps the host claims visible and offers a retry when the blind review failed', async () => {
    const base = createMockApi();
    const [first] = await base.listOpportunities();
    const detail = (await base.getOpportunity(first!.opportunity_id))!;
    const original = detail.runs[0]!;
    const failed: Run = structuredClone(original);
    failed.state = 'failed';
    failed.stages['blind-review'] = 'failed';
    failed.stages.digesting = 'pending';
    failed.stages['launch-research'] = 'pending';
    failed.stages['awaiting-decision'] = 'pending';
    failed.research = { ...failed.research!, review_status: 'failed', review: null, card: null };
    failed.failure = {
      stage_id: 'blind-review',
      role: 'reviewer',
      kind: 'invalid_output',
      detail:
        'questions[topic=demand]: inferred requires assumptions\nquestions[topic=timing]: unknown requires gaps',
      at: '2026-11-27T05:18:48.000Z',
    };
    const retried: string[] = [];
    window.radar = {
      ...base,
      getOpportunity: async () => ({ ...detail, runs: [failed] }),
      getRun: async () => structuredClone(failed),
      retryStage: async (id) => {
        retried.push(id);
        return structuredClone(failed);
      },
    };
    render(<App />);
    const retry = await screen.findByRole('button', { name: '重试失败的阶段' });
    expect(screen.getByText(/“盲审”阶段失败/)).toBeTruthy();
    expect(screen.getByText(/审查员于 .* 失败/)).toBeTruthy();
    expect(screen.getByText('questions[topic=demand]: inferred requires assumptions')).toBeTruthy();
    expect(screen.getByText('questions[topic=timing]: unknown requires gaps')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '圆桌' }));
    expect(await screen.findByText('主张表')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '盲审' }));
    expect(await screen.findByText(/盲审失败/)).toBeTruthy();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: '重试失败的阶段' });
    expect(retried).toEqual([failed.run_id]);
  });

  it('shows the decision stage as waiting for the user, not as computing', async () => {
    const base = createMockApi();
    const [first] = await base.listOpportunities();
    const detail = (await base.getOpportunity(first!.opportunity_id))!;
    const waiting: Run = structuredClone(detail.runs[0]!);
    for (const id of Object.keys(waiting.stages) as (keyof Run['stages'])[]) {
      waiting.stages[id] = 'completed';
    }
    waiting.stages['awaiting-decision'] = 'running';
    window.radar = {
      ...base,
      getOpportunity: async () => ({
        ...detail,
        opportunity: { ...detail.opportunity, latest_run_id: waiting.run_id },
        decisions: [],
        runs: [waiting],
      }),
      getRun: async () => structuredClone(waiting),
    };
    render(<App />);
    expect(await screen.findByText(/正在等你决策/)).toBeTruthy();
    const pipeline = screen.getByRole('list', { name: '流水线进度' });
    const step = within(pipeline).getByText('决策').closest('.step') as HTMLElement;
    expect(step.className).toContain('step-waiting');
    expect(step.title).toBe('等你决策');
    expect(pipeline.querySelector('.step-running')).toBeNull();
  });

  it('shows the recorded decision and blocks registering the same one again', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: '独立开发者产品演示短片' });
    const header = document.querySelector('.op-head') as HTMLElement;
    fireEvent.click(within(header).getByRole('button', { name: '放弃' }));
    fireEvent.click(await screen.findByRole('button', { name: '登记放弃' }));
    expect(await screen.findByText('决策记录')).toBeTruthy();
    expect(document.querySelector('.decision-banner')?.textContent).toContain('已放弃');
    const abandon = within(header).getByRole('button', { name: '放弃' }) as HTMLButtonElement;
    expect(abandon.disabled).toBe(true);
    expect(abandon.title).toBe('已登记为放弃');
    const item = await screen.findByRole('button', { name: /独立开发者产品演示短片/ });
    await waitFor(() => expect(item.textContent).toContain('已放弃'));
  });

  it('saves the workspace market preference from settings', async () => {
    window.location.hash = '#settings/market';
    render(<App />);
    fireEvent.change(await screen.findByPlaceholderText('例如：中国大陆'), {
      target: { value: '中国大陆' },
    });
    fireEvent.change(screen.getByPlaceholderText('用顿号或逗号分隔，例如：闲鱼、小红书'), {
      target: { value: '闲鱼、小红书' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存为工作区默认' }));
    expect(await screen.findByText('当前默认：中国大陆 · 闲鱼、小红书')).toBeTruthy();
  });

  it('saves operating parameters and recalculates only the unit economics', async () => {
    window.location.hash = '#op/OR-2A01/launch';
    const base = createMockApi();
    const saved: unknown[] = [];
    const recalculated: unknown[] = [];
    window.radar = {
      ...base,
      saveOperatingParameters: async (id, snapshot) => {
        saved.push(snapshot);
        return base.saveOperatingParameters(id, snapshot);
      },
      recalculateEconomics: async (id, version) => {
        recalculated.push([id, version]);
        return base.recalculateEconomics(id, version);
      },
    };
    render(<App />);
    const price = await screen.findByLabelText('试验报价');
    const recalc = screen.getByRole('button', { name: '用这组参数重算单位经济' });
    fireEvent.change(price, { target: { value: '480.5' } });
    fireEvent.change(screen.getByLabelText('制作与交付'), { target: { value: '45' } });
    fireEvent.change(screen.getByLabelText('制作与交付的依据'), { target: { value: 'measured' } });
    expect((recalc as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '保存参数' }));
    expect(await screen.findByText('参数已保存。')).toBeTruthy();
    expect(saved).toEqual([
      {
        version: null,
        scope: null,
        params: [
          { param_id: 'price_fen', unit: 'fen', value: 48050, basis: 'estimate' },
          { param_id: 'production_min', unit: 'minutes', value: 45, basis: 'measured' },
        ],
      },
    ]);
    expect((screen.getByLabelText('试验报价') as HTMLInputElement).value).toBe('480.5');
    await waitFor(() => expect((recalc as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(recalc);
    expect(await screen.findByText('已开始重算单位经济，只会重跑 D2。')).toBeTruthy();
    expect(recalculated).toHaveLength(1);
    expect(await screen.findByText('单位经济计算记录')).toBeTruthy();
  });

  it('refuses malformed amounts instead of guessing', async () => {
    window.location.hash = '#op/OR-2A01/launch';
    render(<App />);
    fireEvent.change(await screen.findByLabelText('试验报价'), { target: { value: '12.345' } });
    fireEvent.change(screen.getByLabelText('售后'), { target: { value: '约10' } });
    fireEvent.click(screen.getByRole('button', { name: '保存参数' }));
    expect(await screen.findByText('这些项的格式不对：试验报价、售后')).toBeTruthy();
  });
});

describe('yuan and fen conversion', () => {
  it('converts exactly without floating point', () => {
    expect(yuanToFen('0.1')).toBe(10);
    expect(yuanToFen('19.99')).toBe(1999);
    expect(yuanToFen('480')).toBe(48000);
    expect(yuanToFen('1.005')).toBeUndefined();
    expect(yuanToFen('-1')).toBeUndefined();
    expect(fenToYuan(10)).toBe('0.1');
    expect(fenToYuan(1999)).toBe('19.99');
    expect(fenToYuan(48000)).toBe('480');
    expect(fenToYuan(5)).toBe('0.05');
  });
});
