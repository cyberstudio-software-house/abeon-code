# Okno inteligentnych akcji — plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Okno otwierane skrótem (domyślnie Ctrl+P), które wyszukuje sesje ze wszystkich projektów i uruchamia nową sesję w pasującym projekcie; zastępuje `ProjectLauncher`.

**Architecture:** Nowe polecenie Tauri `list_all_sessions` zwraca `SessionMeta[]` wszystkich projektów. Komponent `SmartActions` woła je przy każdym otwarciu, pamięta ostatni wynik w zmiennej modułu i filtruje w pamięci czystą funkcją `buildSmartActions`.

**Tech Stack:** Rust (Tauri 2, rusqlite), React 19, Zustand 5, Tailwind 4, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-02-smart-actions-design.md`

## Global Constraints

- Katalog roboczy: `DesktopApp/`. Testy frontendu: `npx vitest run --maxWorkers=3 <plik>`; typy: `npm run lint`; Rust: `cd src-tauri && cargo test <nazwa>`.
- Identyfikatory po angielsku, teksty interfejsu po polsku. Bez komentarzy w kodzie.
- Każde wywołanie IPC przez `src/lib/tauri.ts`, nigdy `invoke` w komponencie.
- Globalny skrót: słuchacz na `document` z `{ capture: true }`, `preventDefault()` + `stopPropagation()`, pierwsza linia `if (useStore.getState().settingsOpen) return;`.
- Commity: Conventional Commits, zakres `desktop`, bez współautora i bez wzmianek o Claude. Praca wprost na `main`, bez pusha.
- Limity ze specyfikacji: 200 sesji na projekt (Rust), 50 pozycji na liście (frontend), cel `list_all_sessions` < 300 ms.
- Teksty: placeholder „Szukaj sesji lub projektu…”, „+ Nowa sesja”, „Wczytywanie sesji…”, „Nie udało się wczytać sesji”, „— brak —”, stopka „Enter — otwórz · Ctrl+Enter — terminal · Esc — zamknij”.

## Review Focus

1. Sesja z projektu, którego nie ma w store → pominięta, bez wyjątku (Task 2).
2. Zapytanie z samych spacji → traktowane jak puste; znaki specjalne (`c++ (`) → zwykłe zawieranie tekstu, bez wyrażeń regularnych (Task 2).
3. Odpowiedź, która wraca po zamknięciu okna albo po nowszym żądaniu → nie nadpisuje nowszych danych (Task 3).
4. Świeża odpowiedź skraca listę, gdy zaznaczona jest dalsza pozycja → zaznaczenie mieści się w liście, Enter nie rzuca błędu (Task 3).
5. Zapisany `shortcutOverrides.openProjectLauncher` → strona skrótów i dopasowanie skrótów działają (Task 3).

---

### Task 1: Polecenie `list_all_sessions`

**Files:**
- Modify: `src-tauri/src/commands/sessions.rs` (obok `active_sessions_snapshot`, ok. linii 587)
- Modify: `src-tauri/src/lib.rs` (rejestracja obok `list_active_sessions`, linia 149)
- Modify: `src/lib/tauri.ts` (obok `listSessions`, linia 79)

**Interfaces:**
- Produces (Rust): `const ALL_SESSIONS_SCAN_WINDOW: usize = 200;`, `pub fn all_sessions_snapshot(c: &r2d2::PooledConnection<r2d2_sqlite::SqliteConnectionManager>) -> AppResult<Vec<SessionMeta>>`, `#[tauri::command(async)] pub fn list_all_sessions(state: State<AppState>) -> AppResult<Vec<SessionMeta>>`.
- Produces (TS): `tauri.listAllSessions: () => Promise<SessionMeta[]>` wołające `'list_all_sessions'`.

- [ ] **Step 1: Testy** w module testów, w którym są `active_sessions_snapshot_*` (ten sam `pool()`):

```rust
#[test]
fn all_sessions_snapshot_empty_db_is_empty() {
    let p = pool();
    let c = p.get().unwrap();
    assert!(all_sessions_snapshot(&c).unwrap().is_empty());
}

#[test]
fn all_sessions_snapshot_skips_projects_without_sessions() {
    let p = pool();
    let c = p.get().unwrap();
    projects_repo::insert(&c, "Alpha", "/tmp/abeon-all-snapshot-alpha", "-tmp-abeon-all-snapshot-alpha", None).unwrap();
    projects_repo::insert(&c, "Beta", "/tmp/abeon-all-snapshot-beta", "-tmp-abeon-all-snapshot-beta", None).unwrap();
    assert!(all_sessions_snapshot(&c).unwrap().is_empty());
}
```

- [ ] **Step 2:** `cd src-tauri && cargo test all_sessions_snapshot` → błąd kompilacji (brak funkcji).
- [ ] **Step 3: Implementacja.** `all_sessions_snapshot` iteruje `projects_repo::list(c)?`, dla każdego woła `list_project_sessions(c, &proj, ALL_SESSIONS_SCAN_WINDOW)`, błąd projektu = `continue` (jak `active_sessions_snapshot`), wyniki łączy w jeden wektor. Polecenie bierze połączenie z `state.db.get()?`. Zarejestruj w `lib.rs`, dodaj wrapper w `tauri.ts`.
- [ ] **Step 4:** `cargo test all_sessions_snapshot` → 2 passed; `npm run lint` → bez błędów.
- [ ] **Step 5: Pomiar.** Tymczasowy test `#[ignore]` otwierający prawdziwą bazę aplikacji (ścieżkę weź z kodu inicjującego `AppState.db`), mierzący `all_sessions_snapshot` przez `std::time::Instant` i wypisujący czas oraz liczbę sesji; uruchom `cargo test <nazwa> -- --ignored --nocapture`. Zanotuj wynik w wiadomości commita. Powyżej 300 ms: ogranicz koszt (jedno przejście po sesjach Codex z grupowaniem po `cwd` zamiast `list_for_cwd` na projekt i/lub pominięcie `session_agent_counts` w tej ścieżce) i zmierz ponownie. Testu pomiarowego nie commituj.
- [ ] **Step 6: Commit** `feat(desktop): add list_all_sessions command`.

### Task 2: Czysta funkcja `buildSmartActions`

**Files:**
- Create: `src/lib/smartActions.ts`, `src/lib/smartActions.test.ts`

**Interfaces:**
- Consumes: `normalizeSearch` z `src/lib/settingsCategories.ts`; typy `Project`, `SessionMeta` z `src/types`.
- Produces:

```ts
export const SMART_ACTIONS_LIMIT = 50;
export type SmartActionItem =
  | { kind: 'newSession'; key: string; project: Project }
  | { kind: 'session'; key: string; project: Project; session: SessionMeta };
export function buildSmartActions(projects: Project[], sessions: SessionMeta[], query: string): SmartActionItem[];
export function clampIndex(index: number, length: number): number;
```

`key`: `new:<projectId>` / `session:<sessionId>`. `projects` przychodzi już w kolejności sidebara.

- [ ] **Step 1: Testy.** Dane: projekty `{id:1,name:'Jaśnowski',path:'/p/jasnowski-www'}`, `{id:2,name:'AbeonCode',path:'/p/abeon'}`; sesje: `a` (projekt 1, „Poprawka formularza”, lastModified 300), `b` (projekt 1, „Migracja bazy”, 100), `c` (projekt 2, „Mail do Jasnowskiego”, 200), `d` (projekt 99, „Osierocona”, 400). Przypadki (każdy osobny `it`, asercja na listę `key`):
  - `'jasnowski'` → `['new:1','session:a','session:c','session:b']`
  - `'JAŚNOWSKI'` → to samo co wyżej
  - `'jasnowski formularz'` → `['session:a']`
  - `'abeon'` → `['new:2','session:c']` (dopasowanie po nazwie)
  - `'/p/abeon'` → `['new:2','session:c']` (dopasowanie po ścieżce)
  - `''` oraz `'   '` → `['session:a','session:c','session:b']` (bez `new:*`, bez `d`)
  - `'osierocona'` → `[]`
  - `'c++ ('` → `[]`, bez wyjątku
  - 60 sesji w projekcie 2 i zapytanie `''` → długość `SMART_ACTIONS_LIMIT`
  - `clampIndex(5, 3) === 2`, `clampIndex(-1, 3) === 0`, `clampIndex(2, 0) === 0`
- [ ] **Step 2:** `npx vitest run --maxWorkers=3 src/lib/smartActions.test.ts` → FAIL (brak modułu).
- [ ] **Step 3: Implementacja.** Słowa = `normalizeSearch(query).split(/\s+/).filter(Boolean)`. Projekt pasuje, gdy każde słowo zawiera się w `normalizeSearch(name + ' ' + path)`; sesja, gdy każde słowo zawiera się w `normalizeSearch(title + ' ' + project.name + ' ' + project.path)`. Bez słów: tylko sesje. Sesje sortowane malejąco po `lastModified`; `newSession` przed sesjami; całość przycięta do limitu.
- [ ] **Step 4:** ten sam test → PASS.
- [ ] **Step 5: Commit** `feat(desktop): add smart actions matching`.

### Task 3: Komponent `SmartActions`, skrót i usunięcie `ProjectLauncher`

**Files:**
- Create: `src/components/center/SmartActions.tsx`, `src/components/center/SmartActions.test.tsx`
- Modify: `src/lib/shortcuts.ts` (`ShortcutId`, `SHORTCUTS`), `src/components/layout/AppShell.tsx` (linie 9 i 331), `src/components/layout/AppShell.test.tsx:18`, `src/components/layout/AppShellLifecycle.test.tsx:19`, `src/lib/shortcuts.test.ts` i test `ShortcutsCategory` (jeśli odwołują się do starego id), `CLAUDE.md`
- Delete: `src/components/center/ProjectLauncher.tsx`, `ProjectLauncher.test.tsx`, `src/lib/projectLauncher.ts`, `src/lib/projectLauncher.test.ts`

**Interfaces:**
- Consumes: `buildSmartActions`, `clampIndex`, `SmartActionItem` (Task 2); `tauri.listAllSessions` (Task 1); ze store `selectSortedProjects`, `openSessionTab(projectId, sessionId, title, provider)`, `openNewSessionTab(projectId)`, `openTerminal(projectId, { toggle: false })`, `enabledProviders`, `shortcutOverrides`, `settingsOpen`; `getProjectColor`, `formatRelative` (`lib/format.ts`), `ACTIVITY_DOT` (`lib/activity.ts`), `Icon`, `Kbd`.
- Produces: `export function SmartActions()`, `export function resetSmartActionsCache(): void` (czyści zapamiętany wynik, dla testów). Wpis skrótu: `{ id: 'openSmartActions', label: 'Inteligentne akcje', description: 'Otwiera okno wyszukiwania sesji i uruchamiania nowych', defaultBinding: 'mod+p' }` w miejscu `openProjectLauncher`.

- [ ] **Step 1: Testy komponentu** (wzorzec z usuwanego `ProjectLauncher.test.tsx`: `useStore.setState` z projektami `alpha`/`beta` i atrapami akcji, `vi.mock('../../lib/tauri')` z `listAllSessions`, `Element.prototype.scrollIntoView = vi.fn()`, `resetSmartActionsCache()` w `beforeEach`). Otwarcie: `fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true })`. Przypadki:
  - nic nie renderuje przed skrótem; po skrócie pole „Szukaj sesji lub projektu…” ma fokus; drugi skrót zamyka
  - skrót przy `settingsOpen: true` nie otwiera
  - przed odpowiedzią widać „Wczytywanie sesji…”; po wpisaniu `alpha` wiersz „+ Nowa sesja” jest dostępny od razu
  - po odpowiedzi z sesją `{id:'s1', projectId:1, title:'Fix login', provider:'claude', lastModified:…}` puste pole pokazuje „Fix login”; Enter woła `openSessionTab(1,'s1','Fix login','claude')` i zamyka okno
  - `alpha` + Enter → `openNewSessionTab(1)`; `alpha` + Ctrl+Enter → `openTerminal(1,{toggle:false})`
  - ArrowDown przenosi zaznaczenie, Enter działa na zaznaczonej pozycji; kliknięcie wiersza działa jak Enter
  - Esc i kliknięcie w tło zamykają
  - odrzucone `listAllSessions` → „Nie udało się wczytać sesji”, a `alpha` + Enter nadal woła `openNewSessionTab(1)`
  - brak trafień po wczytaniu → „— brak —”
  - ponowne otwarcie pokazuje poprzedni wynik od razu (przed rozstrzygnięciem drugiej obietnicy) i podmienia go po odpowiedzi
  - Review Focus 3: otwórz (żądanie A wisi), zamknij, otwórz (żądanie B), rozstrzygnij B jako `[s2]`, potem A jako `[s1]` → widać `s2`, nie `s1`
  - Review Focus 4: zapamiętane 3 sesje, ArrowDown ×2, świeża odpowiedź z 1 sesją, Enter → `openSessionTab` dla tej jednej sesji
- [ ] **Step 2: Test Review Focus 5** w `src/lib/shortcuts.test.ts`: `matchesShortcut(ctrl+p, 'openSmartActions', { openProjectLauncher: 'mod+shift+n' }) === true`; w teście `ShortcutsCategory`: render z `shortcutOverrides: { openProjectLauncher: 'mod+shift+n' }` nie rzuca i pokazuje „Inteligentne akcje”.
- [ ] **Step 3:** `npx vitest run --maxWorkers=3 src/components/center/SmartActions.test.tsx src/lib/shortcuts.test.ts` → FAIL.
- [ ] **Step 4: Implementacja.**
  - `shortcuts.ts`: podmień id i wpis jak w Interfaces.
  - `SmartActions.tsx`: szkielet i klasy z `ProjectLauncher.tsx` (`fixed inset-0 z-50 … bg-black/40 pt-[15vh]`, panel `menu-panel p-0`, `max-w-[90vw] max-h-[60vh]`), szerokość `w-[620px]`. Zmienna modułu `cachedSessions: SessionMeta[] | null` i licznik żądań; stan komponentu: `open`, `query`, `index`, `sessions`, `status: 'loading' | 'ready' | 'error'`. Przy otwarciu: `sessions = cachedSessions`, `status = cachedSessions ? 'ready' : 'loading'`, nowe żądanie; odpowiedź stosowana tylko gdy jej numer jest najnowszy (wtedy aktualizuje też `cachedSessions`); błąd przy istniejącym cache zostawia cache i `ready`. Lista = `buildSmartActions(projects, sessions ?? [], query)`; indeks używany przez `clampIndex(index, list.length)`.
  - Wiersz `session`: kropka koloru projektu, nazwa projektu (stała szerokość, `truncate`), tytuł (`flex-1 truncate`), kropka `ACTIVITY_DOT` gdy `activity !== 'idle'`, etykieta dostawcy gdy `enabledProviders.length > 1`, `formatRelative(lastModified)`. Wiersz `newSession`: kropka, nazwa projektu, „+ Nowa sesja”.
  - Komunikaty pod listą pozycji: `loading` → „Wczytywanie sesji…”, `error` → „Nie udało się wczytać sesji”, `ready` i pusta lista → „— brak —”.
  - `AppShell.tsx`: `<SmartActions />` w miejscu `<ProjectLauncher />`; popraw `vi.mock` w obu testach AppShell; usuń cztery pliki launchera.
- [ ] **Step 5:** `npx vitest run --maxWorkers=3` (całość) → PASS; `npm run lint` → bez błędów; `grep -rn "ProjectLauncher\|projectLauncher" src` → brak wyników.
- [ ] **Step 6: `CLAUDE.md`.** W „Keyboard shortcuts (global)” dodaj `Ctrl/Cmd+P` (`SmartActions.tsx`, capture, zastępuje dawny launcher, jedno pobranie `list_all_sessions` na otwarcie, filtr w `lib/smartActions.ts`); w mapie folderów dopisz `SmartActions` przy `center/` i `lib/smartActions.ts`; popraw wzmiankę „launcher” w sekcji Terminal drawer.
- [ ] **Step 7: Commit** `feat(desktop): add smart actions window replacing the project launcher`.
