use crate::domain::provider::{
    catalog, find_meta, is_configured, ActiveProviderInfo, ProviderConfig, ProviderMeta,
    ProviderStatus, ProviderTestResult, SaveProviderInput,
};
use crate::infrastructure::{llm, sqlite};
use crate::state::AppState;
use tauri::State;

fn status_for(meta: ProviderMeta, config: ProviderConfig, active_id: Option<&str>) -> ProviderStatus {
    let configured = is_configured(&meta, &config);
    ProviderStatus {
        is_active: active_id == Some(config.id.as_str()),
        configured,
        meta,
        config,
    }
}

fn load_config(conn: &rusqlite::Connection, id: &str) -> Result<ProviderConfig, String> {
    sqlite::get_config_by_id(conn, id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Ключ не найден.".to_string())
}

#[tauri::command]
pub fn list_provider_catalog() -> Vec<ProviderMeta> {
    catalog()
}

#[tauri::command]
pub fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderStatus>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let active = sqlite::resolve_active_config(&conn).map_err(|e| e.to_string())?;
    let active_id = active.as_ref().map(|item| item.id.as_str());
    let saved = sqlite::list_configs(&conn).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for config in saved {
        let Some(meta) = find_meta(&config.provider_id) else {
            continue;
        };
        out.push(status_for(meta, config, active_id));
    }
    Ok(out)
}

#[tauri::command]
pub fn get_active_provider(state: State<'_, AppState>) -> Result<ActiveProviderInfo, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let Some(config) = sqlite::resolve_active_config(&conn).map_err(|e| e.to_string())? else {
        return Ok(ActiveProviderInfo {
            provider_id: None,
            provider_name: None,
            model: None,
            configured: false,
        });
    };
    let meta = find_meta(&config.provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
    let configured = is_configured(&meta, &config);
    Ok(ActiveProviderInfo {
        provider_id: Some(config.id),
        provider_name: Some(meta.name),
        model: Some(if config.model.trim().is_empty() {
            meta.default_model
        } else {
            config.model
        }),
        configured,
    })
}

#[tauri::command]
pub fn save_provider(
    state: State<'_, AppState>,
    input: SaveProviderInput,
) -> Result<ProviderStatus, String> {
    let meta = find_meta(&input.provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
    let mut config = ProviderConfig {
        id: input.id.clone().unwrap_or_default(),
        provider_id: input.provider_id.clone(),
        api_key: input.api_key,
        base_url: if input.base_url.trim().is_empty() {
            meta.default_base_url.clone()
        } else {
            input.base_url.trim().to_string()
        },
        model: if input.model.trim().is_empty() {
            meta.default_model.clone()
        } else {
            input.model.trim().to_string()
        },
        enabled: input.enabled,
    };

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        config = if config.id.trim().is_empty() {
            sqlite::insert_config(&conn, &config).map_err(|e| e.to_string())?
        } else {
            sqlite::update_config(&conn, &config).map_err(|e| e.to_string())?;
            load_config(&conn, &config.id)?
        };
        if input.set_active {
            sqlite::set_active_provider_id(&conn, &config.id).map_err(|e| e.to_string())?;
        }
    }

    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let active = sqlite::resolve_active_config(&conn).map_err(|e| e.to_string())?;
    Ok(status_for(
        meta,
        config,
        active.as_ref().map(|item| item.id.as_str()),
    ))
}

#[tauri::command]
pub fn set_active_provider(state: State<'_, AppState>, provider_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    load_config(&conn, &provider_id)?;
    sqlite::set_active_provider_id(&conn, &provider_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_provider(state: State<'_, AppState>, provider_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    load_config(&conn, &provider_id)?;
    sqlite::delete_config(&conn, &provider_id).map_err(|e| e.to_string())?;
    match sqlite::resolve_active_config(&conn).map_err(|e| e.to_string())? {
        Some(config) => sqlite::set_active_provider_id(&conn, &config.id).map_err(|e| e.to_string())?,
        None => sqlite::clear_active_provider_id(&conn).map_err(|e| e.to_string())?,
    }
    Ok(())
}

#[tauri::command]
pub async fn test_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ProviderTestResult, String> {
    let (meta, config) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let config = load_config(&conn, &provider_id)?;
        let meta =
            find_meta(&config.provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
        (meta, config)
    };
    llm::chat_ping(&meta, &config).await
}

#[tauri::command]
pub async fn list_provider_models(
    state: State<'_, AppState>,
    provider_id: String,
    api_key: Option<String>,
    base_url: Option<String>,
) -> Result<Vec<String>, String> {
    let (meta, mut config) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if let Some(config) = sqlite::get_config_by_id(&conn, &provider_id).map_err(|e| e.to_string())?
        {
            let meta =
                find_meta(&config.provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
            (meta, config)
        } else {
            let meta = find_meta(&provider_id).ok_or_else(|| "Неизвестный провайдер.".to_string())?;
            (meta.clone(), sqlite::empty_config(&meta.id))
        }
    };
    if let Some(key) = api_key {
        config.api_key = key;
    }
    if let Some(url) = base_url {
        config.base_url = url;
    }
    llm::list_models(&meta, &config).await
}
