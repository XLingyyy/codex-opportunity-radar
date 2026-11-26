import { readFileSync } from 'node:fs';
import { Ajv, type AnySchemaObject, type ValidateFunction } from 'ajv';
import { redactDiagnostic } from './stderr.js';

// Values enter this module as unknown. Only the pinned validator grants access to wire fields.
// The generated TS files use extensionless imports and are deliberately outside the NodeNext build.
export type Wire = Record<string, any>;
export const schemaDirectory = new URL('../protocol/0.169.1/schema/', import.meta.url);
const ajv = new Ajv({
  strict: false,
  validateFormats: false,
  inlineRefs: false,
  addUsedSchema: false,
});
function schema(name: string): AnySchemaObject {
  return JSON.parse(readFileSync(new URL(name + '.json', schemaDirectory), 'utf8'));
}
const responses = {
  initialize: 'v1/InitializeResponse',
  'thread/start': 'v2/ThreadStartResponse',
  'thread/resume': 'v2/ThreadResumeResponse',
  'thread/read': 'v2/ThreadReadResponse',
  'turn/start': 'v2/TurnStartResponse',
  'command/exec': 'v2/CommandExecResponse',
  'turn/interrupt': 'v2/TurnInterruptResponse',
  'config/read': 'v2/ConfigReadResponse',
  'mcpServerStatus/list': 'v2/ListMcpServerStatusResponse',
  'hooks/list': 'v2/HooksListResponse',
  'skills/list': 'v2/SkillsListResponse',
  'permissionProfile/list': 'v2/PermissionProfileListResponse',
} as const;
export type Method = keyof typeof responses;
export type FailureKind =
  | 'quota'
  | 'authentication'
  | 'protocol'
  | 'crash'
  | 'backend'
  | 'policy'
  | 'policy_violation'
  | 'timeout';
export class BackendError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}
export class SandboxExecDenied extends BackendError {}
export function classify(method: string, error: Wire): BackendError {
  const info = error.codexErrorInfo ?? error.data?.codexErrorInfo;
  const code =
    typeof info === 'object' && info ? (Object.values(info)[0] as Wire | undefined) : undefined;
  const status = code?.httpStatusCode ?? error.data?.httpStatusCode ?? error.code;
  const kind =
    ['sessionBudgetExceeded', 'usageLimitExceeded', 'rateLimitExceeded'].includes(info) ||
    status === 429
      ? 'quota'
      : info === 'unauthorized' || status === 401 || status === 403
        ? 'authentication'
        : [-32601, -32602, -32600].includes(status)
          ? 'protocol'
          : 'backend';
  const detail =
    typeof error.message === 'string' ? redactDiagnostic(error.message).slice(0, 300) : '';
  const diagnostic = method + ' returned ' + kind + (detail ? ': ' + detail : '');
  // Inspect the original stderr even when the permission code is beyond the diagnostic limit.
  if (method === 'command/exec' && /\bsandbox denied\b/i.test(error.message)) {
    const stderr =
      error.data?.stderr ??
      /\bstderr\s*:\s*([\s\S]*?)(?=\b(?:stdout|aggregated_output)\s*:|$)/i.exec(error.message)?.[1];
    if (
      typeof stderr === 'string' &&
      /\b(?:EPERM|EACCES|Access is denied)\b|拒绝访问/i.test(stderr)
    )
      return new SandboxExecDenied(kind, diagnostic);
  }
  return new BackendError(kind, diagnostic);
}
const compiled = new Map<string, ValidateFunction>();
function validate(key: string, build: () => AnySchemaObject, value: unknown) {
  let fn = compiled.get(key);
  if (!fn) {
    fn = ajv.compile(build());
    compiled.set(key, fn);
  }
  if (!fn(value))
    throw new BackendError(
      'protocol',
      'Invalid ' + key + ' at ' + (fn.errors?.[0]?.instancePath ?? '/'),
    );
}
export function response(method: Method, value: unknown): Wire {
  validate(method, () => schema(responses[method]), value);
  return value as Wire;
}
function messages(name: string) {
  const source = schema(name);
  const index = new Map<string, AnySchemaObject>(
    source.oneOf.map((entry: Wire) => [entry.properties.method.enum[0], entry]),
  );
  return (method: string, msg: unknown) => {
    const entry = index.get(method);
    if (!entry) return false;
    validate(name + '/' + method, () => ({ ...entry, definitions: source.definitions }), msg);
    return true;
  };
}
export const notification = messages('ServerNotification');
export const serverRequest = messages('ServerRequest');
export function denial(method: string): Wire {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { result: { decision: 'decline' } };
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { result: { decision: 'abort' } };
    case 'item/permissions/requestApproval':
      return { result: { permissions: {}, scope: 'turn' } };
    case 'mcpServer/elicitation/request':
      return { result: { action: 'decline', content: null, _meta: null } };
    default:
      return { error: { code: -32601, message: 'Server request denied' } };
  }
}
