import { canonicalSource, publicPageUrl } from './source-url.js';
import type { Run } from '@radar/contracts';
import type { Results } from './role-data.js';

export const webAddress = /https?:\/\/[^\s<>"'（）()[\]【】、，。；;！？]+/giu;

// Match names to pages already reported by the worker. These are never URL templates.
const publishers = new Map([
  ['凤凰网', 'ifeng.com'],
  ['极目新闻', 'ctdsb.net'],
  ['证券时报', 'stcn.com'],
  ['抖音', 'douyin.com'],
  ['微博', 'weibo.com'],
  ['小红书', 'xiaohongshu.com'],
  ['闲鱼', 'goofish.com'],
  ['淘宝', 'taobao.com'],
  ['哔哩哔哩', 'bilibili.com'],
]);

export function relayPages(raw: string[], localHost?: string) {
  const pages = new Map<string, string>();
  for (const page of raw) {
    if (page.length > 2048 || !publicPageUrl(page, localHost)) continue;
    const key = canonicalSource(page);
    const url = new URL(key);
    if (
      /^\/(?:index(?:\.\w+)?|home|feed|explore|discover)?\/*$/i.test(url.pathname) &&
      ![...url.searchParams].some(
        ([k, v]) => /^(?:id|p|v|item_id|q|query|keyword)$/i.test(k) && v.trim(),
      )
    )
      continue;
    if (!pages.has(key)) pages.set(key, page);
  }
  return [...pages.values()];
}

function relatedBlockedPages(gap: string, pages: string[]) {
  const access = gap
    .split(/[。！？；;\n]/u)
    .filter((sentence) =>
      /受阻|受限|打不开|无法读取|未能读取|不能读取|不可读|没有可读|超时|失败|拦截|blocked|timed? ?out|unreachable/i.test(
        sentence,
      ),
    )
    .join(' ');
  const names = new Set(access.toLowerCase().match(/[\w-]+(?:\.[\w-]+)+/g) ?? []);
  for (const [name, domain] of publishers) if (access.includes(name)) names.add(domain);
  const related: string[] = [];
  for (const name of names) {
    const matching = pages.filter((page) => {
      const host = new URL(page).hostname.toLowerCase();
      return host === name || host.endsWith('.' + name);
    });
    if (matching.length === 1) related.push(matching[0]!);
  }
  return related;
}

export function blockedRelayPages(gaps: Run['gaps'], results?: Results, localHost?: string) {
  const byAttempt = new Map<string, string[]>();
  for (const [attempt, locators] of results?.blockedPages ?? [])
    byAttempt.set(
      attempt,
      relayPages(
        locators.flatMap((text) => text.match(webAddress) ?? []),
        localHost,
      ),
    );

  // One matching page is still ambiguous if the same worker reported two different articles there.
  const owners = new Map<string, Set<string>>();
  const matches = gaps.map((gap, i) => {
    const attempt = results?.gapSources?.get(i)?.attempt_id;
    if (!attempt) return [];
    return relatedBlockedPages(gap.description, byAttempt.get(attempt) ?? []).map((page) => {
      const key = JSON.stringify([attempt, canonicalSource(page)]);
      const descriptions = owners.get(key) ?? new Set<string>();
      descriptions.add(gap.description.trim());
      owners.set(key, descriptions);
      return { page, descriptions };
    });
  });
  return {
    byGap: matches.map((candidates) =>
      candidates.filter((c) => c.descriptions.size === 1).map((c) => c.page),
    ),
    pages: relayPages([...byAttempt.values()].flat(), localHost),
  };
}
