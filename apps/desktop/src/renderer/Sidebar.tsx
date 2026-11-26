import { useMemo, useState } from 'react';
import { ChevronDown, Inbox, Plus, Search, Settings } from 'lucide-react';
import type { Opportunity } from '@radar/contracts';
import { formatRelative, opportunityTone } from './labels';
import { Dot } from './ui';

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" fill="none" aria-hidden>
      <circle cx="13" cy="13" r="11.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="13" cy="13" r="6.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="13" cy="13" r="2" fill="currentColor" />
    </svg>
  );
}

export function Sidebar({
  opportunities,
  selectedId,
  pendingTasks,
  mock,
  onSelect,
  onManual,
  onSettings,
  onNewRun,
}: {
  opportunities: Opportunity[];
  selectedId: string | null;
  pendingTasks: number;
  mock: boolean;
  onSelect: (id: string) => void;
  onManual: () => void;
  onSettings: () => void;
  onNewRun: (mode: 'deep_dive' | 'discovery') => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return opportunities;
    return opportunities.filter(
      (o) => o.title.toLowerCase().includes(q) || o.short_code.toLowerCase().includes(q),
    );
  }, [opportunities, query]);

  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo />
        机会雷达
      </div>
      <label className="select">
        <select aria-label="工作区" defaultValue="default">
          <option value="default">我的工作区</option>
        </select>
        <ChevronDown size={16} />
      </label>
      <label className="search">
        <Search size={16} />
        <input
          placeholder="搜索机会"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索机会"
        />
      </label>
      <ul className="op-list">
        {filtered.map((o) => {
          const t = opportunityTone(o.status);
          return (
            <li key={o.opportunity_id}>
              <button
                className="op-item"
                aria-current={o.opportunity_id === selectedId}
                onClick={() => onSelect(o.opportunity_id)}
              >
                <span className="op-title">{o.title}</span>
                <span className="op-meta">
                  {t.badge ? (
                    <span className="chip chip-blue" style={{ height: 18, padding: '0 5px' }}>
                      {t.badge}
                    </span>
                  ) : (
                    <Dot tone={t.tone} hollow={t.hollow} />
                  )}
                  {o.status}
                  <span className="sep">|</span>
                  {formatRelative(o.updated_at)}
                </span>
              </button>
            </li>
          );
        })}
        {!filtered.length && <li className="empty">没有匹配的机会</li>}
      </ul>
      <div className="side-links">
        <button className="side-link" onClick={onManual}>
          <Inbox size={15} />
          人工补料{pendingTasks ? ` (${pendingTasks})` : ''}
        </button>
        <button className="side-link" onClick={onSettings}>
          <Settings size={15} />
          设置
        </button>
      </div>
      <div className="side-actions">
        <button
          className="btn btn-primary"
          onClick={() => onNewRun('deep_dive')}
          disabled={!opportunities.length}
        >
          <Plus size={16} />
          深挖运行
        </button>
        <button className="btn" onClick={() => onNewRun('discovery')}>
          发现模式
        </button>
      </div>
      {mock && <div className="mock-tag">当前显示的是合成演示数据</div>}
    </aside>
  );
}
