import { webAddress } from './relay-pages.js';
import { numericMentions } from './numeric-text.js';

const numerals = '[零〇一二两三四五六七八九十百千万亿半壹贰叁肆伍陆柒捌玖拾佰仟萬億兩]';
const countUnit = '个|位|人|件|单|台|元|块|万|成|折|倍|天|周|月|年|小时|分钟|次|套|份|%|％';
const englishNumber =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i;
const number = new RegExp(
  [
    /[\p{N}]+(?:[.,，．:/-][\p{N}]+)*/u.source,
    numerals + '{2,}',
    '(?<!同)' + numerals + '(?=' + countUnit + '|[、,，。]|\\s*$)',
    englishNumber.source,
  ].join('|'),
  'giu',
);

// Only retain quantities in clauses that can be read verbatim in a linked excerpt.
export function relayText(raw: string, excerpts: string[] = []) {
  const citedClauses = new Set(
    excerpts.flatMap((text) => text.split(/[，。！？；;!?]/u).map((s) => s.trim())),
  );
  return raw
    .replace(webAddress, '（页面）')
    .replace(/[\u0000-\u0020\u007f-\u009f\s]+/gu, ' ')
    .trim()
    .replace(/[^，。！？；;!?]+/gu, (clause) => {
      if (citedClauses.has(clause.trim())) return clause;
      for (const { raw } of numericMentions(clause)) clause = clause.replace(raw, '〔数值待核〕');
      return clause.replace(number, '〔待核〕');
    });
}

export function shorten(text: string, limit: number) {
  return text.length <= limit
    ? text
    : text
        .slice(0, limit - 1)
        .replace(/[\uD800-\uDBFF]$/u, '')
        .trimEnd() + '…';
}

export function lookupClue(text: string) {
  // Keep an explicitly scoped subject (“武汉站缺少…”) intact. Only drop a search preamble.
  const missing =
    /^(?:(?:已?在|按)[^。；]*?(?:检索|搜索)[，,]\s*)?(?:未找到|没找到|缺少|缺乏)([^。；]+)/u.exec(
      text,
    );
  return missing?.[1]?.trim() || text;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function words(text: string) {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(
      /可(?:以)?(?:公开)?(?:核对|核验|核实|查证)|可定位到|尚未|仍未|缺少|缺乏|未找到|没有|明确|需要/g,
      '',
    )
    .replace(/(?:目标|同一)场次|本场/g, '本站')
    .replace(/买[家方]预算/g, '预算')
    .replace(/买家/g, '买方')
    .replace(/实际支付|实际付款|已支付|已经付款|已付/g, '实付')
    .replace(/成交(?:依据|凭证)|交易记录/g, '成交记录')
    .replace(/常规租价|常规租赁价格/g, '常规租金');
  return new Set(
    [...segmenter.segment(normalized)]
      .filter(
        (s) =>
          s.isWordLike && !/^(?:的|在|按|对|由|和|与|及|或|有|能|是否|记录中)$/u.test(s.segment),
      )
      .map((s) => s.segment),
  );
}

export function gapIdentity(description: string) {
  const text = description.replace(webAddress, ' ').trim();
  // A list of channels before “按…检索，未找到…” describes the search, not the missing fact.
  const missing = /^(.*?)(?:未找到|没找到|缺少|缺乏|没有)([^。；]+)/su.exec(text);
  const scope = (missing?.[1] ?? '')
    .split('按')
    .at(-1)!
    .replace(/求租|询价|租机|已租|检索|搜索|场(?=演唱会)/gu, '');
  return { full: words(text), scope: words(scope), fact: words(missing?.[2] ?? text) };
}

function contained(a: Set<string>, b: Set<string>) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  return [...small].every((word) => large.has(word));
}

export function sameFact(a: ReturnType<typeof gapIdentity>, b: ReturnType<typeof gapIdentity>) {
  if (a.full.size && a.full.size === b.full.size && contained(a.full, b.full)) return true;
  const left = [...a.scope].join(''),
    right = [...b.scope].join('');
  return (
    Math.min(a.fact.size, b.fact.size) >= 3 &&
    contained(a.fact, b.fact) &&
    (contained(a.scope, b.scope) || left.includes(right) || right.includes(left))
  );
}
