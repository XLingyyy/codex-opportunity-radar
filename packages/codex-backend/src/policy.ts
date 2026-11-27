import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { Binding, CapabilityReport } from '@radar/contracts';
import type { AppServerClient } from './client.js';
import { BackendError, type Wire } from './protocol.js';

export const gatewayPath = fileURLToPath(new URL('../../gateway/dist/stdio.js', import.meta.url));
export const gatewayTools = ['read_evidence', 'report_gap', 'request_finish', 'submit_evidence'];
export type Inventory = {
  config: Wire;
  servers: Wire[];
  skills: Wire[];
  hooks: Wire[];
  profiles: Wire[];
};
export type InventoryView = Pick<CapabilityReport, 'inherited' | 'effective_config'>;
export function webMode(role: Binding['role'], variant?: Binding['variant']) {
  return role === 'surfer' || (role === 'researcher' && variant === 'd1') ? 'live' : 'disabled';
}
// Inspect only the discriminants of pinned v2 ThreadItem carriers before schema
// validation. A new item type must disable the role even if AJV cannot decode it.
export function guardThreadItems(
  role: Binding['role'],
  method: string,
  payload: Wire,
  variant?: Binding['variant'],
  acceptsEnvironment: (id: string) => boolean = () => false,
) {
  function check(item: Wire) {
    switch (item?.type) {
      case 'userMessage':
      case 'agentMessage':
      case 'reasoning':
      case 'plan':
        return;
      case 'webSearch':
        if (webMode(role, variant) === 'live') return;
        break;
      case 'mcpToolCall':
        if (
          item.server === 'radar' &&
          gatewayTools.includes(item.tool) &&
          (item.environmentId === null ||
            item.environmentId === undefined ||
            (typeof item.environmentId === 'string' && acceptsEnvironment(item.environmentId)))
        )
          return;
        break;
    }
    const type = item?.type;
    throw new BackendError(
      'policy_violation',
      typeof type === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(type) ? type : 'unknown',
    );
  }
  function checkTurn(turn: Wire) {
    if (Array.isArray(turn?.items)) turn.items.forEach(check);
  }
  switch (method) {
    case 'item/started':
    case 'item/completed':
      check(payload?.item);
      break;
    case 'turn/start':
    case 'turn/started':
    case 'turn/completed':
      checkTurn(payload?.turn);
      break;
    case 'thread/start':
    case 'thread/resume':
    case 'thread/read':
    case 'thread/started':
      if (Array.isArray(payload?.thread?.turns)) payload.thread.turns.forEach(checkTurn);
      break;
  }
}
export function restrictions(
  role: Binding['role'],
  model: string,
  reasoning: string,
  skillPaths: string[] = [],
  variant?: Binding['variant'],
) {
  const values = [
    'approval_policy="never"',
    'sandbox_mode="read-only"',
    'features.hooks=false',
    'features.shell_tool=false',
    'features.view_image=false',
    'features.plugins=false',
    'features.apps=false',
    'features.multi_agent=false',
    'model=' + JSON.stringify(model),
    'model_reasoning_effort=' + JSON.stringify(reasoning),
    'web_search=' + JSON.stringify(webMode(role, variant)),
  ];
  if (skillPaths.length)
    values.push(
      'skills.config=[' +
        skillPaths.map((p) => '{path=' + JSON.stringify(p) + ',enabled=false}').join(',') +
        ']',
    );
  return values.flatMap((v) => ['-c', v]);
}
async function pages(
  client: AppServerClient,
  method: 'mcpServerStatus/list' | 'permissionProfile/list',
  params: Wire,
) {
  const rows: Wire[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const result = await client.request(method, { ...params, cursor });
    rows.push(...result.data);
    cursor = result.nextCursor;
    if (cursor && seen.has(cursor)) throw new BackendError('protocol', 'Repeated inventory cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return rows;
}
export async function inventory(
  client: AppServerClient,
  cwd: string,
  threadId?: string,
): Promise<Inventory> {
  const [config, servers, hooks, skills, profiles] = await Promise.all([
    client.request('config/read', { cwd, includeLayers: false }),
    pages(client, 'mcpServerStatus/list', { threadId, detail: 'full' }),
    client.request('hooks/list', threadId === undefined ? { cwds: [cwd] } : { threadId }),
    client.request('skills/list', { cwds: [cwd] }),
    pages(client, 'permissionProfile/list', { cwd }),
  ]);
  const one = (result: Wire, key: string) => {
    const row = result.data.find((e: Wire) => resolve(e.cwd) === resolve(cwd));
    if (!row || row.errors.length || row.warnings?.length)
      throw new BackendError('policy', 'Incomplete ' + key + ' inventory');
    return row[key];
  };
  return {
    config: config.config,
    servers,
    hooks: one(hooks, 'hooks'),
    skills: one(skills, 'skills'),
    profiles,
  };
}
function configuredServers(view: Inventory) {
  const entries = view.config.mcp_servers ?? {};
  if (typeof entries !== 'object' || Array.isArray(entries))
    throw new BackendError('protocol', 'Invalid MCP config');
  return Object.keys(entries);
}
function serverNames(...inventories: Inventory[]) {
  const names = new Set<string>(
    inventories.flatMap((data) => [...configuredServers(data), ...data.servers.map((s) => s.name)]),
  );
  for (const name of names) {
    if (!/^[A-Za-z0-9_-]+$/.test(name))
      throw new BackendError(
        'policy',
        'Cannot safely disable inherited MCP ' + JSON.stringify(name),
      );
  }
  return names;
}
export function inheritedOverrides(data: Inventory) {
  const names = serverNames(data);
  if (names.has('radar')) throw new BackendError('policy', 'Inherited gateway name collision');
  return [...names].flatMap((name) => ['-c', 'mcp_servers.' + name + '.enabled=false']);
}
function mcpIsolation(before: Inventory, after: Inventory) {
  const configured = new Set([...configuredServers(before), ...configuredServers(after)]);
  const names = serverNames(before, after);
  names.delete('radar');
  return [...names].flatMap((name) => {
    const registrations = (view: Inventory) => view.servers.filter((s) => s.name === name);
    const old = registrations(before),
      current = registrations(after);
    const scopes = new Set<string | null>([...old, ...current].map((s) => s.environmentId ?? null));
    if (!scopes.size) scopes.add(null);
    const hasConfig = configured.has(name);
    const configBlocked = after.config.mcp_servers?.[name]?.enabled === false;
    return [...scopes].map((scope) => {
      // A name-only disable proves isolation for a single legacy registration.
      // Scoped and ambiguous registrations need individual runtime evidence.
      const legacy = scope === null && scopes.size === 1 && old.length <= 1 && current.length <= 1;
      const runtimeBlocked = current
        .filter((s) => (s.environmentId ?? null) === scope)
        .every((s) => s.runtimeStatus === 'disabled');
      return {
        name: 'mcp/' + name + (scope === null ? '' : '@' + scope),
        blocked: (!hasConfig || configBlocked) && ((hasConfig && legacy) || runtimeBlocked),
      };
    });
  });
}
function safeReviewer(value: unknown): boolean {
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, child]) =>
    key === 'approvals_reviewer' ? child === null || child === 'user' : safeReviewer(child),
  );
}
export function summarize(before: Inventory, after: Inventory): InventoryView {
  const entries = new Map<string, boolean>();
  for (const { name, blocked } of mcpIsolation(before, after)) entries.set(name, blocked);
  for (const data of [before, after]) {
    for (const h of data.hooks)
      entries.set('hook/' + h.key, !after.hooks.some((r) => r.key === h.key && r.enabled));
    for (const s of data.skills)
      entries.set('skill/' + s.name, !after.skills.some((r) => r.name === s.name && r.enabled));
    for (const p of data.profiles) entries.set('permission/' + p.id, !p.allowed);
  }
  const keys = ['model', 'model_reasoning_effort', 'sandbox_mode', 'approval_policy', 'web_search'];
  return {
    inherited: [...entries].map(([name, blocked]) => ({ name, blocked })),
    effective_config: {
      ...Object.fromEntries(keys.map((k) => [k, after.config[k] ?? null])),
      'features.shell_tool': after.config.features?.shell_tool ?? null,
      'features.view_image': after.config.features?.view_image ?? null,
    },
  };
}
export function enforce(
  before: Inventory,
  data: Inventory,
  role: Binding['role'],
  model: string,
  effort: string,
  variant?: Binding['variant'],
) {
  const c = data.config;
  if (!safeReviewer(c)) throw new BackendError('policy', 'Unsafe effective approvals_reviewer');
  if (
    c.features?.shell_tool !== false ||
    c.features?.view_image !== false ||
    c.sandbox_mode !== 'read-only' ||
    c.approval_policy !== 'never' ||
    c.web_search !== webMode(role, variant) ||
    c.model !== model ||
    c.model_reasoning_effort !== effort
  )
    throw new BackendError('policy', 'Effective role configuration mismatch');
  if (data.skills.some((s) => s.enabled) || data.hooks.some((h) => h.enabled))
    throw new BackendError('policy', 'Inherited hooks or skills still enabled');
  const unblocked = mcpIsolation(before, data).find((entry) => !entry.blocked);
  if (unblocked)
    throw new BackendError('policy', 'Inherited MCP isolation unconfirmed: ' + unblocked.name);
  const gateways = data.servers.filter((s) => s.name === 'radar');
  const gateway = gateways[0];
  if (
    gateways.length !== 1 ||
    !gateway ||
    gateway.toolsError ||
    gateway.runtimeStatus !== 'connected' ||
    gateway.pluginId ||
    gateway.httpOrigin ||
    JSON.stringify(Object.keys(gateway.tools).sort()) !== JSON.stringify(gatewayTools) ||
    gateway.resources.length ||
    gateway.resourceTemplates.length
  )
    throw new BackendError('policy', 'Effective MCP tools differ from gateway allowlist');
  return (gateway.environmentId ?? null) as string | null;
}
