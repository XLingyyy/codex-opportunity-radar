import { useCallback, useEffect, useState } from 'react';
import type { ManualTaskView, Opportunity, RadarApi } from '@radar/contracts';
import { loadApi } from './api';
import { Sidebar } from './Sidebar';
import { OpportunityView } from './OpportunityView';
import { NewRunDialog, type NewRunPreset } from './NewRunDialog';
import { SettingsNav, SettingsView, type SettingsSection } from './SettingsView';
import { ManualView } from './ManualView';
import { Empty } from './ui';
import type { TabId } from './OpportunityView';

export type View =
  | { kind: 'opportunity'; id: string | null }
  | { kind: 'manual'; taskId?: string }
  | { kind: 'settings'; section: SettingsSection };

/** Deep links: #manual, #settings/capabilities, #op/<id>/<tab>/<runId> (id may be the short code). */
function viewFromHash(): {
  view: View;
  tab?: TabId;
  runId?: string;
  opRef?: string;
  openNew?: boolean;
} {
  const [kind, a, b, c] = decodeURIComponent(window.location.hash.replace(/^#\/?/, '')).split('/');
  if (kind === 'new') return { view: { kind: 'opportunity', id: null }, openNew: true };
  if (kind === 'manual') return { view: { kind: 'manual', taskId: a } };
  if (kind === 'settings')
    return { view: { kind: 'settings', section: (a as SettingsSection) || 'capabilities' } };
  if (kind === 'op' && a)
    return { view: { kind: 'opportunity', id: null }, opRef: a, tab: b as TabId, runId: c };
  return { view: { kind: 'opportunity', id: null } };
}

export function App() {
  const [initial] = useState(viewFromHash);
  const [api, setApi] = useState<RadarApi | null>(null);
  const [mock, setMock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [tasks, setTasks] = useState<ManualTaskView[]>([]);
  const [view, setView] = useState<View>(initial.view);
  const [newRun, setNewRun] = useState<NewRunPreset | null>(
    initial.openNew ? { mode: 'deep_dive', opportunityId: null } : null,
  );

  useEffect(() => {
    loadApi()
      .then((h) => {
        setApi(h.api);
        setMock(h.mock);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const refresh = useCallback(async () => {
    if (!api) return;
    const [ops, ts] = await Promise.all([api.listOpportunities(), api.listManualTasks()]);
    setOpportunities(ops);
    setTasks(ts);
    setView((v) => {
      if (v.kind !== 'opportunity' || v.id !== null || !ops[0]) return v;
      const linked = ops.find(
        (o) => o.opportunity_id === initial.opRef || o.short_code === initial.opRef,
      );
      return { ...v, id: (linked ?? ops[0]).opportunity_id };
    });
  }, [api, initial.opRef]);

  useEffect(() => {
    refresh().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [refresh]);

  if (error) return <Empty>{error}</Empty>;
  if (!api) return <Empty>正在连接工作区…</Empty>;

  const pendingTasks = tasks.filter((t) => t.status === 'pending').length;

  return (
    <div className="app">
      {view.kind === 'settings' ? (
        <SettingsNav
          section={view.section}
          onSelect={(section) => setView({ kind: 'settings', section })}
          onBack={() =>
            setView({ kind: 'opportunity', id: opportunities[0]?.opportunity_id ?? null })
          }
        />
      ) : (
        <Sidebar
          opportunities={opportunities}
          selectedId={view.kind === 'opportunity' ? view.id : null}
          pendingTasks={pendingTasks}
          mock={mock}
          onSelect={(id) => setView({ kind: 'opportunity', id })}
          onManual={() => setView({ kind: 'manual' })}
          onSettings={() => setView({ kind: 'settings', section: 'capabilities' })}
          onNewRun={(mode) =>
            setNewRun({
              mode,
              opportunityId: view.kind === 'opportunity' ? view.id : null,
            })
          }
        />
      )}
      <main className="main">
        {view.kind === 'opportunity' &&
          (view.id ? (
            <OpportunityView
              key={view.id}
              api={api}
              opportunityId={view.id}
              initialTab={initial.tab}
              initialRunId={initial.runId}
              tasks={tasks}
              onManual={(taskId) => setView({ kind: 'manual', taskId })}
              onChanged={refresh}
            />
          ) : (
            <Empty>还没有机会。用“发现模式”开始第一轮调研。</Empty>
          ))}
        {view.kind === 'manual' && (
          <ManualView api={api} tasks={tasks} initialTaskId={view.taskId} onChanged={refresh} />
        )}
        {view.kind === 'settings' && <SettingsView api={api} section={view.section} mock={mock} />}
      </main>
      {newRun && (
        <NewRunDialog
          api={api}
          preset={newRun}
          opportunities={opportunities}
          onClose={() => setNewRun(null)}
          onOpenCapabilities={() => {
            setNewRun(null);
            setView({ kind: 'settings', section: 'capabilities' });
          }}
          onCreated={async (opportunityId) => {
            setNewRun(null);
            await refresh();
            if (opportunityId) setView({ kind: 'opportunity', id: opportunityId });
          }}
        />
      )}
    </div>
  );
}
