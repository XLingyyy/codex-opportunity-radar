// Inlined by TypeScript in the sandboxed CommonJS preload.
export const enum DesktopChannel {
  getWorkspace = 'radar:getWorkspace',
  listRecentWorkspaces = 'radar:listRecentWorkspaces',
  openWorkspace = 'radar:openWorkspace',
  createWorkspace = 'radar:createWorkspace',
  forgetRecentWorkspace = 'radar:forgetRecentWorkspace',
  runCapabilityCheck = 'radar:runCapabilityCheck',
  openExternal = 'radar:openExternal',
  listOpportunities = 'radar:listOpportunities',
  getOpportunity = 'radar:getOpportunity',
  getRun = 'radar:getRun',
  createRun = 'radar:createRun',
  retryStage = 'radar:retryStage',
  cancelRun = 'radar:cancelRun',
  subscribeRun = 'radar:subscribeRun',
  listManualTasks = 'radar:listManualTasks',
  submitMaterial = 'radar:submitMaterial',
  getCapabilityReport = 'radar:getCapabilityReport',
  recordDecision = 'radar:recordDecision',
  unsubscribeRun = 'radar:unsubscribeRun',
  runEvent = 'radar:runEvent',
}
export type DesktopReply<T> = { ok: true; value: T } | { ok: false; error: string };
