# Widżet sesji (agent huddle) — plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eksperymentalny, domyślnie wyłączony widżet na wierzchu pulpitu, który pokazuje sesje Claude i pozwala odpowiedzieć na prośby o zgodę oraz proste pytania.

**Architecture:** Hook `PermissionRequest` trafia istniejącym gniazdem do nowego modułu `huddle/`, który trzyma go do decyzji. Moduł uruchamia ten sam plik programu jako osobny proces (`abeoncode huddle`, na Linuksie przez XWayland) i rozmawia z nim przez stdin/stdout. Interfejs widżetu to osobna strona `huddle.html`, bez store'u aplikacji.

**Tech Stack:** Rust (Tauri 2, tokio, serde), React 19, Tailwind 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-agent-huddle-design.md`

**Makieta:** https://claude.ai/artifact/HXSf63fzjNuNamDtDYWLpp (ekran „One open, others blink and wait”)

## Global Constraints

- Katalog roboczy: `DesktopApp/`. Rust tylko w Dockerze (Task 0). Frontend: `npx vitest run --maxWorkers=3 <plik>`, typy: `npm run lint`.
- Identyfikatory po angielsku, teksty interfejsu po polsku. Bez komentarzy w kodzie.
- Commity: Conventional Commits, zakres `desktop`, bez współautora.
- **Nie zmieniać:** `ActiveSessionsPanel`, `lib/activeSessions.ts`, `sessions/activity.rs`, `notifications/`, `QuestionCard`, `supervisor/core.rs`, `SupervisorSnapshot`, `session-hooks.json` i jego generatora. Ich testy przechodzą bez edycji.
- Przy wyłączonym widżecie polecenie startu sesji jest identyczne jak dziś.
- Odpowiedzi z widżetu tylko przez potok procesu potomnego, nigdy przez `supervisor.sock`.
- Moduł jest `#[cfg(unix)]`, tak jak `supervisor/ipc.rs`.
- Czasy: hook 600 s, odczyt klienta 590 s, trzymanie w aplikacji 570 s, blokada kliknięć 400 ms, wynik na karcie 900 ms, mocne miganie 6 s.

## Review Focus

1. „Tak” kliknięte w terminalu → karta znika, hook dostaje pustą odpowiedź (Task 1, 3).
2. Proces widżetu pada z otwartą prośbą → prośba wraca do terminala, bez czekania 570 s (Task 4).
3. Podwójne kliknięcie „Zezwól” → nie zatwierdza następnej prośby (Task 5).
4. Długie polecenie → nie da się zatwierdzić przed rozwinięciem (Task 5).
5. Supervisor włączony → `AskUserQuestion` obsługuje aplikacja, widżet nie pokazuje drugiej karty (Task 1).
6. `/clear` w sesji → widżet nadal łączy prośbę z właściwym terminalem (Task 3).

---

### Task 0: Budowanie w Dockerze

**Files:**
- Create: `DesktopApp/docker/Dockerfile`, `DesktopApp/docker/cargo.sh`

`cargo.sh` uruchamia `cargo "$@"` w obrazie `abeoncode-build` (Ubuntu 22.04, jak w `release.yml`), jako bieżący użytkownik, z woluminami na rejestr i `target`, z limitem 6 rdzeni i 9 GB. Repo montowane pod tą samą ścieżką.

- [ ] Obraz się buduje. `docker/cargo.sh test` przechodzi na niezmienionym kodzie. Zapisz wynik jako punkt odniesienia.
- [ ] Po testach `git status` nie pokazuje zmian w `src/types/` (testy ts-rs zapisują tam pliki).
- [ ] Commit: `build(desktop): add docker image for rust builds`

### Task 1: Księga próśb

**Files:**
- Create: `src-tauri/src/huddle/mod.rs`, `src-tauri/src/huddle/permissions.rs`, `src-tauri/src/domain/huddle.rs`

**Interfaces:**
- `HuddleHookInput { session_id, hook_event_name, cwd, tool_name, tool_input, permission_suggestions, pty_id }`
- `PermissionCardView { id, session_id, tool_name, detail, suggestions: Vec<String>, created_at }` (ts-rs)
- `PermissionDetail`: `Command { command, description }`, `Diff { path, added, removed, lines }`, `Question { question, options }`, `Json { text }`
- `Decision`: `Allow`, `Deny`, `Always { index }`, `Answer { option }`, `Release`
- `PermissionBook::hold(input) -> oneshot::Receiver<Option<Value>>` i strażnik `Drop`, `answer(id, Decision) -> Result<(), String>`, `settle_pty(pty_id)`, `settle_session(session_id)`, `release_all()`, `cards()`

- [ ] **Testy najpierw:**
  - kształt JSON dla `allow`, `deny` (z komunikatem „Odrzucone przez użytkownika w AbeonCode”), `always`, odpowiedzi na pytanie (`updatedInput` = oryginał + `answers`)
  - zły indeks i nieznane id zwracają błąd, nic nie wysyłają
  - sugestia `addRules` z `behavior` innym niż `allow` nie jest oferowana; indeks wskazuje na listę po odfiltrowaniu
  - etykieta mówi, gdzie zapis: „w tej sesji” albo „na stałe w tym projekcie” / „na stałe wszędzie”
  - porzucony hook usuwa kartę; `settle_*` i limit czasu dają pustą odpowiedź; dwie sesje nie wpływają na siebie
  - pytanie wieloczęściowe lub `multiSelect` → karta bez opcji, z akcją „Otwórz sesję”
- [ ] Implementacja. Wzorzec trzymania i strażnika: `SupervisorCore::on_menu` i `PendingMenu` w `supervisor/core.rs`.
- [ ] Commit: `feat(desktop): add the permission book for the session widget`

### Task 2: Hooki i kanał

**Files:**
- Create: `src-tauri/src/huddle/hooks.rs`
- Modify: `src-tauri/src/supervisor/workdir.rs` (udostępnienie `session_hooks` i `hook_group` w crate, bez zmiany treści), `supervisor/ipc.rs`, `supervisor/entry.rs`, `supervisor/runtime.rs` (gałąź w `route`), `commands/pty.rs` (wybór pliku hooków)

- `huddle-hooks.json` = grupy z `session_hooks()`, gdy poziom supervisora ≠ Off, plus `abeoncode hook huddle` na `PermissionRequest` (600 s), `Stop` i `UserPromptSubmit` (15 s).
- `HookChannel::Huddle`; `hook_request` przekazuje dla niego `pty_id`.
- `hook_read_timeout`: 590 s dla kanału `Huddle` i `PermissionRequest`.
- `commands/pty.rs`: `huddle::hooks_path(&app).or_else(|| supervisor::runtime::session_hooks_path(&app))`, tylko dla Claude. `huddle::hooks_path` zwraca `None`, gdy przełącznik jest wyłączony lub gniazdo nieaktywne.

- [ ] Testy: treść pliku dla poziomu Off i Asystent; wykrywanie podpolecenia; limity czasu; `session_hooks_json_shape` bez edycji.
- [ ] Commit: `feat(desktop): route permission hooks to the session widget`

### Task 3: Moduł w aplikacji

**Files:**
- Modify: `src-tauri/src/huddle/mod.rs`, `src-tauri/src/state.rs` lub `app.manage`, `src-tauri/src/lib.rs`, `commands/pty.rs` (`pty_write`, `pty_kill`), `remote/bridge.rs` (`write`), `commands/settings.rs` (`set_setting`)

- `on_hook`: `PermissionRequest` → przy poziomie ≠ Off i `AskUserQuestion` odpowiada pusto, w innym razie `hold`. `Stop` i `UserPromptSubmit` → `settle_session`.
- Mapa `pty_id → session_id` z każdego zdarzenia hooka, bo przy poziomie Off `/clear` nie zmienia powiązania w `SessionPtyRegistry`.
- `on_pty_input(pty_id, bytes)`: przy `\r` lub cyfrze woła `settle_pty`. Wywołane z `pty_write` i z zapisu zdalnego. Bez otwartej karty wraca od razu.
- Stan sesji: co 3 s `active_sessions_snapshot`, tylko gdy widżet działa; filtr do sesji z żywym PTY; otwarta karta ma pierwszeństwo przed wykrytym stanem.
- `set_setting("huddleEnabled")` włącza lub wyłącza moduł. Wyłączenie woła `release_all`.

- [ ] Testy: stan sesji z kartą i bez; wejście `\r`, cyfra i zwykła litera; zmiana sesji na tym samym PTY.
- [ ] Commit: `feat(desktop): track sessions and prompts for the widget`

### Task 4: Proces widżetu

**Files:**
- Create: `src-tauri/src/huddle/process.rs` (strona aplikacji), `src-tauri/src/huddle/window.rs` (strona widżetu), `src-tauri/capabilities/huddle.json`
- Modify: `src-tauri/src/lib.rs` (podpolecenie `huddle` w `run()` obok pozostałych)

- Protokół, jeden JSON na linię. Do widżetu: `{"type":"snapshot","sessions":[…],"cards":[…],"theme":"dark"}`. Z widżetu: `answer { id, decision }`, `openSession { sessionId }`.
- Aplikacja: `current_exe() huddle`, na Linuksie z `GDK_BACKEND=x11`, stdin i stdout jako potoki, stderr do logu. Koniec procesu → `release_all`, jedna ponowna próba, potem status błędu.
- Widżet: osobny `tauri::Builder` bez wtyczek (zwłaszcza bez `single-instance`), własny `data_directory`, polecenia tylko `huddle_ready`, `huddle_answer`, `huddle_open_session`, `huddle_resize`, `huddle_drag`. Koniec stdin → wyjście.
- Okno: bez ramki, przezroczyste, zawsze na wierzchu, na wszystkich obszarach, poza paskiem zadań, `focusable(false)`.
- Pozycja: `<app_data>/huddle/position.json` z nazwą monitora, stroną i odległością od krawędzi. Zakotwiczenie do bliższej krawędzi. Brak monitora → główny, bez nadpisania zapisu.
- `outer_position()` zwraca y o 36 px za małe (sprawdzone w Tauri 2.11.2). Pozycję trzyma widżet, a odczyt po przeciągnięciu jest korygowany. `is_always_on_top()` nie jest wiarygodne.
- `openSession` → istniejące `notifications::emit_activate` i podniesienie okna głównego.

- [ ] Testy: parsowanie linii (śmieci pomijane), wyliczenie pozycji dla lewej i prawej krawędzi, brakujący monitor, koniec procesu zwalnia prośby (z atrapą procesu).
- [ ] Commit: `feat(desktop): run the session widget as its own window process`

### Task 5: Interfejs widżetu

**Files:**
- Create: `huddle.html`, `src/huddle/main.tsx`, `src/huddle/HuddleWidget.tsx`, `src/huddle/HuddleCard.tsx`, `src/huddle/bridge.ts`, `src/huddle/queue.ts`, testy obok
- Modify: `vite.config.ts` (drugie wejście w `build.rollupOptions.input`)

- `src/huddle/` nie importuje `store/`. Kolory z `globals.css`, etykiety z `lib/activity.ts`.
- `queue.ts`, czysta logika: otwarta karta, oczekujące (maks. 4 i „+N więcej”), widziane, blokada 400 ms po zmianie karty.
- Karta: projekt i tytuł, treść, „Zezwól” i „Odrzuć” pod spodem (27 px). Edycja: nazwa pliku i `+2 −1`, rozwija zmianę i opcje „zawsze”.
- Polecenie powyżej 6 linii: „Pokaż całość”, „Zezwól” nieaktywne do rozwinięcia.
- Miganie: 6 s wyraźnie, potem wolne pulsowanie do otwarcia lub odpowiedzi. Przy ograniczonym ruchu brak.
- Pastylka: przeciąganie po 4 px ruchu, kliknięcie otwiera listę z tytułem, projektem i stanem.

- [ ] Testy `queue.ts` i komponentów według punktów 3 i 4 z Review Focus oraz: nowa prośba nie podmienia otwartej; po odpowiedzi otwiera się najstarsza; otwarta i odłożona nie miga.
- [ ] Commit: `feat(desktop): add the session widget interface`

### Task 6: Przełącznik

**Files:**
- Modify: `src/store/settingsSlice.ts`, `src/store/index.ts` (typ, `PERSISTED_KEYS`, zapis, odczyt), `src/components/settings/categories/NotificationsCategory.tsx`, `src/lib/settingsCategories.ts` (słowa kluczowe), `src/lib/tauri.ts`
- Create: polecenie `huddle_status` (`off`, `running`, `failed` z powodem)

- Sekcja „Eksperymentalne”, etykieta „Widżet sesji”, opis „Małe okno na wierzchu, w którym odpowiesz na prośby sesji Claude. Sesje już uruchomione trzeba wznowić.” Ukryta na Windows.

- [ ] Testy: domyślnie wyłączony, zapis i odczyt, komunikat błędu.
- [ ] Commit: `feat(desktop): add the experimental session widget switch`

### Task 7: Sprawdzenie całości

- [ ] Pełne `npm test`, `npm run lint`, `docker/cargo.sh test`, `npm run build`.
- [ ] Ręcznie z prawdziwym Claude: zezwól, odrzuć, zawsze, pytanie, Esc i „Yes” w terminalu, cztery prośby naraz, zabicie procesu widżetu, `/clear`.
- [ ] Ręcznie okno: nad zmaksymalizowanym oknem Wayland, inny obszar roboczy, lewa krawędź, restart, drugi monitor i jego odłączenie.
- [ ] Przełącznik wyłączony: `ps` nie pokazuje procesu widżetu, sesja startuje z tym samym poleceniem co dziś.
- [ ] Sekcja „Session widget” w `DesktopApp/CLAUDE.md`.
- [ ] Commit: `docs(desktop): document the session widget`
