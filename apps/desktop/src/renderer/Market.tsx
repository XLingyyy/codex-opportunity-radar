import { useState } from 'react';
import { marketPreferenceSchema, type MarketPreference } from '@radar/contracts';

export const EMPTY_MARKET: MarketPreference = {
  region: null,
  currency: null,
  language: null,
  platforms: [],
  notes: null,
};

/** One line for headers and run info; null means the run is not limited to a market. */
export function marketSummary(p: MarketPreference | null | undefined) {
  if (!p) return '不限市场';
  const parts = [p.region, p.currency, p.language, p.platforms.join('、')].filter(Boolean);
  return parts.length ? parts.join(' · ') : '不限市场';
}

const text = (v: string) => (v.trim() ? v.trim() : null);
function splitPlatforms(v: string) {
  return v
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parses the editable form; returns an error message instead of throwing. */
export function parseMarket(form: MarketForm): { value: MarketPreference } | { error: string } {
  const parsed = marketPreferenceSchema.safeParse({
    region: text(form.region),
    currency: text(form.currency),
    language: text(form.language),
    platforms: splitPlatforms(form.platforms),
    notes: text(form.notes),
  });
  if (!parsed.success) return { error: '调研偏好不完整或超出长度（平台最多 12 个）。' };
  return { value: parsed.data };
}

export type MarketForm = Record<'region' | 'currency' | 'language' | 'platforms' | 'notes', string>;
export function marketForm(p: MarketPreference | null): MarketForm {
  return {
    region: p?.region ?? '',
    currency: p?.currency ?? '',
    language: p?.language ?? '',
    platforms: p?.platforms.join('、') ?? '',
    notes: p?.notes ?? '',
  };
}

export function MarketFields({
  form,
  onChange,
}: {
  form: MarketForm;
  onChange: (form: MarketForm) => void;
}) {
  const field = (key: keyof MarketForm) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => onChange({ ...form, [key]: e.target.value }),
  });
  return (
    <div className="market-fields">
      <label>
        <span>目标地区</span>
        <input
          className="input"
          placeholder="例如：中国大陆"
          maxLength={512}
          {...field('region')}
        />
      </label>
      <label>
        <span>币种</span>
        <input className="input" placeholder="例如：CNY" maxLength={512} {...field('currency')} />
      </label>
      <label>
        <span>语言</span>
        <input
          className="input"
          placeholder="例如：简体中文"
          maxLength={512}
          {...field('language')}
        />
      </label>
      <label>
        <span>优先平台</span>
        <input
          className="input"
          placeholder="用顿号或逗号分隔，例如：闲鱼、小红书"
          maxLength={2000}
          {...field('platforms')}
        />
      </label>
      <label className="wide">
        <span>补充说明</span>
        <textarea
          className="input"
          rows={2}
          placeholder="例如：面向个人消费者，个人可低成本交付"
          maxLength={4000}
          {...field('notes')}
        />
      </label>
    </div>
  );
}

/** Settings page: the workspace default that new runs inherit. */
export function MarketSettings({
  initial,
  onSave,
}: {
  initial: MarketPreference | null;
  onSave: (p: MarketPreference | null) => Promise<MarketPreference | null>;
}) {
  const [form, setForm] = useState<MarketForm>(marketForm(initial));
  const [saved, setSaved] = useState<MarketPreference | null>(initial);
  const [message, setMessage] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(value: MarketPreference | null) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await onSave(value);
      setSaved(result);
      setForm(marketForm(result));
      setMessage({
        tone: 'green',
        text: result
          ? '已保存。之后新建的运行会默认使用这份偏好。'
          : '已清空，新建运行默认不限市场。',
      });
    } catch (e) {
      setMessage({ tone: 'red', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="secondary">当前默认：{marketSummary(saved)}</p>
      <MarketFields form={form} onChange={setForm} />
      {message && <p className={message.tone === 'red' ? 'error' : 'hint'}>{message.text}</p>}
      <div className="field-row">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            const parsed = parseMarket(form);
            if ('error' in parsed) setMessage({ tone: 'red', text: parsed.error });
            else void save(parsed.value);
          }}
        >
          保存为工作区默认
        </button>
        <button className="btn" disabled={busy || !saved} onClick={() => void save(null)}>
          清空（不限市场）
        </button>
      </div>
    </div>
  );
}
