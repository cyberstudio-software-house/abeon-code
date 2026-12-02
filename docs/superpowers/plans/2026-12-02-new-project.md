# Tworzenie nowego projektu — plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Okno „Dodaj projekt” dostaje tryb „Nowy katalog”, który zakłada katalog, rejestruje projekt i otwiera w nim pierwszą sesję.

**Architecture:** Nowa komenda Tauri `create_project(parent, name)` robi `create_dir` i oddaje rejestrację istniejącemu `find_or_create` (ta sama ścieżka co `abeoncode .`). Frontend: wrapper w `lib/tauri.ts`, akcja `createProject` w `projectsSlice` (przeładowuje listę jak `openProjectPath`), przełącznik trybu w `AddProjectDialog`, po sukcesie `openNewSessionTab`.

**Tech Stack:** Rust (Tauri 2, rusqlite, `dirs`, `tempfile` w testach), React 19 + Zustand 5, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-02-new-project-design.md`

## Global Constraints

- Identyfikatory po angielsku, teksty UI po polsku; bez komentarzy w kodzie.
- Commity: Conventional Commits, zakres `desktop` (`feat(desktop): …`), bez trailerów co-author i Claude-Session.
- Polecenia npm/cargo uruchamiane z `DesktopApp/`.
- Teksty UI dokładnie: „Nowy katalog”, „Istniejący katalog”, „Lokalizacja”, „Nazwa”, „Ścieżka”, „Wybierz…”, „Zostanie utworzony: <ścieżka>”, „Utwórz i otwórz sesję”, „Dodaj”, „Anuluj”.
- Powody błędów w Rust dokładnie: `lokalizacja nie istnieje`, `lokalizacja nie jest katalogiem`, `lokalizacja musi być ścieżką bezwzględną`, `katalog już istnieje — użyj trybu „Istniejący katalog”`, `niedozwolona nazwa katalogu`.
- `std::fs::create_dir`, nigdy `create_dir_all`; katalog po nieudanej rejestracji zostaje.
- Testy frontendu: `npx vitest run --maxWorkers=3 <plik>` (pełny `npm test` gubi losowe testy pod obciążeniem).

## Review Focus

- Podwójne kliknięcie „Utwórz i otwórz sesję” — oczekiwane: jedno utworzenie, jedna sesja, bez błędu „katalog już istnieje” → test w Task 3.
- Lokalizacja wpisana względnie (`projects`) — oczekiwane: odmowa zamiast katalogu w cwd procesu aplikacji → test w Task 1.
- Lokalizacja z końcowym `/` (`/home/u/projects/`) — oczekiwane: podgląd bez `//` → test w Task 3.
- Nazwa ze spacjami na brzegach (`  foo  `) — oczekiwane: katalog `foo` → test w Task 1.
- Lokalizacja `~` lub `~/…` wpisana ręcznie — oczekiwane: rozwinięta do katalogu domowego → test w Task 1.

---

### Task 1: Komenda `create_project` w Rust

**Files:**
- Modify: `DesktopApp/src-tauri/src/commands/projects.rs` (nowa funkcja + komenda + testy w istniejącym `mod tests`)
- Modify: `DesktopApp/src-tauri/src/lib.rs:108-113` (rejestracja `commands::projects::create_project`)

**Interfaces:**
- Produces: `pub fn create_new(conn: &rusqlite::Connection, parent: &str, name: &str, home: Option<&std::path::Path>) -> AppResult<Project>` oraz `#[tauri::command] pub fn create_project(state: State<AppState>, parent: String, name: String) -> AppResult<Project>` (woła `create_new` z `dirs::home_dir().as_deref()`). IPC: `invoke('create_project', { parent, name })` → `Project`.

- [ ] **Step 1: Napisz testy w `mod tests` (używają istniejącego `conn()` i `tempdir`)**

```rust
#[test]
fn creates_directory_and_registers_project() {
    let c = conn();
    let base = tempdir().unwrap();
    let p = create_new(&c, &base.path().to_string_lossy(), "nowy", None).unwrap();
    let dir = base.path().join("nowy");
    assert!(dir.is_dir());
    assert_eq!(p.name, "nowy");
    assert_eq!(p.path, std::fs::canonicalize(&dir).unwrap().to_string_lossy());
    assert_eq!(repo::list(&c).unwrap().len(), 1);
}

#[test]
fn trims_the_name() {
    let c = conn();
    let base = tempdir().unwrap();
    let p = create_new(&c, &base.path().to_string_lossy(), "  foo  ", None).unwrap();
    assert!(base.path().join("foo").is_dir());
    assert_eq!(p.name, "foo");
}

#[test]
fn refuses_an_existing_directory_without_registering() {
    let c = conn();
    let base = tempdir().unwrap();
    std::fs::create_dir(base.path().join("jest")).unwrap();
    std::fs::write(base.path().join("jest/a.txt"), "x").unwrap();
    let err = create_new(&c, &base.path().to_string_lossy(), "jest", None).unwrap_err();
    assert!(err.to_string().contains("katalog już istnieje"));
    assert_eq!(std::fs::read_to_string(base.path().join("jest/a.txt")).unwrap(), "x");
    assert!(repo::list(&c).unwrap().is_empty());
}

#[test]
fn refuses_a_missing_or_file_location() {
    let c = conn();
    let base = tempdir().unwrap();
    let missing = base.path().join("brak");
    let e1 = create_new(&c, &missing.to_string_lossy(), "x", None).unwrap_err();
    assert!(e1.to_string().contains("lokalizacja nie istnieje"));
    assert!(!missing.exists());
    let file = base.path().join("plik");
    std::fs::write(&file, "x").unwrap();
    let e2 = create_new(&c, &file.to_string_lossy(), "x", None).unwrap_err();
    assert!(e2.to_string().contains("lokalizacja nie jest katalogiem"));
}

#[test]
fn refuses_a_relative_location() {
    let c = conn();
    let err = create_new(&c, "projects", "x", None).unwrap_err();
    assert!(err.to_string().contains("lokalizacja musi być ścieżką bezwzględną"));
}

#[test]
fn refuses_invalid_names() {
    let c = conn();
    let base = tempdir().unwrap();
    for name in ["", "   ", ".", "..", "a/b", "a\\b", "a\0b"] {
        let err = create_new(&c, &base.path().to_string_lossy(), name, None).unwrap_err();
        assert!(err.to_string().contains("niedozwolona nazwa katalogu"), "{name:?}");
    }
    assert_eq!(std::fs::read_dir(base.path()).unwrap().count(), 0);
}

#[test]
fn expands_tilde_in_location() {
    let c = conn();
    let home = tempdir().unwrap();
    std::fs::create_dir(home.path().join("sub")).unwrap();
    create_new(&c, "~/sub", "a", Some(home.path())).unwrap();
    create_new(&c, "~", "b", Some(home.path())).unwrap();
    assert!(home.path().join("sub/a").is_dir());
    assert!(home.path().join("b").is_dir());
}
```

- [ ] **Step 2: Uruchom testy i potwierdź, że nie przechodzą**

Run: `cd src-tauri && cargo test --lib commands::projects`
Expected: błąd kompilacji `cannot find function create_new`.

- [ ] **Step 3: Zaimplementuj `create_new` i `create_project` w `commands/projects.rs`**

Kolejność w `create_new`: rozwiń `~` / `~/` przez `home` (bez `home` zostaw tekst bez zmian) → odrzuć ścieżkę niebezwzględną (`InvalidPath`, powód `lokalizacja musi być ścieżką bezwzględną`) → brak ścieżki: `lokalizacja nie istnieje`, nie-katalog: `lokalizacja nie jest katalogiem` (oba `InvalidPath` z `path` = lokalizacja) → `name.trim()`; pusta, `.`, `..` lub zawierająca `/`, `\`, `\0` → `AppError::InvalidInput("niedozwolona nazwa katalogu")` → `std::fs::create_dir(parent.join(name))`, `ErrorKind::AlreadyExists` → `InvalidPath` z `path` = katalog docelowy i powodem `katalog już istnieje — użyj trybu „Istniejący katalog”`, inne błędy przez `?` (`AppError::Io`) → `find_or_create(conn, &target.to_string_lossy())`. Komenda synchroniczna, jak `add_project`. Zarejestruj `commands::projects::create_project` w `lib.rs` obok `add_project`.

- [ ] **Step 4: Uruchom testy i potwierdź, że przechodzą**

Run: `cd src-tauri && cargo test --lib commands::projects`
Expected: wszystkie testy modułu PASS (także dotychczasowe `creates_then_reuses_project`, `rejects_missing_and_file`).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/commands/projects.rs src-tauri/src/lib.rs
git commit -m "feat(desktop): add a command that creates a project directory and registers it"
```

---

### Task 2: Wrapper IPC i akcja `createProject` w store

**Files:**
- Modify: `DesktopApp/src/lib/tauri.ts:31-32` (obok `addProject`)
- Modify: `DesktopApp/src/store/projectsSlice.ts`
- Test: `DesktopApp/src/store/projectsSlice.test.ts`

**Interfaces:**
- Consumes: IPC `create_project` z Task 1.
- Produces: `tauri.createProject(parent: string, name: string): Promise<Project>`; w `ProjectsSlice`: `createProject: (parent: string, name: string) => Promise<Project>` — woła `tauri.createProject`, potem `await get().loadProjects()` (nie dokleja ręcznie, bo `find_or_create` może zwrócić projekt już obecny na liście), zwraca projekt z backendu.

- [ ] **Step 1: Napisz test w `projectsSlice.test.ts`**

```ts
describe('projectsSlice createProject', () => {
  beforeEach(() => { useStore.setState({ projects: [fakeProject(1, 'alpha')] }); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('creates through the backend, reloads the list and returns the project', async () => {
    vi.spyOn(tauri, 'createProject').mockResolvedValue(fakeProject(5, 'nowy'));
    vi.spyOn(tauri, 'listProjects').mockResolvedValue([fakeProject(1, 'alpha'), fakeProject(5, 'nowy')]);
    const p = await useStore.getState().createProject('/base', 'nowy');
    expect(tauri.createProject).toHaveBeenCalledWith('/base', 'nowy');
    expect(p.id).toBe(5);
    expect(useStore.getState().projects.map(x => x.id)).toEqual([1, 5]);
  });
});
```

- [ ] **Step 2: Uruchom test i potwierdź, że nie przechodzi**

Run: `npx vitest run --maxWorkers=3 src/store/projectsSlice.test.ts`
Expected: FAIL (`createProject` nie istnieje).

- [ ] **Step 3: Dodaj `tauri.createProject` (`invoke<Project>('create_project', { parent, name })`) i akcję `createProject` w `projectsSlice`**

- [ ] **Step 4: Uruchom test i lint**

Run: `npx vitest run --maxWorkers=3 src/store/projectsSlice.test.ts && npm run lint`
Expected: PASS, lint bez błędów.

- [ ] **Step 5: Commit**

```bash
git add src/lib/tauri.ts src/store/projectsSlice.ts src/store/projectsSlice.test.ts
git commit -m "feat(desktop): expose project creation to the frontend store"
```

---

### Task 3: Tryb „Nowy katalog” w `AddProjectDialog`

**Files:**
- Modify: `DesktopApp/src/components/dialogs/AddProjectDialog.tsx`
- Create: `DesktopApp/src/components/dialogs/AddProjectDialog.test.tsx`
- Delete: `DesktopApp/src/components/sidebar/AddProjectButton.tsx` (nieużywany)
- Modify: `DesktopApp/CLAUDE.md` (wpis `dialogs/`: `AddProjectDialog` ma tryby „Nowy katalog” / „Istniejący katalog”, nowy katalog idzie przez `create_project`)

**Interfaces:**
- Consumes: ze store `createProject(parent, name)` (Task 2), `addProject`, `openNewSessionTab(projectId)`, `projectsBasePath`; `Segmented` z `../settings/controls` (`labelledBy` = id nagłówka `add-project-title`).
- Produces: brak nowych eksportów; `AddProjectDialog({ onClose })` bez zmiany propsów.

Ustalenia dla implementacji: stan `mode: 'new' | 'existing'`, domyślnie `'new'`; `name` wspólne dla trybów; przełączenie trybu czyści błąd. Pola z etykietami powiązanymi przez `htmlFor`: `add-project-location` („Lokalizacja”), `add-project-name` („Nazwa”), `add-project-path` („Ścieżka”). Lokalizacja startuje z `projectsBasePath`; „Wybierz…” w trybie nowym otwiera `open({ directory: true, multiple: false, defaultPath: location || projectsBasePath || undefined })`. Podgląd „Zostanie utworzony: ” + lokalizacja bez końcowych `/` + `/` + `name.trim()`, widoczny gdy oba pola niepuste. Stan `busy` blokuje przycisk w trakcie tworzenia. Sukces: `onClose()`, potem `openNewSessionTab(project.id)`. Tryb „Istniejący katalog” zachowuje dzisiejsze pola, wykrywanie skryptów i przycisk „Dodaj”.

- [ ] **Step 1: Napisz testy w `AddProjectDialog.test.tsx`**

Mocki: `const h = vi.hoisted(() => ({ state: {}, add: vi.fn(), create: vi.fn(), openSession: vi.fn(), open: vi.fn() }))`; w `beforeEach` `vi.clearAllMocks()` i `h.state = { addProject: h.add, createProject: h.create, openNewSessionTab: h.openSession, projectsBasePath: '/home/u/projects' }`; `vi.mock('../../store', …)` jak w `EditProjectDialog.test.tsx`; `vi.mock('@tauri-apps/plugin-dialog', () => ({ open: h.open }))`; `vi.mock('../../lib/tauri', () => ({ tauri: { detectScripts: vi.fn().mockResolvedValue([]), addAction: vi.fn() } }))`.

```ts
it('opens in the new-directory mode with the location prefilled', () => {
  render(<AddProjectDialog onClose={() => {}} />);
  expect(screen.getByRole('button', { name: 'Nowy katalog' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByLabelText('Lokalizacja')).toHaveValue('/home/u/projects');
});

it('previews the path without a doubled slash', () => {
  render(<AddProjectDialog onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Lokalizacja'), { target: { value: '/home/u/projects/' } });
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: ' moj-projekt ' } });
  expect(screen.getByText('Zostanie utworzony: /home/u/projects/moj-projekt')).toBeInTheDocument();
});

it('disables the create button while the location or the name is empty', () => {
  render(<AddProjectDialog onClose={() => {}} />);
  expect(screen.getByText('Utwórz i otwórz sesję')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
  expect(screen.getByText('Utwórz i otwórz sesję')).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Lokalizacja'), { target: { value: ' ' } });
  expect(screen.getByText('Utwórz i otwórz sesję')).toBeDisabled();
});

it('creates the project, closes and opens its first session', async () => {
  h.create.mockResolvedValue({ id: 5 });
  const onClose = vi.fn();
  render(<AddProjectDialog onClose={onClose} />);
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: ' moj-projekt ' } });
  fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
  await waitFor(() => expect(h.openSession).toHaveBeenCalledWith(5));
  expect(h.create).toHaveBeenCalledWith('/home/u/projects', 'moj-projekt');
  expect(onClose).toHaveBeenCalledOnce();
});

it('shows the error and stays open when creating fails', async () => {
  h.create.mockRejectedValue({ code: 'invalid_path', message: 'invalid path /home/u/projects/x: katalog już istnieje — użyj trybu „Istniejący katalog”' });
  const onClose = vi.fn();
  render(<AddProjectDialog onClose={onClose} />);
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
  fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
  expect(await screen.findByText(/katalog już istnieje/)).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  expect(h.openSession).not.toHaveBeenCalled();
});

it('creates once when the button is clicked twice', async () => {
  h.create.mockReturnValue(new Promise(() => {}));
  render(<AddProjectDialog onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
  fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
  fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
  expect(h.create).toHaveBeenCalledTimes(1);
});

it('picks the location with the folder dialog', async () => {
  h.open.mockResolvedValue('/picked');
  render(<AddProjectDialog onClose={() => {}} />);
  fireEvent.click(screen.getByText('Wybierz…'));
  await waitFor(() => expect(screen.getByLabelText('Lokalizacja')).toHaveValue('/picked'));
  expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, defaultPath: '/home/u/projects' }));
});

it('keeps the existing-directory mode adding without opening a session', async () => {
  h.add.mockResolvedValue({ id: 9 });
  const onClose = vi.fn();
  render(<AddProjectDialog onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Istniejący katalog' }));
  fireEvent.change(screen.getByLabelText('Ścieżka'), { target: { value: '/p/x' } });
  fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
  fireEvent.click(screen.getByText('Dodaj'));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(h.add).toHaveBeenCalledWith('x', '/p/x');
  expect(h.openSession).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Uruchom testy i potwierdź, że nie przechodzą**

Run: `npx vitest run --maxWorkers=3 src/components/dialogs/AddProjectDialog.test.tsx`
Expected: FAIL (brak przycisku „Nowy katalog”, brak etykiety „Lokalizacja”).

- [ ] **Step 3: Zaimplementuj tryby w `AddProjectDialog.tsx`, usuń `AddProjectButton.tsx`, dopisz wpis w `DesktopApp/CLAUDE.md`**

- [ ] **Step 4: Uruchom testy okna i sidebaru oraz lint**

Run: `npx vitest run --maxWorkers=3 src/components/dialogs/AddProjectDialog.test.tsx src/components/sidebar && npm run lint`
Expected: PASS, lint bez błędów.

- [ ] **Step 5: Commit**

```bash
git add src/components/dialogs/AddProjectDialog.tsx src/components/dialogs/AddProjectDialog.test.tsx CLAUDE.md
git rm src/components/sidebar/AddProjectButton.tsx
git commit -m "feat(desktop): create a new project directory and open its first session"
```

---

### Task 4: Weryfikacja całości

- [ ] **Step 1:** `npx vitest run --maxWorkers=3` — wszystkie testy PASS.
- [ ] **Step 2:** `npm run test:rust` — wszystkie testy PASS.
- [ ] **Step 3:** `npm run lint` — zero błędów.
