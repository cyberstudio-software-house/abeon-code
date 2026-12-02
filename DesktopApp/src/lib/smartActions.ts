import type { Project, SessionMeta } from '../types';
import { normalizeSearch } from './settingsCategories';

export const SMART_ACTIONS_LIMIT = 50;
export const SMART_ACTIONS_NEW_SESSION_LIMIT = 5;

export type SmartActionItem =
  | { kind: 'newSession'; key: string; project: Project }
  | { kind: 'session'; key: string; project: Project; session: SessionMeta };

type ProjectText = { name: string; path: string };

function projectTextOf(project: Project): ProjectText {
  const directory = project.path.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return {
    name: normalizeSearch(`${project.name} ${directory}`),
    path: normalizeSearch(project.path),
  };
}

function wordMatchesProject(text: ProjectText, word: string): boolean {
  return word.includes('/') ? text.path.includes(word) : text.name.includes(word);
}

export function buildSmartActions(
  projects: Project[],
  sessions: SessionMeta[],
  query: string,
): SmartActionItem[] {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  const projectText = new Map<number, ProjectText>();
  const projectById = new Map<number, Project>();
  for (const project of projects) {
    projectById.set(project.id, project);
    projectText.set(project.id, projectTextOf(project));
  }

  const items: SmartActionItem[] = [];
  if (words.length > 0) {
    for (const project of projects) {
      if (items.length >= SMART_ACTIONS_NEW_SESSION_LIMIT) break;
      const text = projectText.get(project.id)!;
      if (words.every(word => wordMatchesProject(text, word))) {
        items.push({ kind: 'newSession', key: `new:${project.id}`, project });
      }
    }
  }

  const matched = sessions
    .filter(session => {
      const text = projectText.get(session.projectId);
      if (text === undefined) return false;
      const title = normalizeSearch(session.title);
      return words.every(word => title.includes(word) || wordMatchesProject(text, word));
    })
    .sort((a, b) => b.lastModified - a.lastModified);

  for (const session of matched) {
    if (items.length >= SMART_ACTIONS_LIMIT) break;
    items.push({
      kind: 'session',
      key: `session:${session.id}`,
      project: projectById.get(session.projectId)!,
      session,
    });
  }

  return items;
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}
