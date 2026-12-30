const LINK_RE = /\[\[([^\[\]\n]+)\]\]/g;
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const URL_TRAIL_RE = /[),.;:!?]+$/;

export type FolderLinkPart = {
  text: string;
  title?: string;
  url?: string;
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

function splitUrlParts(text: string): FolderLinkPart[] {
  const parts: FolderLinkPart[] = [];
  let last = 0;
  const re = new RegExp(URL_RE.source, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const raw = match[0];
    const trimmed = raw.replace(URL_TRAIL_RE, "");
    if (!trimmed) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ text: trimmed, url: trimmed });
    last = match.index + trimmed.length;
    re.lastIndex = last;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.length > 0 ? parts : [{ text }];
}

export function canvasTextParts(value: string): FolderLinkPart[] {
  const parts: FolderLinkPart[] = [];
  for (const part of folderLinkParts(value)) {
    if (part.title) {
      parts.push(part);
      continue;
    }
    parts.push(...splitUrlParts(part.text));
  }
  return parts.length > 0 ? parts : [{ text: value }];
}

export function shortenUrl(url: string) {
  try {
    const parsed = new URL(url);
    const host = parsed.host.replace(/^www\./i, "");
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const compact = !path || path === "/" ? host : `${host}${path}`;
    if (compact.length <= 42) return compact;
    return `${compact.slice(0, 40)}…`;
  } catch {
    if (url.length <= 42) return url;
    return `${url.slice(0, 40)}…`;
  }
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
