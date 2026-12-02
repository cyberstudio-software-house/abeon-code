import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useStore } from '../../store';
import { tauri } from '../../lib/tauri';
import { formatTauriError } from '../../lib/errors';
import { fileName, formatFileSize } from '../../lib/fileText';
import type { FilePreviewResponse } from '../../types';
import { Markdown } from '../history/Markdown';
import { Icon } from '../shared/Icon';

type Props = {
  projectId: number | null;
  path: string;
  onClose: () => void;
};

type PreviewState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | { status: 'ready'; file: FilePreviewResponse };

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'not_found';
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="grid h-full place-items-center px-6 text-center text-[13px] text-muted">{children}</div>;
}

function PreviewBody({ file }: { file: FilePreviewResponse }) {
  switch (file.kind) {
    case 'image':
      return (
        <div className="flex h-full min-h-0 items-center justify-center overflow-hidden p-4">
          <img src={file.data_url} alt={fileName(file.path)} className="max-h-full max-w-full object-contain" />
        </div>
      );
    case 'text':
      return (
        <div className="h-full overflow-auto px-8 py-6">
          <div className="mx-auto max-w-[80ch] text-[14px] leading-relaxed">
            <Markdown text={file.content} />
          </div>
        </div>
      );
    case 'tooLarge':
      return <Centered>{`Plik jest za duży, aby go pokazać (${formatFileSize(file.size)})`}</Centered>;
    case 'binary':
      return <Centered>{`Plik binarny (${formatFileSize(file.size)})`}</Centered>;
  }
}

export function FilePreviewDialog({ projectId, path, onClose }: Props) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  const projectPath = useStore(s => projectId == null ? '' : s.projects.find(p => p.id === projectId)?.path ?? '');
  const openFileTab = useStore(s => s.openFileTab);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    tauri.readPreviewFile(projectId, path).then(
      file => {
        if (!cancelled) setState({ status: 'ready', file });
      },
      error => {
        if (cancelled) return;
        setState(isNotFound(error) ? { status: 'missing' } : { status: 'error', message: formatTauriError(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, path]);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  const file = state.status === 'ready' ? state.file : null;
  const shownPath = file?.path ?? path;
  const title = fileName(shownPath);
  const tabPath = file && projectId != null ? file.project_path : null;

  const openInTab = () => {
    if (tabPath == null || projectId == null) return;
    openFileTab(projectId, tabPath);
    onClose();
  };

  const openInEditor = () => {
    if (!file) return;
    tauri.openInEditor(projectPath, file.path).catch(() => toast.error('Nie udało się otworzyć edytora'));
  };

  return (
    <div
      className="dialog-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="dialog-panel flex h-[86vh] w-[1100px] max-w-[92vw] flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[13px] font-semibold text-fg-strong">{title}</h2>
            <p className="truncate text-[11px] text-muted" title={shownPath}>{shownPath}</p>
          </div>
          {tabPath != null && (
            <button type="button" className="btn-secondary shrink-0" onClick={openInTab}>Otwórz w zakładce</button>
          )}
          {file && (
            <button type="button" className="btn-secondary shrink-0" onClick={openInEditor}>Otwórz w edytorze</button>
          )}
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-icon hover:bg-track hover:text-fg-strong"
          >
            <Icon name="close" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </div>
        <div className="min-h-0 flex-1 bg-bg">
          {state.status === 'loading' && <Centered>Wczytywanie…</Centered>}
          {state.status === 'missing' && (
            <Centered>
              <div className="flex flex-col items-center gap-2">
                <span className="text-fg-secondary">Plik już nie istnieje</span>
                <span className="text-[12px]">Pliki tymczasowe sesji, np. wklejone obrazki, są usuwane po jej zamknięciu.</span>
              </div>
            </Centered>
          )}
          {state.status === 'error' && (
            <Centered>
              <div className="flex flex-col items-center gap-2">
                <span className="text-fg-secondary">Nie udało się otworzyć pliku</span>
                <span className="max-w-[60ch] break-words text-[12px]">{state.message}</span>
              </div>
            </Centered>
          )}
          {file && <PreviewBody file={file} />}
        </div>
      </div>
    </div>
  );
}
