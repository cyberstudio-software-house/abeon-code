# Tworzenie nowego projektu — projekt

## Cel

Dziś nowy projekt zaczyna się poza aplikacją: `mkdir`, `cd`, `abeoncode .`. Okno „Dodaj projekt”
ma umieć to samo jednym krokiem: założyć pusty katalog we wskazanej lokalizacji, zarejestrować go
jako projekt i otworzyć w nim pierwszą sesję.

Wynik ma być identyczny z `abeoncode .` w świeżym katalogu (`openProjectPath` w
`src/lib/openProject.ts`: `findOrCreateProject` + `openNewSessionTab`).

## Zakres

- Cel: katalog + projekt + pierwsza sesja, bez wychodzenia z aplikacji.
- Poza zakresem: `git init`, szablony, prompt startowy, wykrywanie skryptów w nowym katalogu
  (pusty katalog nic nie ma). Użytkownik dziś tego nie robi przy starcie.
- Anty-cel: nadpisanie lub „przejęcie” istniejącego katalogu przez tryb „Nowy katalog”.

## Podejścia

1. **Przełącznik trybu w obecnym `AddProjectDialog` (wybrane przez użytkownika).** `+` w sidebarze
   dalej otwiera jedno okno jednym kliknięciem.
2. `+` rozwija menu „Nowy projekt…” / „Dodaj istniejący…” z dwoma osobnymi oknami — czystszy kod,
   ale dodatkowe kliknięcie przy każdym dodaniu.
3. Tworzenie folderu przyciskiem systemowego okna wyboru — zależne od GTK/COSMIC i dalej bez
   otwarcia sesji. Odrzucone.

## Zachowanie

Okno „Dodaj projekt” dostaje na górze przełącznik `Nowy katalog | Istniejący katalog`.

**Tryb „Nowy katalog”** (domyślny po otwarciu okna):

```
┌ Dodaj projekt ─────────────────────────────────────┐
│ [ Nowy katalog ] [ Istniejący katalog ]             │
│ Lokalizacja  ~/projects/cyberstudio      [Wybierz…] │
│ Nazwa        moj-projekt                            │
│ Zostanie utworzony: ~/projects/cyberstudio/moj-projekt
│                     [Anuluj] [Utwórz i otwórz sesję]│
└─────────────────────────────────────────────────────┘
```

- „Lokalizacja” jest wstępnie wypełniona ustawieniem „Ścieżka bazowa projektów”
  (`projectsBasePath`); „Wybierz…” otwiera wybór katalogu od tej ścieżki. Puste ustawienie = puste
  pole.
- „Nazwa” jest jednocześnie nazwą katalogu (1:1, bez zamiany na slug) i nazwą projektu.
- Pod polami podgląd pełnej ścieżki, która powstanie.
- Przycisk „Utwórz i otwórz sesję” jest nieaktywny, dopóki lokalizacja lub nazwa jest pusta.
- Po sukcesie: lista projektów odświeżona, okno zamknięte, `openNewSessionTab(projectId)` — przy
  kilku włączonych dostawcach pojawia się zwykły wybór dostawcy.
- Błędy pokazywane w oknie (jak dziś `formatTauriError`), okno zostaje otwarte:
  - katalog już istnieje → „Katalog już istnieje — użyj trybu „Istniejący katalog”.”;
  - lokalizacja nie istnieje lub nie jest katalogiem;
  - niedozwolona nazwa: pusta, `.`, `..`, zawiera `/`, `\` lub znak NUL;
  - brak uprawnień do zapisu (komunikat systemowy).

**Tryb „Istniejący katalog”**: jak dzisiejsze okno (ścieżka, nazwa, wykryte skrypty, przycisk
„Dodaj”, bez otwierania sesji). Przełączenie na ten tryb przy pustej „Ścieżce” wpisuje w nią
ścieżkę z trybu „Nowy katalog”, więc po błędzie „katalog już istnieje” wystarczy kliknąć „Dodaj”.
Dlatego `add_project` i `detect_scripts` też rozwijają `~/`.

## Backend

Nowa komenda `create_project(parent: String, name: String) -> Project` w
`src-tauri/src/commands/projects.rs`, zarejestrowana w `lib.rs`, z wrapperem `tauri.createProject`
w `src/lib/tauri.ts` i akcją `createProject` w `projectsSlice`:

1. Rozwija `~/` w `parent`, sprawdza, że `parent` istnieje i jest katalogiem.
2. Waliduje `name` (zasady wyżej, po `trim`).
3. `std::fs::create_dir(parent/name)` — **nie** `create_dir_all`, więc literówka w lokalizacji nie
   tworzy całego drzewa; `AlreadyExists` → błąd „katalog już istnieje”.
4. Rejestruje projekt przez istniejące `find_or_create` (ta sama ścieżka co CLI: ścieżka
   kanoniczna, nazwa z katalogu, `claude_dir`).

Jeśli katalog powstał, a rejestracja się nie powiodła (błąd SQLite), katalog zostaje — pusty
katalog jest nieszkodliwy, a jego usunięcie mogłoby skasować coś, co ktoś w międzyczasie tam
zapisał.

Komenda jest `#[tauri::command(async)]`: zwykle to tylko mkdir + SQLite, ale lokalizacja może leżeć na zawieszonym dysku sieciowym, a zablokowany główny wątek GTK kończy się na COSMIC zamknięciem aplikacji.

## Decyzje wykonawcy

- Domyślny tryb po otwarciu okna to „Nowy katalog” (zgodnie ze szkicem); bez zapamiętywania
  ostatniego trybu.
- Rozwijanie `~/` w lokalizacji, bo pole można wpisać ręcznie (`~//x` to też `$HOME/x`).
- „Anuluj” zostaje aktywne w trakcie tworzenia, bo przy zawieszonym dysku sieciowym zablokowany
  przycisk uwięziłby użytkownika w oknie. Wynik, który przyjdzie po anulowaniu, jest ignorowany:
  katalog i projekt mogą powstać, ale sesja się nie otwiera.
- Usunięcie nieużywanego `src/components/sidebar/AddProjectButton.tsx` (drugi, martwy punkt wejścia
  do tego samego okna).

## Testy

- Rust (`commands/projects.rs`): tworzy katalog i rejestruje projekt; odrzuca istniejący katalog bez
  zmian na dysku i w bazie; odrzuca brakującą lokalizację; odrzuca niedozwolone nazwy; rozwija `~/`.
- Vitest (`AddProjectDialog`): domyślny tryb i wstępne wypełnienie lokalizacji, podgląd ścieżki,
  nieaktywny przycisk przy pustych polach, sukces → `createProject` + `openNewSessionTab` +
  zamknięcie, błąd → komunikat i okno otwarte, tryb „Istniejący katalog” działa jak dziś.
