use std::path::{Path, PathBuf};
use tauri::State;
use crate::domain::Project;
use crate::error::{AppError, AppResult};
use crate::sessions::encoding::encode_project_path;
use crate::state::AppState;
use crate::db::projects_repo as repo;

#[tauri::command]
pub fn list_projects(state: State<AppState>) -> AppResult<Vec<Project>> {
    let c = state.db.get()?;
    repo::list(&c)
}

#[tauri::command]
pub fn add_project(state: State<AppState>, name: String, path: String) -> AppResult<Project> {
    let c = state.db.get()?;
    add_existing(&c, &name, &path, dirs::home_dir().as_deref())
}

pub fn add_existing(
    conn: &rusqlite::Connection,
    name: &str,
    path: &str,
    home: Option<&Path>,
) -> AppResult<Project> {
    let p = expand_home(path, home);
    if !p.is_dir() {
        return Err(AppError::InvalidPath {
            path: path.to_string(),
            reason: "katalog nie istnieje".into(),
        });
    }
    let claude_dir = encode_project_path(&p);
    repo::insert(conn, name, &p.to_string_lossy(), &claude_dir, None)
}

#[tauri::command]
pub fn update_project(
    state: State<AppState>, id: i64,
    name: Option<String>, color: Option<String>,
) -> AppResult<Project> {
    let c = state.db.get()?;
    repo::update(&c, id, name.as_deref(), color.as_deref())
}

#[tauri::command]
pub fn remove_project(state: State<AppState>, id: i64) -> AppResult<()> {
    let c = state.db.get()?;
    repo::delete(&c, id)
}

#[tauri::command]
pub fn reorder_projects(state: State<AppState>, ids: Vec<i64>) -> AppResult<()> {
    let c = state.db.get()?;
    repo::reorder(&c, &ids)
}

pub fn find_or_create(conn: &rusqlite::Connection, input: &str) -> AppResult<Project> {
    let canonical = std::fs::canonicalize(input).map_err(|_| AppError::InvalidPath {
        path: input.to_string(),
        reason: "ścieżka nie istnieje".into(),
    })?;
    if !canonical.is_dir() {
        return Err(AppError::InvalidPath {
            path: input.to_string(),
            reason: "to nie jest katalog".into(),
        });
    }
    let canonical_str = canonical.to_string_lossy().to_string();
    if let Some(existing) = repo::get_by_path(conn, &canonical_str)? {
        return Ok(existing);
    }
    if canonical_str != input {
        if let Some(existing) = repo::get_by_path(conn, input)? {
            return Ok(existing);
        }
    }
    let name = canonical
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| canonical_str.clone());
    let claude_dir = encode_project_path(&canonical);
    repo::insert(conn, &name, &canonical_str, &claude_dir, None)
}

#[tauri::command]
pub fn find_or_create_project(state: State<AppState>, path: String) -> AppResult<Project> {
    let c = state.db.get()?;
    find_or_create(&c, &path)
}

pub(crate) fn expand_home(raw: &str, home: Option<&Path>) -> PathBuf {
    match home {
        Some(h) if raw == "~" => h.to_path_buf(),
        Some(h) => match raw.strip_prefix("~/") {
            Some(rest) => h.join(rest.trim_start_matches('/')),
            None => PathBuf::from(raw),
        },
        None => PathBuf::from(raw),
    }
}

fn valid_dir_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', '\0'])
}

pub fn create_new(
    conn: &rusqlite::Connection,
    parent: &str,
    name: &str,
    home: Option<&Path>,
) -> AppResult<Project> {
    let parent_path = expand_home(parent, home);
    let location_error = |reason: &str| AppError::InvalidPath {
        path: parent.to_string(),
        reason: reason.into(),
    };
    if !parent_path.is_absolute() {
        return Err(location_error("lokalizacja musi być ścieżką bezwzględną"));
    }
    if !parent_path.exists() {
        return Err(location_error("lokalizacja nie istnieje"));
    }
    if !parent_path.is_dir() {
        return Err(location_error("lokalizacja nie jest katalogiem"));
    }
    let name = name.trim();
    if !valid_dir_name(name) {
        return Err(AppError::InvalidInput("niedozwolona nazwa katalogu".into()));
    }
    let target = parent_path.join(name);
    if let Err(e) = std::fs::create_dir(&target) {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(AppError::InvalidPath {
                path: target.to_string_lossy().to_string(),
                reason: "katalog już istnieje — użyj trybu „Istniejący katalog”".into(),
            });
        }
        return Err(e.into());
    }
    find_or_create(conn, &target.to_string_lossy())
}

#[tauri::command(async)]
pub fn create_project(state: State<AppState>, parent: String, name: String) -> AppResult<Project> {
    let c = state.db.get()?;
    create_new(&c, &parent, &name, dirs::home_dir().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    use tempfile::{NamedTempFile, tempdir};

    fn conn() -> r2d2::PooledConnection<r2d2_sqlite::SqliteConnectionManager> {
        let f = NamedTempFile::new().unwrap();
        let path = f.path().to_path_buf();
        std::mem::forget(f);
        init_pool(&path).unwrap().get().unwrap()
    }

    #[test]
    fn creates_then_reuses_project() {
        let c = conn();
        let dir = tempdir().unwrap();
        let path = dir.path().to_string_lossy().to_string();

        let a = find_or_create(&c, &path).unwrap();
        assert_eq!(a.name, dir.path().file_name().unwrap().to_string_lossy());

        let b = find_or_create(&c, &path).unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(repo::list(&c).unwrap().len(), 1);
    }

    #[test]
    fn rejects_missing_and_file() {
        let c = conn();
        assert!(find_or_create(&c, "/definitely/not/here/xyz").is_err());

        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(find_or_create(&c, &file.to_string_lossy()).is_err());
    }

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
        create_new(&c, "~//sub", "c", Some(home.path())).unwrap();
        assert!(home.path().join("sub/a").is_dir());
        assert!(home.path().join("b").is_dir());
        assert!(home.path().join("sub/c").is_dir());
    }

    #[test]
    fn adds_an_existing_directory_expanding_tilde() {
        let c = conn();
        let home = tempdir().unwrap();
        std::fs::create_dir(home.path().join("jest")).unwrap();
        let p = add_existing(&c, "jest", "~/jest", Some(home.path())).unwrap();
        assert_eq!(p.path, home.path().join("jest").to_string_lossy());
        let plain = home.path().join("jest").to_string_lossy().to_string();
        let err = add_existing(&c, "brak", &format!("{plain}-brak"), Some(home.path())).unwrap_err();
        assert!(err.to_string().contains("katalog nie istnieje"));
    }
}
