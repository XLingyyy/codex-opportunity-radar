import {
  relayLimits,
  relayResponseSchema,
  relaySelectionSchema,
  timestamp,
  validBuyerVoice,
  validPlatformCounter,
  validTransactionFields,
  type RelayImport,
  type RelayObservation,
  type RelayPreview,
  type RelayRequest,
  type RelayRequestView,
  type Run,
  type SourceObservation,
} from '@radar/contracts';
import type { z } from 'zod';
import type { Projection } from './projection.js';
import { excerptKey, publicPageUrl } from './source-url.js';
import { listRelayRequests, prepareRelayRequest, RelayError } from './relay-request.js';

type Preview = Extract<RelayPreview, { ok: true }>;
type Issue = Extract<RelayPreview, { ok: false }>['errors'][number];

export function relayProposal(row: RelayObservation): SourceObservation['model_proposal'] {
  const { observed_at, published_at, price, ...proposal } = row;
  return {
    ...proposal,
    language: 'und',
    reason_refs: [],
    claimed_observed_at: observed_at,
    ...(timestamp.safeParse(published_at).success && { claimed_published_at: published_at! }),
  };
}
function issues(error: z.ZodError): Issue[] {
  return error.issues.slice(0, 32).map((i) => ({
    path: i.path.reduce<string>(
      (p, k) => (typeof k === 'number' ? p + '[' + k + ']' : p + '.' + String(k)),
      '$',
    ),
    message:
      i.code === 'unrecognized_keys'
        ? '含有格式以外的字段'
        : i.code === 'too_big'
          ? '超过允许的上限 ' + i.maximum
          : i.code === 'too_small'
            ? '未达到要求的最小长度或数量 ' + i.minimum
            : i.code === 'invalid_type'
              ? '缺少必需字段或字段类型不正确'
              : i.path.at(-1) === 'format_version'
                ? '仅支持格式版本 1'
                : '字段格式或取值不正确',
  }));
}
function validPrice(display: string, excerpt: string) {
  const amount = /(?:[¥￥$€£]\s*\d|\d\s*(?:元|分(?!钟)|美元|港元|日元|USD|CNY|RMB|EUR|GBP|JPY))/iu;
  if (!amount.test(display)) return false;
  const escaped = display.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const suffix = display.endsWith('分') ? '(?!钟)' : '';
  return new RegExp('(?<![\\d.,，．+\\-])' + escaped + '(?![\\d]|[.,，．]\\d)' + suffix, 'u').test(
    excerpt,
  );
}

export class RelayIntake {
  private readonly previews = new Map<string, Preview>();
  constructor(
    private readonly read: () => Projection,
    private readonly record: (request: RelayRequest) => void,
    private readonly admit: (batch: RelayImport) => Run,
    private readonly template: () => readonly string[],
    private readonly localHost?: string,
  ) {}
  generate(runId: string): RelayRequestView {
    const view = this.read();
    if (view.runs.get(runId)?.state !== 'awaiting-decision')
      throw new RelayError('运行尚未处于待决策阶段');
    const existing = listRelayRequests(view, { run_id: runId }).find((r) => r.status === 'pending');
    if (existing) return structuredClone(existing);
    const request = prepareRelayRequest(view, runId, this.template(), this.localHost);
    this.record(request);
    return structuredClone(this.read().relayRequests.get(request.request_id)!);
  }
  preview(requestId: string, json: string): RelayPreview {
    this.previews.delete(requestId);
    const view = this.read();
    const request = view.relayRequests.get(requestId);
    const fail = (path: string, message: string): RelayPreview => ({
      ok: false,
      errors: [{ path, message }],
    });
    if (!request || request.status !== 'pending')
      return fail('$.request_id', request ? '请求已完成' : '找不到补证请求');
    if (typeof json !== 'string' || json.length > relayLimits.json)
      return fail('$', 'JSON 必须是最多 ' + relayLimits.json + ' 个字符的文本');
    let data: unknown;
    try {
      data = JSON.parse(json.replace(/^\uFEFF/u, ''));
    } catch {
      return fail('$', '无法解析 JSON，请粘贴完整的 JSON 对象');
    }
    const parsed = relayResponseSchema.safeParse(data);
    if (!parsed.success) return { ok: false, errors: issues(parsed.error) };
    const response = parsed.data;
    if (response.request_id !== requestId) return fail('$.request_id', '返回的编号与所选请求不符');
    const seen = new Set<string>();
    const frozen = new Set(
      view.frozenInputs.get(request.run_id)!.evidence_ids.map((id) => {
        const p = view.evidence.get(id)!.model_proposal;
        return excerptKey(p.source_url, p.excerpt);
      }),
    );
    const errors: Issue[] = [];
    const preview: Preview = {
      ok: true,
      request_id: requestId,
      preview_id: crypto.randomUUID(),
      observations: [],
      unanswered: [],
    };
    for (const [i, answer] of response.answers.entries()) {
      const path = '$.answers[' + i + ']';
      if (!request.questions.some((q) => q.question_id === answer.question_id))
        errors.push({ path: path + '.question_id', message: '问题编号不属于这份请求' });
      else if (seen.has(answer.question_id))
        errors.push({ path: path + '.question_id', message: '问题重复回答' });
      seen.add(answer.question_id);
      if (answer.status !== 'found') {
        preview.unanswered.push(answer);
        continue;
      }
      for (const [j, row] of answer.observations.entries()) {
        const problem = (field: string, message: string) =>
          errors.push({ path: path + '.observations[' + j + '].' + field, message });
        if (!publicPageUrl(row.source_url, this.localHost))
          problem('source_url', '需要不含凭据的公开 HTTP(S) 页面');
        if (
          (row.proposed_type === 'platform_sales') !== !!row.platform_counter ||
          (row.platform_counter && !validPlatformCounter(row.platform_counter, row.excerpt))
        )
          problem('platform_counter', '平台销量需要与逐字摘录完全相符的计数文案');
        if (row.buyer_voice && !validBuyerVoice(row.buyer_voice, row.proposed_type, row.excerpt))
          problem('buyer_voice', '买方原话必须出自该摘录，且证据类型须属于买方');
        if (
          row.transaction_fields &&
          (row.proposed_type !== 'reported_transaction' ||
            !validTransactionFields(row.transaction_fields, row.excerpt))
        )
          problem('transaction_fields', '交易描述和付款文案必须与摘录中的交易相符');
        if (row.price && !validPrice(row.price.display, row.excerpt))
          problem('price.display', '价格必须逐字包含摘录中的完整金额和币种');
        if (row.proposed_type === 'trend_trigger' && row.excerpt.length > 512)
          problem('excerpt', '趋势摘录最多 512 个字符');
        preview.observations.push({
          row_id: answer.question_id + '.' + (j + 1),
          question_id: answer.question_id,
          already_frozen: frozen.has(excerptKey(row.source_url, row.excerpt)),
          observation: row,
        });
      }
    }
    for (const q of request.questions)
      if (!seen.has(q.question_id))
        errors.push({
          path: '$.answers',
          message: '缺少 ' + q.question_id + ' 的回答，可填未找到或受阻',
        });
    if (errors.length) return { ok: false, errors };
    this.previews.set(requestId, preview);
    return structuredClone(preview);
  }
  confirm(requestId: string, previewId: string, selected: string[]): Run {
    const request = this.read().relayRequests.get(requestId);
    if (!request || request.status !== 'pending') throw new RelayError('补证请求不存在或已完成');
    const preview = this.previews.get(requestId);
    if (!preview || preview.preview_id !== previewId)
      throw new RelayError('预览已失效，请重新预览');
    const ids = new Set(selected);
    if (!relaySelectionSchema.safeParse(selected).success || ids.size !== selected.length)
      throw new RelayError('请至少选择一条观察，每条只可选择一次');
    const rows = preview.observations.filter((r) => ids.has(r.row_id));
    if (rows.length !== ids.size) throw new RelayError('所选观察不属于这次预览');
    const keys = new Set(
      rows.map((r) => excerptKey(r.observation.source_url, r.observation.excerpt)),
    );
    if (rows.some((r) => r.already_frozen) || keys.size !== rows.length)
      throw new RelayError('同页同摘录只可收录一次，请剔除重复或已冻结的观察');
    const run = this.admit({
      request_id: requestId,
      observations: rows.map((r) => ({
        evidence_id: crypto.randomUUID(),
        question_id: r.question_id,
        observation: r.observation,
      })),
    });
    this.previews.delete(requestId);
    return structuredClone(run);
  }
}
