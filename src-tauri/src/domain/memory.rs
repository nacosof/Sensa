use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryItem {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
    pub related: String,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub deleted_at: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub parent_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMemoryItem {
    pub kind: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub related: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMemoryInput {
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub tags: Option<String>,
    #[serde(default)]
    pub attachments: Vec<ChatAttachment>,
    #[serde(default)]
    pub parent_id: Option<String>,
}

pub fn normalize_tags(raw: &str) -> String {
    let mut tags = Vec::new();
    for part in raw.split(|ch: char| ch == ',' || ch == ';' || ch == '#' || ch.is_whitespace()) {
        let tag: String = part
            .trim()
            .to_lowercase()
            .chars()
            .take(32)
            .collect();
        if tag.is_empty() || tags.iter().any(|item| item == &tag) {
            continue;
        }
        tags.push(tag);
        if tags.len() == 8 {
            break;
        }
    }
    tags.join(", ")
}

pub fn item_tags(item: &MemoryItem) -> Vec<String> {
    let source = if item.tags.trim().is_empty() {
        item.kind.as_str()
    } else {
        item.tags.as_str()
    };
    normalize_tags(source)
        .split(',')
        .map(str::trim)
        .filter(|tag| !tag.is_empty())
        .map(str::to_string)
        .collect()
}

pub fn primary_tag(item: &MemoryItem) -> String {
    item_tags(item)
        .into_iter()
        .next()
        .unwrap_or_else(|| "vault".into())
}

pub fn plain_body_text(body: &str) -> String {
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

pub fn folder_link_titles(body: &str) -> Vec<String> {
    let text = plain_body_text(body);
    let mut titles = Vec::new();
    let mut rest = text.as_str();
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let inner = &after[..end];
        if !inner.contains('[') && !inner.contains(']') && !inner.contains('\n') {
            let title = inner.trim();
            if !title.is_empty() {
                titles.push(title.to_string());
            }
        }
        rest = &after[end + 2..];
    }
    titles
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskResult {
    pub query: String,
    pub answer: String,
    pub items: Vec<MemoryItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatImage {
    pub mime: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachment {
    pub kind: String,
    pub name: String,
    pub mime: String,
    pub data: String,
    #[serde(default)]
    pub encoding: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ChatImage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResult {
    pub answer: String,
    pub items: Vec<MemoryItem>,
}
