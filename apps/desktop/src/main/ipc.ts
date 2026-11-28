import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import {
  DesktopChannel as C,
  relayScopeSchema,
  relaySelectionSchema,
  relayRequestViewSchema,
  relayPreviewSchema,
  parameterSnapshotSchema,
  economicsHistoryEntrySchema,
  capabilitySchema,
  decisionSchema,
  eventSchema,
  externalUrlSchema,
  id,
  materialSchema,
  marketPreferenceSchema,
  decisionReceiptSchema,
  materialReceiptSchema,
  recalculationReceiptSchema,
  opportunityDetailSchema,
  openWorkspaceSchema,
  opportunitySchema,
  runConfigSchema,
  runSchema,
  manualTaskViewSchema,
  uuid,
  workspaceInfoSchema,
  type RadarApi,
} from '@radar/contracts';
import { UserError } from './workspaces.js';

export function trustedDocument(candidate: string | undefined, document: string) {
  if (!candidate) return false;
  try {
    const url = new URL(candidate);
    url.hash = '';
    return url.href === document;
  } catch {
    return false;
  }
}
export function registerIpc(
  ipc: Pick<IpcMain, 'handle'>,
  api: RadarApi,
  document: string,
  owns: (sender: WebContents) => boolean,
) {
  const sessions = new Map<WebContents, Map<string, () => void>>();
  function cleanup(sender: WebContents) {
    for (const off of sessions.get(sender)?.values() ?? []) off();
    sessions.delete(sender);
  }
  function handle<A extends unknown[], T>(
    channel: C,
    args: z.ZodType<A>,
    result: z.ZodType<T>,
    call: (event: IpcMainInvokeEvent, ...args: A) => Promise<T> | T,
  ) {
    ipc.handle(channel, async (event, ...raw) => {
      if (
        !owns(event.sender) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame ||
        !trustedDocument(event.senderFrame.url, document)
      )
        return { ok: false, error: '页面无权访问' };
      const input = args.safeParse(raw);
      if (!input.success) return { ok: false, error: '参数无效' };
      try {
        return { ok: true, value: result.parse(await call(event, ...input.data)) };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof UserError ? error.message : '操作失败，请检查后重试',
        };
      }
    });
  }
  const none = z.tuple([]),
    run = z.tuple([id]),
    space = workspaceInfoSchema.nullable();
  handle(C.generateRelayRequest, run, relayRequestViewSchema, (_, id) =>
    api.generateRelayRequest(id),
  );
  handle(
    C.listRelayRequests,
    z.tuple([relayScopeSchema]),
    z.array(relayRequestViewSchema),
    (_, scope) => api.listRelayRequests(scope),
  );
  handle(C.previewRelayImport, z.tuple([uuid, z.string()]), relayPreviewSchema, (_, id, json) =>
    api.previewRelayImport(id, json),
  );
  handle(
    C.confirmRelayImport,
    z.tuple([uuid, uuid, relaySelectionSchema]),
    runSchema,
    (_, id, preview, selected) => api.confirmRelayImport(id, preview, selected),
  );
  handle(
    C.getOperatingParameters,
    z.union([z.tuple([uuid]), z.tuple([uuid, uuid.nullable().optional()])]),
    parameterSnapshotSchema,
    (_, id, version?: string | null) => api.getOperatingParameters(id, version),
  );
  handle(
    C.saveOperatingParameters,
    z.tuple([uuid, parameterSnapshotSchema]),
    parameterSnapshotSchema,
    (_, id, input) => api.saveOperatingParameters(id, input),
  );
  handle(
    C.recalculateEconomics,
    z.tuple([id, uuid.nullable()]),
    recalculationReceiptSchema,
    (_, id, version) => api.recalculateEconomics(id, version),
  );
  handle(C.getEconomicsHistory, run, z.array(economicsHistoryEntrySchema), (_, id) =>
    api.getEconomicsHistory(id),
  );
  handle(C.getWorkspace, none, space, () => api.getWorkspace());
  const market = marketPreferenceSchema.nullable();
  handle(C.getMarketPreference, none, market, () => api.getMarketPreference());
  handle(C.setMarketPreference, z.tuple([market]), market, (_, preference) =>
    api.setMarketPreference(preference),
  );
  handle(C.listRecentWorkspaces, none, z.array(workspaceInfoSchema).max(10), () =>
    api.listRecentWorkspaces(),
  );
  handle(C.openWorkspace, z.tuple([openWorkspaceSchema]), space, (_, input) =>
    api.openWorkspace(input),
  );
  handle(C.createWorkspace, none, space, () => api.createWorkspace());
  handle(C.forgetRecentWorkspace, run, z.void(), (_, id) => api.forgetRecentWorkspace(id));
  handle(C.getCapabilityReport, none, capabilitySchema, () => api.getCapabilityReport());
  handle(C.runCapabilityCheck, none, capabilitySchema, () => api.runCapabilityCheck());
  handle(C.openExternal, z.tuple([externalUrlSchema]), z.void(), (_, url) => api.openExternal(url));
  handle(C.listOpportunities, none, z.array(opportunitySchema), () => api.listOpportunities());
  handle(C.getOpportunity, z.tuple([uuid]), opportunityDetailSchema.nullable(), (_, id) =>
    api.getOpportunity(id),
  );
  handle(C.getRun, run, runSchema.nullable(), (_, id) => api.getRun(id));
  handle(
    C.createVariantRun,
    z.tuple([id, z.number().int().min(0).max(9)]),
    runSchema,
    (_, runId, index) => api.createVariantRun(runId, index),
  );
  handle(C.createRun, z.tuple([runConfigSchema]), runSchema, (_, config) => api.createRun(config));
  handle(C.retryStage, run, runSchema, (_, id) => api.retryStage(id));
  handle(C.cancelRun, run, runSchema, (_, id) => api.cancelRun(id));
  handle(
    C.listManualTasks,
    z.union([none, z.tuple([id.optional()])]),
    z.array(manualTaskViewSchema),
    (_, id?: string) => api.listManualTasks(id),
  );
  handle(C.submitMaterial, z.tuple([materialSchema]), materialReceiptSchema, (_, material) =>
    api.submitMaterial(material),
  );
  handle(C.recordDecision, z.tuple([decisionSchema]), decisionReceiptSchema, (_, decision) =>
    api.recordDecision(decision),
  );
  handle(C.subscribeRun, z.tuple([id, uuid]), uuid, (event, runId, nonce) => {
    const sender = event.sender,
      subscription = randomUUID();
    const off = api.subscribeRun(runId, (body) => {
      if (
        !sender.isDestroyed() &&
        trustedDocument(sender.getURL(), document) &&
        body.stream_id === runId
      )
        sender.send(C.runEvent, nonce, subscription, eventSchema.parse(body));
    });
    const owned = sessions.get(sender) ?? new Map();
    owned.set(subscription, off);
    sessions.set(sender, owned);
    return subscription;
  });
  handle(C.unsubscribeRun, z.tuple([uuid]), z.void(), (event, id) => {
    const owned = sessions.get(event.sender);
    owned?.get(id)?.();
    owned?.delete(id);
  });
  return cleanup;
}
