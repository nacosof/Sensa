use crate::domain::memory::{
    AskResult, ChatAttachment, ChatImage, ChatMessage, ChatResult, MemoryItem,
};
use crate::domain::provider::find_meta;
use crate::infrastructure::{llm, sqlite, storage};
use crate::state::AppState;
use chrono::{DateTime, Datelike, Duration, Local, TimeZone};
use std::collections::HashSet;
use tauri::State;

#[tauri::command]
pub async fn ask_memory(state: State<'_, AppState>, query: String) -> Result<AskResult, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err("Введите запрос к памяти.".into());
    }

    let now = Local::now();
    let timeline = timeline_range(&query, now);
    let (matched, provider, files, catalog) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let matched = if let Some(range) = timeline.as_ref() {
            let catalog = sqlite::list_history_items(&conn).map_err(|e| e.to_string())?;
            timeline_matches(&catalog, range, &query)
        } else {
            sqlite::search_history_items(&conn, &query).map_err(|e| e.to_string())?
        };
        let provider = active_provider(&conn)?;
        let files = sqlite::list_memory_file_records(&conn).map_err(|e| e.to_string())?;
        let catalog = sqlite::list_items(&conn, None).map_err(|e| e.to_string())?;
        (matched, provider, files, catalog)
    };

    let fallback = if matched.is_empty() {
        timeline
            .as_ref()
            .map(|range| range.empty_answer.clone())
            .unwrap_or_else(|| format!("Ничего не нашлось по «{query}»."))
    } else if timeline.is_some() {
        format!("Сохранено записей: {}.", matched.len())
    } else {
        format!("Найдено записей: {}.", matched.len())
    };

    let Some((meta, config)) = provider else {
        return Ok(AskResult {
            query,
            answer: fallback,
            items: matched
                .into_iter()
                .filter(|item| item.deleted_at.trim().is_empty())
                .collect(),
        });
    };

    let context_items = if timeline.is_some() {
        matched.iter().take(40).cloned().collect()
    } else {
        matched.clone()
    };
    let context_items = expand_linked_items(context_items, &catalog, 12);

    let context = if context_items.is_empty() {
        "По запросу в памяти ничего не нашлось.".to_string()
    } else {
        memory_context(&context_items, 500, &files, &catalog)
    };
    let today = now.format("%d.%m.%Y %H:%M").to_string();

    let messages = vec![
        ChatMessage {
            role: "system".into(),
            content: format!(
                "Ты помогаешь искать по личной памяти и Timeline. Сейчас {today}.\n\
                 У каждой записи указано время сохранения.\n\
                 Если пользователь спрашивает, что сохранено сегодня, вчера, позавчера или в другой день, отвечай по этому времени.\n\
                 Удалённые записи остаются в истории: скажи, что они удалены, и что в них было.\n\
                 Ответь на запрос пользователя по записям ниже коротко и обычным языком, называй записи их названиями.\n\
                 Ниже уже результаты быстрого поиска по памяти: названия папок, текст, теги и имена файлов. Опирайся только на них.\n\
                 У записей указаны исходящие ссылки [[папка]] и обратные ссылки. Если нужна связанная папка, опирайся на эти связи и называй папку её названием.\n\
                 В записях бывают файлы: фото, видео, аудио и другие. Если файлы указаны, они есть в папке, даже если ты не видишь их содержимое.\n\
                 Не пиши id, оценки, служебные поля и не копируй список памяти.\n\
                 Подходящие папки приложение покажет отдельно.\n\
                 Если подходящих записей нет, скажи об этом прямо и ничего не выдумывай.\n\
                 Отвечай на языке пользователя.\n\
                 Последней строкой напиши IDS: и через запятую id подходящих записей, либо IDS: none."
            ),
            images: Vec::new(),
        },
        ChatMessage {
            role: "user".into(),
            content: format!("Запрос: {query}\n\nПамять:\n{context}"),
            images: Vec::new(),
        },
    ];

    let raw = llm::chat_completion(&meta, &config, &messages).await?;
    let (answer, mut ids) = split_search_answer(&raw);
    for id in find_uuids(&raw) {
        if !ids.iter().any(|existing| existing == &id) {
            ids.push(id);
        }
    }
    let mut items = if ids.is_empty() {
        matched.clone()
    } else {
        let mut picked = Vec::new();
        for id in ids {
            if let Some(item) = context_items.iter().find(|item| item.id == id) {
                picked.push(item.clone());
            }
        }
        if picked.is_empty() {
            matched.clone()
        } else {
            picked
        }
    }
    .into_iter()
    .filter(|item| item.deleted_at.trim().is_empty())
    .collect::<Vec<_>>();

    let answer = if answer.is_empty() || (timeline.is_some() && !matched.is_empty() && looks_unaware(&answer)) {
        if let Some(range) = timeline.as_ref() {
            timeline_listing(range, &matched, &query)
        } else if answer.is_empty() {
            fallback.clone()
        } else {
            answer
        }
    } else {
        answer
    };
    let answer = clean_search_answer(&answer);
    let answer = if answer.is_empty() { fallback } else { answer };
    append_mentioned_folders(&mut items, &answer, &catalog);

    Ok(AskResult {
        query,
        answer,
        items,
    })
}

fn active_provider(
    conn: &rusqlite::Connection,
) -> Result<Option<(crate::domain::provider::ProviderMeta, crate::domain::provider::ProviderConfig)>, String>
{
    let Some(config) = sqlite::resolve_active_config(conn).map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let Some(meta) = find_meta(&config.provider_id) else {
        return Ok(None);
    };
    if meta.key_required && config.api_key.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some((meta, config)))
}

fn plain_memory_body(body: &str) -> String {
    let trimmed = body.trim();
    if !trimmed.starts_with('{') {
        return body.to_string();
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return body.to_string();
    };
    let Some(nodes) = value.get("nodes").and_then(|nodes| nodes.as_array()) else {
        return body.to_string();
    };
    nodes
        .iter()
        .filter_map(|node| {
            if node.get("type").and_then(|kind| kind.as_str()) != Some("text") {
                return None;
            }
            node.get("value")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn split_search_answer(raw: &str) -> (String, Vec<String>) {
    let mut answer_lines = Vec::new();
    let mut ids = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed
            .strip_prefix("IDS:")
            .or_else(|| trimmed.strip_prefix("ids:"))
        {
            if rest.trim().eq_ignore_ascii_case("none") {
                continue;
            }
            ids.extend(
                rest.split(|ch: char| ch == ',' || ch.is_whitespace())
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .map(str::to_string),
            );
            continue;
        }
        answer_lines.push(line);
    }
    (answer_lines.join("\n").trim().to_string(), ids)
}

fn uuid_at(text: &str, start: usize) -> bool {
    let bytes = text.as_bytes();
    if start + 36 > bytes.len() {
        return false;
    }
    let groups = [8usize, 4, 4, 4, 12];
    let mut index = start;
    for (group, len) in groups.iter().enumerate() {
        for _ in 0..*len {
            if !bytes[index].is_ascii_hexdigit() {
                return false;
            }
            index += 1;
        }
        if group < 4 {
            if bytes[index] != b'-' {
                return false;
            }
            index += 1;
        }
    }
    true
}

fn find_uuids(text: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;
    while index + 36 <= bytes.len() {
        if uuid_at(text, index) {
            ids.push(text[index..index + 36].to_string());
            index += 36;
        } else {
            index += 1;
        }
    }
    ids
}

fn is_catalog_line(line: &str) -> bool {
    let trimmed = line.trim().trim_start_matches(|ch: char| {
        ch.is_ascii_digit() || ch == '.' || ch == ')' || ch == '-' || ch.is_whitespace()
    });
    let lower = trimmed.to_lowercase();
    lower.starts_with("содержание")
        || lower.starts_with("теги")
        || lower.starts_with("оценка")
        || lower.starts_with("примечание")
        || lower.starts_with("content")
        || lower.starts_with("tags")
        || lower.starts_with("score")
        || lower.starts_with("note:")
        || lower.contains("id=")
        || !find_uuids(line).is_empty()
}

fn clean_search_answer(answer: &str) -> String {
    let mut lines = Vec::new();
    for line in answer.lines() {
        if is_catalog_line(line) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if lines.last().is_some_and(|prev: &String| !prev.is_empty()) {
                lines.push(String::new());
            }
            continue;
        }
        lines.push(trimmed.to_string());
    }
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

#[tauri::command]
pub async fn chat_memory(
    state: State<'_, AppState>,
    chat_id: String,
    message: String,
    attachments: Option<Vec<ChatAttachment>>,
) -> Result<ChatResult, String> {
    let attachments = attachments.unwrap_or_default();
    let message = message.trim().to_string();
    if message.is_empty() && attachments.is_empty() {
        return Err("Введите сообщение или прикрепите файл.".into());
    }
    if chat_id.trim().is_empty() {
        return Err("Чат не выбран.".into());
    }
    if attachments.len() > 12 {
        return Err("Слишком много вложений (максимум 12).".into());
    }

    let (stored_message, turn_images) = compose_user_payload(&message, &attachments)?;
    let mut stored_files = Vec::with_capacity(attachments.len());
    for item in &attachments {
        stored_files.push(storage::store_attachment(state.inner(), item).await?);
    }

    let (meta, config, items, mut history, count_before, current_title, files, catalog) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let chat = sqlite::get_chat(&conn, &chat_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Чат не найден.".to_string())?;

        let config = sqlite::resolve_active_config(&conn)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Сначала выбери активного провайдера в настройках API.".to_string())?;
        let meta =
            find_meta(&config.provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
        if meta.key_required && config.api_key.trim().is_empty() {
            return Err("У активного провайдера нет API-ключа.".into());
        }

        let count_before = sqlite::count_messages(&conn, &chat_id).map_err(|e| e.to_string())?;
        if count_before == 0 {
            let provisional = provisional_title(&stored_message, &attachments);
            sqlite::rename_chat(&conn, &chat_id, &provisional).map_err(|e| e.to_string())?;
        }

        let mut file_ids = Vec::new();
        for stored_file in &stored_files {
            let saved = sqlite::insert_file(&conn, stored_file, Some(&chat_id), None)
                .map_err(|e| e.to_string())?;
            file_ids.push(saved.id);
        }

        let user_message = sqlite::insert_message(&conn, &chat_id, "user", &stored_message)
            .map_err(|e| e.to_string())?;
        for (ordinal, file_id) in file_ids.iter().enumerate() {
            sqlite::attach_to_message(&conn, &user_message.id, file_id, ordinal as i64)
                .map_err(|e| e.to_string())?;
        }

        let stored = sqlite::list_messages(&conn, &chat_id).map_err(|e| e.to_string())?;
        let history: Vec<ChatMessage> = stored
            .into_iter()
            .filter(|m| m.role == "user" || m.role == "assistant")
            .map(|m| ChatMessage {
                role: m.role,
                content: m.content,
                images: Vec::new(),
            })
            .collect();

        let search_seed = if message.is_empty() {
            attachments
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            message.clone()
        };
        let mut items = if let Some(range) = timeline_range(&search_seed, Local::now()) {
            let catalog = sqlite::list_history_items(&conn).map_err(|e| e.to_string())?;
            timeline_matches(&catalog, &range, &search_seed)
        } else {
            sqlite::search_history_items(&conn, &search_seed).map_err(|e| e.to_string())?
        };
        let item_limit = if timeline_range(&search_seed, Local::now()).is_some() {
            40
        } else {
            8
        };
        if items.len() > item_limit {
            items.truncate(item_limit);
        }

        let files = sqlite::list_memory_file_records(&conn).map_err(|e| e.to_string())?;
        let catalog = sqlite::list_items(&conn, None).map_err(|e| e.to_string())?;
        let items = expand_linked_items(items, &catalog, 12);
        (meta, config, items, history, count_before, chat.title, files, catalog)
    };

    if let Some(last) = history.last_mut() {
        if last.role == "user" {
            last.images = turn_images;
        }
    }

    let context = if items.is_empty() {
        if timeline_range(&message, Local::now()).is_some() {
            "За этот период в Timeline записей нет.".to_string()
        } else {
            "По запросу в памяти ничего не нашлось.".to_string()
        }
    } else {
        memory_context(&items, 600, &files, &catalog)
    };
    let today = Local::now().format("%d.%m.%Y %H:%M").to_string();

    let system = format!(
        "Ты личный ассистент. У тебя есть доступ к локальной памяти пользователя и Timeline.\n\
         Ниже уже результаты быстрого поиска по памяти: названия папок, текст, теги и имена файлов. Опирайся на них, если они помогают ответить.\n\
         У записей указаны исходящие ссылки [[папка]] и обратные ссылки. Если нужна связанная папка, опирайся на эти связи и называй папку её названием.\n\
         Сейчас {today}. У каждой записи указано время сохранения.\n\
         Если пользователь спрашивает, что сохранено сегодня, вчера, позавчера или в другой день, отвечай по этому времени.\n\
         Удалённые записи остаются в истории: скажи, что они удалены, и что в них было.\n\
         В записях бывают файлы: фото, видео, аудио и другие. Если файлы указаны, они есть в папке, даже если ты не видишь их содержимое.\n\
         Используй записи только если они реально помогают ответить на текущий вопрос.\n\
         Не предлагай случайные темы из памяти и не упоминай название приложения.\n\
         Если в памяти нет нужного — скажи об этом прямо.\n\
         Если пользователь прикрепил файлы или изображения — опирайся на их содержимое.\n\
         Отвечай на языке пользователя.\n\n\
         Память:\n{context}"
    );

    let mut messages = Vec::with_capacity(history.len() + 1);
    messages.push(ChatMessage {
        role: "system".into(),
        content: system,
        images: Vec::new(),
    });
    messages.extend(history);

    let has_images = messages.iter().any(|m| !m.images.is_empty());
    let answer = match llm::chat_completion(&meta, &config, &messages).await {
        Ok(answer) => answer,
        Err(err) if has_images && looks_like_vision_error(&err) => {
            vision_fallback_reply(&stored_message)
        }
        Err(err) => {
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            let _ = rollback_last_user(&conn, &chat_id);
            return Err(err);
        }
    };
    let answer = if let Some(range) = timeline_range(&message, Local::now()) {
        if items.is_empty() || looks_unaware(&answer) {
            timeline_listing(&range, &items, &message)
        } else {
            answer
        }
    } else {
        answer
    };

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        sqlite::insert_message(&conn, &chat_id, "assistant", &answer).map_err(|e| e.to_string())?;
    }

    let should_smart_title = count_before == 0 || (count_before == 4 && current_title != "Новый чат");
    if should_smart_title {
        if let Ok(title) = suggest_chat_title(&meta, &config, &stored_message, &answer).await {
            let conn = state.db.lock().map_err(|e| e.to_string())?;
            let _ = sqlite::rename_chat(&conn, &chat_id, &title);
        }
    }

    Ok(ChatResult {
        answer,
        items: items
            .into_iter()
            .filter(|item| item.deleted_at.trim().is_empty())
            .collect(),
    })
}

fn compose_user_payload(
    message: &str,
    attachments: &[ChatAttachment],
) -> Result<(String, Vec<ChatImage>), String> {
    let mut parts = Vec::new();
    if !message.is_empty() {
        parts.push(message.to_string());
    }

    let mut images = Vec::new();
    for item in attachments {
        let name = item.name.trim();
        let name = if name.is_empty() { "file" } else { name };
        match item.kind.as_str() {
            "image" => {
                if item.data.trim().is_empty() {
                    return Err(format!("Пустое изображение: {name}"));
                }
                let mime = if item.mime.trim().is_empty() {
                    "image/png".to_string()
                } else {
                    item.mime.trim().to_string()
                };
                images.push(ChatImage {
                    mime,
                    data: item.data.trim().to_string(),
                });
                parts.push(format!("[image: {name}]"));
            }
            "video" => parts.push(format!("[video: {name}]")),
            "audio" => parts.push(format!("[audio: {name}]")),
            "file" | "folder" => {
                let label = if item.kind == "folder" {
                    "folder"
                } else {
                    "file"
                };
                let encoding = item
                    .encoding
                    .as_deref()
                    .unwrap_or("")
                    .eq_ignore_ascii_case("base64");
                if encoding {
                    parts.push(format!("[{label}: {name}]"));
                } else {
                    let body = item.data.trim();
                    if body.is_empty() {
                        parts.push(format!("[{label}: {name}]\n(empty)"));
                    } else {
                        let clipped: String = body.chars().take(200_000).collect();
                        parts.push(format!("[{label}: {name}]\n{clipped}"));
                    }
                }
            }
            other => return Err(format!("Неизвестный тип вложения: {other}")),
        }
    }

    if parts.is_empty() {
        return Err("Введите сообщение или прикрепите файл.".into());
    }

    Ok((parts.join("\n\n"), images))
}

fn looks_like_vision_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    const MARKERS: &[&str] = &[
        "vision",
        "image_url",
        "image input",
        "image inputs",
        "images are not supported",
        "image not supported",
        "does not support image",
        "don't support image",
        "do not support image",
        "cannot process image",
        "can't process image",
        "unable to process image",
        "multimodal",
        "mmproj",
        "unsupported image",
        "invalid image",
        "unknown part type",
        "only text",
        "text-only",
        "text only",
    ];
    MARKERS.iter().any(|marker| lower.contains(marker))
}

fn vision_fallback_reply(user_message: &str) -> String {
    let russian = user_message.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c));
    if russian {
        "К сожалению, я не могу посмотреть это фото: у текущей модели нет режима vision.\n\nВыбери модель с поддержкой изображений и отправь снимок ещё раз.".into()
    } else {
        "Sorry — I can't view this photo: the current model has no vision support.\n\nPlease switch to a vision-capable model and send the image again.".into()
    }
}

fn provisional_title(stored: &str, attachments: &[ChatAttachment]) -> String {
    let from_text: String = stored.chars().take(48).collect();
    if !from_text.trim().is_empty() && !from_text.starts_with('[') {
        return from_text;
    }
    if let Some(first) = attachments.first() {
        let name: String = first.name.chars().take(48).collect();
        if !name.trim().is_empty() {
            return name;
        }
    }
    from_text
}

async fn suggest_chat_title(
    meta: &crate::domain::provider::ProviderMeta,
    config: &crate::domain::provider::ProviderConfig,
    user_message: &str,
    assistant_message: &str,
) -> Result<String, String> {
    let user_snip: String = user_message.chars().take(240).collect();
    let assistant_snip: String = assistant_message.chars().take(240).collect();
    let messages = vec![
        ChatMessage {
            role: "system".into(),
            content: "Придумай короткое название чата на языке пользователя: 2-6 слов, без кавычек и точки. Только название.".into(),
            images: Vec::new(),
        },
        ChatMessage {
            role: "user".into(),
            content: format!("Пользователь: {user_snip}\nАссистент: {assistant_snip}"),
            images: Vec::new(),
        },
    ];
    let raw = llm::chat_completion(meta, config, &messages).await?;
    let cleaned = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '«' || c == '»' || c == '.')
        .chars()
        .take(64)
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() {
        Err("empty title".into())
    } else {
        Ok(cleaned)
    }
}

struct TimelineRange {
    start: DateTime<Local>,
    end: DateTime<Local>,
    title_ru: String,
    title_en: String,
    empty_answer: String,
}

fn file_kind_label(kind: &str, mime: &str, name: &str) -> &'static str {
    let kind = kind.trim().to_lowercase();
    let mime = mime.trim().to_lowercase();
    let name = name.trim().to_lowercase();
    if kind == "image" || mime.starts_with("image/") || has_ext(&name, &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico", "tif", "tiff"]) {
        "фото"
    } else if kind == "video" || mime.starts_with("video/") || has_ext(&name, &["mp4", "mov", "webm", "mkv", "avi", "m4v", "wmv", "mpg", "3gp"]) {
        "видео"
    } else if kind == "audio" || mime.starts_with("audio/") || has_ext(&name, &["mp3", "wav", "flac", "aac", "ogg", "m4a"]) {
        "аудио"
    } else {
        "файл"
    }
}

fn has_ext(name: &str, exts: &[&str]) -> bool {
    exts.iter().any(|ext| name.ends_with(&format!(".{ext}")))
}

fn canvas_file_ids(body: &str) -> Vec<String> {
    let trimmed = body.trim();
    if !trimmed.starts_with('{') {
        return Vec::new();
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Vec::new();
    };
    let Some(nodes) = value.get("nodes").and_then(|nodes| nodes.as_array()) else {
        return Vec::new();
    };
    nodes
        .iter()
        .filter_map(|node| {
            if node.get("type").and_then(|kind| kind.as_str()) != Some("file") {
                return None;
            }
            node.get("id")
                .and_then(|id| id.as_str())
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
        })
        .collect()
}

fn files_label(item: &MemoryItem, files: &[(crate::domain::file::StoredFile, String, String)]) -> String {
    let mut parts = Vec::new();
    let mut seen = Vec::new();
    for (file, memory_id, _) in files {
        if memory_id != &item.id {
            continue;
        }
        seen.push(file.id.clone());
        parts.push(format!(
            "{} ({})",
            file.name,
            file_kind_label(&file.kind, &file.mime, &file.name)
        ));
    }
    for id in canvas_file_ids(&item.body) {
        if seen.iter().any(|existing| existing == &id) {
            continue;
        }
        if let Some((file, _, _)) = files.iter().find(|(file, _, _)| file.id == id) {
            parts.push(format!(
                "{} ({})",
                file.name,
                file_kind_label(&file.kind, &file.mime, &file.name)
            ));
        } else {
            parts.push("файл".into());
        }
    }
    if parts.is_empty() {
        "нет".into()
    } else {
        parts.join(", ")
    }
}

fn folder_link_titles(body: &str) -> Vec<String> {
    let text = plain_memory_body(body);
    let mut titles = Vec::new();
    let mut rest = text.as_str();
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let title = after[..end].trim();
        if !title.is_empty() && !title.contains('[') && !title.contains('\n') {
            let key = title.to_lowercase();
            if !titles.iter().any(|item: &String| item.to_lowercase() == key) {
                titles.push(title.to_string());
            }
        }
        rest = &after[end + 2..];
    }
    titles
}

fn find_folder_by_title<'a>(catalog: &'a [MemoryItem], title: &str) -> Option<&'a MemoryItem> {
    let needle = title.trim().to_lowercase();
    if needle.is_empty() {
        return None;
    }
    catalog
        .iter()
        .find(|item| item.deleted_at.trim().is_empty() && item.title.trim().to_lowercase() == needle)
}

fn outgoing_label(item: &MemoryItem, catalog: &[MemoryItem]) -> String {
    let titles = folder_link_titles(&item.body);
    if titles.is_empty() {
        return "нет".into();
    }
    titles
        .into_iter()
        .map(|title| match find_folder_by_title(catalog, &title) {
            Some(folder) => format!("[[{title}]] -> {} (id={})", folder.title, folder.id),
            None => format!("[[{title}]] -> нет папки"),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn backlink_folders<'a>(item: &MemoryItem, catalog: &'a [MemoryItem]) -> Vec<&'a MemoryItem> {
    let needle = item.title.trim().to_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    catalog
        .iter()
        .filter(|other| {
            other.id != item.id
                && other.deleted_at.trim().is_empty()
                && folder_link_titles(&other.body)
                    .iter()
                    .any(|title| title.to_lowercase() == needle)
        })
        .collect()
}

fn backlink_label(item: &MemoryItem, catalog: &[MemoryItem]) -> String {
    let links = backlink_folders(item, catalog);
    if links.is_empty() {
        return "нет".into();
    }
    links
        .into_iter()
        .map(|folder| format!("{} (id={})", folder.title, folder.id))
        .collect::<Vec<_>>()
        .join("; ")
}

fn expand_linked_items(
    mut items: Vec<MemoryItem>,
    catalog: &[MemoryItem],
    extra_limit: usize,
) -> Vec<MemoryItem> {
    let mut seen: HashSet<String> = items.iter().map(|item| item.id.clone()).collect();
    let seeds = items.clone();
    let mut added = 0usize;
    for item in &seeds {
        for title in folder_link_titles(&item.body) {
            if added >= extra_limit {
                return items;
            }
            let Some(folder) = find_folder_by_title(catalog, &title) else {
                continue;
            };
            if seen.insert(folder.id.clone()) {
                items.push(folder.clone());
                added += 1;
            }
        }
        for folder in backlink_folders(item, catalog) {
            if added >= extra_limit {
                return items;
            }
            if seen.insert(folder.id.clone()) {
                items.push(folder.clone());
                added += 1;
            }
        }
    }
    items
}

fn answer_mentions_folder(answer: &str, title: &str) -> bool {
    let needle = title.trim().to_lowercase();
    if needle.is_empty() {
        return false;
    }
    let lower = answer.to_lowercase();
    if lower.contains(&format!("[[{needle}]]")) {
        return true;
    }
    needle.chars().count() >= 3 && lower.contains(&needle)
}

fn append_mentioned_folders(items: &mut Vec<MemoryItem>, answer: &str, catalog: &[MemoryItem]) {
    let mut seen: HashSet<String> = items.iter().map(|item| item.id.clone()).collect();
    for folder in catalog {
        if folder.deleted_at.trim().is_empty()
            && answer_mentions_folder(answer, &folder.title)
            && seen.insert(folder.id.clone())
        {
            items.push(folder.clone());
        }
    }
}

fn memory_context(
    items: &[MemoryItem],
    body_limit: usize,
    files: &[(crate::domain::file::StoredFile, String, String)],
    catalog: &[MemoryItem],
) -> String {
    if items.is_empty() {
        return "В памяти пока нет записей.".to_string();
    }
    items
        .iter()
        .map(|item| {
            let body: String = plain_memory_body(&item.body).chars().take(body_limit).collect();
            format!(
                "- id={} | сохранено {}{} | {} | теги: {} | файлы: {} | исходящие: {} | обратные: {} | {}",
                item.id,
                saved_label(item),
                if item.deleted_at.trim().is_empty() {
                    ""
                } else {
                    " | удалено"
                },
                item.title,
                if item.tags.trim().is_empty() {
                    "нет"
                } else {
                    item.tags.as_str()
                },
                files_label(item, files),
                outgoing_label(item, catalog),
                backlink_label(item, catalog),
                if body.trim().is_empty() {
                    "текст: нет"
                } else {
                    body.as_str()
                }
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn timeline_range(query: &str, now: DateTime<Local>) -> Option<TimelineRange> {
    let q = normalize_query(query);
    if q.contains("позавчера") || q.contains("day before yesterday") {
        return Some(with_empty_answer(
            day_range(now, 2, "Позавчера", "The day before yesterday"),
            query,
        ));
    }
    if q.contains("вчера") || contains_word(&q, "yesterday") {
        return Some(with_empty_answer(day_range(now, 1, "Вчера", "Yesterday"), query));
    }
    if q.contains("сегодня") || contains_word(&q, "today") {
        return Some(with_empty_answer(day_range(now, 0, "Сегодня", "Today"), query));
    }
    if let Some(days) = days_ago(&q) {
        let title_ru = format!("{days} дн. назад");
        let title_en = format!("{days} days ago");
        return Some(with_empty_answer(
            day_range(now, days, &title_ru, &title_en),
            query,
        ));
    }
    if q.contains("на этой неделе") || q.contains("this week") {
        let start_day = now.date_naive() - Duration::days(now.weekday().num_days_from_monday() as i64);
        let start = local_midnight(start_day);
        return Some(TimelineRange {
            start,
            end: now + Duration::seconds(1),
            title_ru: "На этой неделе".into(),
            title_en: "This week".into(),
            empty_answer: empty_period_answer(query, "На этой неделе", "This week"),
        });
    }
    None
}

fn with_empty_answer(mut range: TimelineRange, query: &str) -> TimelineRange {
    range.empty_answer = empty_period_answer(query, &range.title_ru, &range.title_en);
    range
}

fn day_range(now: DateTime<Local>, days_ago: i64, title_ru: &str, title_en: &str) -> TimelineRange {
    let day = now.date_naive() - Duration::days(days_ago);
    let start = local_midnight(day);
    TimelineRange {
        start,
        end: start + Duration::days(1),
        title_ru: title_ru.to_string(),
        title_en: title_en.to_string(),
        empty_answer: String::new(),
    }
}

fn timeline_matches(catalog: &[MemoryItem], range: &TimelineRange, query: &str) -> Vec<MemoryItem> {
    let tokens = leftover_tokens(query);
    catalog
        .iter()
        .filter(|item| item_in_range(item, range))
        .filter(|item| tokens.is_empty() || item_matches_tokens(item, &tokens))
        .cloned()
        .collect()
}

fn leftover_tokens(query: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "что", "я", "мне", "мой", "моя", "мои", "мы", "сохранил", "сохранила", "сохранено",
        "сохранял", "сохраняла", "сохранялось", "было", "есть", "покажи", "найди", "список",
        "сегодня", "вчера", "позавчера", "назад", "день", "дня", "дней", "неделе", "этой", "на",
        "типа", "типо", "what", "did", "i", "my", "the", "a", "saved", "save", "show", "list",
        "find", "please", "today", "yesterday", "day", "days", "ago", "before", "this", "week",
        "me", "have", "has",
    ];
    normalize_query(query)
        .split(|ch: char| !ch.is_alphanumeric())
        .map(str::trim)
        .filter(|part| part.chars().count() >= 2)
        .filter(|part| !STOP.contains(part))
        .filter(|part| part.parse::<i64>().is_err())
        .map(str::to_string)
        .collect()
}

fn item_matches_tokens(item: &MemoryItem, tokens: &[String]) -> bool {
    let hay = format!(
        "{} {} {}",
        item.title,
        plain_memory_body(&item.body),
        item.tags
    )
    .to_lowercase();
    tokens.iter().any(|token| hay.contains(token))
}

fn item_in_range(item: &MemoryItem, range: &TimelineRange) -> bool {
    saved_at(item).is_some_and(|time| time >= range.start && time < range.end)
}

fn saved_at(item: &MemoryItem) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(&item.created_at)
        .ok()
        .map(|time| time.with_timezone(&Local))
}

fn saved_label(item: &MemoryItem) -> String {
    saved_at(item)
        .map(|time| time.format("%d.%m.%Y %H:%M").to_string())
        .unwrap_or_else(|| item.created_at.clone())
}

fn timeline_listing(range: &TimelineRange, items: &[MemoryItem], query: &str) -> String {
    let english = !query.chars().any(|ch| ('\u{0400}'..='\u{04FF}').contains(&ch));
    if items.is_empty() {
        return empty_period_answer(query, &range.title_ru, &range.title_en);
    }
    let title = if english { &range.title_en } else { &range.title_ru };
    let mut lines = vec![if english {
        format!("{title} saved:")
    } else {
        format!("{title} сохранено:")
    }];
    for item in items.iter().take(40) {
        if item.deleted_at.trim().is_empty() {
            lines.push(format!("- {} ({})", item.title, saved_label(item)));
        } else if english {
            lines.push(format!("- {} ({}, deleted)", item.title, saved_label(item)));
        } else {
            lines.push(format!("- {} ({}, удалено)", item.title, saved_label(item)));
        }
    }
    lines.join("\n")
}

fn empty_period_answer(query: &str, title_ru: &str, title_en: &str) -> String {
    if query.chars().any(|ch| ('\u{0400}'..='\u{04FF}').contains(&ch)) {
        format!("{title_ru} ничего не сохранялось.")
    } else {
        format!("Nothing was saved {title_en}.")
    }
}

fn looks_unaware(answer: &str) -> bool {
    let text = normalize_query(answer);
    [
        "не знаю",
        "нет доступа",
        "не могу сказать",
        "не вижу",
        "don't know",
        "do not know",
        "no access",
        "cannot tell",
        "can't tell",
    ]
    .iter()
    .any(|marker| text.contains(marker))
}

fn days_ago(query: &str) -> Option<i64> {
    let parts: Vec<&str> = query.split_whitespace().collect();
    for window in parts.windows(3) {
        let Ok(days) = window[0].parse::<i64>() else {
            continue;
        };
        let unit = window[1];
        let ago = window[2].trim_matches(|ch: char| !ch.is_alphanumeric());
        let unit_ok = unit.starts_with("дн") || unit.starts_with("ден") || unit == "day" || unit == "days";
        if days > 0 && unit_ok && (ago == "назад" || ago == "ago") {
            return Some(days);
        }
    }
    None
}

fn local_midnight(day: chrono::NaiveDate) -> DateTime<Local> {
    let naive = day.and_hms_opt(0, 0, 0).expect("midnight");
    Local
        .from_local_datetime(&naive)
        .earliest()
        .unwrap_or_else(|| Local.from_utc_datetime(&naive))
}

fn normalize_query(query: &str) -> String {
    query.to_lowercase().replace('ё', "е")
}

fn contains_word(query: &str, word: &str) -> bool {
    query
        .split(|ch: char| !ch.is_alphanumeric())
        .any(|part| part == word)
}

fn rollback_last_user(conn: &rusqlite::Connection, chat_id: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "DELETE FROM chat_messages
         WHERE id = (
           SELECT id FROM chat_messages
           WHERE chat_id = ?1 AND role = 'user'
           ORDER BY created_at DESC
           LIMIT 1
         )",
        rusqlite::params![chat_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn item(id: &str, title: &str, created_at: DateTime<Local>) -> MemoryItem {
        MemoryItem {
            id: id.into(),
            kind: "note".into(),
            title: title.into(),
            body: title.into(),
            created_at: created_at.to_rfc3339(),
            related: String::new(),
            tags: String::new(),
            deleted_at: String::new(),
            pinned: false,
            sort_order: 0,
            parent_id: String::new(),
        }
    }

    #[test]
    fn yesterday_and_day_before_are_separate_ranges() {
        let now = Local.with_ymd_and_hms(2026, 12, 23, 21, 0, 0).unwrap();
        let yesterday = timeline_range("что я вчера сохранил", now).unwrap();
        let before = timeline_range("а позавчера?", now).unwrap();
        assert_eq!(yesterday.start.date_naive().to_string(), "2026-12-22");
        assert_eq!(before.start.date_naive().to_string(), "2026-12-21");

        let catalog = vec![
            item("today", "Сегодняшнее", now),
            item(
                "yday",
                "Вчерашнее",
                Local.with_ymd_and_hms(2026, 12, 22, 18, 10, 0).unwrap(),
            ),
            item(
                "before",
                "Позавчерашнее",
                Local.with_ymd_and_hms(2026, 12, 21, 9, 0, 0).unwrap(),
            ),
        ];
        let saved_yesterday = timeline_matches(&catalog, &yesterday, "что я вчера сохранил");
        let saved_before = timeline_matches(&catalog, &before, "что я позавчера сохранил");
        assert_eq!(saved_yesterday.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), ["yday"]);
        assert_eq!(saved_before.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), ["before"]);
    }

    #[test]
    fn search_answer_hides_record_ids_and_catalog_fields() {
        let raw = "Сейчас в памяти у тебя есть следующие записи:\n\n\
1. c5f51bc4-bc99-4545-b5fc-9b7cf318bbd8 — сохранено 29.12.2026 22:05\n\
Содержание: «сэксе»\n\
Теги: секс\n\
Оценка: 2\n\n\
2. 9de86e8c-3996-4ed9-b36d-9ff03d7d46d8 — сохранено 29.12.2026 21:43\n\
Содержание: «ывавыа»\n\
Теги: ы\n\
Примечание: «ывавы»";
        assert_eq!(
            clean_search_answer(raw),
            "Сейчас в памяти у тебя есть следующие записи:"
        );
        assert_eq!(
            find_uuids(raw),
            [
                "c5f51bc4-bc99-4545-b5fc-9b7cf318bbd8",
                "9de86e8c-3996-4ed9-b36d-9ff03d7d46d8"
            ]
        );
    }

    #[test]
    fn memory_context_lists_photo_files() {
        let now = Local.with_ymd_and_hms(2026, 12, 29, 22, 5, 0).unwrap();
        let folder = item("folder", "сэксе", now);
        let files = vec![(
            crate::domain::file::StoredFile {
                id: "file-1".into(),
                kind: "image".into(),
                name: "cat.jpg".into(),
                mime: "image/jpeg".into(),
                size_bytes: 12,
                sha256: String::new(),
                rel_path: String::new(),
                remote_path: String::new(),
                created_at: now.to_rfc3339(),
                chat_id: None,
                message_id: None,
            },
            "folder".into(),
            String::new(),
        )];
        let context = memory_context(&[folder.clone()], 500, &files, &[folder]);
        assert!(context.contains("cat.jpg (фото)"));
    }
}
