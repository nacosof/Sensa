use crate::application::commands::attachments::{classify_drop_path, list_dropped_files};
use crate::domain::file::StoredFile;
use crate::domain::memory::{ChatAttachment, MemoryItem, NewMemoryItem};
use crate::infrastructure::{sqlite, storage};
use crate::state::AppState;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFileContent {
    pub mime: String,
    pub data: String,
}

#[tauri::command]
pub fn list_memory(
    state: State<'_, AppState>,
    kind: Option<String>,
) -> Result<Vec<MemoryItem>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    sqlite::list_items(&conn, kind.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_timeline(state: State<'_, AppState>) -> Result<Vec<MemoryItem>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    sqlite::list_history_items(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_memory(state: State<'_, AppState>, id: String) -> Result<MemoryItem, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    sqlite::get_item(&conn, &id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Запись не найдена.".into())
}

#[tauri::command]
pub fn list_memory_files(
    state: State<'_, AppState>,
    memory_id: String,
) -> Result<Vec<StoredFile>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFileIndexItem {
    pub id: String,
    pub name: String,
    pub memory_id: String,
}

#[tauri::command]
pub fn list_memory_file_index(
    state: State<'_, AppState>,
) -> Result<Vec<MemoryFileIndexItem>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let rows = sqlite::list_memory_file_records(&conn).map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|(file, memory_id, _)| MemoryFileIndexItem {
            id: file.id,
            name: file.name,
            memory_id,
        })
        .collect())
}

#[tauri::command]
pub async fn read_stored_file(
    state: State<'_, AppState>,
    file_id: String,
) -> Result<StoredFileContent, String> {
    let file = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::get_file(&conn, &file_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Файл не найден.".to_string())?
    };
    let bytes = storage::read_stored_bytes_with_remote(state.inner(), &file.rel_path, &file.remote_path).await?;
    Ok(StoredFileContent {
        mime: file.mime,
        data: STANDARD.encode(bytes),
    })
}

#[tauri::command]
pub async fn open_stored_file(
    state: State<'_, AppState>,
    file_id: String,
) -> Result<(), String> {
    if file_id.is_empty()
        || !file_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    {
        return Err("Файл не найден.".into());
    }
    let file = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::get_file(&conn, &file_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Файл не найден.".to_string())?
    };
    let bytes =
        storage::read_stored_bytes_with_remote(state.inner(), &file.rel_path, &file.remote_path)
            .await?;
    let dir = state
        .current_paths()?
        .cache_dir()
        .join("open")
        .join(&file.id);
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось подготовить файл: {e}"))?;
    let path = dir.join(open_file_name(&file.name));
    fs::write(&path, bytes).map_err(|e| format!("Не удалось подготовить файл: {e}"))?;
    open_local_path(&path)
}

fn open_file_name(name: &str) -> String {
    let base = Path::new(name.trim())
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|ch| match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            ch if ch.is_control() => '_',
            ch => ch,
        })
        .take(180)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".into()
    } else {
        cleaned
    }
}

fn open_local_path(path: &PathBuf) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Не удалось открыть файл: {e}"))?;
        Ok(())
    }
}

fn collect_folder_ids(conn: &rusqlite::Connection, id: &str) -> Result<Vec<String>, String> {
    let mut ids = vec![id.to_string()];
    let mut index = 0;
    while index < ids.len() {
        let children = sqlite::list_child_ids(conn, &ids[index]).map_err(|e| e.to_string())?;
        ids.extend(children);
        index += 1;
    }
    Ok(ids)
}

fn delete_folder_record(
    conn: &rusqlite::Connection,
    id: &str,
    deleted_at: &str,
) -> Result<Vec<String>, String> {
    let files = sqlite::list_files_for_memory(conn, id).map_err(|e| e.to_string())?;
    sqlite::remember_deleted(conn, "item", id, deleted_at).map_err(|e| e.to_string())?;
    for file in &files {
        sqlite::remember_deleted(conn, "file", &file.id, deleted_at).map_err(|e| e.to_string())?;
    }
    let mut rel_paths = files
        .iter()
        .flat_map(|file| [file.rel_path.clone(), file.remote_path.clone()])
        .filter(|path| !path.is_empty())
        .collect::<Vec<_>>();
    let undo_files = sqlite::list_undo_files_for_memory(conn, id).map_err(|e| e.to_string())?;
    for (file_id, rel_path, remote_path) in undo_files {
        sqlite::remember_deleted(conn, "file", &file_id, deleted_at).map_err(|e| e.to_string())?;
        sqlite::delete_file(conn, &file_id).map_err(|e| e.to_string())?;
        if !rel_path.is_empty() {
            rel_paths.push(rel_path);
        }
        if !remote_path.is_empty() {
            rel_paths.push(remote_path);
        }
    }
    sqlite::delete_files_for_memory(conn, id).map_err(|e| e.to_string())?;
    sqlite::mark_item_deleted(conn, id, deleted_at).map_err(|e| e.to_string())?;
    Ok(rel_paths)
}

#[tauri::command]
pub async fn delete_memory(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let rel_paths = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        let deleted_at = chrono::Utc::now().to_rfc3339();
        let ids = collect_folder_ids(&conn, &id)?;
        let mut rel_paths = Vec::new();
        for folder_id in ids {
            rel_paths.extend(delete_folder_record(&conn, &folder_id, &deleted_at)?);
        }
        rel_paths
    };
    for rel in rel_paths {
        let _ = storage::remove_stored_bytes(state.inner(), &rel).await;
    }
    storage::sync_if_enabled(state.inner()).await;
    Ok(())
}

#[tauri::command]
pub async fn add_memory(state: State<'_, AppState>, item: NewMemoryItem) -> Result<MemoryItem, String> {
    let tags = crate::domain::memory::normalize_tags(&item.kind);
    let memory = MemoryItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: "vault".into(),
        title: item.title,
        body: item.body,
        created_at: Utc::now().to_rfc3339(),
        related: item.related,
        tags: if tags.is_empty() { "vault".into() } else { tags },
        deleted_at: String::new(),
        pinned: false,
        sort_order: 0,
        parent_id: String::new(),
    };
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::insert_item(&conn, &memory).map_err(|e| e.to_string())?;
    }
    storage::sync_if_enabled(state.inner()).await;
    Ok(memory)
}

#[tauri::command]
pub async fn create_memory_folder(
    state: State<'_, AppState>,
    parent_id: String,
    title: String,
) -> Result<MemoryItem, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("Название не может быть пустым.".into());
    }
    let title: String = title.chars().take(96).collect();
    let parent_id = parent_id.trim().to_string();
    let memory = MemoryItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: "vault".into(),
        title,
        body: String::new(),
        created_at: chrono::Utc::now().to_rfc3339(),
        related: String::new(),
        tags: String::new(),
        deleted_at: String::new(),
        pinned: false,
        sort_order: 0,
        parent_id: parent_id.clone(),
    };
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &parent_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        sqlite::insert_item(&conn, &memory).map_err(|e| e.to_string())?;
    }
    storage::sync_if_enabled(state.inner()).await;
    Ok(memory)
}

#[tauri::command]
pub async fn rename_memory(
    state: State<'_, AppState>,
    id: String,
    title: String,
) -> Result<MemoryItem, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("Название не может быть пустым.".into());
    }
    let title: String = title.chars().take(96).collect();
    let item = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        sqlite::rename_item(&conn, &id, &title).map_err(|e| e.to_string())?;
        sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Запись не найдена.".to_string())?
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(item)
}

#[tauri::command]
pub async fn update_memory_tags(
    state: State<'_, AppState>,
    id: String,
    tags: String,
) -> Result<MemoryItem, String> {
    let tags = crate::domain::memory::normalize_tags(&tags);
    let item = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        sqlite::update_item_tags(&conn, &id, &tags).map_err(|e| e.to_string())?;
        sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Запись не найдена.".to_string())?
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(item)
}

#[tauri::command]
pub async fn set_memory_pinned(
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> Result<MemoryItem, String> {
    let item = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let current = sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Запись не найдена.".to_string())?;
        if !current.parent_id.trim().is_empty() {
            return Err("Вложенную папку нельзя закрепить.".into());
        }
        sqlite::set_item_pinned(&conn, &id, pinned).map_err(|e| e.to_string())?;
        sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Запись не найдена.".to_string())?
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(item)
}

#[tauri::command]
pub async fn reorder_memory(
    state: State<'_, AppState>,
    pinned: Vec<String>,
    rest: Vec<String>,
) -> Result<Vec<MemoryItem>, String> {
    let items = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::reorder_items(&conn, &pinned, &rest).map_err(|e| e.to_string())?;
        sqlite::list_items(&conn, None).map_err(|e| e.to_string())?
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(items)
}

#[tauri::command]
pub async fn update_memory_body(
    state: State<'_, AppState>,
    id: String,
    body: String,
) -> Result<MemoryItem, String> {
    let item = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        sqlite::update_item_body(&conn, &id, &body).map_err(|e| e.to_string())?;
        sqlite::get_item(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Запись не найдена.".to_string())?
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(item)
}

#[tauri::command]
pub async fn delete_memory_file(state: State<'_, AppState>, file_id: String) -> Result<(), String> {
    let paths = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let file = sqlite::get_file(&conn, &file_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Файл не найден.".to_string())?;
        sqlite::remember_deleted(&conn, "file", &file_id, &chrono::Utc::now().to_rfc3339())
            .map_err(|e| e.to_string())?;
        sqlite::delete_file(&conn, &file_id).map_err(|e| e.to_string())?;
        [file.rel_path, file.remote_path]
    };
    for rel in paths {
        if !rel.is_empty() {
            let _ = storage::remove_stored_bytes(state.inner(), &rel).await;
        }
    }
    storage::sync_if_enabled(state.inner()).await;
    Ok(())
}

async fn remove_file_records(
    state: &AppState,
    files: Vec<(String, String, String)>,
) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    let deleted_at = chrono::Utc::now().to_rfc3339();
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        for (file_id, _, _) in &files {
            sqlite::remember_deleted(&conn, "file", file_id, &deleted_at)
                .map_err(|e| e.to_string())?;
            sqlite::delete_file(&conn, file_id).map_err(|e| e.to_string())?;
        }
    }
    for (_, rel_path, remote_path) in files {
        if !rel_path.is_empty() {
            let _ = storage::remove_stored_bytes(state, &rel_path).await;
        }
        if !remote_path.is_empty() {
            let _ = storage::remove_stored_bytes(state, &remote_path).await;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_memory_files(
    state: State<'_, AppState>,
    file_ids: Vec<String>,
) -> Result<(), String> {
    let mut files = Vec::new();
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        for file_id in file_ids {
            let Some(file) = sqlite::get_file(&conn, &file_id).map_err(|e| e.to_string())? else {
                continue;
            };
            files.push((file.id, file.rel_path, file.remote_path));
        }
    }
    remove_file_records(state.inner(), files).await?;
    storage::sync_if_enabled(state.inner()).await;
    Ok(())
}

#[tauri::command]
pub fn detach_memory_files(
    state: State<'_, AppState>,
    memory_id: String,
    file_ids: Vec<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    for file_id in file_ids {
        sqlite::detach_file_for_undo(&conn, &file_id, &memory_id).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn restore_memory_files(
    state: State<'_, AppState>,
    memory_id: String,
    file_ids: Vec<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    if sqlite::get_item(&conn, &memory_id)
        .map_err(|e| e.to_string())?
        .is_none()
    {
        return Err("Запись не найдена.".into());
    }
    let existing = sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())?;
    if existing.len() + file_ids.len() > 40 {
        return Err("В записи слишком много файлов.".into());
    }
    for file_id in file_ids {
        if !sqlite::restore_detached_file(&conn, &file_id, &memory_id).map_err(|e| e.to_string())? {
            return Err("Файл не найден.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn purge_memory_files(
    state: State<'_, AppState>,
    file_ids: Vec<String>,
) -> Result<(), String> {
    let mut files = Vec::new();
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        for file_id in file_ids {
            let Some(file) = sqlite::get_file(&conn, &file_id).map_err(|e| e.to_string())? else {
                continue;
            };
            let owner = sqlite::file_memory_id(&conn, &file_id)
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            if !owner.starts_with("undo:") {
                continue;
            }
            files.push((file.id, file.rel_path, file.remote_path));
        }
    }
    remove_file_records(state.inner(), files).await?;
    storage::sync_if_enabled(state.inner()).await;
    Ok(())
}

#[tauri::command]
pub async fn move_memory_file(
    state: State<'_, AppState>,
    file_id: String,
    memory_id: String,
) -> Result<(), String> {
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_file(&conn, &file_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Файл не найден.".into());
        }
        if sqlite::get_item(&conn, &memory_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        let existing = sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())?;
        if existing.iter().any(|file| file.id == file_id) {
            return Ok(());
        }
        if existing.len() >= 40 {
            return Err("В записи слишком много файлов.".into());
        }
        sqlite::set_file_memory_id(&conn, &file_id, &memory_id).map_err(|e| e.to_string())?;
    }
    storage::sync_if_enabled(state.inner()).await;
    Ok(())
}

#[tauri::command]
pub async fn attach_memory_files(
    state: State<'_, AppState>,
    memory_id: String,
    attachments: Vec<ChatAttachment>,
) -> Result<Vec<StoredFile>, String> {
    if attachments.is_empty() {
        return Err("Добавь файл.".into());
    }
    if attachments.len() > 40 {
        return Err("Слишком много вложений (максимум 40).".into());
    }

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &memory_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }

        let existing = sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())?;
        if existing.len() + attachments.len() > 40 {
            return Err("В записи слишком много файлов.".into());
        }
    }

    let mut prepared = Vec::with_capacity(attachments.len());
    for item in &attachments {
        prepared.push(storage::store_attachment(state.inner(), item).await?);
    }

    let saved = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut saved = Vec::with_capacity(prepared.len());
        for stored_file in &prepared {
            let file = sqlite::insert_file(&conn, stored_file, None, None).map_err(|e| e.to_string())?;
            sqlite::set_file_memory_id(&conn, &file.id, &memory_id).map_err(|e| e.to_string())?;
            saved.push(file);
        }
        saved
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(saved)
}

#[tauri::command]
pub async fn attach_memory_paths(
    state: State<'_, AppState>,
    memory_id: String,
    paths: Vec<String>,
    limit: Option<usize>,
) -> Result<Vec<StoredFile>, String> {
    let dropped = list_dropped_files(paths, limit)?;
    if dropped.is_empty() {
        return Err("Добавь файл.".into());
    }
    if dropped.len() > 40 {
        return Err("Слишком много вложений (максимум 40).".into());
    }

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &memory_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }

        let existing = sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())?;
        if existing.len() + dropped.len() > 40 {
            return Err("В записи слишком много файлов.".into());
        }
    }

    let mut prepared = Vec::with_capacity(dropped.len());
    for (path, name) in &dropped {
        let (kind, mime) = classify_drop_path(path, name)?;
        prepared.push(storage::store_path(state.inner(), path, name, &kind, &mime).await?);
    }

    let saved = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut saved = Vec::with_capacity(prepared.len());
        for stored_file in &prepared {
            let file = sqlite::insert_file(&conn, stored_file, None, None).map_err(|e| e.to_string())?;
            sqlite::set_file_memory_id(&conn, &file.id, &memory_id).map_err(|e| e.to_string())?;
            saved.push(file);
        }
        saved
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(saved)
}

#[tauri::command]
pub async fn copy_memory_files(
    state: State<'_, AppState>,
    memory_id: String,
    file_ids: Vec<String>,
) -> Result<Vec<StoredFile>, String> {
    if file_ids.is_empty() {
        return Ok(Vec::new());
    }
    if file_ids.len() > 40 {
        return Err("Слишком много вложений (максимум 40).".into());
    }

    let sources = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if sqlite::get_item(&conn, &memory_id)
            .map_err(|e| e.to_string())?
            .is_none()
        {
            return Err("Запись не найдена.".into());
        }
        let existing = sqlite::list_files_for_memory(&conn, &memory_id).map_err(|e| e.to_string())?;
        if existing.len() + file_ids.len() > 40 {
            return Err("В записи слишком много файлов.".into());
        }
        let mut sources = Vec::with_capacity(file_ids.len());
        for file_id in &file_ids {
            let file = sqlite::get_file(&conn, file_id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Файл не найден.".to_string())?;
            sources.push(file);
        }
        sources
    };

    let mut prepared = Vec::with_capacity(sources.len());
    for source in &sources {
        prepared.push(storage::copy_stored_file(state.inner(), source).await?);
    }

    let saved = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut saved = Vec::with_capacity(prepared.len());
        for stored_file in &prepared {
            let file = sqlite::insert_file(&conn, stored_file, None, None).map_err(|e| e.to_string())?;
            sqlite::set_file_memory_id(&conn, &file.id, &memory_id).map_err(|e| e.to_string())?;
            saved.push(file);
        }
        saved
    };
    storage::sync_if_enabled(state.inner()).await;
    Ok(saved)
}

#[tauri::command]
pub fn stored_file_src(
    state: State<'_, AppState>,
    file_id: String,
) -> Result<Option<String>, String> {
    let file = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::get_file(&conn, &file_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Файл не найден.".to_string())?
    };
    if file.rel_path.starts_with("s3:") {
        return Ok(None);
    }
    let path = state.attachments_dir()?.join(&file.rel_path);
    if path.exists() {
        Ok(Some(path.to_string_lossy().into_owned()))
    } else {
        Ok(None)
    }
}
