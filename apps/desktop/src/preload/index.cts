import electron = require('electron');
import type { RadarApi, Envelope, DesktopReply } from '@radar/contracts';
import { DesktopChannel as C } from '@radar/contracts';
const { ipcRenderer, contextBridge } = electron;
async function request<T>(channel: C, ...args: unknown[]): Promise<T> {
  const reply: DesktopReply<T> = await ipcRenderer.invoke(channel, ...args);
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
const api: RadarApi = {
  generateRelayRequest: (...args) => request(C.generateRelayRequest, ...args),
  listRelayRequests: (...args) => request(C.listRelayRequests, ...args),
  previewRelayImport: (...args) => request(C.previewRelayImport, ...args),
  confirmRelayImport: (...args) => request(C.confirmRelayImport, ...args),
  getOperatingParameters: (...args) => request(C.getOperatingParameters, ...args),
  saveOperatingParameters: (...args) => request(C.saveOperatingParameters, ...args),
  recalculateEconomics: (...args) => request(C.recalculateEconomics, ...args),
  getEconomicsHistory: (...args) => request(C.getEconomicsHistory, ...args),
  getWorkspace: (...args) => request(C.getWorkspace, ...args),
  getMarketPreference: (...args) => request(C.getMarketPreference, ...args),
  setMarketPreference: (...args) => request(C.setMarketPreference, ...args),
  listRecentWorkspaces: (...args) => request(C.listRecentWorkspaces, ...args),
  openWorkspace: (...args) => request(C.openWorkspace, ...args),
  createWorkspace: (...args) => request(C.createWorkspace, ...args),
  forgetRecentWorkspace: (...args) => request(C.forgetRecentWorkspace, ...args),
  runCapabilityCheck: (...args) => request(C.runCapabilityCheck, ...args),
  openExternal: (...args) => request(C.openExternal, ...args),
  listOpportunities: (...args) => request(C.listOpportunities, ...args),
  getOpportunity: (...args) => request(C.getOpportunity, ...args),
  getRun: (...args) => request(C.getRun, ...args),
  createVariantRun: (...args) => request(C.createVariantRun, ...args),
  createRun: (...args) => request(C.createRun, ...args),
  retryStage: (...args) => request(C.retryStage, ...args),
  cancelRun: (...args) => request(C.cancelRun, ...args),
  listManualTasks: (...args) => request(C.listManualTasks, ...args),
  submitMaterial: (...args) => request(C.submitMaterial, ...args),
  getCapabilityReport: (...args) => request(C.getCapabilityReport, ...args),
  recordDecision: (...args) => request(C.recordDecision, ...args),
  subscribeRun(runId, listener) {
    // Correlate pushes which arrive before the asynchronous subscription receipt.
    const nonce = crypto.randomUUID();
    let closed = false,
      subscription: string | undefined;
    const receive = (_event: unknown, key: string, id: string, body: Envelope) => {
      if (
        !closed &&
        key === nonce &&
        (!subscription || id === subscription) &&
        body.stream_id === runId
      )
        listener(body);
    };
    ipcRenderer.on(C.runEvent, receive);
    const remove = () => ipcRenderer.removeListener(C.runEvent, receive);
    void request<string>(C.subscribeRun, runId, nonce)
      .then((id) => {
        subscription = id;
        if (closed) return request(C.unsubscribeRun, id);
      })
      .catch(remove);
    return () => {
      if (closed) return;
      closed = true;
      remove();
      if (subscription) void request(C.unsubscribeRun, subscription).catch(() => {});
    };
  },
};
contextBridge.exposeInMainWorld('radar', api);
