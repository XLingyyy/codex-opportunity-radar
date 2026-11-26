import { useEffect, useState } from 'react';
import { FolderOpen, FolderPlus, X } from 'lucide-react';
import type { RadarApi, WorkspaceInfo } from '@radar/contracts';
import { formatRelative } from './labels';
import { Logo } from './Sidebar';
import { Notice } from './ui';

/** Shown when no workspace is open. Paths only ever come from the main process. */
export function WorkspaceGate({
  api,
  onOpened,
}: {
  api: RadarApi;
  onOpened: (workspace: WorkspaceInfo) => void;
}) {
  const [recent, setRecent] = useState<WorkspaceInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listRecentWorkspaces().then(setRecent, () => setRecent([]));
  }, [api]);

  async function run(action: () => Promise<WorkspaceInfo | null>) {
    setBusy(true);
    setError(null);
    try {
      const opened = await action();
      if (opened) onOpened(opened);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function forget(id: string) {
    try {
      await api.forgetRecentWorkspace(id);
      setRecent((items) => items.filter((w) => w.workspace_id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="gate">
      <div className="gate-panel">
        <div className="brand">
          <Logo />
          机会雷达
        </div>
        <div className="page-head">
          <h1>打开或新建工作区</h1>
          <p>
            工作区是一个目录，保存调研事件、证据和决策记录，与应用本身分开存放。新建时请选择一个空目录。
          </p>
        </div>
        {error && <Notice tone="red">{error}</Notice>}
        <div className="gate-actions">
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() => run(() => api.createWorkspace())}
          >
            <FolderPlus size={16} />
            新建工作区
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={() => run(() => api.openWorkspace({ kind: 'dialog' }))}
          >
            <FolderOpen size={16} />
            打开已有工作区
          </button>
        </div>
        {recent.length > 0 && (
          <section className="card gate-recent">
            <header className="card-head">
              <h3>最近打开</h3>
            </header>
            <ul>
              {recent.map((w) => (
                <li key={w.workspace_id}>
                  <button
                    className="gate-item"
                    disabled={busy}
                    onClick={() =>
                      run(() => api.openWorkspace({ kind: 'recent', workspace_id: w.workspace_id }))
                    }
                  >
                    <span className="gate-name">{w.name}</span>
                    <span className="gate-path">{w.display_path}</span>
                    <span className="gate-time">{formatRelative(w.last_opened_at)}</span>
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`从最近列表移除 ${w.name}`}
                    title="从最近列表移除（不删除目录）"
                    disabled={busy}
                    onClick={() => forget(w.workspace_id)}
                  >
                    <X size={15} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
