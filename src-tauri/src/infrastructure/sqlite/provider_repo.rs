use crate::domain::provider::{find_meta, is_configured, ProviderConfig};
use rusqlite::{params, Connection, OptionalExtension};

fn table_has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, rusqlite::Error> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, rusqlite::Error> {
    let found: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
            params![table],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn map_config(row: &rusqlite::Row<'_>) -> Result<ProviderConfig, rusqlite::Error> {
    Ok(ProviderConfig {
        id: row.get::<_, i64>(0)?.to_string(),
        provider_id: row.get(1)?,
        api_key: row.get(2)?,
        base_url: row.get(3)?,
        model: row.get(4)?,
        enabled: row.get::<_, i64>(5)? != 0,
    })
}

fn migrate_legacy_table(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "
        CREATE TABLE provider_configs_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider_id TEXT NOT NULL,
            api_key TEXT NOT NULL DEFAULT '',
            base_url TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO provider_configs_new (provider_id, api_key, base_url, model, enabled)
        SELECT provider_id, api_key, base_url, model, enabled FROM provider_configs;
        DROP TABLE provider_configs;
        ALTER TABLE provider_configs_new RENAME TO provider_configs;
        ",
    )?;
    Ok(())
}

fn rewrite_legacy_active_id(conn: &Connection) -> Result<(), rusqlite::Error> {
    let Some(active) = get_active_provider_id(conn)? else {
        return Ok(());
    };
    if active.parse::<i64>().is_ok() {
        return Ok(());
    }
    if let Some(config) = first_config_for_provider(conn, &active)? {
        set_active_provider_id(conn, &config.id)?;
    }
    Ok(())
}

pub fn ensure_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    if !table_exists(conn, "provider_configs")? {
        conn.execute_batch(
            "
            CREATE TABLE provider_configs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider_id TEXT NOT NULL,
                api_key TEXT NOT NULL DEFAULT '',
                base_url TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 0
            );
            ",
        )?;
    } else if !table_has_column(conn, "provider_configs", "id")? {
        migrate_legacy_table(conn)?;
    }

    conn.execute_batch(
        "
        UPDATE provider_configs
        SET model = 'openai/gpt-oss-120b'
        WHERE provider_id = 'groq' AND model = 'llama-3.3-70b-versatile';
        UPDATE provider_configs
        SET model = 'openai/gpt-oss-20b'
        WHERE provider_id = 'groq' AND model = 'llama-3.1-8b-instant';
        ",
    )?;
    rewrite_legacy_active_id(conn)?;
    Ok(())
}

pub fn empty_config(provider_id: &str) -> ProviderConfig {
    let meta = find_meta(provider_id);
    ProviderConfig {
        id: String::new(),
        provider_id: provider_id.to_string(),
        api_key: String::new(),
        base_url: meta
            .as_ref()
            .map(|m| m.default_base_url.clone())
            .unwrap_or_default(),
        model: meta
            .as_ref()
            .map(|m| m.default_model.clone())
            .unwrap_or_default(),
        enabled: false,
    }
}

pub fn get_config_by_id(conn: &Connection, id: &str) -> Result<Option<ProviderConfig>, rusqlite::Error> {
    let Ok(parsed) = id.parse::<i64>() else {
        return Ok(None);
    };
    conn.query_row(
        "SELECT id, provider_id, api_key, base_url, model, enabled
         FROM provider_configs WHERE id = ?1",
        params![parsed],
        map_config,
    )
    .optional()
}

pub fn first_config_for_provider(
    conn: &Connection,
    provider_id: &str,
) -> Result<Option<ProviderConfig>, rusqlite::Error> {
    conn.query_row(
        "SELECT id, provider_id, api_key, base_url, model, enabled
         FROM provider_configs WHERE provider_id = ?1
         ORDER BY id ASC LIMIT 1",
        params![provider_id],
        map_config,
    )
    .optional()
}

fn first_configured_config(conn: &Connection) -> Result<Option<ProviderConfig>, rusqlite::Error> {
    for config in list_configs(conn)? {
        let Some(meta) = find_meta(&config.provider_id) else {
            continue;
        };
        if is_configured(&meta, &config) {
            return Ok(Some(config));
        }
    }
    Ok(None)
}

pub fn resolve_active_config(conn: &Connection) -> Result<Option<ProviderConfig>, rusqlite::Error> {
    if let Some(active) = get_active_provider_id(conn)? {
        if let Some(config) = get_config_by_id(conn, &active)? {
            return Ok(Some(config));
        }
        if let Some(config) = first_config_for_provider(conn, &active)? {
            return Ok(Some(config));
        }
    }
    first_configured_config(conn)
}

pub fn insert_config(conn: &Connection, config: &ProviderConfig) -> Result<ProviderConfig, rusqlite::Error> {
    conn.execute(
        "INSERT INTO provider_configs (provider_id, api_key, base_url, model, enabled)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            config.provider_id,
            config.api_key,
            config.base_url,
            config.model,
            if config.enabled { 1 } else { 0 }
        ],
    )?;
    let id = conn.last_insert_rowid().to_string();
    get_config_by_id(conn, &id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

pub fn update_config(conn: &Connection, config: &ProviderConfig) -> Result<(), rusqlite::Error> {
    let id = config
        .id
        .parse::<i64>()
        .map_err(|_| rusqlite::Error::InvalidParameterName("id".into()))?;
    conn.execute(
        "UPDATE provider_configs
         SET api_key = ?1, base_url = ?2, model = ?3, enabled = ?4
         WHERE id = ?5",
        params![
            config.api_key,
            config.base_url,
            config.model,
            if config.enabled { 1 } else { 0 },
            id
        ],
    )?;
    Ok(())
}

pub fn list_configs(conn: &Connection) -> Result<Vec<ProviderConfig>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, provider_id, api_key, base_url, model, enabled
         FROM provider_configs ORDER BY id ASC",
    )?;
    let rows = stmt
        .query_map([], map_config)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get_active_provider_id(conn: &Connection) -> Result<Option<String>, rusqlite::Error> {
    let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = 'active_provider'")?;
    let mut rows = stmt.query([])?;
    if let Some(row) = rows.next()? {
        let value: String = row.get(0)?;
        if value.is_empty() {
            Ok(None)
        } else {
            Ok(Some(value))
        }
    } else {
        Ok(None)
    }
}

pub fn set_active_provider_id(conn: &Connection, provider_id: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('active_provider', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![provider_id],
    )?;
    Ok(())
}

pub fn clear_active_provider_id(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('active_provider', '')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [],
    )?;
    Ok(())
}

pub fn delete_config(conn: &Connection, id: &str) -> Result<(), rusqlite::Error> {
    let parsed = id
        .parse::<i64>()
        .map_err(|_| rusqlite::Error::InvalidParameterName("id".into()))?;
    conn.execute("DELETE FROM provider_configs WHERE id = ?1", params![parsed])?;
    Ok(())
}
