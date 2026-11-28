import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RadarApi, Run, WorkspaceInfo } from '@radar/contracts';
import { createMockApi } from '@radar/mock-api';
import { App } from './App';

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

  it('saves the delivery mode with the workspace preference', async () => {
    window.location.hash = '#settings/market';
    const base = createMockApi();
    const saved: unknown[] = [];
    window.radar = {
      ...base,
      setMarketPreference: async (p) => {
        saved.push(p);
        return base.setMarketPreference(p);
      },
    };
    render(<App />);
    const group = await screen.findByRole('group', { name: '交付方式' });
    fireEvent.click(within(group).getByRole('button', { name: '只做线上交付' }));
    fireEvent.click(screen.getByRole('button', { name: '保存为工作区默认' }));
    expect(await screen.findByText('当前默认：不限市场 · 只做线上交付')).toBeTruthy();
    expect(saved[0]).toMatchObject({ delivery_mode: 'online_only' });
  });

  it('keeps online-only delivery when a new run is not limited to a market', async () => {
    window.location.hash = '#new';
    const base = createMockApi();
    const configs: unknown[] = [];
    window.radar = {
      ...base,
      createRun: async (config) => {
        configs.push(config);
        return base.createRun(config);
      },
    };
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '发现新机会' }));
    fireEvent.click(screen.getByRole('button', { name: '不限市场' }));
    const group = screen.getByRole('group', { name: '交付方式' });
    fireEvent.click(within(group).getByRole('button', { name: '只做线上交付' }));
    fireEvent.click(screen.getByRole('button', { name: '开始运行' }));
    await waitFor(() => expect(configs).toHaveLength(1));
    expect(configs[0]).toMatchObject({
      market: { region: null, platforms: [], delivery_mode: 'online_only' },
    });
  });

  it('shows a card outside the delivery boundary and blocks approval', async () => {
    window.location.hash = '#op/OR-6E13/card';
    render(<App />);
    expect(await screen.findByText(/这门生意需要线下环节/)).toBeTruthy();
    const notice = document.querySelector('.veto') as HTMLElement;
    expect(within(notice).getByText('超出交付边界')).toBeTruthy();
    expect(within(notice).getByText('需要线下环节')).toBeTruthy();
    expect(within(notice).getByText('模型推断')).toBeTruthy();
    expect(within(notice).getByText('需要当面交机和还机。')).toBeTruthy();
    expect(screen.getByText('落地方案：因超出交付边界未调研')).toBeTruthy();
    const header = document.querySelector('.op-head') as HTMLElement;
    const approve = within(header).getByRole('button', { name: '批准' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(approve.title).toContain('超出交付边界');
    const item = await screen.findByRole('button', { name: /武汉演唱会长焦手机短租/ });
    expect(item.textContent).toContain('超出交付边界');
  });

  it('shows a zero recommendation when every candidate needs offline delivery', async () => {
    window.location.hash = '#op/OR-6E13/card';
    const base = createMockApi();
    const list = await base.listOpportunities();
    const target = list.find((o) => o.short_code === 'OR-6E13')!;
    const detail = (await base.getOpportunity(target.opportunity_id))!;
    const run: Run = structuredClone(detail.runs[0]!);
    const assessment = run.research!.card!.delivery_boundary!.assessment;
    run.research = {
      ...run.research!,
      card: null,
      discovery_exclusion: {
        kind: 'inferred',
        outcome: 'no_eligible_candidate',
        blocked: true,
        message: '零推荐：所有候选均超出交付边界。',
        candidates: [
          { title: '长焦手机短租', assessment, excluded: true },
          { title: '应援灯牌同城代取', assessment, excluded: true },
        ],
        compliance_veto: null,
        compliant_variants: [],
      },
    };
    window.radar = {
      ...base,
      getOpportunity: async () => ({ ...detail, runs: [run] }),
      getRun: async () => structuredClone(run),
    };
    render(<App />);
    expect(await screen.findByText('零推荐：所有候选均超出交付边界。')).toBeTruthy();
    expect(screen.getByText('应援灯牌同城代取')).toBeTruthy();
    expect(screen.getAllByText('超出交付边界')).toHaveLength(2);
    expect(screen.queryByText('评分明细')).toBeNull();
    const header = document.querySelector('.op-head') as HTMLElement;
    const approve = within(header).getByRole('button', { name: '批准' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
  });

  it('shows the deferred hourly return as not scored, apart from unknown dimensions', async () => {
    window.location.hash = '#op/OR-4C03/card';
    render(<App />);
    expect(await screen.findByText('评分明细')).toBeTruthy();
    const row = screen.getByText('时薪回报').closest('li') as HTMLElement;
    expect(within(row).getByText('未评')).toBeTruthy();
    expect(screen.getAllByText('未知 · 按 0 分计').length).toBeGreaterThan(0);
    expect(screen.getByText(/参评维度共 85 分/)).toBeTruthy();
  });

  it('shows the compliance veto, buyer motives, trend window and starts a variant run', async () => {
    window.location.hash = '#op/OR-6E05/card';
    const base = createMockApi();
    const created: [string, number][] = [];
    window.radar = {
      ...base,
      createVariantRun: async (runId, index) => {
        created.push([runId, index]);
        return base.createVariantRun(runId, index);
      },
    };
    render(<App />);
    expect(await screen.findByText(/这个做法被否决/)).toBeTruthy();
    expect(document.querySelector('.veto')?.textContent).toContain('知识产权');
    expect(screen.getByText('为什么有人买')).toBeTruthy();
    expect(screen.getByText('买家原话')).toBeTruthy();
    expect(screen.getByText('热点触发与窗口')).toBeTruthy();
    const header = document.querySelector('.op-head') as HTMLElement;
    const approve = within(header).getByRole('button', { name: '批准' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(approve.title).toBe('这个做法被合规否决，不能批准试验');
    const start = screen.getAllByRole('button', { name: '以此新建深挖运行' })[0]!;
    fireEvent.click(start);
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]![1]).toBe(0);
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: '新游戏剧情录屏转售（合成案例）' })).toBeNull(),
    );
  });

  it('shows research as disabled when a modern report lacks the checks required by its enabled flag', async () => {
    window.location.hash = '#new';
    const base = createMockApi();
    window.radar = {
      ...base,
      getCapabilityReport: async () => ({
        ...(await base.getCapabilityReport()),
        enabled: { research: true, independent_review: false },
        checks: [{ name: 'search', result: 'pass', impact: null }],
      }),
    };
    render(<App />);
    expect(await screen.findByText(/研究阶段已停用/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始运行' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('passes the chosen discovery lens when creating a discovery run', async () => {
    window.location.hash = '#new';
    const base = createMockApi();
    const configs: unknown[] = [];
    window.radar = {
      ...base,
      createRun: async (config) => {
        configs.push(config);
        return base.createRun(config);
      },
    };
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '发现新机会' }));
    fireEvent.click(screen.getByRole('button', { name: '热点驱动' }));
    expect(screen.getByText(/最近两周的新发布/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始运行' }));
    await waitFor(() => expect(configs).toHaveLength(1));
    expect(configs[0]).toMatchObject({ mode: 'discovery', discovery_lens: 'trend' });
  });

  it('opens the relay run from a completed relay request', async () => {
    window.location.hash = '#op/OR-7E09/relay/RUN-T09';
    render(<App />);
    expect(await screen.findByText('已导入')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '打开补证运行' }));
    await waitFor(() =>
      expect((screen.getByLabelText('切换运行') as HTMLSelectElement).value).toBe('RUN-T09-RELAY'),
    );
    expect(screen.getByText(/补证运行 · 来自/)).toBeTruthy();
  });

  it('copies the relay prompt with a copy command and falls back to showing it', async () => {
    const copied: string[] = [];
    let allow = true;
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string) => {
        const area = document.activeElement as HTMLTextAreaElement | null;
        if (command === 'copy' && allow) copied.push(area?.value ?? '');
        return allow;
      },
    });
    try {
      window.location.hash = '#op/OR-7E09/relay/RUN-T09-RELAY';
      render(<App />);
      expect(await screen.findByText('待导入')).toBeTruthy();
      // The subject is shown once; questions show only the fact to check.
      expect(screen.getByText('调研对象')).toBeTruthy();
      expect(screen.queryByText(/请查找能核对下列事实/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '复制提示词' }));
      expect(await screen.findByText(/已复制/)).toBeTruthy();
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain('补证检索任务');
      expect(screen.queryByLabelText('补证提示词')).toBeNull();

      allow = false;
      fireEvent.click(screen.getByRole('button', { name: '复制提示词' }));
      expect(await screen.findByText(/无法写入剪贴板/)).toBeTruthy();
      expect(screen.getByLabelText('补证提示词')).toBeTruthy();
    } finally {
      Reflect.deleteProperty(document, 'execCommand');
    }
  });

  it('rejects a malformed relay reply, previews a valid one and imports the chosen rows', async () => {
    const base = createMockApi();
    const confirmed: string[][] = [];
    window.radar = {
      ...base,
      confirmRelayImport: async (id, preview, rows) => {
        confirmed.push(rows);
        return base.confirmRelayImport(id, preview, rows);
      },
    };
    window.location.hash = '#op/OR-7E09/relay/RUN-T09-RELAY';
    render(<App />);
    expect(await screen.findByText('待导入')).toBeTruthy();
    expect(screen.getByText('本运行导入的外部代理证据（1）')).toBeTruthy();
    expect(screen.getByText('外部代理转交')).toBeTruthy();

    const box = screen.getByLabelText('插件回复的 JSON');
    fireEvent.change(box, { target: { value: '{"format_version": 2}' } });
    fireEvent.click(screen.getByRole('button', { name: '校验并预览' }));
    expect(await screen.findByText(/回复没有通过校验/)).toBeTruthy();
    expect(confirmed).toHaveLength(0);

    const [request] = await base.listRelayRequests({ run_id: 'RUN-T09-RELAY' });
    const reply = {
      format_version: 1,
      request_id: request!.request_id,
      answers: request!.questions.map((q, i) =>
        i
          ? {
              question_id: q.question_id,
              status: 'blocked',
              reason: '页面要求验证码，已停止查看。',
            }
          : {
              question_id: q.question_id,
              status: 'found',
              observations: [
                {
                  source_url: 'https://shop.example/a',
                  excerpt: '桌游收纳，120 人付款',
                  locator: '标题下方',
                  published_at: null,
                  observed_at: '2026-11-28T15:10:00+08:00',
                  proposed_type: 'platform_sales',
                  platform_counter: { kind: 'payers', display: '120 人付款' },
                },
                {
                  source_url: 'https://shop.example/b',
                  excerpt: '收纳盒 ¥19.9',
                  locator: '价格区',
                  published_at: null,
                  observed_at: '2026-11-28T15:11:00+08:00',
                  proposed_type: 'seller_offer',
                  price: { kind: 'offer', display: '¥19.9' },
                },
              ],
            },
      ),
    };
    fireEvent.change(box, { target: { value: JSON.stringify(reply) } });
    fireEvent.click(screen.getByRole('button', { name: '校验并预览' }));
    expect(await screen.findByText('付款人数：120 人付款')).toBeTruthy();
    expect(screen.getAllByText('被挡住').length).toBe(request!.questions.length - 1);
    const second = screen.getByLabelText(/收录 Q1\.2/) as HTMLInputElement;
    expect(second.checked).toBe(true);
    fireEvent.click(second);
    fireEvent.click(screen.getByRole('button', { name: '导入 1 条并从圆桌开始新运行' }));
    await waitFor(() => expect(confirmed).toEqual([['Q1.1']]));
    await waitFor(() =>
      expect((screen.getByLabelText('切换运行') as HTMLSelectElement).value).not.toBe(
        'RUN-T09-RELAY',
      ),
    );
  });
});
