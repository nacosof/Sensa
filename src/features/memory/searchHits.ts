import type { MemoryFileIndexItem, StoredFileDto } from "../../shared/api/memory";
import type { MemoryItem } from "../../shared/api/types";
import { itemTags, tagLabel } from "../../shared/memoryTags";
import type { useT } from "../../shared/i18n/useT";
import { loadCanvas } from "./noteBlocks";

export type SearchHitKind = "folder" | "tag" | "text" | "file";

export type SearchHit = {
  key: string;
  memoryId: string;
  nodeId?: string;
  kind: SearchHitKind;
  title: string;
  detail: string;
};

function snippet(text: string, query: string) {
  const source = text.replace(/\s+/g, " ").trim();
  const index = source.toLowerCase().indexOf(query);
  if (index < 0) return source.slice(0, 72);
  const start = Math.max(0, index - 24);
  const end = Math.min(source.length, index + query.length + 40);
  return `${start > 0 ? "…" : ""}${source.slice(start, end)}${end < source.length ? "…" : ""}`;
}

export function searchMemory(
  items: MemoryItem[],
  files: MemoryFileIndexItem[],
  query: string,
  t: ReturnType<typeof useT>,
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const tagQuery = q.replace(/^#+/, "");
  const hits: SearchHit[] = [];
  const titles = new Map(items.map((item) => [item.id, item.title]));

  for (const item of items) {
    if (item.title.toLowerCase().includes(q)) {
      hits.push({
        key: `folder:${item.id}`,
        memoryId: item.id,
        kind: "folder",
        title: item.title,
        detail: item.title,
      });
    }
    const tags = itemTags(item);
    const matchedTag = tags.find(
      (tag) => tag.includes(tagQuery) || tagLabel(tag, t).toLowerCase().includes(tagQuery),
    );
    if (matchedTag && (q.startsWith("#") || matchedTag.includes(tagQuery))) {
      hits.push({
        key: `tag:${item.id}:${matchedTag}`,
        memoryId: item.id,
        kind: "tag",
        title: `#${tagLabel(matchedTag, t)}`,
        detail: item.title,
      });
    }
    for (const node of loadCanvas(item.body).nodes) {
      if (node.type !== "text") continue;
      if (!node.value.toLowerCase().includes(q)) continue;
      hits.push({
        key: `text:${item.id}:${node.id}`,
        memoryId: item.id,
        nodeId: node.id,
        kind: "text",
        title: snippet(node.value, q),
        detail: item.title,
      });
    }
  }

  for (const file of files) {
    if (!file.name.toLowerCase().includes(q)) continue;
    const folder = titles.get(file.memoryId);
    if (!folder) continue;
    hits.push({
      key: `file:${file.id}`,
      memoryId: file.memoryId,
      nodeId: file.id,
      kind: "file",
      title: file.name,
      detail: folder,
    });
  }

  return hits.slice(0, 40);
}

export type FolderHit = {
  nodeId: string;
  title: string;
  kind: "text" | "file";
};

export function searchFolder(body: string, files: StoredFileDto[], query: string): FolderHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: FolderHit[] = [];
  const names = new Map(files.map((file) => [file.id, file.name]));
  for (const node of loadCanvas(body).nodes) {
    if (node.type === "text") {
      if (!node.value.toLowerCase().includes(q)) continue;
      hits.push({
        nodeId: node.id,
        title: snippet(node.value, q),
        kind: "text",
      });
      continue;
    }
    const name = names.get(node.id);
    if (!name || !name.toLowerCase().includes(q)) continue;
    hits.push({
      nodeId: node.id,
      title: name,
      kind: "file",
    });
  }
  return hits;
}
