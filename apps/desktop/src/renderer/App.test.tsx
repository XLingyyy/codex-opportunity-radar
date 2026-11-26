import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from './App';

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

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
});
