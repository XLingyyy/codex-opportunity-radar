import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Box,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CircleX,
  FileCheck,
  Folder,
  Globe,
  Info,
  Layers,
  MapPin,
  Network,
  Search,
  ShieldCheck,
  SquareTerminal,
  AppWindow,
} from 'lucide-react';
import type { CapabilityReport, MarketPreference, RadarApi, WorkspaceInfo } from '@radar/contracts';
import { MarketSettings } from './Market';
import { PROBE_NAMES, PROBE_RESULT, formatClock } from './labels';
import { Logo } from './Sidebar';
import { Card, Chip, Empty, Notice } from './ui';

export type SettingsSection = 'workspace' | 'market' | 'models' | 'capabilities' | 'about';
const SECTIONS: { id: SettingsSection; label: string; icon: typeof Layers }[] = [
  { id: 'workspace', label: '工作区', icon: Layers },
  { id: 'market', label: '调研偏好', icon: MapPin },
  { id: 'models', label: '模型配置', icon: Box },
  { id: 'capabilities', label: '能力与权限', icon: ShieldCheck },
  { id: 'about', label: '关于', icon: Info },
];

export function SettingsNav({
  section,
  onSelect,
  onBack,
}: {
  section: SettingsSection;
  onSelect: (s: SettingsSection) => void;
  onBack: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo />
        机会雷达
      </div>
      <nav className="settings-nav">
        <h2>设置</h2>
        {SECTIONS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className="nav-item"
            aria-current={section === id}
            onClick={() => onSelect(id)}
          >
            <Icon size={18} />
            {label}
          </button>
        ))}
      </nav>
      <div style={{ flex: 1 }} />
      <button className="side-link" onClick={onBack}>
        <ArrowLeft size={15} />
        返回机会列表
      </button>
    </aside>
  );
}

const CHECK_ICONS: [RegExp, typeof Layers][] = [
  [/写隔离|^write$/, SquareTerminal],
  [/读隔离|^private$/, Folder],
  [/网络|^network$/, Globe],
  [/提交|MCP|^submit$/, Network],
  [/盲审/, ShieldCheck],
  [/工具|继承|^inventory$/, Layers],
  [/搜索|^search$/, Search],
  [/浏览器/, AppWindow],
  [/协议|^schema$/, FileCheck],
];
const checkIcon = (name: string) => CHECK_ICONS.find(([re]) => re.test(name))?.[1] ?? Info;

function ResultChip({ result }: { result: string }) {
  const r = PROBE_RESULT[result] ?? { label: result, tone: 'gray' as const };
  const Icon =
    r.tone === 'green'
      ? CircleCheck
      : r.tone === 'amber'
        ? CircleAlert
        : r.tone === 'red'
          ? CircleX
          : CircleMinus;
  return (
    <Chip tone={r.tone}>
      <Icon size={14} />
      {r.label}
    </Chip>
  );
}

function groupInherited(items: CapabilityReport['inherited']) {
  const groups = new Map<string, CapabilityReport['inherited']>();
  for (const item of items) {
    const m = /^(mcp|hook|skill|plugin)\//.exec(item.name);
    const key = m
      ? { mcp: 'MCP', hook: 'hooks', skill: 'skills', plugin: '插件' }[m[1] as 'mcp']
      : '其他';
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups];
}

function WorkspaceSection({ api, mock }: { api: RadarApi; mock: boolean }) {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  useEffect(() => {
    api.getWorkspace().then(setWorkspace, () => setWorkspace(null));
  }, [api]);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>工作区</h1>
        <p>工作区保存你的机会档案、事件和决策记录，与应用本身分开存放。</p>
      </div>
      <Card>
        <p>
          当前工作区：{workspace?.name ?? '—'}
          {mock ? '（合成演示数据）' : ''}
        </p>
        {workspace && (
          <p className="hint mono" style={{ marginTop: 6 }}>
            {workspace.display_path}
          </p>
        )}
        <p className="hint" style={{ marginTop: 6 }}>
          切换、打开或新建工作区：使用左上角的工作区下拉框。
        </p>
      </Card>
    </div>
  );
}

function MarketSection({ api }: { api: RadarApi }) {
  const [initial, setInitial] = useState<MarketPreference | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.getMarketPreference().then(setInitial, (e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      setInitial(null);
    });
  }, [api]);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>调研偏好</h1>
        <p>
          设定这个工作区默认的目标市场。冲浪员会优先在目标地区和指定平台检索；地区以外的来源只作为对照，不算作买方证据。新建运行时可以临时更改。
        </p>
      </div>
      {error && <Notice tone="red">{error}</Notice>}
      <Card>
        {initial === undefined ? (
          <Empty>加载中…</Empty>
        ) : (
          <MarketSettings initial={initial} onSave={(p) => api.setMarketPreference(p)} />
        )}
      </Card>
    </div>
  );
}

function Capabilities({ api }: { api: RadarApi }) {
  const [report, setReport] = useState<CapabilityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);

  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await api.getCapabilityReport());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [api]);
  useEffect(() => {
    load();
  }, [load]);

  // Only an explicit click runs the probe: it spends one real Codex turn.
  const recheck = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      setReport(await api.runCapabilityCheck());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }, [api]);

  return (
    <div className="stack">
      <div className="page-head">
        <h1>能力与权限</h1>
        <p>检查运行环境、工具权限与安全边界，确保各阶段按预期工作。</p>
      </div>
      {error && <Notice tone="red">{error}</Notice>}
      {checking && (
        <Notice tone="gray">正在检查。这会调用一次真实的 Codex，通常需要一到两分钟。</Notice>
      )}
      {!report ? (
        <Empty>{busy ? '正在检查…' : '还没有检查结果'}</Empty>
      ) : (
        <>
          <div className="summary-bar">
            <SquareTerminal size={20} />
            <span>Codex CLI {report.cli_version}</span>
            <span className="muted">·</span>
            <span>{report.os}</span>
            <span className="muted">·</span>
            <span>沙箱后端：{report.sandbox_backend}</span>
            <span className="muted">·</span>
            <span>上次检查 {formatClock(report.checked_at)}</span>
            {report.certification === 'uncertified' && (
              <Chip tone="amber" title="这个 CLI 版本与系统的组合还没有记入兼容矩阵">
                未认证组合
              </Chip>
            )}
            <span className="spacer" />
            <button className="btn btn-primary" onClick={recheck} disabled={busy || checking}>
              {checking ? '检查中…' : '重新检查'}
            </button>
          </div>

          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>检查项</th>
                  <th style={{ width: 200 }}>结果</th>
                  <th>影响</th>
                </tr>
              </thead>
              <tbody>
                {report.checks.map((c) => {
                  const name = PROBE_NAMES[c.name] ?? c.name;
                  const Icon = checkIcon(c.name);
                  return (
                    <tr key={c.name}>
                      <td>
                        <div className="check-name">
                          <Icon size={18} />
                          <div>
                            <div>{name}</div>
                            {c.observation && <div className="check-obs">{c.observation}</div>}
                          </div>
                        </div>
                      </td>
                      <td>
                        <ResultChip result={c.result} />
                      </td>
                      <td>{c.impact ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Notice tone="amber" icon={<CircleAlert size={16} />}>
            有安全边界未通过时，对应的 AI 阶段会自动停用，不会放宽权限继续运行。
          </Notice>

          <section className="card">
            <button
              className="collapse-head"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
            >
              {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
              继承配置
            </button>
            {open && (
              <div className="stack" style={{ marginTop: 10 }}>
                <p className="secondary">
                  检测到的用户级 MCP、hooks、skills 必须在研究角色中屏蔽，否则对应阶段不会启动。
                </p>
                {report.inherited.length ? (
                  groupInherited(report.inherited).map(([group, items]) => {
                    const open = items.filter((i) => !i.blocked);
                    return (
                      <div
                        className="form-row"
                        key={group}
                        style={{ gridTemplateColumns: '120px 1fr auto' }}
                      >
                        <b>检测到的 {group}</b>
                        <div className="tag-list">
                          {items.map((i) => (
                            <span className="tag" key={i.name}>
                              {i.name.replace(/^[a-z]+\//, '')}
                            </span>
                          ))}
                        </div>
                        {open.length ? (
                          <Chip tone="red">
                            <CircleX size={14} />
                            {open.length} 项未屏蔽
                          </Chip>
                        ) : (
                          <Chip tone="green">
                            <CircleCheck size={14} />
                            已在研究角色中屏蔽
                          </Chip>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <span className="muted">没有检测到继承配置</span>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function SettingsView({
  api,
  section,
  mock,
}: {
  api: RadarApi;
  section: SettingsSection;
  mock: boolean;
}) {
  if (section === 'capabilities') return <Capabilities api={api} />;
  if (section === 'workspace') return <WorkspaceSection api={api} mock={mock} />;
  if (section === 'market') return <MarketSection api={api} />;
  if (section === 'models')
    return (
      <div className="stack">
        <div className="page-head">
          <h1>模型配置</h1>
          <p>每个角色使用的模型和推理强度在“新建运行”时设定。</p>
        </div>
        <Card>
          <p className="secondary">
            默认：冲浪员和整理员用 gpt-6.2-sol，主持人、审查员和落地员用
            gpt-6.2-astra。可选模型以本机 Codex 实际提供的为准。
          </p>
        </Card>
      </div>
    );
  return (
    <div className="stack">
      <div className="page-head">
        <h1>关于</h1>
        <p>Codex Opportunity Radar · MIT License</p>
      </div>
      <Card>
        <p className="secondary">
          以 Codex 为核心的机会调研工作台。AI 只交报告，程序负责写入，对外动作只由你完成。
        </p>
      </Card>
    </div>
  );
}
