import type { MemoryItem } from "../../shared/api/types";

export type FolderRow = {
  item: MemoryItem;
  depth: number;
  hasChildren: boolean;
};

export function folderParentId(item: MemoryItem) {
  return item.parentId?.trim() ?? "";
}

export function folderChildren(items: MemoryItem[], parentId: string) {
  return items
    .filter((item) => folderParentId(item) === parentId)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.title.localeCompare(b.title, "ru"));
}

export function folderRoots(items: MemoryItem[]) {
  const roots = folderChildren(items, "");
  return [...roots.filter((item) => item.pinned), ...roots.filter((item) => !item.pinned)];
}

export function flattenFolderTree(items: MemoryItem[]) {
  const out: MemoryItem[] = [];
  const walk = (parentId: string) => {
    const kids = parentId === "" ? folderRoots(items) : folderChildren(items, parentId);
    for (const kid of kids) {
      out.push(kid);
      walk(kid.id);
    }
  };
  walk("");
  const seen = new Set(out.map((item) => item.id));
  for (const item of items) {
    if (!seen.has(item.id)) out.push(item);
  }
  return out;
}

export function visibleFolderRows(items: MemoryItem[], collapsed: Set<string>) {
  const rows: FolderRow[] = [];
  const walk = (parentId: string, depth: number) => {
    const kids = parentId === "" ? folderRoots(items) : folderChildren(items, parentId);
    for (const kid of kids) {
      const hasChildren = items.some((item) => folderParentId(item) === kid.id);
      rows.push({ item: kid, depth, hasChildren });
      if (hasChildren && !collapsed.has(kid.id)) walk(kid.id, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}

export function folderAncestorIds(items: MemoryItem[], id: string) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ids: string[] = [];
  const guard = new Set<string>();
  let current = byId.get(id);
  while (current) {
    const parent = folderParentId(current);
    if (!parent || guard.has(parent)) break;
    ids.push(parent);
    guard.add(parent);
    current = byId.get(parent);
  }
  return ids;
}

export function folderRoot(items: MemoryItem[], id: string) {
  const byId = new Map(items.map((item) => [item.id, item]));
  let current = byId.get(id);
  const guard = new Set<string>();
  while (current) {
    const parent = folderParentId(current);
    if (!parent || guard.has(parent)) return current;
    guard.add(current.id);
    current = byId.get(parent);
  }
  return current;
}

export function orderItemsByIds(items: MemoryItem[], order: string[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered = order.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  const seen = new Set(ordered.map((item) => item.id));
  return [...ordered, ...items.filter((item) => !seen.has(item.id))];
}

export function itemsFromFolderOrder(items: MemoryItem[], order: string[]) {
  const ordered = orderItemsByIds(items, order);
  const counters = new Map<string, number>();
  return ordered.map((item) => {
    const parent = folderParentId(item);
    const index = counters.get(parent) ?? 0;
    counters.set(parent, index + 1);
    return { ...item, sortOrder: index };
  });
}

export function itemsWithSiblingOrder(items: MemoryItem[], parentId: string, siblingIds: string[]) {
  return items.map((item) => {
    if (folderParentId(item) !== parentId) return item;
    const index = siblingIds.indexOf(item.id);
    return index >= 0 ? { ...item, sortOrder: index } : item;
  });
}

const COLLAPSED_KEY = "mmc.folder.collapsed";

export function readCollapsedFolders() {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set<string>();
  }
}

export function writeCollapsedFolders(ids: Set<string>) {
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids]));
}
