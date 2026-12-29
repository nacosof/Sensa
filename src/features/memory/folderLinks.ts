const LINK_RE = /\[\[([^\[\]\n]+)\]\]/g;

export type FolderLinkPart = {
  text: string;
  title?: string;
};

export function folderLinkParts(value: string): FolderLinkPart[] {
  const parts: FolderLinkPart[] = [];
  let last = 0;
  const re = new RegExp(LINK_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    if (match.index > last) parts.push({ text: value.slice(last, match.index) });
    const title = match[1].trim();
    parts.push(title ? { text: match[0], title } : { text: match[0] });
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push({ text: value.slice(last) });
  return parts.length > 0 ? parts : [{ text: value }];
}

export function folderLinkTitles(value: string) {
  const titles: string[] = [];
  const re = new RegExp(LINK_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    const title = match[1].trim();
    if (title) titles.push(title);
  }
  return titles;
}

export function findFolderByTitle<T extends { id: string; title: string }>(
  folders: T[],
  title: string,
) {
  const needle = title.trim().toLowerCase();
  if (!needle) return null;
  return folders.find((folder) => folder.title.trim().toLowerCase() === needle) ?? null;
}

export function textLinksToTitle(value: string, title: string) {
  const needle = title.trim().toLowerCase();
  if (!needle) return false;
  return folderLinkTitles(value).some((item) => item.toLowerCase() === needle);
}
