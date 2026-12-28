import { invoke } from '@tauri-apps/api/core';
import { listen, emit, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Project, SessionMeta, ActiveSession, SessionActivity, SessionHistory, HistoryBlock, SubagentInfo, Action, ActionInput, ActionPatch, DetectedScript, GitStatus, GitUser, GitBranch, GitCommit, GitCommitDetail, ShellInfo, EditorInfo, DiffResult, UsageSummary, ProviderLimits, ClaudeOptions, Provider, ProviderInfo, Note, OpenRequest, SupervisorSnapshot, DiscordSetupStatus, DecisionEntry, SessionRebound, FileEntry, FileSearchResponse, FileReadResponse, FilePreviewResponse, FilesDirChangedEvent, DeployFlow, RepoFlow, DeployChangedEvent, TrackingView, ToolStatus, DeploySettings, ProposalView, ProposalOutcome } from '../types';
import type { HuddleOpenSession } from '../types/HuddleOpenSession';
import type { HuddleStatus } from '../types/HuddleStatus';
import type { NotesChangedEvent } from '../types/NotesChangedEvent';
import type { ClickUpConnectionStatus } from '../types/ClickUpConnectionStatus';
import type { ClickUpWorkspace } from '../types/ClickUpWorkspace';
import type { ClickUpSpace } from '../types/ClickUpSpace';
import type { ClickUpList } from '../types/ClickUpList';
import type { ClickUpProjectConfig } from '../types/ClickUpProjectConfig';
import type { ClickUpLink } from '../types/ClickUpLink';
import type { ClickUpTaskRef } from '../types/ClickUpTaskRef';
import type { ClickUpTaskDetail } from '../types/ClickUpTaskDetail';
import type { TimeEstimate } from '../types/TimeEstimate';

// Matches generated src/types/PtyKind.ts (kind is lowercased by serde rename_all=camelCase
// on the enum; struct-variant fields remain snake_case because ts-rs preserves field names
// in tagged enums).
export type PairCode = { code: string; expiresInSecs: number };

export type AttentionReason = 'hook' | 'heuristic';
export type AttentionEvent = { sessionId: string; reason: AttentionReason; message: string | null };

export type PtyKindClient =
  | { kind: 'agent'; provider: Provider; session_id?: string; model?: string; effort?: string; skip_permissions?: boolean; fresh?: boolean; initial_prompt?: string }
  | { kind: 'action'; action_id: number }
  | { kind: 'shell' };

export const tauri = {
  listProjects: () => invoke<Project[]>('list_projects'),
  addProject: (name: string, path: string) =>
    invoke<Project>('add_project', { name, path }),
  createProject: (parent: string, name: string) =>
    invoke<Project>('create_project', { parent, name }),
  updateProject: (id: number, patch: { name?: string; color?: string }) =>
    invoke<Project>('update_project', { id, ...patch }),
  removeProject: (id: number) => invoke<void>('remove_project', { id }),
  reorderProjects: (ids: number[]) => invoke<void>('reorder_projects', { ids }),
  findOrCreateProject: (path: string) =>
    invoke<Project>('find_or_create_project', { path }),
  listNotes: (projectId: number | null) =>
    invoke<Note[]>('list_notes', { projectId }),
  getNote: (id: number) => invoke<Note>('get_note', { id }),
  createNote: (projectId: number | null, content: string) =>
    invoke<Note>('create_note', { projectId, content }),
  updateNote: (id: number, content: string) =>
    invoke<Note>('update_note', { id, content }),
  deleteNote: (id: number) => invoke<void>('delete_note', { id }),
  onNotesChanged: (cb: (event: NotesChangedEvent) => void): Promise<UnlistenFn> =>
    listen<NotesChangedEvent>('notes://changed', e => cb(e.payload)),
  listProjectDir: (projectId: number, relPath: string) =>
    invoke<FileEntry[]>('list_project_dir', { projectId, relPath }),
  searchProjectFiles: (projectId: number, query: string, sequence: number) =>
    invoke<FileSearchResponse>('search_project_files', { projectId, query, sequence }),
  readProjectFile: (projectId: number, relPath: string) =>
    invoke<FileReadResponse>('read_project_file', { projectId, relPath }),
  readPreviewFile: (projectId: number | null, path: string) =>
    invoke<FilePreviewResponse>('read_preview_file', { projectId, path }),
  openFileInSystemViewer: (projectId: number | null, path: string) =>
    invoke<void>('open_file_in_system_viewer', { projectId, path }),
  fileLinkExists: (projectId: number | null, path: string) =>
    invoke<boolean>('file_link_exists', { projectId, path }),
  projectFileVersion: (projectId: number, relPath: string) =>
    invoke<string | null>('project_file_version', { projectId, relPath }),
  writeProjectFile: (projectId: number, relPath: string, content: string, expectedVersion: string | null, force: boolean) =>
    invoke<string>('write_project_file', { projectId, relPath, content, expectedVersion, force }),
  watchProjectDir: (projectId: number, relPath: string) =>
    invoke<void>('watch_project_dir', { projectId, relPath }),
  unwatchProjectDir: (projectId: number, relPath: string) =>
    invoke<void>('unwatch_project_dir', { projectId, relPath }),
  setDirtyFileCount: (count: number) =>
    invoke<void>('set_dirty_file_count', { count }),
  dirtyFilesInOtherWindows: () => invoke<number>('dirty_files_in_other_windows'),
  onFilesDirChanged: (cb: (event: FilesDirChangedEvent) => void): Promise<UnlistenFn> =>
    getCurrentWindow().listen<FilesDirChangedEvent>('files://dir-changed', e => cb(e.payload)),
  takePendingOpenPaths: () => invoke<OpenRequest[]>('take_pending_open_paths'),
  installCliCommand: () => invoke<string>('install_cli_command'),
  installClaudeSkill: () => invoke<string>('install_claude_skill'),
  onCliOpenPath: (cb: (req: OpenRequest) => void): Promise<UnlistenFn> =>
    listen<OpenRequest>('cli://open-path', e => cb(e.payload)),
  listSessions: (projectId: number, limit = 20, offset = 0) =>
    invoke<SessionMeta[]>('list_sessions', { projectId, limit, offset }),
  listAllSessions: () => invoke<SessionMeta[]>('list_all_sessions'),
  readSessionHistory: (projectId: number, sessionId: string, provider: Provider = 'claude', limit?: number, beforeUuid?: string) =>
    invoke<SessionHistory>('read_session_history', { projectId, sessionId, provider, limit, beforeUuid }),
  listSubagents: (projectId: number, sessionId: string) =>
    invoke<SubagentInfo[]>('list_subagents', { projectId, sessionId }),
  readSubagentHistory: (projectId: number, sessionId: string, agentId: string, limit?: number, beforeUuid?: string) =>
    invoke<SessionHistory>('read_subagent_history', { projectId, sessionId, agentId, limit, beforeUuid }),
  openSessionWatch: (projectId: number, sessionId: string, provider: Provider = 'claude') =>
    invoke<void>('open_session_watch', { projectId, sessionId, provider }),
  closeSessionWatch: (sessionId: string) =>
    invoke<void>('close_session_watch', { sessionId }),
  onSessionAppend: (sessionId: string, cb: (blocks: HistoryBlock[]) => void): Promise<UnlistenFn> =>
    listen<{ blocks: HistoryBlock[] }>(`session:${sessionId}:append`, e => cb(e.payload.blocks)),
  onSessionSync: (sessionId: string, cb: () => void): Promise<UnlistenFn> =>
    listen(`session:${sessionId}:sync`, () => cb()),
  onSessionActivity: (sessionId: string, cb: (activity: SessionActivity) => void): Promise<UnlistenFn> =>
    listen<{ activity: SessionActivity }>(`session:${sessionId}:activity`, e => cb(e.payload.activity)),
  onSessionTitle: (sessionId: string, cb: (title: string) => void): Promise<UnlistenFn> =>
    listen<{ title: string }>(`session:${sessionId}:title`, e => cb(e.payload.title)),
  onSubagentsChanged: (sessionId: string, cb: () => void): Promise<UnlistenFn> =>
    listen(`session:${sessionId}:agents`, () => cb()),
  sessionUsage: (projectId: number, sessionId: string) =>
    invoke<UsageSummary>('session_usage', { projectId, sessionId }),
  projectUsage: (projectId: number) =>
    invoke<UsageSummary>('project_usage', { projectId }),
  providerLimits: (provider: Provider) =>
    invoke<ProviderLimits>('provider_limits', { provider }),
  detectClaudeOptions: (force?: boolean) =>
    invoke<ClaudeOptions>('detect_claude_options', { force }),
  onSessionUsage: (sessionId: string, cb: (usage: UsageSummary) => void): Promise<UnlistenFn> =>
    listen<UsageSummary>(`session:${sessionId}:usage`, e => cb(e.payload)),
  spawnPty: (projectId: number, kind: PtyKindClient, cols: number, rows: number) =>
    invoke<string>('spawn_pty', { projectId, kind, cols, rows }),
  ptyWrite: (ptyId: string, data: string) => invoke<void>('pty_write', { ptyId, data }),
  ptyResize: (ptyId: string, cols: number, rows: number) =>
    invoke<void>('pty_resize', { ptyId, cols, rows }),
  ptyAttach: (ptyId: string) => invoke<void>('pty_attach', { ptyId }),
  ptyKill: (ptyId: string) => invoke<void>('pty_kill', { ptyId }),
  resolveOpencodeStart: (
    projectId: number,
    sessionId: string,
    createdAt: number,
    eligiblePtyIds: string[],
  ) => invoke<string | null>(
    'resolve_opencode_start',
    { projectId, sessionId, createdAt, eligiblePtyIds },
  ),
  saveClipboardImage: (ptyId: string, data: string) =>
    invoke<string>('save_clipboard_image', { ptyId, data }),
  readClipboardImage: (ptyId: string) =>
    invoke<string | null>('read_clipboard_image', { ptyId }),
  readClipboardText: () =>
    invoke<string | null>('read_clipboard_text'),
  writeClipboardText: (text: string) =>
    invoke<void>('write_clipboard_text', { text }),
  onPtyOutput: (ptyId: string, cb: (bytes: Uint8Array) => void): Promise<UnlistenFn> =>
    listen<{ data: string }>(`pty:${ptyId}:output`, e => {
      const bin = atob(e.payload.data);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      cb(arr);
    }),
  onPtyExit: (ptyId: string, cb: (code: number) => void): Promise<UnlistenFn> =>
    listen<{ code: number }>(`pty:${ptyId}:exit`, e => cb(e.payload.code)),
  listActions: (projectId: number) => invoke<Action[]>('list_actions', { projectId }),
  detectScripts: (projectPath: string) => invoke<DetectedScript[]>('detect_scripts', { projectPath }),
  addAction: (input: ActionInput) => invoke<Action>('add_action', { input }),
  updateAction: (id: number, patch: ActionPatch) => invoke<Action>('update_action', { id, patch }),
  removeAction: (id: number) => invoke<void>('remove_action', { id }),
  gitStatus: (projectId: number) => invoke<GitStatus>('git_status', { projectId }),
  gitDiffFile: (projectId: number, repoLabel: string, filePath: string) =>
    invoke<DiffResult>('git_diff_file', { projectId, repoLabel, filePath }),
  gitBranches: (projectId: number, repoLabel: string) =>
    invoke<GitBranch[]>('git_branches', { projectId, repoLabel }),
  gitLog: (projectId: number, repoLabel: string, branch: string, skip: number, limit: number) =>
    invoke<GitCommit[]>('git_log', { projectId, repoLabel, branch, skip, limit }),
  gitCommitDetail: (projectId: number, repoLabel: string, hash: string) =>
    invoke<GitCommitDetail>('git_commit_detail', { projectId, repoLabel, hash }),
  gitDiffCommitFile: (projectId: number, repoLabel: string, hash: string, filePath: string) =>
    invoke<DiffResult>('git_diff_commit_file', { projectId, repoLabel, hash, filePath }),
  getGitUser: () => invoke<GitUser>('get_git_user'),
  renameSession: (projectId: number, sessionId: string, title: string) =>
    invoke<void>('rename_session', { projectId, sessionId, title }),
  generateSessionTitle: (projectId: number, sessionId: string, model?: string, provider: Provider = 'claude') =>
    invoke<string>('generate_session_title', { projectId, sessionId, model, provider }),
  countSessions: (projectId: number) => invoke<number>('count_sessions', { projectId }),
  getSetting: (key: string) =>
    invoke<string | null>('get_setting', { key }),
  getAllSettings: () =>
    invoke<Record<string, string>>('get_all_settings'),
  setSetting: (key: string, value: string) =>
    invoke<void>('set_setting', { key, value }),
  deleteSetting: (key: string) =>
    invoke<void>('delete_setting', { key }),
  detectDefaultShell: () => invoke<string | null>('detect_default_shell'),
  listAvailableShells: () => invoke<ShellInfo[]>('list_available_shells'),
  getProjectsActivity: () =>
    invoke<Record<number, number>>('get_projects_activity'),
  listActiveSessions: () => invoke<ActiveSession[]>('list_active_sessions'),
  openInEditor: (projectPath: string, filePath: string, line?: number, col?: number) =>
    invoke<void>('open_in_editor', { projectPath, filePath, line, col }),
  listAvailableEditors: () => invoke<EditorInfo[]>('list_available_editors'),
  openProjectInEditor: (projectPath: string) =>
    invoke<void>('open_project_in_editor', { projectPath }),
  setWindowTitle: (title: string) => getCurrentWindow().setTitle(title),
  emitDetachReady: (label: string) => emit('abeon:detach-ready', { label }),
  onDetachReady: (cb: (label: string) => void): Promise<UnlistenFn> =>
    listen<{ label: string }>('abeon:detach-ready', e => cb(e.payload.label)),
  remotePairStart: () => invoke<PairCode>('remote_pair_start'),
  onSessionAttention: (cb: (e: AttentionEvent) => void): Promise<UnlistenFn> =>
    listen<AttentionEvent>('session-attention', e => cb(e.payload)),
  showAttentionNotification: (sessionId: string, title: string, body: string) =>
    invoke<void>('show_attention_notification', { sessionId, title, body }),
  onNotificationActivate: (cb: (sessionId: string) => void): Promise<UnlistenFn> =>
    listen<string>('notification-activate', e => cb(e.payload)),
  installAttentionHook: () => invoke<void>('install_attention_hook'),
  uninstallAttentionHook: () => invoke<void>('uninstall_attention_hook'),
  raiseWindow: () => invoke<void>('raise_window'),
  onHuddleOpenSession: (cb: (target: HuddleOpenSession) => void): Promise<UnlistenFn> =>
    listen<HuddleOpenSession>('huddle:open-session', e => cb(e.payload)),
  emitHuddleSessionShown: (sessionId: string) => emit('huddle:session-shown', { sessionId }),
  onHuddleSessionShown: (cb: (sessionId: string) => void): Promise<UnlistenFn> =>
    listen<{ sessionId: string }>('huddle:session-shown', e => cb(e.payload.sessionId)),
  huddleStatus: () => invoke<HuddleStatus>('huddle_status'),
  attentionHookStatus: () => invoke<boolean>('attention_hook_status'),
  detectProviders: () => invoke<ProviderInfo[]>('detect_providers'),
  detectCodexModels: () => invoke<string[]>('detect_codex_models'),
  detectOpencodeModels: () => invoke<string[]>('detect_opencode_models'),
  clickupSetToken: (token: string) => invoke<void>('clickup_set_token', { token }),
  clickupClearToken: () => invoke<void>('clickup_clear_token'),
  clickupConnectionStatus: () =>
    invoke<ClickUpConnectionStatus>('clickup_connection_status'),
  clickupListWorkspaces: () => invoke<ClickUpWorkspace[]>('clickup_list_workspaces'),
  clickupListSpaces: (workspaceId: string) =>
    invoke<ClickUpSpace[]>('clickup_list_spaces', { workspaceId }),
  clickupListLists: (spaceId: string) =>
    invoke<ClickUpList[]>('clickup_list_lists', { spaceId }),
  clickupGetConfig: (projectId: number) =>
    invoke<ClickUpProjectConfig | null>('clickup_get_config', { projectId }),
  clickupSetConfig: (projectId: number, workspaceId: string, spaceId: string | null, listId: string | null) =>
    invoke<void>('clickup_set_config', { projectId, workspaceId, spaceId, listId }),
  clickupListLinks: (projectId: number) =>
    invoke<ClickUpLink[]>('clickup_list_links', { projectId }),
  clickupUnlinkTask: (projectId: number, taskId: string) =>
    invoke<void>('clickup_unlink_task', { projectId, taskId }),
  clickupGetTask: (taskId: string) => invoke<ClickUpTaskDetail>('clickup_get_task', { taskId }),
  clickupSearchTasks: (projectId: number, query: string) =>
    invoke<ClickUpTaskRef[]>('clickup_search_tasks', { projectId, query }),
  clickupLinkTask: (projectId: number, taskId: string) =>
    invoke<ClickUpLink>('clickup_link_task', { projectId, taskId }),
  clickupWriteTaskFile: (projectId: number, taskId: string) =>
    invoke<string>('clickup_write_task_file', { projectId, taskId }),
  clickupGenerateSummary: (projectId: number, sessionId: string, provider?: Provider) =>
    invoke<string>('clickup_generate_summary', { projectId, sessionId, provider }),
  clickupPostComment: (taskId: string, text: string) =>
    invoke<void>('clickup_post_comment', { taskId, text }),
  clickupEstimateTime: (projectId: number, sessionId: string, provider?: Provider) =>
    invoke<TimeEstimate>('clickup_estimate_time', { projectId, sessionId, provider }),
  clickupLogTime: (projectId: number, taskId: string, durationMs: number, description?: string) =>
    invoke<void>('clickup_log_time', { projectId, taskId, durationMs, description }),
  supervisorSnapshot: () => invoke<SupervisorSnapshot>('supervisor_snapshot'),
  supervisorNewConversation: () => invoke<void>('supervisor_new_conversation'),
  supervisorRestart: () => invoke<void>('supervisor_restart'),
  supervisorReportActivity: (focusedSessionId: string | null) =>
    invoke<void>('supervisor_report_activity', { focusedSessionId }),
  supervisorSetAway: (away: boolean) => invoke<void>('supervisor_set_away', { away }),
  supervisorAnswerCard: (questionId: string, answers: Record<string, string>) =>
    invoke<void>('supervisor_answer_card', { questionId, answers }),
  supervisorReleaseCard: (questionId: string) =>
    invoke<void>('supervisor_release_card', { questionId }),
  supervisorExtendCard: (questionId: string) =>
    invoke<void>('supervisor_extend_card', { questionId }),
  supervisorResolveApproval: (approvalId: string, approve: boolean) =>
    invoke<void>('supervisor_resolve_approval', { approvalId, approve }),
  supervisorDismissEscalation: (id: string) =>
    invoke<void>('supervisor_dismiss_escalation', { id }),
  supervisorListDecisions: (limit: number) =>
    invoke<DecisionEntry[]>('supervisor_list_decisions', { limit }),
  supervisorDiscordStatus: () => invoke<DiscordSetupStatus>('supervisor_discord_status'),
  supervisorDiscordSaveToken: (token: string) =>
    invoke<void>('supervisor_discord_save_token', { token }),
  supervisorDiscordPair: (code: string) => invoke<void>('supervisor_discord_pair', { code }),
  supervisorDiscordDisableGlobalPlugin: () =>
    invoke<void>('supervisor_discord_disable_global_plugin'),
  onSupervisorSnapshot: (cb: (snapshot: SupervisorSnapshot) => void): Promise<UnlistenFn> =>
    listen<SupervisorSnapshot>('supervisor:snapshot', e => cb(e.payload)),
  onSupervisorSessionRebound: (cb: (rebound: SessionRebound) => void): Promise<UnlistenFn> =>
    listen<SessionRebound>('supervisor:session-rebound', e => cb(e.payload)),
  deployListRepoFlows: (projectId: number) =>
    invoke<RepoFlow[]>('deploy_list_repo_flows', { projectId }),
  deployDetectFlow: (repoPath: string) => invoke<DeployFlow>('deploy_detect_flow', { repoPath }),
  deploySaveFlow: (flow: DeployFlow) => invoke<DeployFlow>('deploy_save_flow', { flow }),
  deployDeleteFlow: (repoPath: string) => invoke<void>('deploy_delete_flow', { repoPath }),
  deployListTrackings: () => invoke<TrackingView[]>('deploy_list_trackings'),
  deployTrackingHistory: (repoPath: string) =>
    invoke<TrackingView[]>('deploy_tracking_history', { repoPath }),
  deployRetry: (trackingId: number) => invoke<void>('deploy_retry', { trackingId }),
  deployDismiss: (trackingId: number) => invoke<void>('deploy_dismiss', { trackingId }),
  deployListProposals: () => invoke<ProposalView[]>('deploy_list_proposals'),
  deployResolveProposal: (proposalId: string, approve: boolean, expectedBase: number | null) =>
    invoke<ProposalOutcome>('deploy_resolve_proposal', { proposalId, approve, expectedBase }),
  deployToolsStatus: () => invoke<ToolStatus[]>('deploy_tools_status'),
  deployGetSettings: () => invoke<DeploySettings>('deploy_get_settings'),
  deploySetVpnConnection: (name: string | null) => invoke<void>('deploy_set_vpn_connection', { name }),
  onDeployChanged: (cb: (event: DeployChangedEvent) => void): Promise<UnlistenFn> =>
    listen<DeployChangedEvent>('deploy://changed', e => cb(e.payload)),
};
