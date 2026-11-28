import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { createMockApi } from '@radar/mock-api';
import type { RadarApi } from '@radar/contracts';
import { registerIpc } from '../src/main/ipc.js';

const page = 'http://localhost:5199/';
function setup() {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const api = createMockApi();
  const pageFrame = { url: page };
  const sender = {
    mainFrame: pageFrame,
    isDestroyed: () => false,
    getURL: () => page,
    send: vi.fn(),
  };
  const event = { sender, senderFrame: pageFrame } as unknown as IpcMainInvokeEvent;
  const cleanup = registerIpc(
    {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
    },
    api,
    page,
    (w) => w === event.sender,
  );
  return {
    handlers,
    api,
    sender,
    event,
    cleanup,
    invoke: (name: string, ...args: unknown[]) => handlers.get('radar:' + name)!(event, ...args),
  };
}
it('registers a request handler for every public API method and only the private unsubscribe command', () => {
  const { handlers, api } = setup();
  expect([...handlers.keys()].sort()).toEqual(
    [...Object.keys(api), 'unsubscribeRun'].map((name) => 'radar:' + name).sort(),
  );
});

it('rejects untrusted frames and strips paths, stacks, unexpected results and invalid arguments', async () => {
  const { invoke, event, handlers, api } = setup();
  for (const url of [
    'http://localhost:5199.evil/',
    'http://localhost:5199/other',
    'file:///private',
    'http://localhost:5199/?redirect=1',
  ]) {
    const other = { ...event, senderFrame: { url } };
    await expect(handlers.get('radar:getWorkspace')!(other as IpcMainInvokeEvent)).resolves.toEqual(
      { ok: false, error: '页面无权访问' },
    );
    // Also exercise a main frame on an untrusted URL.
    Object.assign(event.sender.mainFrame!, { url });
    expect(await invoke('getWorkspace')).toEqual({ ok: false, error: '页面无权访问' });
    Object.assign(event.sender.mainFrame!, { url: page });
  }
  for (const [name, args] of [
    ['openWorkspace', [{ kind: 'recent', workspace_id: 'id', path: 'C:/private' }]],
    ['openExternal', ['file:///private']],
    ['createRun', [{}]],
    ['getWorkspace', ['C:/secret']],
  ] as const) {
    expect(await invoke(name, ...args)).toEqual({ ok: false, error: '参数无效' });
  }
  vi.spyOn(api, 'getRun').mockRejectedValueOnce(new Error('C:/private/secret'));
  expect(await invoke('getRun', 'valid')).toEqual({ ok: false, error: '操作失败，请检查后重试' });
  vi.spyOn(api, 'getRun').mockResolvedValueOnce({ path: 'C:/secret' } as never);
  expect(await invoke('getRun', 'valid')).toEqual({ ok: false, error: '操作失败，请检查后重试' });
});
it('validates relay IPC arguments, structured preview errors and the returned request view', async () => {
  const { invoke, api } = setup();
  const source = 'RUN-T09-RELAY';
  const generation = await invoke('generateRelayRequest', source);
  expect(generation).toMatchObject({ ok: true, value: { run_id: source, status: 'pending' } });
  const id = generation.value.request_id;
  expect(await invoke('listRelayRequests', { run_id: source })).toEqual({
    ok: true,
    value: [generation.value],
  });
  const invalid = await invoke(
    'previewRelayImport',
    id,
    JSON.stringify({ format_version: 2, approve: true }),
  );
  expect(invalid).toMatchObject({
    ok: true,
    value: {
      ok: false,
      errors: expect.arrayContaining([{ path: '$.format_version', message: expect.any(String) }]),
    },
  });
  for (const args of [
    ['listRelayRequests', { run_id: source, opportunity_id: generation.value.opportunity_id }],
    ['previewRelayImport', id, { approved: true }],
    ['confirmRelayImport', id, randomUUID(), []],
    ['confirmRelayImport', id, randomUUID(), ['Q1.1'], { rules: {}, approved: true }],
  ] as const) {
    const [name, ...rest] = args;
    expect(await invoke(name, ...rest)).toEqual({ ok: false, error: '参数无效' });
  }
  vi.spyOn(api, 'generateRelayRequest').mockResolvedValueOnce({ untrusted: 'extra' } as never);
  expect(await invoke('generateRelayRequest', source)).toEqual({
    ok: false,
    error: '操作失败，请检查后重试',
  });
});
it('validates both market IPC methods and returns server-issued decision metadata', async () => {
  const { invoke, api } = setup();
  const preference = { region: null, currency: null, language: null, platforms: [], notes: null };
  expect(await invoke('setMarketPreference', preference)).toEqual({ ok: true, value: preference });
  expect(await invoke('getMarketPreference')).toEqual({ ok: true, value: preference });
  for (const fields of [
    { region: 'x'.repeat(513) },
    { currency: '' },
    { language: 'x'.repeat(513) },
    { platforms: Array(13).fill('p') },
    { platforms: ['x'.repeat(513)] },
    { notes: 'x'.repeat(4097) },
  ]) {
    expect(await invoke('setMarketPreference', { ...preference, ...fields })).toEqual({
      ok: false,
      error: '参数无效',
    });
  }
  const { opportunity_id } = (await api.listOpportunities())[0]!;
  const input = { opportunity_id, action: 'pause' };
  expect((await invoke('recordDecision', { ...input, event_id: randomUUID() })).ok).toBe(false);
  const receipt = await invoke('recordDecision', input);
  expect(receipt.ok).toBe(true);
  expect(await invoke('getOpportunity', opportunity_id)).toMatchObject({
    ok: true,
    value: {
      decisions: [{ ...input, event_id: receipt.value.event_id, recorded_at: expect.any(String) }],
    },
  });
});
it('validates parameter versions, units, numeric values, scope and all economics IPC results', async () => {
  const { invoke, api } = setup();
  const { opportunity_id: id, latest_run_id: run } = (await api.listOpportunities()).find(
    (o) => o.status === '待决策',
  )!;
  const initial = { version: null, params: [], scope: null };
  expect(await invoke('getOperatingParameters', id)).toEqual({ ok: true, value: initial });
  const param = { param_id: 'price_fen', unit: 'fen', value: 12345, basis: 'estimate' };
  const scope = { pricing_unit: null, deliverable: null, observation_days: null };
  for (const invalid of [
    { ...param, value: '12345' },
    { ...param, value: -1 },
    { ...param, value: 1.1 },
    { ...param, value: Number.MAX_SAFE_INTEGER + 1 },
    { ...param, value: NaN },
    { ...param, unit: 'minutes' },
    { ...param, param_id: 'net_contribution_v1' },
    { ...param, basis: 'observed' },
    { ...param, extra: 'private' },
  ])
    expect(await invoke('saveOperatingParameters', id, { ...initial, params: [invalid] })).toEqual({
      ok: false,
      error: '参数无效',
    });
  for (const input of [
    { ...initial, params: [param, param] },
    { ...initial, scope: { deliverable: null, observation_days: null } },
    { ...initial, scope: { ...scope, pricing_unit: ' '.repeat(3) } },
    { ...initial, scope: { ...scope, pricing_unit: '价'.repeat(513) } },
    { ...initial, scope: { ...scope, pricing_unit: 1 } },
    { ...initial, scope: { ...scope, private: 'text' } },
    ...['worksheet', 'column'].map((entity) => ({
      ...initial,
      scope: { ...scope, [entity + 's']: 2 },
    })),
    { ...initial, extra: true },
    { ...initial, version: 'future' },
  ])
    expect(await invoke('saveOperatingParameters', id, input)).toEqual({
      ok: false,
      error: '参数无效',
    });
  for (const [method, args] of [
    ['getOperatingParameters', [id, 'invalid']],
    ['recalculateEconomics', [run]],
    ['getEconomicsHistory', ['../private']],
  ] as const)
    expect(await invoke(method, ...args)).toEqual({ ok: false, error: '参数无效' });
  const pricingUnit = '价'.repeat(512);
  const saved = await invoke('saveOperatingParameters', id, {
    ...initial,
    scope: { ...scope, pricing_unit: ' ' + pricingUnit + ' ' },
    params: [param],
  });
  expect(saved).toMatchObject({
    ok: true,
    value: {
      version: expect.any(String),
      params: [param],
      scope: { ...scope, pricing_unit: pricingUnit },
    },
  });
  expect(await invoke('recalculateEconomics', run, saved.value.version)).toMatchObject({
    ok: true,
    value: { attempt_id: expect.any(String) },
  });
  expect(
    (await invoke('getEconomicsHistory', run)).value.map(
      (h: { version: string | null }) => h.version,
    ),
  ).toEqual([saved.value.version, null]);
  for (const [method, args] of [
    ['getOperatingParameters', [id]],
    ['saveOperatingParameters', [id, initial]],
    ['getEconomicsHistory', [run]],
    ['recalculateEconomics', [run, null]],
  ] as const) {
    vi.spyOn(api, method).mockResolvedValueOnce({ private: 'bad' } as never);
    expect(await invoke(method, ...args)).toEqual({ ok: false, error: '操作失败，请检查后重试' });
  }
});
it('exposes only API methods, calls fixed registered channels and handles early subscription cancellation', async () => {
  const { api, handlers, event, cleanup, sender } = setup();
  let exposed!: RadarApi;
  const source = readFileSync('apps/desktop/dist/preload/index.cjs', 'utf8');
  expect([...source.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1])).toEqual([
    'electron',
  ]);
  const ipc = Object.assign(new EventEmitter(), {
    invoke: vi.fn(async (channel: string, ...args: unknown[]) =>
      handlers.get(channel)!(event, ...args),
    ),
  });
  const expose = vi.fn((key: string, value: RadarApi) => {
    expect(key).toBe('radar');
    exposed = value;
  });
  runInNewContext(source, {
    crypto,
    exports: {},
    require: (name: string) => {
      expect(name).toBe('electron');
      return { contextBridge: { exposeInMainWorld: expose }, ipcRenderer: ipc };
    },
  });
  expect(Object.keys(exposed).sort()).toEqual(Object.keys(api).sort());
  expect(expose).toHaveBeenCalledTimes(1);
  await expect(
    exposed.saveOperatingParameters('bad-id', { params: [], scope: null, version: null }),
  ).rejects.toThrow('参数无效');
  await expect(exposed.recalculateEconomics('../invalid', null)).rejects.toThrow('参数无效');
  await expect(exposed.getEconomicsHistory('../invalid')).rejects.toThrow('参数无效');
  await expect(exposed.getOperatingParameters('bad-id')).rejects.toThrow('参数无效');
  expect([...handlers.keys()].sort()).toEqual(
    [...Object.keys(api).map((k) => 'radar:' + k), 'radar:unsubscribeRun'].sort(),
  );
  for (const [name, method] of Object.entries(exposed)) {
    if (name === 'subscribeRun') continue;
    await method().catch(() => {});
    expect(ipc.invoke.mock.lastCall?.[0]).toBe('radar:' + name);
  }
  const off = vi.fn();
  let deliver: Parameters<RadarApi['subscribeRun']>[1];
  vi.spyOn(api, 'subscribeRun').mockImplementation((_run, listener) => {
    deliver = listener;
    return off;
  });
  sender.send.mockImplementation((...args: unknown[]) =>
    ipc.emit(String(args[0]), {}, ...args.slice(1)),
  );
  const cb = vi.fn(),
    leave = exposed.subscribeRun('run1', cb);
  const envelope = {
    stream_id: 'run1',
    event_type: 'Sample',
    event_version: 1,
    event_id: randomUUID(),
    seq: 1,
    recorded_at: new Date().toISOString(),
    causation_id: null,
    idempotency_key: 'key',
    payload: null,
  };
  deliver!({ ...envelope, stream_id: 'run2' });
  deliver!(envelope);
  expect(cb).toHaveBeenCalledTimes(1);
  leave();
  leave();
  await vi.waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  deliver!(envelope);
  expect(cb).toHaveBeenCalledTimes(1);
  exposed.subscribeRun('run1', cb);
  exposed.subscribeRun('run2', cb);
  cleanup(event.sender);
  expect(off).toHaveBeenCalledTimes(3);
});
