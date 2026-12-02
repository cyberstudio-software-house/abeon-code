# Okno inteligentnych akcji — projekt

Data: 2026-12-02. Dotyczy: `DesktopApp/`.

## Po co

Znalezienie sesji z innego projektu wymaga dziś rozwinięcia projektu w sidebarze i doładowywania
sesji po 5. Uruchomienie nowej sesji w innym projekcie ma osobne okno (`ProjectLauncher`,
Ctrl+Shift+N), które nie zna sesji. Okno inteligentnych akcji ma przyspieszyć obie rzeczy z jednego
miejsca: skrót, kilka liter, Enter.

Docelowy zakres okna nie jest ustalony. Użytkownik chce zacząć od sesji i nowej sesji, a kolejne
rodzaje podpowiedzi dojdą później.

## Cele

- Skrót otwiera na środku okna pole tekstowe z listą podpowiedzi.
- Wpisany tekst znajduje sesje ze wszystkich projektów po tytule sesji oraz po nazwie i ścieżce
  projektu.
- Gdy tekst pasuje do projektu, lista zawiera też pozycję „Nowa sesja” dla tego projektu.
- Przykład: „jasnowski” pokazuje „Nowa sesja” w projekcie Jasnowski, wszystkie sesje tego projektu
  i sesje innych projektów, które mają „jasnowski” w tytule.
- Puste pole pokazuje ostatnio modyfikowane sesje ze wszystkich projektów.
- Podpowiedzi zmieniają się bez zauważalnego opóźnienia przy pisaniu.

## Poza zakresem

- Szukanie po treści rozmów.
- Inne rodzaje podpowiedzi (akcje, pliki, notatki, ustawienia).
- Okna odłączone (`DetachedShell`): okno działa tylko w głównym oknie, tak jak `ProjectLauncher`.
- Dopasowanie rozmyte (literówki, podciągi liter). Wystarcza zawieranie tekstu.

## Czego unikać

- Rejestru wtyczek ani abstrakcji „dostawców podpowiedzi” pod przyszłe rodzaje. Wystarczy typ
  wyliczeniowy pozycji, do którego da się dopisać kolejny wariant.
- Drugiego okna o tej samej roli obok `ProjectLauncher`.
- Odczytu z dysku przy każdym naciśnięciu klawisza.

## Rozważane podejścia

- **A. Wyszukiwanie w Rust przy każdym znaku.** Zawsze świeże dane, ale każdy znak to odczyt z
  dysku, potrzebne opóźnienie i anulowanie zapytań, podpowiedzi z poślizgiem.
- **B. Jedno pobranie przy otwarciu, filtrowanie w pamięci.** Wybrane przez użytkownika. Natychmiastowe
  podpowiedzi, dopasowanie jako czysta funkcja. Lista jest tak świeża, jak moment otwarcia okna. Skala
  na dziś: 76 katalogów projektów Claude, 377 plików sesji.
- **C. Stały indeks w SQLite odświeżany w tle.** Najszybsze i gotowe pod szukanie po treści, ale
  dużo kodu synchronizacji bez uzasadnienia przy tej skali.

## Zachowanie

### Otwieranie i zamykanie

- Nowy skrót `openSmartActions`, domyślnie `mod+p`, zmienialny w ustawieniach jak pozostałe.
  Etykieta „Inteligentne akcje”, opis „Otwiera okno wyszukiwania sesji i uruchamiania nowych”.
- Słuchacz na `document` w fazie capture, z `preventDefault` i `stopPropagation`, pomijany gdy
  `settingsOpen`. Ponowne naciśnięcie skrótu zamyka okno.
- Zamknięcie: Esc, kliknięcie w tło, wybranie pozycji.
- Skutek uboczny przyjęty przez użytkownika: Ctrl+P przestaje docierać do terminali i sesji.

### Zastąpienie `ProjectLauncher`

`ProjectLauncher.tsx`, jego test, skrót `openProjectLauncher` (Ctrl+Shift+N) i wzmianki o nim
znikają. Zapisane nadpisanie skrótu `openProjectLauncher` w `shortcutOverrides` zostaje w danych i
jest ignorowane, bez migracji. `clampIndex` z `lib/projectLauncher.ts` przechodzi do nowego modułu,
`filterProjects` znika, jeśli nic innego go nie używa.

### Wygląd

Ten sam szkielet co `ProjectLauncher` (`fixed inset-0`, tło `bg-black/40`, panel `menu-panel` od
góry na `15vh`), szerszy, ok. 620 px, `max-w-[90vw]`, `max-h-[60vh]`.

```
┌──────────────────────────────────────────────────────┐
│ 🔍 jasnowski                                         │
├──────────────────────────────────────────────────────┤
│ ● Jasnowski        + Nowa sesja                      │
│ ● Jasnowski        Poprawka formularza kontaktu  2 h │
│ ● Jasnowski        Migracja bazy na OCS        wczor.│
│ ● AbeonCode        Mail do Jasnowskiego        3 dni │
├──────────────────────────────────────────────────────┤
│ Enter — otwórz · Ctrl+Enter — terminal · Esc         │
└──────────────────────────────────────────────────────┘
```

Wiersz sesji: kropka w kolorze projektu (`getProjectColor`), nazwa projektu, tytuł sesji, względny
czas ostatniej modyfikacji. Sesja pracująca lub czekająca dostaje oznaczenie aktywności w kolorach z
`lib/activity.ts`. Gdy włączony jest więcej niż jeden dostawca, wiersz pokazuje też dostawcę.
Wiersz „Nowa sesja”: kropka, nazwa projektu, „+ Nowa sesja”.

### Pozycje i kolejność

Pozycja ma jeden z dwóch rodzajów: `newSession` (projekt) albo `session` (sesja z projektem).

Zapytanie jest dzielone na słowa po białych znakach. Porównanie ignoruje wielkość liter i polskie
znaki (`normalizeSearch` z `lib/settingsCategories.ts`; „jasnowski” znajduje „Jaśnowski”).

- `newSession` dla projektu pojawia się, gdy każde słowo zawiera się w nazwie lub ścieżce projektu.
- `session` pojawia się, gdy każde słowo zawiera się w tytule sesji, nazwie projektu lub ścieżce
  projektu. „jasnowski formularz” znajduje więc sesje projektu Jasnowski z „formularz” w tytule.
- Kolejność: najpierw pozycje `newSession` w kolejności projektów z sidebara
  (`selectSortedProjects`), potem sesje od ostatnio modyfikowanej.
- Puste zapytanie: tylko sesje, od ostatnio modyfikowanej, bez pozycji `newSession`.
- Lista pokazuje najwyżej 50 pozycji.
- Brak trafień: „— brak —”.

### Klawiatura i mysz

- Strzałki góra/dół zmieniają zaznaczenie, zaznaczona pozycja jest przewijana do widoku. Zmiana
  tekstu wraca zaznaczeniem na pierwszą pozycję.
- Enter albo kliknięcie:
  - `session`: `openSessionTab(projectId, sessionId, title, provider)`, czyli to samo co kliknięcie
    sesji w sidebarze (istniejąca zakładka sesji jest aktywowana, inaczej otwiera się historia).
  - `newSession`: `openNewSessionTab(projectId)`.
- Ctrl/Cmd+Enter na `newSession`: `openTerminal(projectId, { toggle: false })`. Na `session` działa
  jak Enter.
- Najechanie myszą zaznacza pozycję.

### Dane

- Nowe polecenie Tauri `list_all_sessions` zwraca `Vec<SessionMeta>` ze wszystkich projektów, przez
  istniejące `list_project_sessions` (Claude, Codex, OpenCode, z tytułami nadanymi ręcznie), z
  limitem 200 najnowszych sesji na projekt. Projekt, którego odczyt się nie powiedzie, jest
  pomijany, tak jak w `active_sessions_snapshot`. Typowany wrapper w `lib/tauri.ts`.
- Okno woła je przy każdym otwarciu. Projekty pochodzą ze store, więc pozycje `newSession` działają
  od razu, przed odpowiedzią.
- Ostatni wynik jest pamiętany w pamięci procesu. Ponowne otwarcie pokazuje go od razu i podmienia po
  nadejściu świeżej odpowiedzi. Przy pierwszym otwarciu, zanim przyjdzie odpowiedź, w miejscu sesji
  jest „Wczytywanie sesji…”.
- Odpowiedź, która przychodzi po zamknięciu okna albo po nowszym żądaniu, nie nadpisuje nowszych
  danych.
- Błąd polecenia: pozycje `newSession` nadal działają, w miejscu sesji „Nie udało się wczytać sesji”.
- Sesje projektu, którego nie ma już w store, są pomijane.

### Wydajność

Cel: odpowiedź `list_all_sessions` poniżej 300 ms na danych użytkownika (ok. 76 projektów, 377
sesji Claude). `list_project_sessions` skanuje katalog Codex osobno dla każdego projektu i liczy
aktywność oraz subagentów dla każdej sesji. Jeśli pomiar przekroczy cel, budujący ogranicza koszt
(jedno przejście po sesjach Codex z grupowaniem po `cwd`, pominięcie liczenia subagentów). Sposób
należy do budującego.

## Decyzje użytkownika

- Podejście B.
- Okno zastępuje `ProjectLauncher`.
- Puste pole pokazuje ostatnie sesje.
- Kolejność: „Nowa sesja” przed sesjami.
- Dopasowanie bez wielkości liter i polskich znaków, po tytule, nazwie i ścieżce projektu.
- Domyślny skrót Ctrl+P.

## Decyzje autora projektu (do sprawdzenia)

- Nazwy w kodzie: komponent `SmartActions`, skrót `openSmartActions`, moduł `lib/smartActions.ts`,
  polecenie `list_all_sessions`.
- Zapytanie wielowyrazowe: każde słowo musi pasować.
- Limity: 200 sesji na projekt po stronie Rust, 50 pozycji na liście.
- Brak pozycji `newSession` przy pustym polu (nową sesję w aktywnym projekcie daje Ctrl+N).
- Ctrl+Enter na sesji działa jak Enter.
- Tylko główne okno.
- Oznaczenie aktywności wiersza pochodzi z `SessionMeta.activity` pobranej listy, bez nakładania
  stanu ze store. Zapamiętany wynik może przez ułamek sekundy pokazywać starą aktywność, do
  nadejścia świeżej odpowiedzi.
- Skrót jest blokowany tylko przez `settingsOpen`, tak jak `ProjectLauncher`. Nad innymi dialogami
  okno się otwiera (`z-50`), bez dodatkowych warunków.
- Słuchacz capture wygrywa także z edytorem CodeMirror i polami notatek. To przyjęte.
- „Nowa sesja” przy więcej niż jednym włączonym dostawcy otwiera zakładkę wyboru dostawcy, tak jak
  Ctrl+N i dotychczasowy `ProjectLauncher`. Bez nowego punktu wejścia w `tabsSlice`.
- Sesje starsze niż 200 najnowszych w projekcie nie są wyszukiwalne w tej wersji.
- Budujący sprawdza, że nieznany klucz `openProjectLauncher` w zapisanych `shortcutOverrides` nie
  psuje wczytywania ustawień ani strony skrótów, i dodaje na to test.

## Zostawione budującemu

- Podział na komponent i czystą funkcję budującą listę pozycji, kształt typów.
- Miejsce przechowania ostatniego wyniku (zmienna modułu albo store).
- Format względnego czasu (istniejące pomocniki w `lib/format.ts`).
- Sposób dojścia do celu wydajności.

## Testy i dokumentacja

- Vitest: funkcja budująca listę (dopasowanie po tytule, nazwie, ścieżce, polskie znaki, wiele słów,
  kolejność, puste zapytanie, limit) i komponent (skrót, nawigacja klawiaturą, Enter, Ctrl+Enter,
  stan wczytywania, błąd, blokada przy `settingsOpen`).
- Cargo: `list_all_sessions` łączy projekty i pomija projekt z błędem.
- `DesktopApp/CLAUDE.md`: sekcja skrótów globalnych i mapa folderów.
- `lib/settingsCategories.ts`: słowa kluczowe kategorii skrótów obejmują nową etykietę i opis.

## Zmiany po recenzji kodu (2026-12-02)

- **Dopasowanie projektu:** słowo jest porównywane z nazwą projektu i nazwą jego katalogu (ostatni
  człon ścieżki). Pełna ścieżka jest brana pod uwagę tylko dla słowa zawierającego `/`. Powód:
  projekty leżą we wspólnych katalogach, więc „cyberstudio” albo pojedyncza litera pasowały do
  każdego projektu i lista wypełniała się wierszami „Nowa sesja”.
- **Najwyżej 5 wierszy „Nowa sesja”**, żeby sesje zawsze mieściły się na liście.
- **Okno nie otwiera się nad innym dialogiem modalnym.** Wcześniejsze założenie było błędne: dialogi
  mają ten sam `z-index` i przechwytują Esc, więc okno otwierało się pod nimi, a Esc zamykał dialog.
- **Fokus wraca** do elementu sprzed otwarcia po zamknięciu okna bez wyboru pozycji.
- **Odczyt równoległy:** `list_all_sessions` czyta projekty równolegle, a `reader::list_sessions`
  czyta pliki sesji równolegle powyżej 16 plików (także w sidebarze i odpytywaniu aktywności). Panika
  wątku jest przekazywana dalej, tak jak przed zmianą. Pomiar: 413 sesji, ok. 400 ms → ok. 85 ms.
