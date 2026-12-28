import { create } from 'zustand';
import {
  clampSupervisorGrace, clampSupervisorPresence, createSettingsSlice, isSessionRestoreMode, isSupervisorLevel,
  type SessionRestoreMode, type SettingsSlice,
} from './settingsSlice';
import { createSupervisorSlice, type SupervisorSlice } from './supervisorSlice';
import { createProjectsSlice, type ProjectsSlice } from './projectsSlice';
import { createSessionsSlice, type SessionsSlice } from './sessionsSlice';
import { createTabsSlice, type TabsSlice } from './tabsSlice';
import { createActionsSlice, type ActionsSlice } from './actionsSlice';
import { createGitSlice, type GitSlice } from './gitSlice';
import { createClickUpSlice, type ClickUpSlice } from './clickupSlice';
import { createDeploySlice, type DeploySlice } from './deploySlice';
import { createPanesSlice, ROOT_PANE_ID, type PanesSlice } from './panesSlice';
import { createNotesSlice, type NotesSlice } from './notesSlice';
import { createFilesSlice, dirtyFileTabIds, type FilesSlice } from './filesSlice';
import { createTerminalDrawersSlice, type TerminalDrawersSlice } from './terminalDrawersSlice';
import {
  clampTerminalFontSize, isTerminalColors, isTerminalCursorStyle, isTerminalFontId, isTerminalLineHeight,
  isTerminalPaletteId, type TerminalColors, type TerminalCursorStyle, type TerminalFontId,
  type TerminalLineHeight, type TerminalPaletteId,
} from '../lib/terminalAppearance';
import { DRAWER_MAX_SIZE, DRAWER_MIN_SIZE } from '../lib/drawerGeometry';
import { collapseEmpty, createLeaf, leaves, mapLeaves, reconcilePanes, type PaneNode } from '../lib/paneTree';
import { tauri } from '../lib/tauri';
import { parseWindowMode } from '../lib/windowMode';
import { processManager } from '../lib/processManager';
import { sessionTabFromMode, tabsFromGroupMode } from './tabsSlice';
import { applyTheme } from '../styles/theme';

const windowMode = parseWindowMode(window.location.search);

// Guard on the raw `view` param, not on the parsed mode: a payload we failed to
// parse must still never write the main window's tabs or settings.
const isDetachedWindow = new URLSearchParams(window.location.search).has('view');
import type { Provider, SupervisorLevel } from '../types';
import { isProvider } from '../lib/providers';
import { migrateClaudeModelSettings } from '../lib/models';

export type AppState = SettingsSlice & ProjectsSlice & SessionsSlice & TabsSlice & ActionsSlice & GitSlice & ClickUpSlice & DeploySlice & PanesSlice & TerminalDrawersSlice & SupervisorSlice & NotesSlice & FilesSlice;

export const useStore = create<AppState>()((...a) => ({
  ...createSettingsSlice(...a),
  ...createProjectsSlice(...a),
  ...createSessionsSlice(...a),
  ...createTabsSlice(...a),
  ...createActionsSlice(...a),
  ...createGitSlice(...a),
  ...createClickUpSlice(...a),
  ...createDeploySlice(...a),
  ...createPanesSlice(...a),
  ...createTerminalDrawersSlice(...a),
  ...createSupervisorSlice(...a),
  ...createNotesSlice(...a),
  ...createFilesSlice(...a),
}));

const PERSIST_KEY = 'abeoncode.settings';
const TABS_PERSIST_KEY = 'abeoncode.tabs';

type Persisted = {
  theme?: 'dark' | 'light' | 'system';
  leftWidth?: number;
  rightWidth?: number;
  displayName?: string;
  defaultModelId?: string;
  titleGenModelId?: string;
  modelEfforts?: Record<string, string>;
  customModels?: unknown[];
  projectsBasePath?: string;
  skipPermissions?: boolean;
  remoteBridgeEnabled?: boolean;
  allowRemoteSpawn?: boolean;
  cloudServiceUrl?: string;
  sortMode?: 'manual' | 'alpha' | 'activity';
  shellPath?: string;
  editorPath?: string;
  shortcutOverrides?: Record<string, string>;
  historyViewMode?: 'communication' | 'full';
  sessionRestoreMode?: SessionRestoreMode;
  terminalDrawerSize?: number;
  terminalFontId?: TerminalFontId;
  terminalFontSize?: number;
  terminalLineHeight?: TerminalLineHeight;
  terminalPaletteId?: TerminalPaletteId;
  terminalCustomPalette?: TerminalColors;
  terminalCursorStyle?: TerminalCursorStyle;
  terminalCursorBlink?: boolean;
  notificationsEnabled?: boolean;
  huddleEnabled?: boolean;
  notificationTrigger?: 'turnEnd' | 'questionsOnly' | 'both';
  showActiveSessions?: boolean;
  enabledProviders?: Provider[];
  codexModelId?: string;
  codexTitleGenModelId?: string;
  codexCustomModels?: string[];
  opencodeModelId?: string;
  opencodeTitleGenModelId?: string;
  opencodeCustomModels?: string[];
  supervisorLevel?: SupervisorLevel;
  supervisorGraceSeconds?: number;
  supervisorPresenceMinutes?: number;
  supervisorModelId?: string;
  supervisorExtraRules?: string[];
  supervisorDiscordEnabled?: boolean;
  supervisorDiscordMuteWhenPresent?: boolean;
};

const PERSISTED_KEYS = [
  'theme', 'leftWidth', 'rightWidth', 'displayName',
  'defaultModelId', 'titleGenModelId', 'modelEfforts', 'customModels',
  'projectsBasePath', 'skipPermissions',
  'remoteBridgeEnabled', 'allowRemoteSpawn', 'cloudServiceUrl',
  'sortMode',
  'shellPath',
  'editorPath',
  'shortcutOverrides',
  'historyViewMode',
  'sessionRestoreMode',
  'terminalDrawerSize',
  'terminalFontId',
  'terminalFontSize',
  'terminalLineHeight',
  'terminalPaletteId',
  'terminalCustomPalette',
  'terminalCursorStyle',
  'terminalCursorBlink',
  'notificationsEnabled',
  'huddleEnabled',
  'notificationTrigger',
  'showActiveSessions',
  'enabledProviders',
  'codexModelId',
  'codexTitleGenModelId',
  'codexCustomModels',
  'opencodeModelId',
  'opencodeTitleGenModelId',
  'opencodeCustomModels',
  'supervisorLevel',
  'supervisorGraceSeconds',
  'supervisorPresenceMinutes',
  'supervisorModelId',
  'supervisorExtraRules',
  'supervisorDiscordEnabled',
  'supervisorDiscordMuteWhenPresent',
] as const satisfies readonly (keyof Persisted)[];

type PersistedKey = typeof PERSISTED_KEYS[number];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function pickPersistedFields(state: AppState): Persisted {
  return {
    theme: state.theme,
    leftWidth: state.leftWidth,
    rightWidth: state.rightWidth,
    displayName: state.displayName,
    defaultModelId: state.defaultModelId,
    titleGenModelId: state.titleGenModelId,
    modelEfforts: state.modelEfforts,
    customModels: state.customModels,
    projectsBasePath: state.projectsBasePath,
    skipPermissions: state.skipPermissions,
    remoteBridgeEnabled: state.remoteBridgeEnabled,
    allowRemoteSpawn: state.allowRemoteSpawn,
    cloudServiceUrl: state.cloudServiceUrl,
    sortMode: state.sortMode,
    shellPath: state.shellPath,
    editorPath: state.editorPath,
    shortcutOverrides: state.shortcutOverrides,
    historyViewMode: state.historyViewMode,
    sessionRestoreMode: state.sessionRestoreMode,
    terminalDrawerSize: state.terminalDrawerSize,
    terminalFontId: state.terminalFontId,
    terminalFontSize: state.terminalFontSize,
    terminalLineHeight: state.terminalLineHeight,
    terminalPaletteId: state.terminalPaletteId,
    terminalCustomPalette: state.terminalCustomPalette ?? undefined,
    terminalCursorStyle: state.terminalCursorStyle,
    terminalCursorBlink: state.terminalCursorBlink,
    notificationsEnabled: state.notificationsEnabled,
    huddleEnabled: state.huddleEnabled,
    notificationTrigger: state.notificationTrigger,
    showActiveSessions: state.showActiveSessions,
    enabledProviders: state.enabledProviders,
    codexModelId: state.codexModelId,
    codexTitleGenModelId: state.codexTitleGenModelId,
    codexCustomModels: state.codexCustomModels,
    opencodeModelId: state.opencodeModelId,
    opencodeTitleGenModelId: state.opencodeTitleGenModelId,
    opencodeCustomModels: state.opencodeCustomModels,
    supervisorLevel: state.supervisorLevel,
    supervisorGraceSeconds: state.supervisorGraceSeconds,
    supervisorPresenceMinutes: state.supervisorPresenceMinutes,
    supervisorModelId: state.supervisorModelId,
    supervisorExtraRules: state.supervisorExtraRules,
    supervisorDiscordEnabled: state.supervisorDiscordEnabled,
    supervisorDiscordMuteWhenPresent: state.supervisorDiscordMuteWhenPresent,
  };
}

function serializeValue(key: PersistedKey, value: unknown): string {
  if (value === undefined || value === null) return '';
  switch (key) {
    case 'leftWidth':
    case 'rightWidth':
    case 'terminalDrawerSize':
    case 'terminalFontSize':
    case 'terminalLineHeight':
    case 'supervisorGraceSeconds':
    case 'supervisorPresenceMinutes':
      return String(value as number);
    case 'skipPermissions':
    case 'remoteBridgeEnabled':
    case 'allowRemoteSpawn':
    case 'notificationsEnabled':
    case 'huddleEnabled':
    case 'showActiveSessions':
    case 'supervisorDiscordEnabled':
    case 'supervisorDiscordMuteWhenPresent':
    case 'terminalCursorBlink':
      return value ? 'true' : 'false';
    case 'modelEfforts':
    case 'customModels':
    case 'shortcutOverrides':
    case 'enabledProviders':
    case 'codexCustomModels':
    case 'opencodeCustomModels':
    case 'supervisorExtraRules':
    case 'terminalCustomPalette':
      return JSON.stringify(value);
    default:
      return String(value);
  }
}

function deserializeValue(key: PersistedKey, raw: string): unknown {
  if (key === 'defaultModelId' || key === 'titleGenModelId' || key === 'supervisorModelId') return raw;
  if (raw === '') return undefined;
  switch (key) {
    case 'leftWidth':
      return clamp(Number(raw), 200, 420);
    case 'rightWidth':
      return clamp(Number(raw), 220, 480);
    case 'terminalDrawerSize':
      return clamp(Number(raw), DRAWER_MIN_SIZE, DRAWER_MAX_SIZE);
    case 'terminalFontSize': {
      const size = Number(raw);
      return Number.isFinite(size) ? clampTerminalFontSize(size) : undefined;
    }
    case 'terminalLineHeight': {
      const lineHeight = Number(raw);
      return isTerminalLineHeight(lineHeight) ? lineHeight : undefined;
    }
    case 'terminalFontId':
      return isTerminalFontId(raw) ? raw : undefined;
    case 'terminalPaletteId':
      return isTerminalPaletteId(raw) ? raw : undefined;
    case 'terminalCursorStyle':
      return isTerminalCursorStyle(raw) ? raw : undefined;
    case 'terminalCustomPalette': {
      try {
        const colors: unknown = JSON.parse(raw);
        return isTerminalColors(colors) ? colors : undefined;
      } catch { return undefined; }
    }
    case 'supervisorGraceSeconds': {
      const grace = Number(raw);
      return Number.isFinite(grace) ? clampSupervisorGrace(grace) : undefined;
    }
    case 'supervisorPresenceMinutes': {
      const minutes = Number(raw);
      return Number.isFinite(minutes) ? clampSupervisorPresence(minutes) : undefined;
    }
    case 'skipPermissions':
    case 'remoteBridgeEnabled':
    case 'allowRemoteSpawn':
    case 'notificationsEnabled':
    case 'huddleEnabled':
    case 'showActiveSessions':
    case 'supervisorDiscordEnabled':
    case 'supervisorDiscordMuteWhenPresent':
    case 'terminalCursorBlink':
      return raw === 'true';
    case 'modelEfforts':
    case 'customModels':
    case 'shortcutOverrides':
    case 'enabledProviders':
    case 'codexCustomModels':
    case 'opencodeCustomModels':
    case 'supervisorExtraRules':
      try { return JSON.parse(raw); } catch { return undefined; }
    default:
      return raw;
  }
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v as object).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}

function diffKeys(prev: Persisted, next: Persisted): PersistedKey[] {
  return PERSISTED_KEYS.filter(k => stableStringify(prev[k]) !== stableStringify(next[k]));
}

function applyPersistedToState(p: Persisted) {
  const patch: Partial<AppState> = {};
  if (p.theme !== undefined) patch.theme = p.theme;
  if (typeof p.leftWidth === 'number') patch.leftWidth = clamp(p.leftWidth, 200, 420);
  if (typeof p.rightWidth === 'number') patch.rightWidth = clamp(p.rightWidth, 220, 480);
  if (p.displayName) patch.displayName = p.displayName;
  if (typeof p.defaultModelId === 'string') patch.defaultModelId = p.defaultModelId;
  if (typeof p.titleGenModelId === 'string') patch.titleGenModelId = p.titleGenModelId;
  if (p.modelEfforts && typeof p.modelEfforts === 'object') patch.modelEfforts = p.modelEfforts;
  if (Array.isArray(p.customModels)) patch.customModels = p.customModels as AppState['customModels'];
  if (p.projectsBasePath) patch.projectsBasePath = p.projectsBasePath;
  if (p.skipPermissions !== undefined) patch.skipPermissions = p.skipPermissions;
  if (p.remoteBridgeEnabled !== undefined) patch.remoteBridgeEnabled = p.remoteBridgeEnabled;
  if (p.allowRemoteSpawn !== undefined) patch.allowRemoteSpawn = p.allowRemoteSpawn;
  if (typeof p.cloudServiceUrl === 'string') patch.cloudServiceUrl = p.cloudServiceUrl;
  if (p.sortMode === 'manual' || p.sortMode === 'alpha' || p.sortMode === 'activity') {
    patch.sortMode = p.sortMode;
  }
  if (typeof p.shellPath === 'string') patch.shellPath = p.shellPath;
  if (typeof p.editorPath === 'string') patch.editorPath = p.editorPath;
  if (p.shortcutOverrides && typeof p.shortcutOverrides === 'object') {
    patch.shortcutOverrides = p.shortcutOverrides as Record<string, string>;
  }
  if (p.historyViewMode === 'communication' || p.historyViewMode === 'full') {
    patch.historyViewMode = p.historyViewMode;
  }
  if (isSessionRestoreMode(p.sessionRestoreMode)) patch.sessionRestoreMode = p.sessionRestoreMode;
  if (typeof p.terminalDrawerSize === 'number' && Number.isFinite(p.terminalDrawerSize)) {
    patch.terminalDrawerSize = clamp(p.terminalDrawerSize, DRAWER_MIN_SIZE, DRAWER_MAX_SIZE);
  }
  if (isTerminalFontId(p.terminalFontId)) patch.terminalFontId = p.terminalFontId;
  if (typeof p.terminalFontSize === 'number' && Number.isFinite(p.terminalFontSize)) {
    patch.terminalFontSize = clampTerminalFontSize(p.terminalFontSize);
  }
  if (isTerminalLineHeight(p.terminalLineHeight)) patch.terminalLineHeight = p.terminalLineHeight;
  if (isTerminalPaletteId(p.terminalPaletteId)) patch.terminalPaletteId = p.terminalPaletteId;
  if (isTerminalColors(p.terminalCustomPalette)) patch.terminalCustomPalette = p.terminalCustomPalette;
  if (isTerminalCursorStyle(p.terminalCursorStyle)) patch.terminalCursorStyle = p.terminalCursorStyle;
  if (typeof p.terminalCursorBlink === 'boolean') patch.terminalCursorBlink = p.terminalCursorBlink;
  if (p.notificationsEnabled !== undefined) patch.notificationsEnabled = p.notificationsEnabled;
  if (typeof p.huddleEnabled === 'boolean') patch.huddleEnabled = p.huddleEnabled;
  if (p.showActiveSessions !== undefined) patch.showActiveSessions = p.showActiveSessions;
  if (p.notificationTrigger === 'turnEnd' || p.notificationTrigger === 'questionsOnly' || p.notificationTrigger === 'both') {
    patch.notificationTrigger = p.notificationTrigger;
  }
  if (Array.isArray(p.enabledProviders)) {
    const valid = p.enabledProviders.filter(isProvider);
    if (valid.length > 0) patch.enabledProviders = valid;
  }
  if (typeof p.codexModelId === 'string') patch.codexModelId = p.codexModelId;
  if (typeof p.codexTitleGenModelId === 'string') patch.codexTitleGenModelId = p.codexTitleGenModelId;
  if (Array.isArray(p.codexCustomModels)) {
    patch.codexCustomModels = p.codexCustomModels.filter((x): x is string => typeof x === 'string');
  }
  if (typeof p.opencodeModelId === 'string') patch.opencodeModelId = p.opencodeModelId;
  if (typeof p.opencodeTitleGenModelId === 'string') patch.opencodeTitleGenModelId = p.opencodeTitleGenModelId;
  if (Array.isArray(p.opencodeCustomModels)) {
    patch.opencodeCustomModels = p.opencodeCustomModels.filter((x): x is string => typeof x === 'string');
  }
  if (isSupervisorLevel(p.supervisorLevel)) patch.supervisorLevel = p.supervisorLevel;
  if (typeof p.supervisorGraceSeconds === 'number' && Number.isFinite(p.supervisorGraceSeconds)) {
    patch.supervisorGraceSeconds = clampSupervisorGrace(p.supervisorGraceSeconds);
  }
  if (typeof p.supervisorPresenceMinutes === 'number' && Number.isFinite(p.supervisorPresenceMinutes)) {
    patch.supervisorPresenceMinutes = clampSupervisorPresence(p.supervisorPresenceMinutes);
  }
  if (typeof p.supervisorModelId === 'string') patch.supervisorModelId = p.supervisorModelId;
  if (typeof p.supervisorDiscordEnabled === 'boolean') patch.supervisorDiscordEnabled = p.supervisorDiscordEnabled;
  if (typeof p.supervisorDiscordMuteWhenPresent === 'boolean') {
    patch.supervisorDiscordMuteWhenPresent = p.supervisorDiscordMuteWhenPresent;
  }
  if (Array.isArray(p.supervisorExtraRules)) {
    patch.supervisorExtraRules = p.supervisorExtraRules.filter((x): x is string => typeof x === 'string');
  }
  if (Object.keys(patch).length > 0) useStore.setState(patch);
}

export function migratePersisted(p: Persisted, fallbackCustomModels: unknown[]): Persisted {
  const { defaultModelId, titleGenModelId, modelEfforts, customModels, ...rest } = p;
  const migrated = migrateClaudeModelSettings({
    defaultModelId,
    titleGenModelId,
    modelEfforts,
    customModels: customModels ?? fallbackCustomModels,
  });
  const out: Persisted = { ...rest };
  if (migrated.defaultModelId !== undefined) out.defaultModelId = migrated.defaultModelId;
  if (migrated.titleGenModelId !== undefined) out.titleGenModelId = migrated.titleGenModelId;
  if (migrated.modelEfforts !== undefined) out.modelEfforts = migrated.modelEfforts;
  if (customModels !== undefined && migrated.customModels !== undefined) out.customModels = migrated.customModels;
  return out;
}

function loadFromLocalStorage(): Persisted {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    return raw ? JSON.parse(raw) as Persisted : {};
  } catch {
    return {};
  }
}

function writeLocalStorage(snapshot: Persisted) {
  try {
    localStorage.setItem(PERSIST_KEY, JSON.stringify(snapshot));
  } catch {
    /* storage full or unavailable */
  }
}

// --- Tab persistence (localStorage only) ---

type PersistedTab = {
  kind: 'session';
  id: string;
  projectId: number;
  sessionId: string;
  linkedSessionId?: string;
  title: string;
  provider?: Provider;
  live?: boolean;
};

type PersistedTabs = {
  tabs: PersistedTab[];
  activeTabId: string | null;
  layout?: unknown;
  focusedPaneId?: unknown;
};

// Drops malformed entries and orphaned `new-` placeholders that were never linked
// to a real session — those point at no file on disk and would render as an error tab.
export function sanitizeRestoredTabs(tabs: PersistedTab[]): PersistedTab[] {
  return tabs
    .filter(
      (t): t is PersistedTab =>
        t.kind === 'session'
        && typeof t.id === 'string'
        && typeof t.sessionId === 'string'
        && !(t.sessionId.startsWith('new-') && !t.linkedSessionId),
    )
    .map(t => t.provider !== undefined && !isProvider(t.provider) ? { ...t, provider: undefined } : t);
}

function pruneLeavesToTabs(layout: PaneNode, keep: Set<string>): PaneNode {
  return mapLeaves(layout, leaf => {
    const tabIds = leaf.tabIds.filter(id => keep.has(id));
    if (tabIds.length === leaf.tabIds.length) return leaf;
    const activeTabId = leaf.activeTabId !== null && tabIds.includes(leaf.activeTabId)
      ? leaf.activeTabId
      : (tabIds[tabIds.length - 1] ?? null);
    return { ...leaf, tabIds, activeTabId };
  });
}

function isPaneNode(raw: unknown): raw is PaneNode {
  if (!raw || typeof raw !== 'object') return false;
  const node = raw as Record<string, unknown>;
  if (node.kind === 'leaf') {
    return typeof node.id === 'string'
      && Array.isArray(node.tabIds)
      && node.tabIds.every(id => typeof id === 'string')
      && (node.activeTabId === null || typeof node.activeTabId === 'string');
  }
  if (node.kind !== 'split') return false;
  return typeof node.id === 'string'
    && (node.dir === 'row' || node.dir === 'col')
    && Array.isArray(node.sizes)
    && node.sizes.every(s => typeof s === 'number' && s > 0)
    // Sizes are fractions of the pane rect; a sum other than 1 would push panes off-screen.
    && Math.abs((node.sizes as number[]).reduce((a, b) => a + b, 0) - 1) < 1e-6
    && Array.isArray(node.children)
    && node.children.length >= 2
    && node.children.length === node.sizes.length
    && node.children.every(isPaneNode);
}

// Any deviation from a well-formed tree degrades to one root leaf holding every
// tab: losing the arrangement is acceptable, losing a tab is not.
export function sanitizeRestoredLayout(
  raw: unknown,
  tabIds: string[],
  focusedPaneId: unknown,
): { layout: PaneNode; focusedPaneId: string } {
  const fallback = {
    layout: createLeaf(ROOT_PANE_ID, tabIds, tabIds[tabIds.length - 1] ?? null),
    focusedPaneId: ROOT_PANE_ID,
  };
  if (!isPaneNode(raw)) return fallback;

  const pruned = pruneLeavesToTabs(raw, new Set(tabIds));
  const placedTabs = leaves(pruned).flatMap(l => l.tabIds);
  const placed = new Set(placedTabs);
  if (placed.size !== placedTabs.length) return fallback;
  if (tabIds.some(id => !placed.has(id))) return fallback;

  const ids = leaves(pruned).map(l => l.id);
  if (new Set(ids).size !== ids.length) return fallback;

  const focus = typeof focusedPaneId === 'string' && ids.includes(focusedPaneId) ? focusedPaneId : ids[0];
  const collapsed = collapseEmpty(pruned, focus);
  return { layout: collapsed.root, focusedPaneId: collapsed.focusedPaneId };
}

function loadTabsFromLocalStorage(): PersistedTabs | null {
  try {
    const raw = localStorage.getItem(TABS_PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedTabs;
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs = sanitizeRestoredTabs(parsed.tabs);
    const activeTabId = tabs.some(t => t.id === parsed.activeTabId)
      ? parsed.activeTabId
      : (tabs[tabs.length - 1]?.id ?? null);
    return { tabs, activeTabId, layout: parsed.layout, focusedPaneId: parsed.focusedPaneId };
  } catch {
    return null;
  }
}

function writeTabsToLocalStorage(state: AppState) {
  const pendingResume = new Set(state.pendingResumeTabIds);
  const sessionTabs: PersistedTab[] = state.tabs
    .filter((t): t is Extract<typeof t, { kind: 'session' }> => t.kind === 'session')
    .map(t => ({
      kind: 'session' as const,
      id: t.id,
      projectId: t.projectId,
      sessionId: t.sessionId,
      ...(t.linkedSessionId ? { linkedSessionId: t.linkedSessionId } : {}),
      title: t.title,
      ...(t.provider ? { provider: t.provider } : {}),
      ...(t.mode === 'terminal' || pendingResume.has(t.id) ? { live: true } : {}),
    }));
  const activeTabId = sessionTabs.some(t => t.id === state.activeTabId)
    ? state.activeTabId
    : (sessionTabs[sessionTabs.length - 1]?.id ?? null);
  // Only session tabs come back, so the stored tree must already be free of the
  // other kinds — otherwise the restore path would see panes it cannot fill.
  const prunedLayout = collapseEmpty(
    pruneLeavesToTabs(state.layout, new Set(sessionTabs.map(t => t.id))),
    state.focusedPaneId,
  );
  try {
    localStorage.setItem(TABS_PERSIST_KEY, JSON.stringify({
      tabs: sessionTabs,
      activeTabId,
      layout: prunedLayout.root,
      focusedPaneId: prunedLayout.focusedPaneId,
    }));
  } catch { /* storage full */ }
}

// --- Boot: sync hydrate from localStorage ---
applyPersistedToState(migratePersisted(loadFromLocalStorage(), []));

// Apply the theme synchronously before React mounts. ThemeProvider also does
// this in an effect, but effects run child-first — a terminal that mounts on
// the first render (the detached window seeds mode:'terminal') would construct
// xterm and read data-theme before that effect ran, capturing the light fallback.
applyTheme(useStore.getState().theme);

// --- Boot: seed the single session in a detached window, else restore tabs ---
// The source window releases its action PTYs when this window reports readiness,
// so readiness must wait until every adoption has its output+exit listeners up.
export let adoptedActions: Promise<unknown> = Promise.resolve();

if (windowMode?.view === 'session') {
  const tab = sessionTabFromMode(windowMode);
  useStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    navHistory: [tab.id],
    navIndex: 0,
    layout: createLeaf(ROOT_PANE_ID, [tab.id], tab.id),
    focusedPaneId: ROOT_PANE_ID,
  });
} else if (windowMode?.view === 'group') {
  const tabs = tabsFromGroupMode(windowMode);
  const activeTabId = tabs.some(t => t.id === windowMode.activeTabId)
    ? windowMode.activeTabId
    : (tabs[0]?.id ?? null);
  useStore.setState({
    tabs,
    activeTabId,
    mruOrder: activeTabId ? [activeTabId] : [],
    navHistory: activeTabId ? [activeTabId] : [],
    navIndex: 0,
    layout: createLeaf(ROOT_PANE_ID, tabs.map(t => t.id), activeTabId),
    focusedPaneId: ROOT_PANE_ID,
  });
  adoptedActions = Promise.all(
    windowMode.tabs
      .filter(t => t.kind === 'action' && !!t.ptyId)
      .map(t => t.kind === 'action' && t.ptyId ? processManager.adopt(t.actionId, t.ptyId) : null),
  );
} else {
  const savedTabs = loadTabsFromLocalStorage();
  if (savedTabs && savedTabs.tabs.length > 0) {
    const restoreMode = useStore.getState().sessionRestoreMode;
    const tabs = savedTabs.tabs.map(({ live, ...t }) => ({
      ...t,
      mode: live === true && restoreMode === 'always' ? 'terminal' as const : 'history' as const,
    }));
    const pendingResumeTabIds = restoreMode === 'ask'
      ? savedTabs.tabs.filter(t => t.live === true).map(t => t.id)
      : [];
    const panes = sanitizeRestoredLayout(savedTabs.layout, tabs.map(t => t.id), savedTabs.focusedPaneId);
    useStore.setState({
      tabs,
      activeTabId: savedTabs.activeTabId,
      navHistory: savedTabs.activeTabId ? [savedTabs.activeTabId] : [],
      navIndex: 0,
      layout: panes.layout,
      focusedPaneId: panes.focusedPaneId,
      pendingResumeTabIds,
    });
  }
}

// --- prevSnapshot tracks last persisted state for diffing ---
let prevSnapshot: Persisted = pickPersistedFields(useStore.getState());

let prevActiveTabId = useStore.getState().activeTabId;

function reconcileLayout(state: AppState) {
  const next = reconcilePanes({
    layout: state.layout,
    activeTabId: state.activeTabId,
    focusedPaneId: state.focusedPaneId,
    tabIds: state.tabs.map(t => t.id),
    prevActiveTabId,
  });
  prevActiveTabId = next.activeTabId;
  if (
    next.layout === state.layout
    && next.activeTabId === state.activeTabId
    && next.focusedPaneId === state.focusedPaneId
  ) return;
  useStore.setState(next);
}

// Registered before the persistence subscriber below so that persistence always
// observes an already-reconciled layout.
useStore.subscribe(reconcileLayout);

// The boot blocks above seeded tabs before this subscriber existed, so fold them
// into the layout once — nothing else guarantees a state change before React mounts.
reconcileLayout(useStore.getState());

function pruneOrphanDrawers(state: AppState) {
  const terminals = Object.values(state.drawerTerminals);
  const owners = Object.keys(state.drawers);
  if (owners.length === 0 && terminals.length === 0) return;
  const live = new Set(state.tabs.map(t => t.id));
  if (owners.every(id => live.has(id)) && terminals.every(t => live.has(t.ownerTabId))) return;
  state.pruneDrawers(live);
}

useStore.subscribe(pruneOrphanDrawers);

let prevNotesActiveTabId = useStore.getState().activeTabId;

useStore.subscribe((state) => {
  const tabJustCleared = state.activeTabId === null && prevNotesActiveTabId !== null;
  prevNotesActiveTabId = state.activeTabId;
  if (tabJustCleared && state.notesPanelOpen) void state.closeNotesPanel();
  if (tabJustCleared && state.filesPanelOpen) state.closeFilesPanel();
});

useStore.subscribe((state, prev) => {
  if (state.filesPanelOpen && state.activeTabId !== prev.activeTabId) state.followFilesProject();
});

let reportedDirtyFileCount: number | null = null;
let dirtyFileCountInFlight = false;

async function reportDirtyFileCount(): Promise<void> {
  const count = dirtyFileTabIds(useStore.getState()).length;
  if (dirtyFileCountInFlight || count === reportedDirtyFileCount) return;
  dirtyFileCountInFlight = true;
  try {
    await tauri.setDirtyFileCount(count);
  } catch (err) {
    dirtyFileCountInFlight = false;
    console.error('[files] setDirtyFileCount failed', err);
    return;
  }
  dirtyFileCountInFlight = false;
  reportedDirtyFileCount = count;
  await reportDirtyFileCount();
}

useStore.subscribe((state, prev) => {
  if (state.tabs !== prev.tabs) {
    const liveTabIds = new Set(state.tabs.map(t => t.id));
    Object.keys(state.fileBuffers).filter(id => !liveTabIds.has(id)).forEach(id => state.dropFileBuffer(id));
  }
  if (state.fileBuffers !== prev.fileBuffers) void reportDirtyFileCount();
});

void reportDirtyFileCount();

// --- Subscribe: on any state change, diff + write localStorage + SQLite ---
const tabsChangeKey = (state: AppState) =>
  JSON.stringify(state.tabs) + '|' + (state.activeTabId ?? '') + '|' + JSON.stringify(state.layout)
  + '|' + state.pendingResumeTabIds.join(',');

let prevTabsJson = tabsChangeKey(useStore.getState());

let tabPersistenceFrozen = false;

export function freezeTabPersistence() {
  tabPersistenceFrozen = true;
}

useStore.subscribe((state) => {
  // Detached windows are ephemeral consumers: never persist tabs or settings
  // from here, or they would overwrite the main window's state.
  if (isDetachedWindow) return;

  // Settings persistence
  const next = pickPersistedFields(state);
  const changed = diffKeys(prevSnapshot, next);
  if (changed.length > 0) {
    writeLocalStorage(next);
    for (const key of changed) {
      const value = serializeValue(key, next[key]);
      tauri.setSetting(key, value).catch(err => {
        console.error('[settings] setSetting failed', key, err);
      });
    }
    prevSnapshot = next;
  }

  // Tabs persistence (tabs array, activeTabId or layout change)
  const tabsJson = tabsChangeKey(state);
  if (tabsJson !== prevTabsJson && !tabPersistenceFrozen) {
    prevTabsJson = tabsJson;
    writeTabsToLocalStorage(state);
  }
});

const MIGRATION_FLAG_KEY = 'migrated_v2';

const CLAUDE_MODEL_KEYS = [
  'defaultModelId', 'titleGenModelId', 'modelEfforts', 'customModels',
] as const satisfies readonly PersistedKey[];

function persistedFromRawMap(raw: Record<string, string>): Persisted {
  const out: Persisted = {};
  for (const key of PERSISTED_KEYS) {
    const v = raw[key];
    if (v === undefined) continue;
    const parsed = deserializeValue(key, v);
    if (parsed === undefined) continue;
    (out as Record<string, unknown>)[key] = parsed;
  }
  return out;
}

async function hydrateFromSqlite(): Promise<void> {
  let raw: Record<string, string>;
  try {
    raw = await tauri.getAllSettings();
  } catch (err) {
    console.error('[settings] hydrateFromSqlite: getAllSettings failed', err);
    return;
  }

  const sqliteHasMigrationFlag = raw[MIGRATION_FLAG_KEY] === '1';
  const sqliteSnapshot = migratePersisted(persistedFromRawMap(raw), useStore.getState().customModels);
  for (const key of CLAUDE_MODEL_KEYS) {
    const value = sqliteSnapshot[key];
    if (value === undefined) continue;
    const serialized = serializeValue(key, value);
    if (serialized === raw[key]) continue;
    try {
      await tauri.setSetting(key, serialized);
    } catch (err) {
      console.error('[settings] model migration setSetting failed', key, err);
    }
  }
  const localSnapshot = loadFromLocalStorage();

  // Case 1: first boot post-migration — SQLite empty, localStorage has data.
  // Use CURRENT state (not the cached localSnapshot) to win any race where the
  // user changed a setting during the async window.
  if (!sqliteHasMigrationFlag && Object.keys(localSnapshot).length > 0) {
    for (const key of PERSISTED_KEYS) {
      const value = pickPersistedFields(useStore.getState())[key];
      if (value === undefined) continue;
      const serialized = serializeValue(key, value);
      try {
        await tauri.setSetting(key, serialized);
      } catch (err) {
        console.error('[settings] migration setSetting failed', key, err);
      }
    }
    try {
      await tauri.setSetting(MIGRATION_FLAG_KEY, '1');
    } catch (err) {
      console.error('[settings] migration flag setSetting failed', err);
    }
    // Reset prevSnapshot to current state — any subscribe-handler writes that landed
    // during the loop have already been persisted by the subscribe path itself.
    prevSnapshot = pickPersistedFields(useStore.getState());
    return;
  }

  // Case 4: fresh install — both empty. Nothing to reconcile.
  if (!sqliteHasMigrationFlag && Object.keys(sqliteSnapshot).length === 0) {
    return;
  }

  // Case 2 / Case 3: SQLite has data, possibly differs from localStorage.
  // SQLite is canonical. To prevent the subscribe handler from re-writing the
  // hydrated values back to SQLite as a "diff", we PRE-SET prevSnapshot to the
  // future state BEFORE applying it.
  const currentState = pickPersistedFields(useStore.getState());
  const futureState: Persisted = { ...currentState, ...sqliteSnapshot };
  prevSnapshot = futureState;
  applyPersistedToState(sqliteSnapshot);
  writeLocalStorage(futureState);
}

async function bootstrapShellPath(): Promise<void> {
  await hydrateFromSqlite();
  if (useStore.getState().shellPath !== '') return;
  try {
    const detected = await tauri.detectDefaultShell();
    if (detected && detected.length > 0) {
      useStore.setState({ shellPath: detected });
    }
  } catch (err) {
    console.error('[settings] detectDefaultShell failed', err);
  }
}

async function drainPendingOpenPaths(): Promise<void> {
  try {
    const requests = await tauri.takePendingOpenPaths();
    const { openProjectPath } = await import('../lib/openProject');
    for (const r of requests) await openProjectPath(r);
  } catch (err) {
    console.error('[cli] drainPendingOpenPaths failed', err);
  }
}

// Detached windows inherit settings from the synchronous localStorage load
// above and must not run SQLite hydration (it writes to disk). The PTY shell
// is resolved on the Rust side, so shell detection is unnecessary here.
if (!isDetachedWindow) {
  void bootstrapShellPath().then(() => drainPendingOpenPaths());
}
