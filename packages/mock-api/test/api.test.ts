import { afterEach, expect, it, vi } from 'vitest';
import { createMockApi, defaultConfig, playbackRunId, workbenchRunId } from '@radar/mock-api';
import type { Envelope } from '@radar/contracts';

afterEach(() => vi.useRealTimers());
it('serves detached opportunity, run, capability, research and task views for UI 01–07', async () => {
  const api = createMockApi();
  const list = await api.listOpportunities();
  expect(list).toHaveLength(5);
  const detail = await api.getOpportunity(list[0]!.opportunity_id);
  expect(detail?.runs[0]?.research?.review?.revealed).toBe(true);
  expect(detail?.opportunity.short_code).toBe('OR-7F3A');
  const run = await api.getRun(workbenchRunId);
  expect(run?.research?.card?.numbers[2]?.estimate).toBeNull();
  expect(run?.research?.card?.score).toBe(64);
  const tasks = await api.listManualTasks(workbenchRunId);
  expect(tasks).toHaveLength(4);
  expect(tasks[3]?.material?.screenshot?.redacted_regions).toBe(2);
  expect(tasks[3]?.confirmation).toBe('human_confirmed');
  expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
  list[0]!.title = 'changed locally';
  expect((await api.listOpportunities())[0]?.title).toBe('独立开发者产品演示短片');
  expect((await api.getCapabilityReport()).checks.some((c) => c.result === 'partial')).toBe(true);
  expect(await api.getRun('unknown')).toBeNull();
  expect(await api.getOpportunity('unknown')).toBeNull();
});
it('creates both run modes with complete options, cancels once and reports mutations to subscribers', async () => {
  const api = createMockApi();
  const config = defaultConfig();
  const deep = await api.createRun({ ...config, concurrency: 2 });
  expect(deep.config.concurrency).toBe(2);
  expect(deep.workers).toHaveLength(config.surfers);
  expect(config.mode).toBe('deep_dive');
  if (config.mode !== 'deep_dive') throw new Error('Bad fixture config');
  const { mode, opportunity_id, ...options } = config;
  expect((await api.getOpportunity(opportunity_id))?.opportunity.latest_run_id).toBe(deep.run_id);
  const discovery = await api.createRun({ ...options, mode: 'discovery', topic: '合成方向' });
  expect(discovery.config.mode).toBe('discovery');
  const listener = vi.fn();
  const unsubscribe = api.subscribeRun(deep.run_id, listener);
  expect((await api.cancelRun(deep.run_id)).state).toBe('cancelled');
  expect((await api.cancelRun(deep.run_id)).surf_result?.outcome).toBe('cancelled');
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
});
it('accepts redacted human material once and registers decisions as plain events', async () => {
  const api = createMockApi();
  const [task] = await api.listManualTasks();
  const material = {
    task_id: task!.task_id,
    observed_at: '2026-11-26T12:00:00Z',
    excerpt: '合成摘录',
    redacted: true as const,
    price_kind: 'offer' as const,
    screenshot: null,
  };
  await expect(api.submitMaterial({ ...material, redacted: false as true })).rejects.toThrow();
  expect(await api.submitMaterial(material)).toMatchObject({ confirmation: 'human_confirmed' });
  expect((await api.listManualTasks())[0]?.status).toBe('submitted');
  await expect(api.submitMaterial(material)).rejects.toThrow();
  const [opp] = await api.listOpportunities();
  const before = await api.getRun(workbenchRunId);
  for (const action of ['approve', 'pause', 'abandon'] as const) {
    expect(
      await api.recordDecision({ opportunity_id: opp!.opportunity_id, action }),
    ).toHaveProperty('event_id');
  }
  expect((await api.getRun(workbenchRunId))?.state).toEqual(before?.state);
  expect((await api.getOpportunity(opp!.opportunity_id))?.decisions.map((d) => d.action)).toEqual([
    'approve',
    'pause',
    'abandon',
  ]);
});
it('plays one shared timeline, stops on last unsubscribe and resumes without duplicate steps', async () => {
  vi.useFakeTimers();
  const api = createMockApi(10);
  const seen: Envelope[] = [];
  const cb = (e: Envelope) => seen.push(e);
  const leave = api.subscribeRun(playbackRunId, cb);
  const peer = vi.fn();
  const leavePeer = api.subscribeRun(playbackRunId, peer);
  vi.advanceTimersByTime(10);
  leavePeer();
  vi.advanceTimersByTime(10);
  leave();
  vi.advanceTimersByTime(500);
  expect(seen.map((e) => e.event_type)).toEqual(['SurfProgress', 'EvidenceSubmitted']);
  expect(peer).toHaveBeenCalledTimes(1);
  const off = api.subscribeRun(playbackRunId, cb);
  vi.advanceTimersByTime(50);
  off();
  expect(seen.map((e) => e.event_type)).toEqual([
    'SurfProgress',
    'EvidenceSubmitted',
    'StageChanged',
    'StageChanged',
  ]);
  const run = await api.getRun(playbackRunId);
  expect(run?.state).toBe('roundtable');
  expect(run?.surf_result).toEqual({ outcome: 'exhausted', coverage_met: false });
  expect(run?.evidence.at(-1)?.assessment.quote_match_status).toBe('pending');
  expect(vi.getTimerCount()).toBe(0);
});
it('cancellation stops playback and prevents a later subscription from restarting it', async () => {
  vi.useFakeTimers();
  const api = createMockApi(10);
  const listener = vi.fn();
  const off = api.subscribeRun(playbackRunId, listener);
  await api.cancelRun(playbackRunId);
  const offAgain = api.subscribeRun(playbackRunId, listener);
  vi.advanceTimersByTime(100);
  expect(listener).toHaveBeenCalledTimes(1);
  off();
  offAgain();
});

it('names open discovery by the Beijing date on both sides of midnight UTC+8', async () => {
  vi.useFakeTimers();
  const api = createMockApi();
  for (const [at, date, topic] of [
    ['2026-11-27T15:59:59Z', '2026-11-27', ''],
    ['2026-11-27T16:00:00Z', '2026-11-28', undefined],
  ] as const) {
    vi.setSystemTime(new Date(at));
    const run = await api.createRun({ ...defaultConfig(), mode: 'discovery', topic });
    expect(run.config).not.toHaveProperty('topic');
    expect((await api.getOpportunity(run.config.opportunity_id!))?.opportunity.title).toBe(
      '开放发现 · ' + date,
    );
    await expect(api.retryStage(run.run_id)).rejects.toThrow('没有可重试');
  }
});
