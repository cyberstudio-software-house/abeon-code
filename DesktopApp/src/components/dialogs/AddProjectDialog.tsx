import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { tauri } from '../../lib/tauri';
import { formatTauriError } from '../../lib/errors';
import { useStore } from '../../store';
import { Segmented } from '../settings/controls';
import type { DetectedScript } from '../../types';

type Props = { onClose: () => void };
type Mode = 'new' | 'existing';

const LABEL_CLASS = 'block text-[10px] text-muted uppercase tracking-wider mb-1';

const MODE_OPTIONS: { value: Mode; label: string }[] = [
  { value: 'new', label: 'Nowy katalog' },
  { value: 'existing', label: 'Istniejący katalog' },
];

export function AddProjectDialog({ onClose }: Props) {
  const projectsBasePath = useStore(s => s.projectsBasePath);
  const addProject = useStore(s => s.addProject);
  const createProject = useStore(s => s.createProject);
  const openNewSessionTab = useStore(s => s.openNewSessionTab);
  const [mode, setMode] = useState<Mode>('new');
  const [location, setLocation] = useState(projectsBasePath);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [scripts, setScripts] = useState<DetectedScript[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelled = useRef(false);

  useEffect(() => {
    if (!path) { setScripts([]); return; }
    tauri.detectScripts(path).then(setScripts).catch(() => setScripts([]));
  }, [path]);

  const trimmedLocation = location.trim();
  const trimmedName = name.trim();
  const targetPath = trimmedLocation && trimmedName
    ? `${trimmedLocation.replace(/\/+$/, '')}/${trimmedName}`
    : null;

  const changeMode = (next: Mode) => {
    setMode(next);
    setError(null);
    if (next === 'existing' && !path.trim() && targetPath) setPath(targetPath);
  };

  const cancel = () => {
    cancelled.current = true;
    onClose();
  };

  const pickLocation = async () => {
    const sel = await open({
      directory: true,
      multiple: false,
      defaultPath: location || projectsBasePath || undefined,
    });
    if (typeof sel === 'string') setLocation(sel);
  };

  const pickFolder = async () => {
    const sel = await open({
      directory: true,
      multiple: false,
      defaultPath: projectsBasePath || undefined,
    });
    if (typeof sel === 'string') {
      setPath(sel);
      if (!name) setName(sel.split('/').pop() ?? sel);
    }
  };

  const toggle = (i: number) => {
    const next = new Set(selected);
    if (next.has(i)) next.delete(i); else next.add(i);
    setSelected(next);
  };

  const submitExisting = async () => {
    setError(null);
    try {
      const project = await addProject(name.trim(), path.trim());
      for (const i of selected) {
        const s = scripts[i];
        await tauri.addAction({
          projectId: project.id, label: s.label, command: s.command,
          workingDir: null, source: s.source, preCommand: null,
        });
      }
      onClose();
    } catch (e: unknown) {
      setError(formatTauriError(e));
    }
  };

  const submitNew = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const project = await createProject(trimmedLocation, trimmedName);
      if (cancelled.current) return;
      onClose();
      openNewSessionTab(project.id);
    } catch (e: unknown) {
      if (cancelled.current) return;
      setError(formatTauriError(e));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop">
      <div role="dialog" aria-modal="true" aria-labelledby="add-project-title" className="dialog-panel p-5 w-[520px] max-h-[80vh] overflow-auto">
        <h2 id="add-project-title" className="text-[14px] font-semibold mb-3">Dodaj projekt</h2>
        <div className="mb-4">
          <Segmented value={mode} options={MODE_OPTIONS} onChange={changeMode} labelledBy="add-project-title" />
        </div>

        {mode === 'new' ? (
          <>
            <label htmlFor="add-project-location" className={LABEL_CLASS}>Lokalizacja</label>
            <div className="flex gap-2 mb-3">
              <input id="add-project-location" value={location} onChange={e => setLocation(e.target.value)}
                className="field flex-1" />
              <button onClick={pickLocation} className="btn-secondary">Wybierz…</button>
            </div>
            <label htmlFor="add-project-name" className={LABEL_CLASS}>Nazwa</label>
            <input id="add-project-name" value={name} onChange={e => setName(e.target.value)}
              className="field mb-2" />
            <div className="text-[11px] text-muted font-mono break-all min-h-[16px] mb-4">
              {targetPath && `Zostanie utworzony: ${targetPath}`}
            </div>
          </>
        ) : (
          <>
            <label htmlFor="add-project-path" className={LABEL_CLASS}>Ścieżka</label>
            <div className="flex gap-2 mb-3">
              <input id="add-project-path" value={path} onChange={e => setPath(e.target.value)}
                className="field flex-1" />
              <button onClick={pickFolder} className="btn-secondary">Wybierz…</button>
            </div>
            <label htmlFor="add-project-name" className={LABEL_CLASS}>Nazwa</label>
            <input id="add-project-name" value={name} onChange={e => setName(e.target.value)}
              className="field mb-4" />

            {scripts.length > 0 && (
              <>
                <div className="text-[11px] text-muted mb-2">Wykryte skrypty — wybierz, które dodać jako akcje:</div>
                <div className="space-y-0.5 mb-4 max-h-64 overflow-auto border border-border p-2">
                  {scripts.map((s, i) => (
                    <label key={`${s.source}-${s.label}-${i}`} className="flex items-center gap-2 py-1 cursor-pointer hover:bg-bg-elev-2 px-1">
                      <input type="checkbox" checked={selected.has(i)} onChange={() => toggle(i)} />
                      <span className="text-[10px] text-muted uppercase w-16">{s.source}</span>
                      <span className="font-mono text-[11px]">{s.label}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {error && <div className="text-danger text-[13px] mb-3">{error}</div>}
        <div className="flex justify-end gap-2">
          <button onClick={cancel} className="btn-secondary">Anuluj</button>
          {mode === 'new' ? (
            <button onClick={submitNew}
              className="btn-primary"
              disabled={busy || !trimmedLocation || !trimmedName}>Utwórz i otwórz sesję</button>
          ) : (
            <button onClick={submitExisting}
              className="btn-primary"
              disabled={!trimmedName || !path.trim()}>Dodaj</button>
          )}
        </div>
      </div>
    </div>
  );
}
