import { z } from 'zod';

export const backendFailureKind = z.enum([
  'output_schema_rejected',
  'quota',
  'authentication',
  'protocol',
  'crash',
  'backend',
  'policy',
  'policy_violation',
  'timeout',
]);
export type FailureKind = z.infer<typeof backendFailureKind>;
export const failureDetails: Readonly<Record<FailureKind, string>> = {
  output_schema_rejected: '服务端拒绝了本角色的输出格式（output schema）',
  quota: '额度或速率限制',
  authentication: '认证失败',
  protocol: '后端协议错误',
  crash: '后端进程异常退出',
  backend: '后端执行失败',
  policy: '能力或策略检查未通过',
  policy_violation: '该阶段因策略违规停用，请先重新检查能力',
  timeout: '超时',
};
export const attemptFailureSchema = z
  .strictObject({ kind: backendFailureKind, detail: z.string() })
  .refine((failure) => failure.detail === failureDetails[failure.kind]);
