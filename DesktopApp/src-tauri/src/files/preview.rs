use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::domain::files::FilePreviewResponse;
use crate::error::{AppError, AppResult};
use crate::files::paths::resolve_existing;
use crate::files::{content, IMAGE_TYPES, MARKDOWN_EXTENSIONS, NOT_REGULAR_FILE};

pub const SYSTEM_OPEN_EXTENSIONS: &[&str] = &["pdf"];
pub const UNSUPPORTED_TYPE: &str = "nieobsługiwany typ pliku";
const RELATIVE_WITHOUT_PROJECT: &str = "ścieżka względna bez projektu";
const NO_HOME_DIR: &str = "brak katalogu domowego";

pub fn read_preview(
    raw: &str,
    project_root: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<FilePreviewResponse> {
    let path = resolve_link_path(raw, project_root, home)?;
    if !is_previewable(&path) {
        return Err(invalid(raw, UNSUPPORTED_TYPE));
    }
    let content = content::read_file(&path)?;
    let project_path = project_root.and_then(|root| project_relative(root, &path));
    Ok(FilePreviewResponse {
        content,
        path: path.to_string_lossy().into_owned(),
        project_path,
    })
}

pub fn resolve_system_open(
    raw: &str,
    project_root: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<PathBuf> {
    let path = resolve_link_path(raw, project_root, home)?;
    if !extension_in(&path, SYSTEM_OPEN_EXTENSIONS.iter().copied()) {
        return Err(invalid(raw, UNSUPPORTED_TYPE));
    }
    if !std::fs::metadata(&path)?.is_file() {
        return Err(invalid(raw, NOT_REGULAR_FILE));
    }
    Ok(path)
}

pub fn link_target_exists(raw: &str, project_root: Option<&Path>, home: Option<&Path>) -> bool {
    resolve_link_path(raw, project_root, home).is_ok_and(|path| path.is_file())
}

fn resolve_link_path(
    raw: &str,
    project_root: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<PathBuf> {
    let candidate = if let Some(rest) = raw.strip_prefix("~/") {
        home.ok_or_else(|| invalid(raw, NO_HOME_DIR))?.join(rest)
    } else if Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        project_root
            .ok_or_else(|| invalid(raw, RELATIVE_WITHOUT_PROJECT))?
            .join(raw)
    };
    std::fs::canonicalize(&candidate).map_err(|error| match error.kind() {
        ErrorKind::NotFound => AppError::NotFound(raw.to_string()),
        _ => AppError::from(error),
    })
}

fn is_previewable(path: &Path) -> bool {
    let image_extensions = IMAGE_TYPES.iter().map(|(extension, _)| *extension);
    extension_in(path, image_extensions.chain(MARKDOWN_EXTENSIONS.iter().copied()))
}

fn extension_in<'a>(path: &Path, mut allowed: impl Iterator<Item = &'a str>) -> bool {
    let Some(extension) = path.extension() else {
        return false;
    };
    let extension = extension.to_string_lossy().to_ascii_lowercase();
    allowed.any(|known| known == extension)
}

fn project_relative(root: &Path, path: &Path) -> Option<String> {
    let canonical_root = std::fs::canonicalize(root).ok()?;
    let relative = path.strip_prefix(&canonical_root).ok()?;
    let parts = relative
        .components()
        .map(|component| match component {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    if parts.is_empty() {
        return None;
    }
    let rel = parts.join("/");
    resolve_existing(root, &rel).ok().map(|_| rel)
}

fn invalid(raw: &str, reason: &str) -> AppError {
    AppError::InvalidPath {
        path: raw.to_string(),
        reason: reason.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::files::FileContent;
    use tempfile::tempdir;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

    fn write(dir: &Path, rel: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn canonical(path: &Path) -> String {
        std::fs::canonicalize(path).unwrap().to_string_lossy().into_owned()
    }

    #[test]
    fn previews_project_markdown_by_relative_path() {
        let project = tempdir().unwrap();
        let file = write(project.path(), "docs/spec.md", b"# Spec");
        let preview = read_preview("docs/spec.md", Some(project.path()), None).unwrap();
        assert_eq!(preview.path, canonical(&file));
        assert_eq!(preview.project_path.as_deref(), Some("docs/spec.md"));
        assert!(matches!(preview.content, FileContent::Text { ref content, .. } if content == "# Spec"));
    }

    #[test]
    fn previews_absolute_path_inside_project_with_relative_path() {
        let project = tempdir().unwrap();
        let file = write(project.path(), "assets/logo.png", PNG);
        let preview = read_preview(&file.to_string_lossy(), Some(project.path()), None).unwrap();
        assert_eq!(preview.project_path.as_deref(), Some("assets/logo.png"));
        assert!(matches!(preview.content, FileContent::Image { .. }));
    }

    #[test]
    fn previews_image_outside_project_without_relative_path() {
        let project = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let file = write(outside.path(), "shot.png", PNG);
        let preview = read_preview(&file.to_string_lossy(), Some(project.path()), None).unwrap();
        assert_eq!(preview.path, canonical(&file));
        assert_eq!(preview.project_path, None);
        match preview.content {
            FileContent::Image { data_url, .. } => assert!(data_url.starts_with("data:image/png;base64,")),
            other => panic!("expected image, got {other:?}"),
        }
    }

    #[test]
    fn previews_absolute_path_without_project() {
        let outside = tempdir().unwrap();
        let file = write(outside.path(), "notes.MD", b"text");
        let preview = read_preview(&file.to_string_lossy(), None, None).unwrap();
        assert_eq!(preview.project_path, None);
        assert!(matches!(preview.content, FileContent::Text { .. }));
    }

    #[test]
    fn expands_home_prefix() {
        let home = tempdir().unwrap();
        let file = write(home.path(), "Pictures/a.webp", b"RIFF");
        let preview = read_preview("~/Pictures/a.webp", None, Some(home.path())).unwrap();
        assert_eq!(preview.path, canonical(&file));
    }

    #[test]
    fn refuses_home_prefix_without_home() {
        let error = read_preview("~/a.png", None, None).unwrap_err();
        assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == NO_HOME_DIR));
    }

    #[test]
    fn refuses_relative_path_without_project() {
        let error = read_preview("docs/spec.md", None, None).unwrap_err();
        assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == RELATIVE_WITHOUT_PROJECT));
    }

    #[test]
    fn refuses_types_that_are_not_previewable() {
        let outside = tempdir().unwrap();
        let file = write(outside.path(), "id_rsa.txt", b"secret");
        let error = read_preview(&file.to_string_lossy(), None, None).unwrap_err();
        assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == UNSUPPORTED_TYPE));
    }

    #[cfg(unix)]
    #[test]
    fn checks_the_extension_of_the_symlink_target() {
        let outside = tempdir().unwrap();
        let secret = write(outside.path(), "secret", b"key");
        let link = outside.path().join("innocent.png");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        let error = read_preview(&link.to_string_lossy(), None, None).unwrap_err();
        assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == UNSUPPORTED_TYPE));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_leaving_the_project_has_no_relative_path() {
        let project = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let target = write(outside.path(), "shot.png", PNG);
        std::os::unix::fs::symlink(&target, project.path().join("shot.png")).unwrap();
        let preview = read_preview("shot.png", Some(project.path()), None).unwrap();
        assert_eq!(preview.path, canonical(&target));
        assert_eq!(preview.project_path, None);
    }

    #[test]
    fn file_inside_git_dir_has_no_relative_path() {
        let project = tempdir().unwrap();
        write(project.path(), ".git/notes.md", b"x");
        let preview = read_preview(".git/notes.md", Some(project.path()), None).unwrap();
        assert_eq!(preview.project_path, None);
    }

    #[test]
    fn missing_file_is_not_found() {
        let outside = tempdir().unwrap();
        let missing = outside.path().join("gone.png");
        let error = read_preview(&missing.to_string_lossy(), None, None).unwrap_err();
        assert!(matches!(error, AppError::NotFound(_)));
    }

    #[test]
    fn system_open_accepts_pdf() {
        let outside = tempdir().unwrap();
        let file = write(outside.path(), "Spec.PDF", b"%PDF");
        let resolved = resolve_system_open(&file.to_string_lossy(), None, None).unwrap();
        assert_eq!(resolved.to_string_lossy(), canonical(&file));
    }

    #[test]
    fn system_open_refuses_other_types() {
        let outside = tempdir().unwrap();
        let script = write(outside.path(), "run.sh", b"#!/bin/sh");
        let desktop = write(outside.path(), "app.desktop", b"[Desktop Entry]");
        for path in [script, desktop] {
            let error = resolve_system_open(&path.to_string_lossy(), None, None).unwrap_err();
            assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == UNSUPPORTED_TYPE));
        }
    }

    #[test]
    fn system_open_refuses_directories() {
        let outside = tempdir().unwrap();
        let dir = outside.path().join("book.pdf");
        std::fs::create_dir(&dir).unwrap();
        let error = resolve_system_open(&dir.to_string_lossy(), None, None).unwrap_err();
        assert!(matches!(error, AppError::InvalidPath { ref reason, .. } if reason == NOT_REGULAR_FILE));
    }

    #[test]
    fn link_target_exists_for_files_of_any_type() {
        let project = tempdir().unwrap();
        let home = tempdir().unwrap();
        let outside = tempdir().unwrap();
        write(project.path(), "src/main.rs", b"fn main() {}");
        write(home.path(), "notes/todo.txt", b"x");
        let absolute = write(outside.path(), "shot.png", PNG);
        assert!(link_target_exists("src/main.rs", Some(project.path()), None));
        assert!(link_target_exists("~/notes/todo.txt", None, Some(home.path())));
        assert!(link_target_exists(&absolute.to_string_lossy(), None, None));
    }

    #[test]
    fn link_target_does_not_exist_for_missing_paths_and_directories() {
        let project = tempdir().unwrap();
        std::fs::create_dir(project.path().join("conf.d")).unwrap();
        assert!(!link_target_exists("src/main.rsi", Some(project.path()), None));
        assert!(!link_target_exists("conf.d", Some(project.path()), None));
        assert!(!link_target_exists("src/main.rs", None, None));
        assert!(!link_target_exists("~/a.txt", None, None));
    }
}
