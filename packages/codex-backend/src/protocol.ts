import { readFileSync } from 'node:fs';
import { Ajv, type AnySchemaObject, type ValidateFunction } from 'ajv';
import { redactDiagnostic } from './stderr.js';
import { failureDetails, type FailureKind } from '@radar/contracts';

// Values enter this module as unknown. Only the pinned validator grants access to wire fields.
// The generated TS files use extensionless imports and are deliberately outside the NodeNext build.
export type Wire = Record<string, any>;
const pins = new Map([
  ['0.169.1', '63fc9ae6addbaafa02adc3571afff3c7f7e3f5c118a7347b6094eb6d662341f1'],
  ['0.172.0', 'b058122e541b0c5c1e1ea76675b37463c56e10396efb86878c9d8550e9764be5'],
]);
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
export type { FailureKind } from '@radar/contracts';
export class BackendError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}
export class SandboxExecDenied extends BackendError {}
function schemaRejected(error: Wire, status: unknown) {
  const fields = [error, error.data, error.error, error.data?.error];
  // TurnError also transports provider fields inside its message/additionalDetails.
  const metadata: string[] = [];
  for (const text of [error.message, error.additionalDetails]) {
    if (typeof text !== 'string') continue;
    const start = text.indexOf('{'),
      end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const body = JSON.parse(text.slice(start, end + 1));
        fields.push(body, body?.error);
        metadata.push(text.slice(0, start), text.slice(end + 1));
        continue;
      } catch {
        // Non-JSON CLI diagnostics can still carry comma-separated provider fields.
      }
    }
    metadata.push(text);
  }
  if (
    fields.some(
      (f) => f?.code === 'invalid_json_schema' || f?.codexErrorInfo === 'invalid_json_schema',
    ) ||
    metadata.some(
      (s) =>
        s.trim() === 'invalid_json_schema' ||
        /(?:^|[,\n(])\s*code\s*[:=]\s*invalid_json_schema(?=[,\s)]|$)/i.test(s),
    )
  )
    return true;
  const badRequest =
    status === 400 ||
    fields.some(
      (f) => f?.status === 400 || f?.httpStatusCode === 400 || f?.codexErrorInfo === 'badRequest',
    ) ||
    metadata.some((s) =>
      /\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?)\s*[:=]?\s*400\b|\b400 Bad Request\b/i.test(s),
    );
  return (
    badRequest &&
    (fields.some((f) => f?.param === 'text.format.schema') ||
      metadata.some((s) =>
        /(?:^|[,\n(])\s*param\s*[:=]\s*text\.format\.schema(?=[,\s)]|$)/i.test(s),
      ))
  );
}
export function classify(method: string, error: Wire): BackendError {
  const info = error.codexErrorInfo ?? error.data?.codexErrorInfo;
  const code =
    typeof info === 'object' && info ? (Object.values(info)[0] as Wire | undefined) : undefined;
  const status = code?.httpStatusCode ?? error.data?.httpStatusCode ?? error.code;
  const turnOrThread =
    method === 'error' || method.startsWith('turn/') || method.startsWith('thread/');
  if (turnOrThread && schemaRejected(error, status))
    return new BackendError('output_schema_rejected', failureDetails.output_schema_rejected);
  const kind =
    [
      'sessionBudgetExceeded',
      'usageLimitExceeded',
      'rateLimitExceeded',
      'apiKeySpendLimitExceeded',
      'projectSpendLimitExceeded',
      'organizationSpendLimitExceeded',
    ].includes(info) || status === 429
      ? 'quota'
      : info === 'unauthorized' || status === 401 || status === 403
        ? 'authentication'
        : [-32601, -32602, -32600].includes(status)
          ? 'protocol'
          : 'backend';
  if (turnOrThread) return new BackendError(kind, failureDetails[kind]);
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
function loadProtocol(version: string, pinnedHash: string) {
  const schemaDirectory = new URL('../protocol/' + version + '/schema/', import.meta.url);
  const ajv = new Ajv({
    strict: false,
    validateFormats: false,
    inlineRefs: false,
    addUsedSchema: false,
  });
  function schema(name: string): AnySchemaObject {
    return JSON.parse(readFileSync(new URL(name + '.json', schemaDirectory), 'utf8'));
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
  function response(method: Method, value: unknown): Wire {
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
  return {
    version,
    schemaDirectory,
    pinnedHash,
    response,
    notification: messages('ServerNotification'),
    serverRequest: messages('ServerRequest'),
  };
}
export type Protocol = ReturnType<typeof loadProtocol>;
const protocols = new Map<string, Protocol>();
export function protocolFor(version: string): Protocol {
  const hash = pins.get(version);
  if (!hash) throw new UnregisteredVersion(version);
  let protocol = protocols.get(version);
  if (!protocol) {
    protocol = loadProtocol(version, hash);
    protocols.set(version, protocol);
  }
  return protocol;
}
export class UnregisteredVersion extends BackendError {
  constructor(version: string) {
    super('policy', 'CLI 版本 ' + version + ' 尚未登记协议绑定');
  }
}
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
