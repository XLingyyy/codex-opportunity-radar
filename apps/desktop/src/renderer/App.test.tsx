import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { RadarApi, WorkspaceInfo } from '@radar/contracts';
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
});
