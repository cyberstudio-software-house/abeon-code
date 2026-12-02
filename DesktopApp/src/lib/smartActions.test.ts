import { describe, it, expect } from 'vitest';
import type { Project, SessionMeta } from '../types';
import { buildSmartActions, clampIndex, SMART_ACTIONS_LIMIT, SMART_ACTIONS_NEW_SESSION_LIMIT } from './smartActions';

function project(id: number, name: string, path: string): Project {
  return { id, name, path, claudeDir: '', color: null, sortOrder: id, createdAt: 0 };
}

function session(id: string, projectId: number, title: string, lastModified: number): SessionMeta {
  return {
    id, projectId, title, lastModified,
    messageCount: 1, createdAt: null, gitBranch: null, cwd: null,
    activity: 'idle', provider: 'claude', runningAgents: 0, totalAgents: 0,
  };
}

const projects = [
  project(1, 'Jaśnowski', '/p/jasnowski-www'),
  project(2, 'AbeonCode', '/p/abeon'),
];

const sessions = [
  session('a', 1, 'Poprawka formularza', 300),
  session('b', 1, 'Migracja bazy', 100),
  session('c', 2, 'Mail do Jasnowskiego', 200),
  session('d', 99, 'Osierocona', 400),
];

const keys = (query: string) => buildSmartActions(projects, sessions, query).map(item => item.key);

describe('buildSmartActions', () => {
  it('lists the new-session row first, then sessions matched by project or title, newest first', () => {
    expect(keys('jasnowski')).toEqual(['new:1', 'session:a', 'session:c', 'session:b']);
  });

  it('ignores letter case and Polish diacritics', () => {
    expect(keys('JAŚNOWSKI')).toEqual(['new:1', 'session:a', 'session:c', 'session:b']);
  });

  it('requires every word to match', () => {
    expect(keys('jasnowski formularz')).toEqual(['session:a']);
  });

  it('matches by project name', () => {
    expect(keys('abeon')).toEqual(['new:2', 'session:c']);
  });

  it('matches by project path', () => {
    expect(keys('/p/abeon')).toEqual(['new:2', 'session:c']);
  });

  it('matches by the project directory name', () => {
    expect(keys('www')).toEqual(['new:1', 'session:a', 'session:b']);
  });

  it('does not match parent directories unless the word contains a slash', () => {
    const shared = [project(1, 'alpha', '/work/shared/alpha'), project(2, 'beta', '/work/shared/beta')];
    const list = [session('x', 1, 'Fix login', 100)];
    expect(buildSmartActions(shared, list, 'shared')).toEqual([]);
    expect(buildSmartActions(shared, list, 'work/shared').map(item => item.key)).toEqual(['new:1', 'new:2', 'session:x']);
  });

  it('caps new-session rows so sessions stay visible', () => {
    const many = Array.from({ length: 8 }, (_, i) => project(i + 1, `proj ${i}`, `/w/proj-${i}`));
    const list = [session('x', 8, 'Fix login', 100)];
    const result = buildSmartActions(many, list, 'proj').map(item => item.key);
    expect(result.filter(key => key.startsWith('new:'))).toHaveLength(SMART_ACTIONS_NEW_SESSION_LIMIT);
    expect(result).toContain('session:x');
  });

  it('shows only recent sessions for an empty query', () => {
    expect(keys('')).toEqual(['session:a', 'session:c', 'session:b']);
  });

  it('treats a whitespace-only query as empty', () => {
    expect(keys('   ')).toEqual(['session:a', 'session:c', 'session:b']);
  });

  it('skips sessions whose project is unknown', () => {
    expect(keys('osierocona')).toEqual([]);
  });

  it('treats special characters as plain text', () => {
    expect(keys('c++ (')).toEqual([]);
  });

  it('caps the list at the limit', () => {
    const many = Array.from({ length: 60 }, (_, i) => session(`m${i}`, 2, `Sesja ${i}`, i));
    expect(buildSmartActions(projects, many, '')).toHaveLength(SMART_ACTIONS_LIMIT);
  });

  it('carries the project and the session on a session item', () => {
    const item = buildSmartActions(projects, sessions, 'formularz')[0];
    expect(item).toMatchObject({ kind: 'session', project: { id: 1 }, session: { id: 'a' } });
  });
});

describe('clampIndex', () => {
  it('keeps the index inside the list', () => {
    expect(clampIndex(5, 3)).toBe(2);
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(2, 0)).toBe(0);
  });
});
