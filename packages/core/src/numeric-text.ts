const digits = String.raw`(?:[+-]?(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿点半]+)`;
const quantity = String.raw`(?:(?:[¥￥]|RMB\s*)\s*${digits}(?:\s*(?:万元|元|块|万))?|百分之\s*${digits}|${digits}\s*(?:万元|千元|元|块|万|千|成|折|[%％]))`;
const salesCount = String.raw`(?:[\p{Nd}]+(?:[.,，．][\p{Nd}]+)*|[零〇一二两三四五六七八九十百千万亿点半]+)(?:万|千|[kKmM])?[+＋]?`;
const sales = String.raw`(?:${salesCount}\s*(?:人(?:已)?付款|件已售|sold\b|buyers\b|payers\b)|(?:已售|销量)\s*${salesCount}(?:\s*(?:件|单))?)`;
const date = String.raw`(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}年\d{1,2}月)`;
const pattern = new RegExp(
  String.raw`(?:大约|约|大概)?\s*(?:${date}|${sales}|${quantity})(?:\s*(?:左右|上下))?`,
  'giu',
);
export function numericMentions(text: string) {
  return [...text.matchAll(pattern)].map((match) => {
    const raw = match[0].trim(),
      approx = /大约|约|大概|左右|上下/.test(raw);
    const chinese =
      /[零〇一二两三四五六七八九十百亿点半]/.test(raw.replace('百分之', '')) || /[成折]/.test(raw);
    const kind = /付款|已售|销量|sold|buyers|payers/i.test(raw)
      ? 'count'
      : /年|月|\d[-/]\d/.test(raw)
        ? 'date'
        : /[%％]|百分之/.test(raw)
          ? 'percent'
          : 'money';
    const n = Number(raw.replace(/[,，]/g, '').match(/[+-]?\d+(?:\.\d+)?/)?.[0]);
    const value =
      kind === 'money' ? n * (raw.includes('万') ? 1000000 : raw.includes('千') ? 100000 : 100) : n;
    return { raw, kind, value, unmatchable: approx || chinese };
  });
}
