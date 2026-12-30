use crate::domain::memory::ChatAttachment;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_ATTACHMENTS: usize = 40;
pub const MAX_FILE_BYTES: u64 = 80 * 1024 * 1024;

#[tauri::command]
pub fn prepare_chat_attachments(
    paths: Vec<String>,
    limit: Option<usize>,
) -> Result<Vec<ChatAttachment>, String> {
    let files = list_dropped_files(paths, limit)?;
    let mut out = Vec::with_capacity(files.len());
    for (path, name) in files {
        out.push(read_file(&path, &name)?);
    }
    Ok(out)
}

pub fn list_dropped_files(
    paths: Vec<String>,
    limit: Option<usize>,
) -> Result<Vec<(PathBuf, String)>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }

    let cap = limit.unwrap_or(MAX_ATTACHMENTS).min(MAX_ATTACHMENTS);
    if cap == 0 {
        return Err("Слишком много вложений.".into());
    }

    let mut out = Vec::new();
    for raw in paths {
        if out.len() >= cap {
            break;
        }
        let path = PathBuf::from(&raw);
        if !path.exists() {
            continue;
        }
        let meta = fs::metadata(&path)
            .map_err(|e| format!("Не удалось прочитать {}: {e}", path.display()))?;
        if meta.is_dir() {
            collect_dir_paths(&path, &path, &mut out, cap)?;
        } else if meta.is_file() {
            let name = path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "file".into());
            out.push((path, name));
        }
    }

    if out.is_empty() {
        return Err("Не удалось прочитать файлы из перетащенного пути.".into());
    }
    Ok(out)
}

fn collect_dir_paths(
    root: &Path,
    current: &Path,
    out: &mut Vec<(PathBuf, String)>,
    cap: usize,
) -> Result<(), String> {
    if out.len() >= cap {
        return Ok(());
    }
    let meta = match fs::metadata(current) {
        Ok(meta) => meta,
        Err(_) => return Ok(()),
    };
    if meta.is_file() {
        let name = current
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| {
                current
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "file".into())
            });
        out.push((current.to_path_buf(), name));
        return Ok(());
    }
    if !meta.is_dir() {
        return Ok(());
    }
    let mut entries = match fs::read_dir(current) {
        Ok(rd) => rd.collect::<Result<Vec<_>, _>>().unwrap_or_default(),
        Err(_) => return Ok(()),
    };
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if out.len() >= cap {
            break;
        }
        collect_dir_paths(root, &entry.path(), out, cap)?;
    }
    Ok(())
}

fn read_file(path: &Path, name: &str) -> Result<ChatAttachment, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Не удалось прочитать {name}: {e}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "Файл слишком большой (максимум 80 МБ): {name}"
        ));
    }
    let bytes = fs::read(path).map_err(|e| format!("Не удалось прочитать {name}: {e}"))?;
    let (kind, mime) = classify_path(path, &bytes);
    Ok(ChatAttachment {
        kind: kind.into(),
        name: name.to_string(),
        mime,
        data: STANDARD.encode(bytes),
        encoding: Some("base64".into()),
    })
}

pub fn classify_drop_path(path: &Path, name: &str) -> Result<(String, String), String> {
    let meta = fs::metadata(path).map_err(|e| format!("Не удалось прочитать {name}: {e}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "Файл слишком большой (максимум 80 МБ): {name}"
        ));
    }
    let mut header = [0u8; 16];
    let read = std::fs::File::open(path)
        .and_then(|mut file| {
            use std::io::Read;
            file.read(&mut header)
        })
        .unwrap_or(0);
    let (kind, mime) = classify_path(path, &header[..read]);
    Ok((kind.into(), mime))
}

fn classify_path(path: &Path, bytes: &[u8]) -> (&'static str, String) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => ("image", "image/png".into()),
        Some("jpg") | Some("jpeg") => ("image", "image/jpeg".into()),
        Some("gif") => ("image", "image/gif".into()),
        Some("webp") => ("image", "image/webp".into()),
        Some("bmp") => ("image", "image/bmp".into()),
        Some("svg") => ("image", "image/svg+xml".into()),
        Some("heic") => ("image", "image/heic".into()),
        Some("mp4") => ("video", "video/mp4".into()),
        Some("webm") => ("video", "video/webm".into()),
        Some("mov") => ("video", "video/quicktime".into()),
        Some("avi") => ("video", "video/x-msvideo".into()),
        Some("mkv") => ("video", "video/x-matroska".into()),
        Some("mp3") => ("audio", "audio/mpeg".into()),
        Some("wav") => ("audio", "audio/wav".into()),
        Some("ogg") => ("audio", "audio/ogg".into()),
        Some("flac") => ("audio", "audio/flac".into()),
        Some("m4a") => ("audio", "audio/mp4".into()),
        Some("aac") => ("audio", "audio/aac".into()),
        Some("pdf") => ("file", "application/pdf".into()),
        Some("zip") => ("file", "application/zip".into()),
        Some("json") => ("file", "application/json".into()),
        Some("txt") | Some("md") | Some("csv") | Some("log") => {
            ("file", "text/plain".into())
        }
        _ => {
            if looks_like_image(bytes) {
                ("image", "image/png".into())
            } else {
                ("file", "application/octet-stream".into())
            }
        }
    }
}

#[tauri::command]
pub fn read_clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        read_windows_clipboard_text()
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("pbpaste")
            .output()
            .map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let output = std::process::Command::new("xclip")
            .args(["-selection", "clipboard", "-o"])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains('\0')
    {
        return Err("Некорректная ссылка.".into());
    }
    #[cfg(target_os = "windows")]
    {
        return open_windows_url(trimmed);
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Не удалось открыть ссылку: {e}"))?;
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Не удалось открыть ссылку: {e}"))?;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn read_windows_clipboard_text() -> Result<String, String> {
    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err("clipboard".into());
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            CloseClipboard();
            return Ok(String::new());
        }
        let locked = GlobalLock(handle) as *const u16;
        if locked.is_null() {
            CloseClipboard();
            return Err("clipboard".into());
        }
        let mut len = 0usize;
        while *locked.add(len) != 0 {
            len += 1;
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(locked, len));
        GlobalUnlock(handle);
        CloseClipboard();
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn open_windows_url(url: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let operation: Vec<u16> = std::ffi::OsStr::new("open")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let target: Vec<u16> = std::ffi::OsStr::new(url)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if (result as isize) <= 32 {
        return Err("Не удалось открыть ссылку.".into());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: *mut std::ffi::c_void,
        lp_operation: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show_cmd: i32,
    ) -> *mut std::ffi::c_void;
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn OpenClipboard(hwnd: *mut std::ffi::c_void) -> i32;
    fn CloseClipboard() -> i32;
    fn GetClipboardData(format: u32) -> *mut std::ffi::c_void;
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn GlobalLock(handle: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    fn GlobalUnlock(handle: *mut std::ffi::c_void) -> i32;
}

fn looks_like_image(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x89, b'P', b'N', b'G'])
        || bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"GIF8")
        || bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
}
