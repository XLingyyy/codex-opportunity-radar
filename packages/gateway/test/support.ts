import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkspaceWriter } from '@radar/core';
import { fixtureEvents, playbackRunId } from '@radar/mock-api';
import type { Binding } from '@radar/contracts';

export const binding: Binding = {
  workspace_id: 'synthetic',
  run_id: playbackRunId,
  stage_id: 'surfing',
  role: 'surfer',
  worker_id: 'A',
  attempt_id: 'try-1',
  lease_generation: 1,
};
export const proposal = {
  idempotency_key: 'client-1',
  source_url: 'https://forum.example/post?id=1',
  excerpt: '合成原话',
  locator: '第 1 段',
  language: 'zh-CN',
  proposed_type: 'unknown',
  reason_refs: [],
};
export function grant(store: WorkspaceWriter, identity: Binding) {
  return store.grant(identity);
}
export function createWorkspace() {
  const root = resolve('workspace', 'tests');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, '合成 网关-'));
  const store = WorkspaceWriter.open(dir);
  for (const { stream_id, event_type, idempotency_key, payload } of fixtureEvents())
    store.append({ stream_id, event_type, idempotency_key, payload });
  const token = grant(store, binding);
  return { dir, store, token };
}
