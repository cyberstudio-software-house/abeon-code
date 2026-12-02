import type { Project, SessionMeta } from '../types';
import { normalizeSearch } from './settingsCategories';

export const SMART_ACTIONS_LIMIT = 50;

export type SmartActionItem =
  | { kind: 'newSession'; key: string; project: Project }
  | { kind: 'session'; key: string; project: Project; session: SessionMeta };

function matchesAll(haystack: string, words: string[]): boolean {
  return words.every(word => haystack.includes(word));
}

export function buildSmartActions(
  projects: Project[],
  sessions: SessionMeta[],
  query: string,
): SmartActionItem[] {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  const projectText = new Map<number, string>();
  const projectById = new Map<number, Project>();
  for (const project of projects) {
    projectById.set(project.id, project);
    projectText.set(project.id, normalizeSearch(`${project.name} ${project.path}`));
  }

  const items: SmartActionItem[] = [];
  if (words.length > 0) {
    for (const project of projects) {
      if (matchesAll(projectText.get(project.id)!, words)) {
        items.push({ kind: 'newSession', key: `new:${project.id}`, project });
      }
    }
  }

  const matched = sessions
    .filter(session => {
      const text = projectText.get(session.projectId);
      if (text === undefined) return false;
      return matchesAll(`${normalizeSearch(session.title)} ${text}`, words);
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

  return items.slice(0, SMART_ACTIONS_LIMIT);
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}
