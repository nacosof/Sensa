export const NOTE_TEXT_SEP = "\n\n\u241F\n\n";
export const FILE_MARK_RE = /\u241Efile:([^\u241E\n]+)\u241E/g;
export const PHOTO_SIZE = 360;
export const FILE_CARD_H = 48;
export const FILE_STACK_GAP = 14;
export const TEXT_WIDTH = 320;

export type CanvasNode =
  | { type: "text"; id: string; x: number; y: number; w: number; s?: number; value: string }
  | { type: "file"; id: string; x: number; y: number; w: number; h: number };

export type CanvasDoc = {
  v: 1;
  nodes: CanvasNode[];
};

export type NoteCaret = {
  textIndex: number;
  offset: number;
};

export type DropPoint = {
  x: number;
  y: number;
};

function newTextId() {
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createTextNodeId() {
  return newTextId();
}

export type CanvasClipboardFile = {
  id: string;
  name: string;
  mime: string;
  kind: string;
};

export type CanvasFileMeta = {
  id: string;
  kind?: string;
  mime?: string;
};

export function isCanvasMediaFile(file?: CanvasFileMeta | null) {
  const kind = file?.kind ?? "";
  const mime = file?.mime ?? "";
  return (
    kind === "image" ||
    kind === "video" ||
    mime.startsWith("image/") ||
    mime.startsWith("video/")
  );
}

export function defaultFileSize(file?: CanvasFileMeta | null) {
  if (!file?.kind && !file?.mime) return { w: PHOTO_SIZE, h: PHOTO_SIZE };
  if (isCanvasMediaFile(file)) return { w: PHOTO_SIZE, h: PHOTO_SIZE };
  return { w: PHOTO_SIZE, h: FILE_CARD_H };
}

function fileMetaMap(files: CanvasFileMeta[]) {
  return new Map(files.map((file) => [file.id, file]));
}

function normalizeFileList(files: ReadonlyArray<string | CanvasFileMeta>): CanvasFileMeta[] {
  return files.map((file) => (typeof file === "string" ? { id: file } : file));
}

export type CanvasClipboard = {
  v: 1;
  nodes: CanvasNode[];
  files: CanvasClipboardFile[];
};

const CANVAS_CLIP_TYPE = "text/sensa-canvas";

let canvasClipboard: CanvasClipboard | null = null;
let canvasClipboardPlain = "";

export function writeCanvasClipboard(
  data: DataTransfer | null,
  clip: CanvasClipboard,
  plain: string,
) {
  canvasClipboard = clip;
  canvasClipboardPlain = plain;
  if (!data) return;
  const raw = JSON.stringify(clip);
  try {
    data.setData(CANVAS_CLIP_TYPE, raw);
  } catch {
    data.setData("text/plain", plain);
    return;
  }
  data.setData("text/plain", plain);
}

export function readCanvasClipboard(data: DataTransfer | null): CanvasClipboard | null {
  const raw =
    data?.getData(CANVAS_CLIP_TYPE) || data?.getData("application/x-sensa-canvas") || "";
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as CanvasClipboard;
      if (parsed?.v === 1 && Array.isArray(parsed.nodes)) return parsed;
    } catch {
      return canvasClipboard;
    }
  }
  if (!canvasClipboard) return null;
  const plain = data?.getData("text/plain") ?? "";
  if (plain && plain !== canvasClipboardPlain) return null;
  if ((data?.files?.length ?? 0) > 0 && !raw) return null;
  return canvasClipboard;
}

export function emptyCanvas(): CanvasDoc {
  return { v: 1, nodes: [] };
}

export function parseCanvas(body: string): CanvasDoc | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const data = JSON.parse(trimmed) as CanvasDoc;
    if (data?.v !== 1 || !Array.isArray(data.nodes)) return null;
    return data;
  } catch {
    return null;
  }
}

export function serializeCanvas(doc: CanvasDoc) {
  return JSON.stringify(doc);
}

export function canvasPlainText(body: string) {
  const canvas = parseCanvas(body);
  if (!canvas) return body;
  return canvas.nodes
    .filter((node): node is Extract<CanvasNode, { type: "text" }> => node.type === "text")
    .map((node) => node.value.trim())
    .filter(Boolean)
    .join("\n\n");
}

function legacyFileIds(body: string) {
  const ids: string[] = [];
  const re = new RegExp(FILE_MARK_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(body))) ids.push(match[1]);
  return ids;
}

function legacyTexts(body: string) {
  const hasMarks = new RegExp(FILE_MARK_RE.source).test(body);
  if (hasMarks) {
    const before: string[] = [];
    const after: string[] = [];
    let seenFile = false;
    const re = new RegExp(FILE_MARK_RE.source, "g");
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(body))) {
      const chunk = body.slice(last, match.index).replace(/^\n+|\n+$/g, "").trim();
      if (chunk) {
        if (!seenFile) before.push(chunk);
        else after.push(chunk);
      }
      seenFile = true;
      last = match.index + match[0].length;
    }
    const tail = body.slice(last).replace(/^\n+|\n+$/g, "").trim();
    if (tail) after.push(tail);
    return { above: before.join("\n\n"), below: after.join("\n\n") };
  }
  const sep = body.indexOf(NOTE_TEXT_SEP);
  if (sep >= 0) {
    return {
      above: body.slice(0, sep).trim(),
      below: body.slice(sep + NOTE_TEXT_SEP.length).trim(),
    };
  }
  return { above: body.trim(), below: "" };
}

export function loadCanvas(body: string): CanvasDoc {
  const existing = parseCanvas(body);
  if (existing) {
    return {
      v: 1,
      nodes: existing.nodes.map((node) => ({ ...node })),
    };
  }
  return migrateToCanvas(body, legacyFileIds(body));
}

export function migrateToCanvas(
  body: string,
  files: ReadonlyArray<string | CanvasFileMeta>,
): CanvasDoc {
  const metas = normalizeFileList(files);
  const fileIds = metas.map((file) => file.id);
  const existing = parseCanvas(body);
  if (existing) return syncCanvasFiles(existing, metas);

  const nodes: CanvasNode[] = [];
  const texts = legacyTexts(body);
  let y = 16;
  if (texts.above) {
    nodes.push({ type: "text", id: newTextId(), x: 16, y, w: TEXT_WIDTH, value: texts.above });
    y += 72;
  }
  const ids = fileIds.length > 0 ? [...new Set(fileIds)] : legacyFileIds(body);
  const meta = fileMetaMap(metas);
  for (const id of ids) {
    const size = defaultFileSize(meta.get(id));
    nodes.push({
      type: "file",
      id,
      x: 16,
      y,
      w: size.w,
      h: size.h,
    });
    y += size.h + FILE_STACK_GAP;
  }
  if (texts.below) {
    nodes.push({
      type: "text",
      id: newTextId(),
      x: 16,
      y: nodes.length === 0 ? 16 : y,
      w: TEXT_WIDTH,
      value: texts.below,
    });
  }
  if (nodes.length === 0) return emptyCanvas();
  return { v: 1, nodes };
}

export function syncCanvasFiles(
  doc: CanvasDoc,
  files: ReadonlyArray<string | CanvasFileMeta>,
): CanvasDoc {
  const metas = normalizeFileList(files);
  const fileIds = metas.map((file) => file.id);
  const wanted = new Set(fileIds);
  const nodes = doc.nodes.filter(
    (node) => node.type === "text" || wanted.has(node.id),
  );
  const present = new Set(
    nodes.filter((node) => node.type === "file").map((node) => node.id),
  );
  let y = 16;
  for (const node of nodes) {
    if (node.type === "file") y = Math.max(y, node.y + node.h + FILE_STACK_GAP);
    if (node.type === "text") y = Math.max(y, node.y + 64);
  }
  const meta = fileMetaMap(metas);
  for (const id of fileIds) {
    if (present.has(id)) continue;
    const size = defaultFileSize(meta.get(id));
    nodes.push({
      type: "file",
      id,
      x: 16,
      y,
      w: size.w,
      h: size.h,
    });
    y += size.h + FILE_STACK_GAP;
  }
  return compactCanvasFiles({ v: 1, nodes }, metas);
}

export function compactCanvasFiles(doc: CanvasDoc, files: CanvasFileMeta[]): CanvasDoc {
  const meta = fileMetaMap(files);
  const nodes = doc.nodes.map((node) => ({ ...node }));
  const compactable = nodes
    .filter((node): node is Extract<CanvasNode, { type: "file" }> => {
      if (node.type !== "file") return false;
      const file = meta.get(node.id);
      if (!file?.kind && !file?.mime) return false;
      if (isCanvasMediaFile(file)) return false;
      return Math.abs(node.h - PHOTO_SIZE) <= 1;
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  for (const target of compactable) {
    const oldH = target.h;
    const oldBottom = target.y + oldH;
    const delta = oldH - FILE_CARD_H;
    if (delta <= 0) continue;
    target.h = FILE_CARD_H;
    for (const node of nodes) {
      if (node.id === target.id) continue;
      if (node.y + 0.5 >= oldBottom) node.y -= delta;
    }
  }
  return { v: 1, nodes };
}

function compactNoteText(value: string) {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

export function normalizeNoteBody(
  body: string,
  files: ReadonlyArray<string | CanvasFileMeta>,
) {
  const metas = normalizeFileList(files);
  const doc = compactCanvasFiles(migrateToCanvas(body, metas), metas);
  doc.nodes = doc.nodes
    .map((node) =>
      node.type === "text" ? { ...node, value: compactNoteText(node.value) } : node,
    )
    .filter((node) => node.type !== "text" || node.value.trim());
  return serializeCanvas(doc);
}

function canvasNodeHeight(node: CanvasNode) {
  const el = document.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
  if (el instanceof HTMLElement && el.offsetHeight > 0) return el.offsetHeight;
  return node.type === "file" ? node.h : 64;
}

export function pasteBelowPoint(nodes: CanvasNode[]) {
  let y = 16;
  for (const node of nodes) {
    y = Math.max(y, node.y + canvasNodeHeight(node) + 16);
  }
  return { x: 16, y };
}

export function placeNodesBelow(current: CanvasNode[], incoming: CanvasNode[]) {
  if (incoming.length === 0) return [];
  const point = pasteBelowPoint(current);
  let minX = incoming[0]!.x;
  let minY = incoming[0]!.y;
  for (const node of incoming) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
  }
  return incoming.map((node) => ({
    ...node,
    x: node.x - minX + point.x,
    y: node.y - minY + point.y,
  }));
}

export function insertFilesIntoBody(
  body: string,
  files: CanvasFileMeta[],
  point: DropPoint | null,
) {
  if (files.length === 0) return body;
  const doc = loadCanvas(body);
  const existing = new Set(
    doc.nodes.filter((node) => node.type === "file").map((node) => node.id),
  );
  if (!point) {
    let y = pasteBelowPoint(doc.nodes).y;
    for (const file of files) {
      if (existing.has(file.id)) continue;
      const size = defaultFileSize(file);
      doc.nodes.push({
        type: "file",
        id: file.id,
        x: 16,
        y,
        w: size.w,
        h: size.h,
      });
      y += size.h + FILE_STACK_GAP;
    }
    return serializeCanvas(doc);
  }
  let x = Math.max(0, point.x);
  let y = Math.max(0, point.y);
  for (const file of files) {
    if (existing.has(file.id)) continue;
    const size = defaultFileSize(file);
    doc.nodes.push({
      type: "file",
      id: file.id,
      x,
      y,
      w: size.w,
      h: size.h,
    });
    x += 24;
    y += 24;
  }
  return serializeCanvas(doc);
}

export function removeFileFromBody(body: string, fileId: string) {
  const doc = loadCanvas(body);
  doc.nodes = doc.nodes.filter((node) => !(node.type === "file" && node.id === fileId));
  if (doc.nodes.length === 0) return serializeCanvas(emptyCanvas());
  return serializeCanvas(doc);
}

export function removeNodesFromBody(body: string, nodeIds: string[]) {
  if (nodeIds.length === 0) return body;
  const drop = new Set(nodeIds);
  const doc = loadCanvas(body);
  doc.nodes = doc.nodes.filter((node) => !drop.has(node.id));
  if (doc.nodes.length === 0) return serializeCanvas(emptyCanvas());
  return serializeCanvas(doc);
}

export function addTextNode(body: string, point: DropPoint) {
  const doc = loadCanvas(body);
  doc.nodes.push({
    type: "text",
    id: newTextId(),
    x: Math.max(0, point.x),
    y: Math.max(0, point.y),
    w: TEXT_WIDTH,
    value: "",
  });
  return serializeCanvas(doc);
}

export function updateCanvasNodes(_body: string, nodes: CanvasNode[]) {
  return serializeCanvas({ v: 1, nodes });
}

export function sanitizeNoteBody(body: string) {
  if (parseCanvas(body)) return body.trim();
  return body
    .split(NOTE_TEXT_SEP)
    .map((chunk) =>
      chunk
        .split(/\n\n+/)
        .map((part) => part.trim())
        .filter(
          (part) =>
            part &&
            !/^\[(photo|image|video|audio|file|folder):\s*.+\]$/i.test(part),
        )
        .join("\n\n"),
    )
    .join(NOTE_TEXT_SEP);
}
