import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { SessionMeta } from '../../types';
import { useStore } from '../../store';
import { selectSortedProjects } from '../../store/projectsSlice';
import { tauri } from '../../lib/tauri';
import { buildSmartActions, clampIndex, type SmartActionItem } from '../../lib/smartActions';
import { matchesShortcut } from '../../lib/shortcuts';
import { getProjectColor } from '../../lib/projectColors';
import { formatRelative } from '../../lib/format';
import { ACTIVITY_SHORT_LABEL, ACTIVITY_TEXT } from '../../lib/activity';
import { PROVIDER_SHORT_LABEL } from '../../lib/providers';
import { Icon } from '../shared/Icon';
import { Kbd } from '../shared/Kbd';

type LoadStatus = 'loading' | 'ready' | 'error';

let cachedSessions: SessionMeta[] | null = null;
let latestRequest = 0;

export function resetSmartActionsCache(): void {
  cachedSessions = null;
  latestRequest = 0;
}

export function SmartActions() {
  const projects = useStore(useShallow(selectSortedProjects));
  const showProvider = useStore(s => s.enabledProviders.length > 1);
  const openSessionTab = useStore(s => s.openSessionTab);
  const openNewSessionTab = useStore(s => s.openNewSessionTab);
  const openTerminal = useStore(s => s.openTerminal);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [sessions, setSessions] = useState<SessionMeta[] | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  const focusBeforeOpen = useRef<HTMLElement | null>(null);

  const dismiss = () => {
    setOpen(false);
    const previous = focusBeforeOpen.current;
    focusBeforeOpen.current = null;
    if (previous?.isConnected) previous.focus();
  };

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useStore.getState().settingsOpen) return;
      if (!matchesShortcut(e, 'openSmartActions', useStore.getState().shortcutOverrides)) return;
      e.preventDefault();
      e.stopPropagation();
      if (openRef.current) {
        dismiss();
        return;
      }
      if (document.querySelector('[aria-modal="true"]')) return;
      const active = document.activeElement;
      focusBeforeOpen.current = active instanceof HTMLElement && active !== document.body ? active : null;
      setOpen(true);
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    setSessions(cachedSessions);
    setStatus(cachedSessions ? 'ready' : 'loading');
    inputRef.current?.focus();

    const request = ++latestRequest;
    tauri.listAllSessions().then(
      fresh => {
        if (request !== latestRequest) return;
        cachedSessions = fresh;
        setSessions(fresh);
        setStatus('ready');
      },
      err => {
        if (request !== latestRequest) return;
        console.error('[smartActions] listAllSessions failed', err);
        if (!cachedSessions) setStatus('error');
      },
    );
  }, [open]);

  useLayoutEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [index, query, sessions]);

  if (!open) return null;

  const list = buildSmartActions(projects, sessions ?? [], query);
  const selectedIndex = clampIndex(index, list.length);
  const selected: SmartActionItem | undefined = list[selectedIndex];

  const activate = (item: SmartActionItem, alternate: boolean) => {
    if (item.kind === 'session') {
      openSessionTab(item.project.id, item.session.id, item.session.title, item.session.provider);
    } else if (alternate) {
      openTerminal(item.project.id, { toggle: false });
    } else {
      openNewSessionTab(item.project.id);
    }
    focusBeforeOpen.current = null;
    setOpen(false);
  };

  const statusMessage =
    status === 'loading' ? 'Wczytywanie sesji…'
    : status === 'error' ? 'Nie udało się wczytać sesji'
    : list.length === 0 ? '— brak —'
    : null;

  return (
    <div
      data-testid="smart-actions-backdrop"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[15vh]"
      onMouseDown={dismiss}
    >
      <div
        role="dialog"
        aria-label="Inteligentne akcje"
        className="w-[620px] max-w-[90vw] max-h-[60vh] flex flex-col menu-panel p-0 overflow-hidden"
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border">
          <Icon name="search" className="w-[13px] h-[13px] text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => { setQuery(e.target.value); setIndex(0); }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault(); e.stopPropagation();
                setIndex(clampIndex(selectedIndex + 1, list.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault(); e.stopPropagation();
                setIndex(clampIndex(selectedIndex - 1, list.length));
              } else if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                if (selected) activate(selected, e.ctrlKey || e.metaKey);
              } else if (e.key === 'Escape') {
                e.preventDefault(); e.stopPropagation();
                dismiss();
              }
            }}
            aria-label="Szukaj sesji lub projektu"
            placeholder="Szukaj sesji lub projektu…"
            className="bg-transparent outline-none text-[13px] text-fg flex-1 placeholder:text-muted"
          />
        </div>
        <div className="overflow-y-auto scroll-thin py-1">
          {list.map((item, i) => {
            const color = getProjectColor(item.project);
            const isSelected = i === selectedIndex;
            return (
              <div
                key={item.key}
                ref={isSelected ? selectedRef : undefined}
                onMouseEnter={() => setIndex(i)}
                onMouseDown={e => { e.stopPropagation(); activate(item, false); }}
                className={`flex items-center gap-2 px-3 py-1.5 cursor-pointer select-none ${isSelected ? 'text-fg' : 'text-muted'}`}
                style={isSelected ? { backgroundColor: `${color}33` } : undefined}
              >
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
                <span className="w-[150px] shrink-0 text-[12px] truncate">{item.project.name}</span>
                {item.kind === 'newSession' ? (
                  <span className="flex-1 text-[12.5px] text-fg truncate">+ Nowa sesja</span>
                ) : (
                  <>
                    <span className="flex-1 text-[12.5px] truncate">{item.session.title}</span>
                    {item.session.activity !== 'idle' && (
                      <span className={`shrink-0 text-[11px] ${ACTIVITY_TEXT[item.session.activity]}`}>
                        {ACTIVITY_SHORT_LABEL[item.session.activity]}
                      </span>
                    )}
                    {showProvider && (
                      <span className="shrink-0 text-[11px] text-muted">{PROVIDER_SHORT_LABEL[item.session.provider]}</span>
                    )}
                    <span className="shrink-0 text-[11px] text-muted">{formatRelative(item.session.lastModified)}</span>
                  </>
                )}
              </div>
            );
          })}
          {statusMessage && (
            <div className="px-3 py-2 text-[12px] text-muted">{statusMessage}</div>
          )}
        </div>
        <div className="px-3 py-1.5 border-t border-border text-[10px] text-muted">
          <Kbd>Enter</Kbd> — otwórz · <Kbd>Ctrl+Enter</Kbd> — terminal · <Kbd>Esc</Kbd> — zamknij
        </div>
      </div>
    </div>
  );
}
