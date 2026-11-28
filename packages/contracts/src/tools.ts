import { z } from 'zod';
import { id, proposalSchema } from './domain.js';
import { finishSubmission, gapSubmission } from './events.js';
const counterText = /人付款|人已付|已售|销量|sold|buyers|purchases/iu;
export function validPlatformCounter(
  counter: { kind: 'payers' | 'units_sold'; display: string },
  excerpt: string,
) {
  // Match the complete displayed quantity, including adjacent digits and scale suffixes.
  const { display } = counter;
  const exact = display.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const left = /^\p{N}/u.test(display) ? '(?<!\\p{N})(?<!\\p{N}[.,，．])' : '';
  const right = /[\p{N}千万元kKmM]$/u.test(display)
    ? '(?![\\p{N}万千億亿+＋kKmM]|[.,，．]\\p{N})'
    : '';
  if (!new RegExp(left + exact + right, 'u').test(excerpt)) return false;
  const value = counter.display.normalize('NFKC').trim();
  const number = String.raw`(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*|0)(?:\.\d+)?(?:万|千|[kKmM])?\+?`;
  const pattern =
    counter.kind === 'payers'
      ? `^${number}\\s*(?:人付款|人已付款|buyers|payers)$`
      : `^(?:(?:已售|销量)\\s*${number}\\s*(?:件|单)?|${number}\\s*(?:件已售|sold))$`;
  return new RegExp(pattern, 'iu').test(value);
}
export function positivePlatformCounter(
  counter: { kind: 'payers' | 'units_sold'; display: string } | undefined,
  excerpt: string,
) {
  return (
    !!counter &&
    validPlatformCounter(counter, excerpt) &&
    /[1-9]/u.test(counter.display.normalize('NFKC'))
  );
}
export function validTransactionFields(
  fields: { offering: string; payment: string } | undefined,
  excerpt: string,
) {
  return (
    !!fields &&
    excerpt.includes(fields.offering) &&
    excerpt.includes(fields.payment) &&
    fields.offering !== fields.payment &&
    !counterText.test(excerpt) &&
    /(?:实付|已付款|已支付|收款成功|支付成功|\bpaid\b|payment received)/iu.test(fields.payment) &&
    /(?:[¥￥$€£]\s*\d|\d\s*(?:元|分|美元|USD|CNY|RMB))/iu.test(fields.payment)
  );
}
export function validBuyerVoice(voice: { quote: string }, proposedType: string, excerpt: string) {
  return (
    excerpt.includes(voice.quote) &&
    [
      'explicit_paid_request',
      'buyer_budget',
      'free_help_request',
      'pain_signal',
      'reported_transaction',
    ].includes(proposedType)
  );
}
const key = { idempotency_key: id };
export const toolInputs = {
  submit_evidence: proposalSchema.extend(key).refine((p) => {
    const counter = p.platform_counter;
    if ((p.proposed_type === 'platform_sales') !== !!counter) return false;
    if (counter && !validPlatformCounter(counter, p.excerpt)) return false;
    if (p.proposed_type === 'trend_trigger' && p.excerpt.length > 512) return false;
    if (p.buyer_voice && !validBuyerVoice(p.buyer_voice, p.proposed_type, p.excerpt)) return false;
    const fields = p.transaction_fields;
    return (
      !fields ||
      (p.proposed_type === 'reported_transaction' && validTransactionFields(fields, p.excerpt))
    );
  }),
  report_gap: gapSubmission.extend(key),
  request_finish: finishSubmission.extend(key),
  read_evidence: z.strictObject({ id }),
};
export type Tool = keyof typeof toolInputs;
