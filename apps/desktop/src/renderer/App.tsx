import { useCallback, useEffect, useState } from 'react';
import type { ManualTaskView, Opportunity, RadarApi, WorkspaceInfo } from '@radar/contracts';
import { loadApi } from './api';
import { Sidebar } from './Sidebar';
import { OpportunityView } from './OpportunityView';
import { NewRunDialog, type NewRunPreset } from './NewRunDialog';
import { SettingsNav, SettingsView, type SettingsSection } from './SettingsView';
import { ManualView } from './ManualView';
import { WorkspaceGate } from './WorkspaceGate';
import { Empty } from './ui';
import type { TabId } from './OpportunityView';

export type View =
  | { kind: 'opportunity'; id: string | null }
  | { kind: 'manual'; taskId?: string }
  | { kind: 'settings'; section: SettingsSection };

/** Deep links: #manual, #settings/capabilities, #op/<id>/<tab>/<runId> (id may be the short code). */
type Initial = {
  view: View;
  tab?: TabId;
  runId?: string;
  opRef?: string;
  openNew?: boolean;
};
function viewFromHash(): Initial {
  const [kind, a, b, c] = decodeURIComponent(window.location.hash.replace(/^#\/?/, '')).split('/');
  if (kind === 'new') return { view: { kind: 'opportunity', id: null }, openNew: true };
  if (kind === 'manual') return { view: { kind: 'manual', taskId: a } };
  if (kind === 'settings')
    return { view: { kind: 'settings', section: (a as SettingsSection) || 'capabilities' } };
  if (kind === 'op' && a)
    return { view: { kind: 'opportunity', id: null }, opRef: a, tab: b as TabId, runId: c };
  return { view: { kind: 'opportunity', id: null } };
}

export type WorkspaceAction =
  { kind: 'recent'; workspace_id: string } | { kind: 'dialog' } | { kind: 'create' };

export function App() {
  const [api, setApi] = useState<RadarApi | null>(null);
  const [mock, setMock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // undefined while loading; null when no workspace is open.
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null | undefined>(undefined);
  const [recent, setRecent] = useState<WorkspaceInfo[]>([]);
  const [switchError, setSwitchError] = useState<string | null>(null);
  // Deep links apply to the first workspace shown only.
  const [initial, setInitial] = useState<Initial>(viewFromHash);

  useEffect(() => {
    loadApi()
      .then(async (h) => {
        setMock(h.mock);
        setWorkspace(await h.api.getWorkspace());
        setApi(h.api);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    if (!api || !workspace) return;
    api.listRecentWorkspaces().then(setRecent, () => setRecent([]));
  }, [api, workspace]);

  const opened = useCallback(
    (next: WorkspaceInfo) => {
      setSwitchError(null);
      if (workspace && workspace.workspace_id !== next.workspace_id) {
        window.location.hash = '';
        setInitial({ view: { kind: 'opportunity', id: null } });
      }
      setWorkspace(next);
    },
    [workspace],
  );

  const switchWorkspace = useCallback(
    async (action: WorkspaceAction) => {
      if (!api) return;
      setSwitchError(null);
      try {
        const next =
          action.kind === 'create' ? await api.createWorkspace() : await api.openWorkspace(action);
        if (next) opened(next);
      } catch (e) {
        setSwitchError(e instanceof Error ? e.message : String(e));
      }
    },
    [api, opened],
  );

  if (error) return <Empty>{error}</Empty>;
  if (!api || workspace === undefined) return <Empty>正在连接工作区…</Empty>;
  if (!workspace) return <WorkspaceGate api={api} onOpened={opened} />;
  return (
    <Workbench
      key={workspace.workspace_id}
      api={api}
      mock={mock}
      initial={initial}
      workspace={workspace}
      recent={recent}
      switchError={switchError}
      onSwitch={switchWorkspace}
    />
  );
}

function Workbench({
  api,
  mock,
  initial,
  workspace,
  recent,
  switchError,
  onSwitch,
}: {
  api: RadarApi;
  mock: boolean;
  initial: Initial;
  workspace: WorkspaceInfo;
  recent: WorkspaceInfo[];
  switchError: string | null;
  onSwitch: (action: WorkspaceAction) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [tasks, setTasks] = useState<ManualTaskView[]>([]);
  const [view, setView] = useState<View>(initial.view);
  const [newRun, setNewRun] = useState<NewRunPreset | null>(
    initial.openNew ? { mode: 'deep_dive', opportunityId: null } : null,
  );

  const refresh = useCallback(async () => {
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
          workspace={workspace}
          recent={recent}
          switchError={switchError}
          onSwitch={onSwitch}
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
              onOpenOpportunity={async (id) => {
                await refresh();
                setView({ kind: 'opportunity', id });
              }}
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
