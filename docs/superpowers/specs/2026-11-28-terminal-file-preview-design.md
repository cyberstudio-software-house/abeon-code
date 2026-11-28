# Podgląd plików klikniętych w terminalu — projekt

## Cel

W trakcie sesji w terminalu pojawiają się ścieżki do „assetów”: obrazków wklejonych do sesji
(`/tmp/abeoncode-images/<uuid>.png`), zrzutów, plików Markdown ze specyfikacją. Ctrl+klik w taką
ścieżkę ma pokazać zawartość pliku w AbeonCode, zamiast otwierać zewnętrzny edytor.

## Stan wyjściowy

- `TerminalView` rejestruje własny `ILinkProvider` (regex ścieżek z opcjonalnym `:linia:kolumna`).
  Ctrl+klik woła `open_in_editor` (VS Code / Cursor / Zed z `--goto`, w ostateczności `xdg-open`).
- Zakładka `file` (przeglądarka plików) pokazuje obrazki, Markdown i tekst, ale przyjmuje wyłącznie
  ścieżki względne wewnątrz projektu (`resolve_existing`).
- Obrazki z `/tmp/abeoncode-images` są kasowane przy zamknięciu PTY (`cleanup_clipboard_images`),
  więc podgląd działa tylko, dopóki sesja żyje.

## Podejścia

1. **Podział według typu pliku (wybrane przez użytkownika).** Obrazki i Markdown otwierają podgląd w
   aplikacji, PDF w systemowej przeglądarce, reszta jak dziś w edytorze z numerem linii.
2. Wszystko w podglądzie aplikacji z przyciskiem „Otwórz w edytorze” — skok do linii kodu wymaga
   dodatkowego kliknięcia.
3. Zwykły klik = podgląd, Ctrl+klik = edytor — łatwo coś otworzyć przypadkiem przy zaznaczaniu.

## Zachowanie

Gest pozostaje bez zmian: Ctrl+klik (Cmd+klik na macOS).

| Ścieżka | Akcja |
|---|---|
| obrazek (`png jpg jpeg gif webp svg`) | podgląd w aplikacji, także z `:linia` |
| Markdown (`md markdown mdx`) bez numeru linii | podgląd w aplikacji |
| Markdown z numerem linii (`spec.md:42`) | edytor, jak dziś — link wskazuje miejsce |
| `pdf` | domyślna aplikacja systemowa |
| każda inna | edytor, jak dziś |

**Podgląd** to okno dialogowe nad terminalem (portal do `document.body`): nagłówek z nazwą i pełną
ścieżką, treść (obrazek dopasowany do okna albo wyrenderowany Markdown), przyciski „Otwórz w
zakładce” (tylko dla pliku wewnątrz projektu — otwiera istniejącą zakładkę `file`), „Otwórz w
edytorze” i „Zamknij”. Esc i klik w tło zamykają okno, fokus wraca do terminala. Plik, który już nie
istnieje, daje komunikat w oknie (typowo obrazek z zamkniętej sesji).

## Bezpieczeństwo

- Nowe komendy przyjmują surową ścieżkę z terminala (bezwzględną, `~/…` albo względną do projektu),
  kanonizują ją i dopiero na **ścieżce docelowej** (po rozwiązaniu dowiązań) sprawdzają rozszerzenie.
- Odczyt poza projektem tylko dla obrazków i Markdown; limity i obsługa nie-zwykłych plików z
  `files/content.rs` (1 MiB tekst, 10 MiB obrazek, FIFO odrzucane).
- Otwieranie aplikacją systemową tylko dla `pdf` i tylko dla zwykłego pliku — nigdy dla skryptów
  czy `.desktop`, które `xdg-open` mógłby uruchomić.
- „Otwórz w zakładce” dostaje ścieżkę względną tylko wtedy, gdy plik docelowy leży w projekcie i
  przechodzi `resolve_existing` (np. nic z `.git`).

## Poza zakresem

- Podgląd PDF w aplikacji (wymagałby pdf.js — WebKitGTK nie ma wbudowanego podglądu).
- Podgląd innych formatów tekstowych (JSON, YAML, txt) — zostają w edytorze.
- Zmiana gestu na zwykły klik.
