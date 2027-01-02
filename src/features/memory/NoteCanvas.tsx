import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { openExternalUrl, writeClipboard, type StoredFileDto } from "../../shared/api/memory";
import { matchesAction, matchesSaveShortcut } from "../../shared/shortcuts";
import { useT } from "../../shared/i18n/useT";
import { IconDelete } from "../../shared/ui/IconDelete";
import {
  IconFile,
  IconPause,
  IconPlay,
  IconTrash,
} from "../../shared/ui/icons";
import { findFolderByTitle } from "./folderLinks";
import {
  applyMarkdownBlock,
  applyMarkdownWrap,
  renderNoteMarkdown,
  toggleNoteTask,
} from "./noteMarkdown";
import { FolderLinkPreview, useFolderLinkPreview } from "./FolderLinkPreview";
import { paneMemoryIdAtPoint } from "./paneHit";
import { useAudioPlayer, type AudioTrack } from "./AudioPlayer";
import { loadAudioDuration, peekAudioDuration, rememberAudioDuration } from "./audioMeta";
import { ensureMedia, peekMedia } from "./mediaCache";
import {
  PHOTO_SIZE,
  addTextNode,
  compactCanvasFiles,
  loadCanvas,
  serializeCanvas,
  syncCanvasFiles,
  writeCanvasClipboard,
  type CanvasNode,
  type DropPoint,
} from "./noteBlocks";

export { NOTE_TEXT_SEP, normalizeNoteBody } from "./noteBlocks";
export type { DropPoint } from "./noteBlocks";

export type NoteFolderOption = {
  id: string;
  title: string;
  body: string;
};

type FileMenuState = {
  kind: "file";
  fileId: string;
  x: number;
  y: number;
  view: "root" | "folders";
};

type TextMenuState = {
  kind: "text";
  textId: string;
  x: number;
  y: number;
  url?: string;
  format?: { start: number; end: number };
};

type EmptyMenuState = {
  kind: "empty";
  x: number;
  y: number;
  point: DropPoint;
};

type MenuState = FileMenuState | TextMenuState | EmptyMenuState;

type DragItem = {
  id: string;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
};

type DragState = {
  id: string;
  ox: number;
  oy: number;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
  lastClientX: number;
  lastClientY: number;
  moved: boolean;
  currX: number;
  currY: number;
  items: DragItem[];
};

type MarqueeState = {
  nodeId: string | null;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  moved: boolean;
};

type MarqueeBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

type ResizeCorner = "nw" | "ne" | "sw" | "se";

type ResizeState = {
  id: string;
  corner: ResizeCorner;
  ox: number;
  oy: number;
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  currX: number;
  currY: number;
  currW: number;
  currH: number;
};

const MIN_MEDIA = 72;
const MAX_MEDIA = 1600;
const TEXT_FONT = 15;
const MIN_TEXT_SCALE = 0.55;
const MAX_TEXT_SCALE = 4;
const WHEEL_STEP = 1.08;
const RESIZE_CORNERS: ResizeCorner[] = ["nw", "ne", "sw", "se"];

function textScale(node: Extract<CanvasNode, { type: "text" }>) {
  const scale = node.s;
  return typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  const platform =
    "userAgentData" in navigator &&
    navigator.userAgentData &&
    typeof navigator.userAgentData === "object" &&
    "platform" in navigator.userAgentData
      ? String((navigator.userAgentData as { platform?: string }).platform ?? "")
      : navigator.platform;
  return /mac/i.test(platform) || /Mac OS X/.test(navigator.userAgent);
}

function isMultiSelectModifier(event: { ctrlKey: boolean; metaKey: boolean }) {
  return isApplePlatform() ? event.metaKey : event.ctrlKey;
}

function paintTextEditor(
  el: HTMLDivElement,
  value: string,
  editing: boolean,
  folders: NoteFolderOption[],
) {
  if (editing) {
    const fromView = el.dataset.paint !== "edit";
    el.dataset.paint = "edit";
    if (fromView || readEditorText(el) !== value) writeEditorText(el, value);
    return;
  }
  const text = compactTextValue(value);
  const html = renderNoteMarkdown(text, folders);
  if (el.dataset.paint === `view:${html}`) return;
  el.dataset.paint = `view:${html}`;
  el.innerHTML = html;
}

function caretToEnd(el: HTMLElement) {
  const selection = el.ownerDocument.getSelection();
  if (!selection) return;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function compactTextValue(value: string) {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

function compactTextNode(node: CanvasNode): CanvasNode {
  if (node.type !== "text") return node;
  const value = compactTextValue(node.value);
  return value === node.value ? node : { ...node, value };
}

function readEditorText(el: HTMLElement) {
  let value = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      value += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as HTMLElement).tagName;
    if (tag === "BR") {
      value += "\n";
      return;
    }
    if ((node as HTMLElement).classList.contains("memory-url-link")) {
      value += (node as HTMLElement).dataset.url ?? "";
      return;
    }
    if ((tag === "DIV" || tag === "P") && value && !value.endsWith("\n")) value += "\n";
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  value = value.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ");
  if (el.lastChild?.nodeName === "BR" && value.endsWith("\n")) value = value.slice(0, -1);
  return value;
}

function editorPointOffset(el: HTMLElement, container: Node, offset: number) {
  let total = 0;
  let done = false;
  const visit = (node: Node) => {
    if (done) return;
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += Math.min(offset, node.nodeValue?.length ?? 0);
      } else {
        const children = Array.from(node.childNodes);
        for (let i = 0; i < offset && i < children.length; i += 1) visit(children[i]);
      }
      done = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      total += node.nodeValue?.length ?? 0;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if ((node as HTMLElement).tagName === "BR") {
      total += 1;
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  return total;
}

function editorSelectionOffsets(el: HTMLElement) {
  const selection = el.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  if (!selection.anchorNode || !selection.focusNode) return null;
  if (!el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const start = editorPointOffset(el, range.startContainer, range.startOffset);
  const end = editorPointOffset(el, range.endContainer, range.endOffset);
  if (start === end) return null;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

function placeEditorSelection(el: HTMLElement, start: number, end: number) {
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  let seen = 0;
  let startNode: Node | null = null;
  let startOffset = 0;
  let endNode: Node | null = null;
  let endOffset = 0;
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.nodeValue?.length ?? 0;
      if (!startNode && seen + length >= start) {
        startNode = node;
        startOffset = start - seen;
      }
      if (!endNode && seen + length >= end) {
        endNode = node;
        endOffset = end - seen;
      }
      seen += length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if ((node as HTMLElement).tagName === "BR") {
      const parent = node.parentNode;
      const children = parent ? Array.from(parent.childNodes) : [];
      const index = children.indexOf(node as ChildNode);
      if (!startNode && seen + 1 >= start) {
        startNode = parent;
        startOffset = index + (start > seen ? 1 : 0);
      }
      if (!endNode && seen + 1 >= end) {
        endNode = parent;
        endOffset = index + (end > seen ? 1 : 0);
      }
      seen += 1;
      return;
    }
    node.childNodes.forEach(visit);
  };
  el.childNodes.forEach(visit);
  if (!startNode || !endNode) {
    caretToEnd(el);
    return;
  }
  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
}

function writeEditorText(el: HTMLElement, value: string) {
  const doc = el.ownerDocument;
  el.replaceChildren();
  const lines = value.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) el.appendChild(doc.createElement("br"));
    if (line) el.appendChild(doc.createTextNode(line));
  });
  if (value.length === 0 || value.endsWith("\n")) el.appendChild(doc.createElement("br"));
}

function isWordChar(value: string) {
  return /[\p{L}\p{N}_]/u.test(value);
}

function placeCaretAtPoint(el: HTMLElement, x: number, y: number) {
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const point =
    typeof doc.caretRangeFromPoint === "function" ? doc.caretRangeFromPoint(x, y) : null;
  if (!point || !el.contains(point.startContainer)) {
    caretToEnd(el);
    return;
  }
  const range = point.cloneRange();
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretAfterWord(el: HTMLElement, x: number, y: number) {
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const point =
    typeof doc.caretRangeFromPoint === "function" ? doc.caretRangeFromPoint(x, y) : null;
  if (!point || !el.contains(point.startContainer)) {
    caretToEnd(el);
    return;
  }
  const range = point.cloneRange();
  range.collapse(true);
  const node = range.startContainer;
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? "";
    let index = range.startOffset;
    if (index > 0 && index < text.length && !isWordChar(text[index] ?? "") && isWordChar(text[index - 1] ?? "")) {
      index -= 1;
    }
    if (index < text.length && isWordChar(text[index] ?? "")) {
      while (index < text.length && isWordChar(text[index] ?? "")) index += 1;
    } else if (index > 0 && isWordChar(text[index - 1] ?? "")) {
      while (index < text.length && isWordChar(text[index] ?? "")) index += 1;
    }
    range.setStart(node, index);
    range.collapse(true);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertFolderLink(el: HTMLElement) {
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  if (
    selection.rangeCount === 0 ||
    !el.contains(selection.anchorNode) ||
    !el.contains(selection.focusNode)
  ) {
    caretToEnd(el);
  }
  if (selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const inner = range
    .toString()
    .replace(/\r\n/g, "\n")
    .replace(/[\[\]\n]/g, "")
    .trim();
  range.deleteContents();
  const node = doc.createTextNode(inner ? `[[${inner}]]` : "[[]]");
  range.insertNode(node);
  const caret = doc.createRange();
  if (inner) caret.setStartAfter(node);
  else caret.setStart(node, 2);
  caret.collapse(true);
  selection.removeAllRanges();
  selection.addRange(caret);
}

function insertEditorNewline(el: HTMLElement) {
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  if (selection.rangeCount === 0 || !el.contains(selection.anchorNode)) {
    caretToEnd(el);
  }
  if (selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const br = doc.createElement("br");
  range.insertNode(br);
  const next = br.nextSibling;
  const atEnd =
    !next ||
    (next.nodeName === "BR" && !next.nextSibling) ||
    (next.nodeType === Node.TEXT_NODE && !(next.nodeValue ?? "") && !next.nextSibling);
  const caret = doc.createRange();
  if (atEnd) {
    const tail =
      next && next.nodeName === "BR" && !next.nextSibling ? next : doc.createElement("br");
    if (tail !== next) br.after(tail);
    caret.setStartBefore(tail);
  } else {
    caret.setStartAfter(br);
  }
  caret.collapse(true);
  selection.removeAllRanges();
  selection.addRange(caret);
}

function fileNodeScale(node: Extract<CanvasNode, { type: "file" }>) {
  const width = Math.max(node.w || PHOTO_SIZE, MIN_MEDIA);
  return width / PHOTO_SIZE;
}

function CanvasFileNode({
  node,
  selected,
  audio,
  nodeRef,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  children,
}: {
  node: Extract<CanvasNode, { type: "file" }>;
  selected: boolean;
  audio: boolean;
  nodeRef: (el: HTMLDivElement | null) => void;
  onPointerDown: (event: ReactPointerEvent) => void;
  onDoubleClick?: (event: ReactMouseEvent) => void;
  onContextMenu: (event: ReactMouseEvent) => void;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement>(null);
  const [baseSize, setBaseSize] = useState({ w: audio ? PHOTO_SIZE : 120, h: 48 });
  const scale = fileNodeScale(node);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const update = () =>
      setBaseSize({
        w: Math.max(1, el.offsetWidth),
        h: Math.max(1, el.offsetHeight),
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [node.id, audio]);

  return (
    <div
      data-node-id={node.id}
      ref={nodeRef}
      className={`memory-free-node is-file${audio ? " is-audio" : ""}${selected ? " is-selected" : ""}`}
      style={{
        left: node.x,
        top: node.y,
        width: baseSize.w * scale,
        height: baseSize.h * scale,
      }}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      <div
        ref={innerRef}
        className="memory-file-scale"
        style={{
          width: audio ? PHOTO_SIZE : "max-content",
          transform: `scale(${scale})`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function fileKind(file: StoredFileDto) {
  if (file.kind === "image" || file.mime.startsWith("image/")) return "image";
  if (file.kind === "video" || file.mime.startsWith("video/")) return "video";
  if (file.kind === "audio" || file.mime.startsWith("audio/")) return "audio";
  return "file";
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileIdsKey(files: StoredFileDto[]) {
  return files.map((file) => file.id).join("\0");
}

function menuPos(clientX: number, clientY: number, height = 120) {
  const pad = 8;
  const width = 220;
  const x = Math.min(clientX, window.innerWidth - width - pad);
  const y = Math.min(clientY, window.innerHeight - height - pad);
  return { x: Math.max(pad, x), y: Math.max(pad, y) };
}

function MediaThumb({
  file,
  onOpen,
  suppressClick,
}: {
  file: StoredFileDto;
  onOpen: () => void;
  suppressClick: boolean;
}) {
  const kind = fileKind(file);
  const [src, setSrc] = useState<string | null>(() => peekMedia(file.id)?.src ?? null);

  useEffect(() => {
    let alive = true;
    const cached = peekMedia(file.id);
    if (cached) {
      setSrc(cached.src);
      return;
    }
    void ensureMedia(file.id)
      .then((loaded) => {
        if (alive) setSrc(loaded.src);
      })
      .catch(() => {
        if (alive) setSrc(null);
      });
    return () => {
      alive = false;
    };
  }, [file.id]);

  return (
    <button
      type="button"
      className="memory-note-media"
      onClick={(event) => {
        if (suppressClick || isMultiSelectModifier(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onOpen();
      }}
    >
      {kind === "video" ? (
        src ? <video src={src} muted preload="metadata" draggable={false} /> : <div className="memory-file-skel" />
      ) : src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        <div className="memory-file-skel" />
      )}
    </button>
  );
}

type Props = {
  entryId: string;
  text: string;
  files: StoredFileDto[];
  filesReady: boolean;
  folders: NoteFolderOption[];
  focusNodeId?: string | null;
  disabled?: boolean;
  active?: boolean;
  onTextChange: (value: string) => void;
  onTextCommit: () => void;
  onLayoutCommit: () => void;
  onOpenFile: (fileId: string) => void;
  onRemoveFile: (fileId: string) => void;
  onRemoveFiles: (fileIds: string[]) => void;
  onUndoPoint?: () => void;
  onMoveFile: (fileId: string, memoryId: string) => void;
  onFileDragTarget?: (memoryId: string | null) => void;
  onAttachAt: (point: DropPoint) => void;
  onOpenFolder?: (id: string) => void;
};

export function NoteCanvas({
  entryId,
  text,
  files,
  filesReady,
  folders,
  focusNodeId,
  disabled,
  active = true,
  onTextChange,
  onTextCommit,
  onLayoutCommit,
  onOpenFile,
  onRemoveFile,
  onRemoveFiles,
  onUndoPoint,
  onMoveFile,
  onFileDragTarget,
  onAttachAt,
  onOpenFolder,
}: Props) {
  const t = useT();
  const folderPreview = useFolderLinkPreview(folders);
  const shellRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const textRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const nodeEls = useRef<Record<string, HTMLDivElement | null>>({});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef(selected);
  const [activeTextId, setActiveTextId] = useState<string | null>(null);
  const activeTextIdRef = useRef<string | null>(null);
  const focusNewTextRef = useRef(false);
  const editCaretPointRef = useRef<{ x: number; y: number } | null>(null);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const dragMovedRef = useRef(false);
  const pendingFolderLinkRef = useRef<string | null>(null);
  const disabledRef = useRef(disabled);
  const activeRef = useRef(active);
  const ctrlHeldRef = useRef(false);
  const metaHeldRef = useRef(false);
  const hoverNodeIdRef = useRef<string | null>(null);
  const lastScaleTargetRef = useRef<string | null>(null);
  const scaleSelectedRef = useRef<(factor: number) => void>(() => {});
  const saveCanvasTextRef = useRef<() => void>(() => {});
  const insertFolderLinkRef = useRef<() => void>(() => {});
  const textMenuPointRef = useRef<{ x: number; y: number } | null>(null);
  const textUndoRef = useRef<string[]>([]);
  const textUndoValueRef = useRef("");
  const textUndoLockRef = useRef(false);
  const undoTextEditRef = useRef<() => void>(() => {});
  selectedRef.current = selected;
  disabledRef.current = disabled;
  activeRef.current = active;

  function ownsCanvasEvent(event: Event) {
    const shell = shellRef.current;
    const target = event.target;
    if (target instanceof Node && shell?.contains(target)) return true;
    if (!activeRef.current) return false;
    if (target instanceof Element && target.closest(".memory-folder-pane")) return false;
    return true;
  }
  const nodesRef = useRef<CanvasNode[]>([]);
  const filesRef = useRef(files);
  const textPropRef = useRef(text);
  const [nodes, setNodes] = useState<CanvasNode[]>(() =>
    loadCanvas(text)
      .nodes.map(compactTextNode)
      .filter((node) => node.type !== "text" || node.value.trim()),
  );
  const idsKey = fileIdsKey(files);
  const entryIdRef = useRef(entryId);
  nodesRef.current = nodes;
  filesRef.current = files;
  textPropRef.current = text;
  activeTextIdRef.current = activeTextId;

  const fileMap = new Map(files.map((file) => [file.id, file]));
  const player = useAudioPlayer();
  const audioPlaylist = useMemo(() => {
    const audioFiles = files.filter((file) => fileKind(file) === "audio");
    const byId = new Map(audioFiles.map((file) => [file.id, file]));
    const ordered: AudioTrack[] = [];
    const seen = new Set<string>();
    for (const node of [...nodes].sort((a, b) => a.y - b.y || a.x - b.x)) {
      if (node.type !== "file") continue;
      const file = byId.get(node.id);
      if (!file || seen.has(file.id)) continue;
      ordered.push(file);
      seen.add(file.id);
    }
    for (const file of audioFiles) {
      if (seen.has(file.id)) continue;
      ordered.push(file);
    }
    return ordered;
  }, [files, nodes]);
  const moveTargets = folders.filter((folder) => folder.id !== entryId);

  const onTextCommitRef = useRef(onTextCommit);
  onTextCommitRef.current = onTextCommit;
  const onTextChangeRef = useRef(onTextChange);
  onTextChangeRef.current = onTextChange;
  const onLayoutCommitRef = useRef(onLayoutCommit);
  onLayoutCommitRef.current = onLayoutCommit;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const onOpenFolderRef = useRef(onOpenFolder);
  onOpenFolderRef.current = onOpenFolder;
  const onUndoPointRef = useRef(onUndoPoint);
  onUndoPointRef.current = onUndoPoint;
  const onMoveFileRef = useRef(onMoveFile);
  onMoveFileRef.current = onMoveFile;
  const onFileDragTargetRef = useRef(onFileDragTarget);
  onFileDragTargetRef.current = onFileDragTarget;

  useEffect(() => {
    if (entryIdRef.current !== entryId) {
      entryIdRef.current = entryId;
      const next = loadCanvas(text)
        .nodes.map(compactTextNode)
        .filter((node) => node.type !== "text" || node.value.trim());
      nodesRef.current = next;
      setNodes(next);
      setSelected(new Set());
      setActiveTextId(null);
      return;
    }
    const bodyText = loadCanvas(text)
      .nodes.map(compactTextNode)
      .filter((node) => node.type === "text" && node.value.trim());
    if (bodyText.length === 0) return;
    setNodes((prev) => {
      const prevIds = new Set(prev.map((node) => node.id));
      const missing = bodyText.filter((node) => !prevIds.has(node.id));
      if (missing.length === 0) {
        if (prev.some((node) => node.type === "text" && node.value.trim())) return prev;
        const next = [...bodyText, ...prev.filter((node) => node.type === "file")];
        nodesRef.current = next;
        return next;
      }
      const next = [...prev, ...missing];
      nodesRef.current = next;
      return next;
    });
  }, [text, entryId]);

  useEffect(() => {
    if (!filesReady) return;
    const ids = files.map((file) => file.id);
    setNodes((prev) => {
      const present = new Set(
        prev.filter((node) => node.type === "file").map((node) => node.id),
      );
      const bodyNodes = loadCanvas(textPropRef.current).nodes;
      const prevText = prev.filter((node) => node.type === "text");
      const bodyText = bodyNodes
        .map(compactTextNode)
        .filter(
          (node) =>
            node.type === "text" &&
            (node.value.trim() || node.id === activeTextIdRef.current),
        );
      const bodyTextIds = new Set(bodyText.map((node) => node.id));
      const prevTextIds = new Set(prevText.map((node) => node.id));
      const keptText = prevText.filter((node) => bodyTextIds.has(node.id));
      const textNodes =
        keptText.length > 0
          ? [...keptText, ...bodyText.filter((node) => !prevTextIds.has(node.id))]
          : bodyText;
      const incoming = bodyNodes.filter(
        (node) => node.type === "file" && ids.includes(node.id) && !present.has(node.id),
      );
      const synced = compactCanvasFiles(
        syncCanvasFiles(
          { v: 1, nodes: [...textNodes, ...prev.filter((node) => node.type === "file"), ...incoming] },
          files,
        ),
        files,
      ).nodes;
      nodesRef.current = synced;
      return synced;
    });
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(files.map((file) => file.id));
      const bodyIds = new Set(loadCanvas(textPropRef.current).nodes.map((node) => node.id));
      const next = new Set([...prev].filter((id) => alive.has(id) || bodyIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filesReady, idsKey]);

  useEffect(() => {
    player.syncPlaylist(entryId, audioPlaylist, filesReady);
  }, [audioPlaylist, entryId, filesReady, player.syncPlaylist]);

  useEffect(() => {
    if (!focusNodeId) return;
    const el = nodeEls.current[focusNodeId];
    if (!el) return;
    setSelected(new Set([focusNodeId]));
    el.scrollIntoView({ block: "center", inline: "nearest" });
  }, [focusNodeId, nodes, filesReady]);

  useEffect(() => {
    for (const node of nodes) {
      if (node.type !== "text") continue;
      const el = textRefs.current[node.id];
      if (!el) continue;
      const editing = activeTextId === node.id;
      if (editing && el.dataset.paint === "edit" && document.activeElement === el) continue;
      paintTextEditor(el, node.value, editing, foldersRef.current);
    }
  }, [nodes, activeTextId]);

  useEffect(() => {
    if (!activeTextId) return;
    const el = textRefs.current[activeTextId];
    if (!el) return;
    const node = nodesRef.current.find((item) => item.id === activeTextId);
    if (node?.type === "text") paintTextEditor(el, node.value, true, foldersRef.current);
    el.focus({ preventScroll: true });
    if (focusNewTextRef.current) return;
    caretToEnd(el);
  }, [activeTextId]);

  useEffect(() => {
    if (!activeTextId || !focusNewTextRef.current) return;
    const el = textRefs.current[activeTextId];
    if (!el) return;
    focusNewTextRef.current = false;
    const point = editCaretPointRef.current;
    editCaretPointRef.current = null;
    el.focus({ preventScroll: true });
    if (point) placeCaretAtPoint(el, point.x, point.y);
    else caretToEnd(el);
    window.requestAnimationFrame(() => {
      if (textRefs.current[activeTextId] !== el) return;
      if (point) placeCaretAtPoint(el, point.x, point.y);
      else caretToEnd(el);
    });
  }, [activeTextId, nodes]);

  useEffect(() => {
    if (active) return;
    setSelected(new Set());
    setActiveTextId(null);
    setMenu(null);
  }, [active]);

  useEffect(() => {
    if (!menu) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenu(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(null);
    }
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    function onCopy(event: ClipboardEvent) {
      if (disabledRef.current) return;
      if (!ownsCanvasEvent(event)) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea")) return;
      if (activeTextIdRef.current) {
        const selection = window.getSelection();
        if (selection && selection.toString()) return;
      }
      const ids = selectedRef.current;
      if (ids.size === 0) return;
      const nodes = nodesRef.current.filter((node) => ids.has(node.id));
      if (nodes.length === 0) return;
      const fileMap = new Map(filesRef.current.map((file) => [file.id, file]));
      const clipFiles = nodes.flatMap((node) => {
        if (node.type !== "file") return [];
        const file = fileMap.get(node.id);
        if (!file) return [];
        return [{ id: file.id, name: file.name, mime: file.mime, kind: file.kind }];
      });
      const plain = nodes
        .filter((node): node is Extract<CanvasNode, { type: "text" }> => node.type === "text")
        .map((node) => node.value)
        .filter(Boolean)
        .join("\n\n");
      event.preventDefault();
      writeCanvasClipboard(event.clipboardData, { v: 1, nodes, files: clipFiles }, plain);
      void writeClipboard(
        plain,
        clipFiles.map((file) => file.id),
      );
    }
    window.addEventListener("copy", onCopy);
    return () => window.removeEventListener("copy", onCopy);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!matchesSaveShortcut(event)) return;
      if (!ownsCanvasEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (disabledRef.current) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      saveCanvasTextRef.current();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!matchesAction(event, "insertLink")) return;
      if (!ownsCanvasEvent(event)) return;
      if (!activeTextIdRef.current) return;
      if (disabledRef.current) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      event.preventDefault();
      event.stopPropagation();
      insertFolderLinkRef.current();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!matchesAction(event, "undo")) return;
      if (!ownsCanvasEvent(event)) return;
      if (!activeTextIdRef.current) return;
      if (disabledRef.current) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      event.preventDefault();
      event.stopPropagation();
      undoTextEditRef.current();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!ownsCanvasEvent(event) || selectedRef.current.size === 0) return;
        clearSelection();
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      if (selectedRef.current.size === 0) {
        if (ownsCanvasEvent(event)) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (disabled) return;
      event.stopPropagation();
      deleteSelected();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [disabled]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Control" || event.code === "ControlLeft" || event.code === "ControlRight") {
        ctrlHeldRef.current = event.type === "keydown";
      }
      if (event.key === "Meta" || event.code === "MetaLeft" || event.code === "MetaRight") {
        metaHeldRef.current = event.type === "keydown";
      }
    }
    function onBlur() {
      ctrlHeldRef.current = false;
      metaHeldRef.current = false;
    }
    function onWheel(event: WheelEvent) {
      if (disabledRef.current) return;
      const pathPreview = event.composedPath();
      const overThis = pathPreview.some(
        (item) => item instanceof Node && Boolean(shellRef.current?.contains(item)),
      );
      if (!overThis && !activeRef.current) return;
      if (
        !overThis &&
        pathPreview.some(
          (item) => item instanceof Element && item.classList.contains("memory-folder-pane"),
        )
      ) {
        return;
      }
      const zoom =
        event.ctrlKey ||
        event.metaKey ||
        event.getModifierState("Control") ||
        event.getModifierState("Meta") ||
        ctrlHeldRef.current;
      if (!zoom) return;
      const path = event.composedPath();
      const overCanvas = path.some(
        (item) =>
          item instanceof HTMLElement &&
          (item.classList.contains("memory-canvas-shell") ||
            item.classList.contains("memory-free-canvas") ||
            item.classList.contains("memory-free-node") ||
            item.classList.contains("memory-main-body")),
      );
      if (!overCanvas && !shellRef.current) return;
      if (
        selectedRef.current.size === 0 &&
        !activeTextIdRef.current &&
        !hoverNodeIdRef.current
      ) {
        const hover = path.find(
          (item) => item instanceof HTMLElement && item.dataset.nodeId,
        ) as HTMLElement | undefined;
        if (!hover?.dataset.nodeId) return;
        hoverNodeIdRef.current = hover.dataset.nodeId;
      }
      event.preventDefault();
      event.stopPropagation();
      const legacy = (event as WheelEvent & { wheelDelta?: number }).wheelDelta ?? 0;
      const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX !== 0 ? event.deltaX : -legacy;
      if (delta === 0) return;
      scaleSelectedRef.current(delta < 0 ? WHEEL_STEP : 1 / WHEEL_STEP);
    }
    function onZoomKey(event: KeyboardEvent) {
      if (disabledRef.current) return;
      if (!ownsCanvasEvent(event)) return;
      if (event.altKey) return;
      const zoomIn =
        event.key === "+" ||
        event.key === "=" ||
        event.code === "Equal" ||
        event.code === "NumpadAdd";
      const zoomOut =
        event.key === "-" ||
        event.key === "_" ||
        event.code === "Minus" ||
        event.code === "NumpadSubtract";
      if (!zoomIn && !zoomOut) return;
      const mod =
        event.ctrlKey ||
        event.metaKey ||
        event.getModifierState("Control") ||
        event.getModifierState("Meta") ||
        ctrlHeldRef.current ||
        metaHeldRef.current;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select")) return;
      if (!mod && target?.closest('[contenteditable="true"]')) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
      if (
        selectedRef.current.size === 0 &&
        !activeTextIdRef.current &&
        !hoverNodeIdRef.current &&
        !lastScaleTargetRef.current
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      scaleSelectedRef.current(zoomIn ? WHEEL_STEP : 1 / WHEEL_STEP);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("keydown", onZoomKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("keydown", onZoomKey, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, []);

  function commitNodes(next: CanvasNode[]) {
    const active = activeTextIdRef.current;
    const cleaned = next
      .map((node) => (node.type === "text" && node.id !== active ? compactTextNode(node) : node))
      .filter((node) => node.type !== "text" || node.value.trim() || node.id === active);
    nodesRef.current = cleaned;
    setNodes(cleaned);
    onTextChangeRef.current(serializeCanvas({ v: 1, nodes: cleaned }));
  }

  function updateNode(id: string, patch: Partial<CanvasNode>) {
    commitNodes(
      nodesRef.current.map((node) =>
        node.id === id ? ({ ...node, ...patch } as CanvasNode) : node,
      ),
    );
  }

  function nodeScaleFactor(node: CanvasNode, factor: number) {
    if (node.type === "text") {
      const current = textScale(node);
      return clamp(current * factor, MIN_TEXT_SCALE, MAX_TEXT_SCALE) / current;
    }
    const width = node.w || PHOTO_SIZE;
    const height = node.h || PHOTO_SIZE;
    const isMedia = Boolean(nodeEls.current[node.id]?.classList.contains("is-media"));
    if (!isMedia) return clamp(width * factor, MIN_MEDIA, MAX_MEDIA) / width;
    const minFactor = Math.max(MIN_MEDIA / width, MIN_MEDIA / height);
    const maxFactor = Math.min(MAX_MEDIA / width, MAX_MEDIA / height);
    return clamp(factor, minFactor, maxFactor);
  }

  function scaleSelected(factor: number) {
    const ids = new Set(selectedRef.current);
    if (ids.size === 0 && activeTextIdRef.current) ids.add(activeTextIdRef.current);
    if (ids.size === 0 && hoverNodeIdRef.current) ids.add(hoverNodeIdRef.current);
    if (ids.size === 0 && lastScaleTargetRef.current) ids.add(lastScaleTargetRef.current);
    if (ids.size === 0) return;
    if (ids.size > 1) {
      let applied = factor;
      for (const node of nodesRef.current) {
        if (!ids.has(node.id)) continue;
        const allowed = nodeScaleFactor(node, factor);
        applied = factor > 1 ? Math.min(applied, allowed) : Math.max(applied, allowed);
      }
      if (Math.abs(applied - 1) < 0.0001) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of nodesRef.current) {
        if (!ids.has(node.id)) continue;
        const box = nodeBox(node.id);
        const x = box?.x ?? node.x;
        const y = box?.y ?? node.y;
        const w = box?.w ?? (node.type === "file" ? node.w || PHOTO_SIZE : 1);
        const h =
          box?.h ?? (node.type === "file" ? node.h || PHOTO_SIZE : 24 * textScale(node));
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w);
        maxY = Math.max(maxY, y + h);
      }
      const originX = (minX + maxX) / 2;
      const originY = (minY + maxY) / 2;
      let shiftX = 0;
      let shiftY = 0;
      const scaled = nodesRef.current.map((node) => {
        if (!ids.has(node.id)) return node;
        const x = originX + (node.x - originX) * applied;
        const y = originY + (node.y - originY) * applied;
        if (x < 0) shiftX = Math.max(shiftX, -x);
        if (y < 0) shiftY = Math.max(shiftY, -y);
        if (node.type === "text") {
          return { ...node, x, y, s: textScale(node) * applied };
        }
        const width = node.w || PHOTO_SIZE;
        const height = node.h || PHOTO_SIZE;
        const isMedia = Boolean(nodeEls.current[node.id]?.classList.contains("is-media"));
        if (!isMedia) return { ...node, x, y, w: width * applied };
        return { ...node, x, y, w: width * applied, h: height * applied };
      });
      const next =
        shiftX === 0 && shiftY === 0
          ? scaled
          : scaled.map((node) =>
              ids.has(node.id) ? { ...node, x: node.x + shiftX, y: node.y + shiftY } : node,
            );
      commitNodes(next);
      onLayoutCommitRef.current();
      return;
    }
    let changed = false;
    const next = nodesRef.current.map((node) => {
      if (!ids.has(node.id)) return node;
      if (node.type === "text") {
        const scale = clamp(textScale(node) * factor, MIN_TEXT_SCALE, MAX_TEXT_SCALE);
        if (scale === textScale(node)) return node;
        changed = true;
        return { ...node, s: scale };
      }
      const width = node.w || PHOTO_SIZE;
      const height = node.h || PHOTO_SIZE;
      const isMedia = Boolean(nodeEls.current[node.id]?.classList.contains("is-media"));
      if (!isMedia) {
        const nextW = clamp(width * factor, MIN_MEDIA, MAX_MEDIA);
        if (nextW === width) return node;
        changed = true;
        return {
          ...node,
          w: nextW,
          x: Math.max(0, node.x + (width - nextW) / 2),
        };
      }
      const minFactor = Math.max(MIN_MEDIA / width, MIN_MEDIA / height);
      const maxFactor = Math.min(MAX_MEDIA / width, MAX_MEDIA / height);
      const nextFactor = clamp(factor, minFactor, maxFactor);
      if (nextFactor === 1) return node;
      const nextW = width * nextFactor;
      const nextH = height * nextFactor;
      changed = true;
      return {
        ...node,
        w: nextW,
        h: nextH,
        x: Math.max(0, node.x + (width - nextW) / 2),
        y: Math.max(0, node.y + (height - nextH) / 2),
      };
    });
    if (!changed) return;
    commitNodes(next);
    onLayoutCommitRef.current();
  }
  scaleSelectedRef.current = scaleSelected;

  function rememberTextEdit(next: string) {
    if (textUndoLockRef.current) return;
    if (next === textUndoValueRef.current) return;
    textUndoRef.current.push(textUndoValueRef.current);
    if (textUndoRef.current.length > 100) textUndoRef.current.shift();
    textUndoValueRef.current = next;
  }

  function undoTextEdit() {
    const id = activeTextIdRef.current;
    if (!id) return;
    const prev = textUndoRef.current.pop();
    if (prev == null) return;
    const el = textRefs.current[id];
    textUndoLockRef.current = true;
    textUndoValueRef.current = prev;
    if (el) {
      writeEditorText(el, prev);
      el.dataset.paint = "edit";
      caretToEnd(el);
    }
    updateNode(id, { value: prev } as Partial<CanvasNode>);
    textUndoLockRef.current = false;
  }
  undoTextEditRef.current = undoTextEdit;

  function saveCanvasText() {
    const id = activeTextIdRef.current;
    if (id) {
      const el = textRefs.current[id];
      const current = nodesRef.current.find((item) => item.id === id);
      const raw =
        el?.dataset.paint === "edit"
          ? readEditorText(el)
          : current?.type === "text"
            ? current.value
            : "";
      const value = compactTextValue(raw);
      if (!value) {
        removeTextNode(id);
        return;
      }
      if (el) paintTextEditor(el, value, false, foldersRef.current);
      if (current?.type === "text" && current.value !== value) {
        updateNode(id, { value } as Partial<CanvasNode>);
      } else {
        commitNodes(
          nodesRef.current.map((node) => (node.type === "text" ? compactTextNode(node) : node)),
        );
      }
      activeTextIdRef.current = null;
      setActiveTextId((cur) => (cur === id ? null : cur));
      onTextCommitRef.current();
      return;
    }
    commitNodes(
      nodesRef.current.map((node) => (node.type === "text" ? compactTextNode(node) : node)),
    );
    onTextCommitRef.current();
  }
  saveCanvasTextRef.current = saveCanvasText;
  insertFolderLinkRef.current = () => {
    const id = activeTextIdRef.current;
    if (!id) return;
    const el = textRefs.current[id];
    if (!el || el.dataset.paint !== "edit") return;
    insertFolderLink(el);
    const value = readEditorText(el);
    rememberTextEdit(value);
    updateNode(id, { value } as Partial<CanvasNode>);
  };

  function removeTextNode(id: string) {
    onUndoPointRef.current?.();
    const next = nodesRef.current.filter((node) => node.id !== id);
    if (activeTextId === id) setActiveTextId(null);
    setSelected((prev) => {
      if (!prev.has(id)) return prev;
      const nextSelected = new Set(prev);
      nextSelected.delete(id);
      return nextSelected;
    });
    commitNodes(next);
    onTextCommit();
  }

  function replaceSelected(next: Set<string>) {
    selectedRef.current = next;
    setSelected(next);
  }

  function toggleSelected(id: string) {
    const next = new Set(selectedRef.current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    replaceSelected(next);
  }

  function clearSelection() {
    replaceSelected(new Set());
  }

  function deleteSelected() {
    const ids = [...selectedRef.current];
    if (ids.length === 0) return;
    setMenu(null);
    onRemoveFiles(ids);
  }

  function boardPoint(event: { clientX: number; clientY: number }): DropPoint {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return { x: 16, y: 16 };
    const x = event.clientX - rect.left + (boardRef.current?.scrollLeft ?? 0);
    const y = event.clientY - rect.top + (boardRef.current?.scrollTop ?? 0);
    return { x: Math.max(0, x), y: Math.max(0, y) };
  }

  function onBoardContextMenu(event: ReactMouseEvent) {
    if (disabled) return;
    const target = event.target as HTMLElement;
    if (target.closest(".memory-free-node")) return;
    event.preventDefault();
    const point = boardPoint(event);
    const pos = menuPos(event.clientX, event.clientY);
    setMenu({ kind: "empty", ...pos, point });
  }

  function onFileContextMenu(fileId: string, event: ReactMouseEvent) {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (isMultiSelectModifier(event)) {
      toggleSelected(fileId);
      return;
    }
    const pos = menuPos(event.clientX, event.clientY);
    setMenu({ kind: "file", fileId, ...pos, view: "root" });
  }

  function onTextContextMenu(textId: string, event: ReactMouseEvent) {
    if (disabled) return;
    folderPreview.dismissPreview();
    event.preventDefault();
    event.stopPropagation();
    if (isMultiSelectModifier(event)) {
      toggleSelected(textId);
      return;
    }
    textMenuPointRef.current = { x: event.clientX, y: event.clientY };
    const urlEl = (event.target as HTMLElement).closest(".memory-url-link");
    const url = urlEl instanceof HTMLElement ? urlEl.dataset.url : undefined;
    const el = textRefs.current[textId];
    const format =
      activeTextIdRef.current === textId && el ? editorSelectionOffsets(el) ?? undefined : undefined;
    const pos = menuPos(event.clientX, event.clientY, format ? 310 : url ? 160 : 120);
    setMenu({ kind: "text", textId, ...pos, url, format });
  }

  function applyTextFormat(kind: "bold" | "italic" | "code" | "heading" | "list" | "task") {
    if (!menu || menu.kind !== "text" || !menu.format) return;
    const id = menu.textId;
    const range = menu.format;
    setMenu(null);
    const el = textRefs.current[id];
    const node = nodesRef.current.find((item) => item.id === id);
    if (!el || node?.type !== "text") return;
    const current = el.dataset.paint === "edit" ? readEditorText(el) : node.value;
    const next =
      kind === "bold"
        ? applyMarkdownWrap(current, range.start, range.end, "**")
        : kind === "italic"
          ? applyMarkdownWrap(current, range.start, range.end, "*")
          : kind === "code"
            ? applyMarkdownWrap(current, range.start, range.end, "`")
            : applyMarkdownBlock(current, range.start, range.end, kind);
    rememberTextEdit(next.value);
    writeEditorText(el, next.value);
    el.dataset.paint = "edit";
    updateNode(id, { value: next.value } as Partial<CanvasNode>);
    el.focus({ preventScroll: true });
    placeEditorSelection(el, next.start, next.end);
  }

  function insertTextLink(id: string) {
    const point = textMenuPointRef.current;
    textMenuPointRef.current = null;
    beginEditText(id);
    const apply = () => {
      const el = textRefs.current[id];
      if (!el || activeTextIdRef.current !== id) return;
      const node = nodesRef.current.find((item) => item.id === id);
      paintTextEditor(el, node?.type === "text" ? node.value : "", true, foldersRef.current);
      el.focus({ preventScroll: true });
      if (point) placeCaretAfterWord(el, point.x, point.y);
      else caretToEnd(el);
      insertFolderLink(el);
      const value = readEditorText(el);
      rememberTextEdit(value);
      updateNode(id, { value } as Partial<CanvasNode>);
    };
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(apply);
    });
  }

  function beginEditText(id: string) {
    keepTextScroll();
    if (selectedRef.current.has(id)) {
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
    focusNewTextRef.current = true;
    const editEl = textRefs.current[id];
    const editNode = nodesRef.current.find((item) => item.id === id);
    if (editEl && editNode?.type === "text") {
      const value =
        activeTextIdRef.current === id ? editNode.value : compactTextValue(editNode.value);
      if (activeTextIdRef.current !== id) {
        textUndoRef.current = [];
        textUndoValueRef.current = value;
        onUndoPointRef.current?.();
      }
      if (value !== editNode.value) updateNode(id, { value } as Partial<CanvasNode>);
      paintTextEditor(editEl, value, true, foldersRef.current);
    }
    if (activeTextIdRef.current === id) {
      const el = textRefs.current[id];
      if (!el) return;
      const point = editCaretPointRef.current;
      editCaretPointRef.current = null;
      el.focus({ preventScroll: true });
      if (point) placeCaretAtPoint(el, point.x, point.y);
      else caretToEnd(el);
      focusNewTextRef.current = false;
      window.requestAnimationFrame(() => {
        if (textRefs.current[id] !== el) return;
        if (point) placeCaretAtPoint(el, point.x, point.y);
        else caretToEnd(el);
      });
      return;
    }
    activeTextIdRef.current = id;
    setActiveTextId(id);
  }

  const dragListenersRef = useRef<{
    move: (event: PointerEvent) => void;
    up: (event: PointerEvent) => void;
    scroll: () => void;
    scroller: HTMLElement | null;
  } | null>(null);
  const resizeListenersRef = useRef<{
    move: (event: PointerEvent) => void;
    up: () => void;
  } | null>(null);
  const marqueeListenersRef = useRef<{
    move: (event: PointerEvent) => void;
    up: () => void;
  } | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);

  function scrollParent() {
    return (boardRef.current?.closest(".memory-main-body") as HTMLElement | null) ?? null;
  }

  function keepTextScroll() {
    const scroller = scrollParent();
    if (!scroller) return;
    const top = scroller.scrollTop;
    const left = scroller.scrollLeft;
    const restore = () => {
      if (scroller.scrollTop !== top) scroller.scrollTop = top;
      if (scroller.scrollLeft !== left) scroller.scrollLeft = left;
    };
    const onScroll = () => restore();
    scroller.addEventListener("scroll", onScroll);
    restore();
    window.requestAnimationFrame(() => {
      restore();
      window.requestAnimationFrame(restore);
    });
    window.setTimeout(() => {
      scroller.removeEventListener("scroll", onScroll);
      restore();
    }, 80);
  }

  function stopAutoScroll() {
    if (autoScrollRafRef.current == null) return;
    window.cancelAnimationFrame(autoScrollRafRef.current);
    autoScrollRafRef.current = null;
  }

  function preventSelectStart(event: Event) {
    event.preventDefault();
  }

  function stopDragListeners() {
    const listeners = dragListenersRef.current;
    window.removeEventListener("selectstart", preventSelectStart);
    document.body.classList.remove("is-canvas-dragging");
    if (!listeners) return;
    window.removeEventListener("pointermove", listeners.move);
    window.removeEventListener("pointerup", listeners.up);
    window.removeEventListener("pointercancel", listeners.up);
    listeners.scroller?.removeEventListener("scroll", listeners.scroll);
    dragListenersRef.current = null;
  }

  function stopResizeListeners() {
    const listeners = resizeListenersRef.current;
    if (!listeners) return;
    window.removeEventListener("pointermove", listeners.move);
    window.removeEventListener("pointerup", listeners.up);
    window.removeEventListener("pointercancel", listeners.up);
    resizeListenersRef.current = null;
  }

  function stopMarqueeListeners() {
    const listeners = marqueeListenersRef.current;
    if (!listeners) return;
    window.removeEventListener("pointermove", listeners.move);
    window.removeEventListener("pointerup", listeners.up);
    window.removeEventListener("pointercancel", listeners.up);
    marqueeListenersRef.current = null;
  }

  function multiSelectActive(event: {
    ctrlKey: boolean;
    metaKey: boolean;
    getModifierState?: (key: "Meta" | "Control") => boolean;
  }) {
    const meta = Boolean(event.metaKey || event.getModifierState?.("Meta"));
    const ctrl = Boolean(event.ctrlKey || event.getModifierState?.("Control"));
    if (isApplePlatform()) {
      if (meta) {
        metaHeldRef.current = true;
        return true;
      }
      if (typeof event.getModifierState === "function" && !event.getModifierState("Meta")) {
        metaHeldRef.current = false;
        return false;
      }
      return metaHeldRef.current;
    }
    if (ctrl) {
      ctrlHeldRef.current = true;
      return true;
    }
    if (typeof event.getModifierState === "function" && !event.getModifierState("Control")) {
      ctrlHeldRef.current = false;
      return false;
    }
    return ctrlHeldRef.current;
  }

  function marqueeFromState(state: MarqueeState): MarqueeBox {
    const x = Math.min(state.startX, state.currX);
    const y = Math.min(state.startY, state.currY);
    return {
      x,
      y,
      w: Math.abs(state.currX - state.startX),
      h: Math.abs(state.currY - state.startY),
    };
  }

  function nodeBox(id: string) {
    const el = nodeEls.current[id];
    if (!el) return null;
    return {
      x: el.offsetLeft,
      y: el.offsetTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
    };
  }

  function boxesIntersect(a: MarqueeBox, b: MarqueeBox) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function applyMarqueeSelection(box: MarqueeBox) {
    const next = new Set<string>();
    for (const node of nodesRef.current) {
      const bounds = nodeBox(node.id);
      if (bounds && boxesIntersect(box, bounds)) next.add(node.id);
    }
    selectedRef.current = next;
    setSelected(next);
  }

  function finishMarquee() {
    const state = marqueeRef.current;
    marqueeRef.current = null;
    stopMarqueeListeners();
    stopAutoScroll();
    setMarqueeBox(null);
    if (!state) return;
    if (!state.moved) {
      if (state.nodeId) toggleSelected(state.nodeId);
      return;
    }
    applyMarqueeSelection(marqueeFromState(state));
  }

  function startMarquee(event: ReactPointerEvent, nodeId: string | null) {
    if (disabled || event.button !== 0) return;
    if (dragRef.current || resizeRef.current || marqueeRef.current) return;
    event.preventDefault();
    const point = boardPoint(event);
    marqueeRef.current = {
      nodeId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      startX: point.x,
      startY: point.y,
      currX: point.x,
      currY: point.y,
      moved: false,
    };
    const move = (moveEvent: PointerEvent) => {
      const state = marqueeRef.current;
      if (!state) return;
      state.lastClientX = moveEvent.clientX;
      state.lastClientY = moveEvent.clientY;
      const pointNow = boardPoint(moveEvent);
      state.currX = pointNow.x;
      state.currY = pointNow.y;
      if (
        !state.moved &&
        Math.hypot(moveEvent.clientX - state.startClientX, moveEvent.clientY - state.startClientY) < 4
      ) {
        return;
      }
      state.moved = true;
      const box = marqueeFromState(state);
      setMarqueeBox(box);
      applyMarqueeSelection(box);
      ensureAutoScroll();
    };
    const up = () => finishMarquee();
    marqueeListenersRef.current = { move, up };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function applyDragVisual(state: DragState) {
    const scroller = scrollParent();
    const scrollDx = (scroller?.scrollLeft ?? 0) - state.startScrollLeft;
    const scrollDy = (scroller?.scrollTop ?? 0) - state.startScrollTop;
    let dx = state.lastClientX - state.ox + scrollDx;
    let dy = state.lastClientY - state.oy + scrollDy;
    const minStartX = Math.min(...state.items.map((item) => item.startX));
    const minStartY = Math.min(...state.items.map((item) => item.startY));
    if (minStartX + dx < 0) dx = -minStartX;
    if (minStartY + dy < 0) dy = -minStartY;
    let maxY = 0;
    for (const item of state.items) {
      item.currX = item.startX + dx;
      item.currY = item.startY + dy;
      if (item.id === state.id) {
        state.currX = item.currX;
        state.currY = item.currY;
      }
      const el = nodeEls.current[item.id];
      if (el) {
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      }
      maxY = Math.max(maxY, item.currY);
    }
    const board = boardRef.current;
    if (board) {
      const need = Math.ceil(maxY + 520);
      const current = board.offsetHeight;
      if (need > current) board.style.minHeight = `${need}px`;
    }
  }

  function edgeScrollDelta(scroller: HTMLElement, cx: number, cy: number) {
    const rect = scroller.getBoundingClientRect();
    const edge = 64;
    const maxSpeed = 22;
    let dx = 0;
    let dy = 0;
    if (cy > rect.bottom - edge) {
      dy = Math.ceil(((cy - (rect.bottom - edge)) / edge) * maxSpeed);
    } else if (cy < rect.top + edge) {
      dy = -Math.ceil(((rect.top + edge - cy) / edge) * maxSpeed);
    }
    if (cx > rect.right - edge) {
      dx = Math.ceil(((cx - (rect.right - edge)) / edge) * maxSpeed);
    } else if (cx < rect.left + edge) {
      dx = -Math.ceil(((rect.left + edge - cx) / edge) * maxSpeed);
    }
    return { dx, dy };
  }

  function autoScrollFrame() {
    const drag = dragRef.current;
    const marquee = marqueeRef.current;
    const scroller = scrollParent();
    if (drag?.moved) {
      if (scroller) {
        const { dx, dy } = edgeScrollDelta(scroller, drag.lastClientX, drag.lastClientY);
        if (dx || dy) {
          scroller.scrollLeft += dx;
          scroller.scrollTop += dy;
          applyDragVisual(drag);
        }
      }
      autoScrollRafRef.current = window.requestAnimationFrame(autoScrollFrame);
      return;
    }
    if (marquee?.moved) {
      if (scroller) {
        const { dx, dy } = edgeScrollDelta(scroller, marquee.lastClientX, marquee.lastClientY);
        if (dx || dy) {
          scroller.scrollLeft += dx;
          scroller.scrollTop += dy;
          const point = boardPoint({
            clientX: marquee.lastClientX,
            clientY: marquee.lastClientY,
          });
          marquee.currX = point.x;
          marquee.currY = point.y;
          const box = marqueeFromState(marquee);
          setMarqueeBox(box);
          applyMarqueeSelection(box);
        }
      }
      autoScrollRafRef.current = window.requestAnimationFrame(autoScrollFrame);
      return;
    }
    autoScrollRafRef.current = null;
  }

  function ensureAutoScroll() {
    if (autoScrollRafRef.current != null) return;
    autoScrollRafRef.current = window.requestAnimationFrame(autoScrollFrame);
  }

  function dropTargetMemoryId(clientX: number, clientY: number) {
    const paneId = paneMemoryIdAtPoint(clientX, clientY);
    if (paneId) return paneId;
    const hit = document.elementFromPoint(clientX, clientY);
    const folder = hit instanceof Element ? hit.closest("[data-folder-id]") : null;
    return folder?.getAttribute("data-folder-id") ?? "";
  }

  function finishDrag() {
    const state = dragRef.current;
    dragRef.current = null;
    stopAutoScroll();
    stopDragListeners();
    if (!state) return;
    onFileDragTargetRef.current?.(null);
    shellRef.current?.closest(".memory-folder-pane")?.classList.remove("is-file-dragging");
    for (const item of state.items) {
      const el = nodeEls.current[item.id];
      el?.classList.remove("is-dragging");
      if (el) {
        el.style.transform = "";
        el.style.willChange = "";
      }
    }
    if (!state.moved) {
      const linkTitle = pendingFolderLinkRef.current;
      pendingFolderLinkRef.current = null;
      if (linkTitle) {
        const folder = findFolderByTitle(foldersRef.current, linkTitle);
        if (folder) onOpenFolderRef.current?.(folder.id);
        return;
      }
      const node = nodesRef.current.find((item) => item.id === state.id);
      if (node?.type === "file") {
        const file = filesRef.current.find((item) => item.id === state.id);
        if (file) {
          const kind = fileKind(file);
          if (kind === "image" || kind === "video") onOpenFileRef.current(state.id);
        }
      }
      return;
    }
    pendingFolderLinkRef.current = null;
    const dropMemoryId = dropTargetMemoryId(state.lastClientX, state.lastClientY);
    if (dropMemoryId && dropMemoryId !== entryIdRef.current) {
      const fileIds = state.items
        .map((item) => item.id)
        .filter((id) => filesRef.current.some((file) => file.id === id));
      if (fileIds.length > 0) {
        for (const fileId of fileIds) onMoveFileRef.current(fileId, dropMemoryId);
        window.setTimeout(() => {
          dragMovedRef.current = false;
        }, 0);
        return;
      }
    }
    const moved = new Map(state.items.map((item) => [item.id, item]));
    for (const item of state.items) {
      const el = nodeEls.current[item.id];
      if (el) {
        el.style.left = `${item.currX}px`;
        el.style.top = `${item.currY}px`;
      }
    }
    const next = nodesRef.current.map((node) => {
      const item = moved.get(node.id);
      return item ? { ...node, x: item.currX, y: item.currY } : node;
    });
    nodesRef.current = next;
    setNodes(next);
    onTextChangeRef.current(serializeCanvas({ v: 1, nodes: next }));
    onLayoutCommitRef.current();
    window.setTimeout(() => {
      dragMovedRef.current = false;
    }, 0);
  }

  useEffect(() => () => {
    stopAutoScroll();
    stopDragListeners();
    stopResizeListeners();
    stopMarqueeListeners();
  }, []);

  function startResize(node: CanvasNode, corner: ResizeCorner, event: ReactPointerEvent) {
    if (disabled || event.button !== 0 || node.type !== "file") return;
    if (dragRef.current || resizeRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const startW = node.w || PHOTO_SIZE;
    const startH = node.h || PHOTO_SIZE;
    resizeRef.current = {
      id: node.id,
      corner,
      ox: event.clientX,
      oy: event.clientY,
      startX: node.x,
      startY: node.y,
      startW,
      startH,
      currX: node.x,
      currY: node.y,
      currW: startW,
      currH: startH,
    };
    dragMovedRef.current = true;
    const nodeEl = nodeEls.current[node.id];
    nodeEl?.classList.add("is-resizing");
    (event.currentTarget as HTMLElement).classList.add("is-active");

    const move = (moveEvent: PointerEvent) => {
      const state = resizeRef.current;
      if (!state) return;
      const dirX = state.corner.includes("e") ? 1 : -1;
      const dirY = state.corner.includes("s") ? 1 : -1;
      const dx = moveEvent.clientX - state.ox;
      const dy = moveEvent.clientY - state.oy;
      const span = state.startW * state.startW + state.startH * state.startH;
      const rawScale =
        1 + (dirX * dx * state.startW + dirY * dy * state.startH) / Math.max(span, 1);
      const minScale = Math.max(MIN_MEDIA / state.startW, MIN_MEDIA / state.startH);
      const maxScale = Math.min(MAX_MEDIA / state.startW, MAX_MEDIA / state.startH);
      const scale = Math.min(maxScale, Math.max(minScale, rawScale));
      const width = state.startW * scale;
      const height = state.startH * scale;
      state.currW = width;
      state.currH = height;
      state.currX = state.corner.includes("w") ? state.startX + state.startW - width : state.startX;
      state.currY = state.corner.includes("n") ? state.startY + state.startH - height : state.startY;
      const el = nodeEls.current[state.id];
      if (el) {
        el.style.left = `${state.currX}px`;
        el.style.top = `${state.currY}px`;
        el.style.width = `${state.currW}px`;
        el.style.height = `${state.currH}px`;
      }
    };

    const up = () => {
      stopResizeListeners();
      const state = resizeRef.current;
      resizeRef.current = null;
      const el = state ? nodeEls.current[state.id] : null;
      el?.classList.remove("is-resizing");
      el?.querySelector(".memory-free-fold.is-active")?.classList.remove("is-active");
      if (!state) return;
      const next = nodesRef.current.map((item) =>
        item.id === state.id && item.type === "file"
          ? { ...item, x: state.currX, y: state.currY, w: state.currW, h: state.currH }
          : item,
      );
      nodesRef.current = next;
      setNodes(next);
      onTextChangeRef.current(serializeCanvas({ v: 1, nodes: next }));
      onLayoutCommitRef.current();
      window.setTimeout(() => {
        dragMovedRef.current = false;
      }, 0);
    };

    resizeListenersRef.current = { move, up };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function startDrag(node: CanvasNode, event: ReactPointerEvent) {
    if (disabled || event.button !== 0) return;
    folderPreview.hidePreview();
    if (dragRef.current || resizeRef.current || marqueeRef.current) return;
    if ((event.target as HTMLElement).closest(".memory-free-fold, .memory-file-open, .memory-md-task"))
      return;
    pendingFolderLinkRef.current = null;
    if (multiSelectActive(event)) {
      startMarquee(event, node.id);
      return;
    }
    if (selectedRef.current.size > 0 && !selectedRef.current.has(node.id)) {
      clearSelection();
    }
    const target = event.target as HTMLElement;
    if (node.type === "text") {
      if (activeTextId === node.id) return;
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      if (activeTextId !== node.id) {
        const link = target.closest(".memory-folder-link");
        if (link instanceof HTMLElement) {
          pendingFolderLinkRef.current = link.dataset.folderTitle ?? "";
        }
      }
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const scroller = scrollParent();
    dragMovedRef.current = false;
    const movingIds =
      selectedRef.current.has(node.id) && selectedRef.current.size > 1
        ? [...selectedRef.current]
        : [node.id];
    const items = movingIds
      .map((id) => {
        const item = nodesRef.current.find((entry) => entry.id === id);
        if (!item) return null;
        return {
          id,
          startX: item.x,
          startY: item.y,
          currX: item.x,
          currY: item.y,
        };
      })
      .filter((item): item is DragItem => item != null);
    dragRef.current = {
      id: node.id,
      ox: event.clientX,
      oy: event.clientY,
      startX: node.x,
      startY: node.y,
      startScrollLeft: scroller?.scrollLeft ?? 0,
      startScrollTop: scroller?.scrollTop ?? 0,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      moved: false,
      currX: node.x,
      currY: node.y,
      items: items.length > 0 ? items : [{ id: node.id, startX: node.x, startY: node.y, currX: node.x, currY: node.y }],
    };
    window.addEventListener("selectstart", preventSelectStart);
    const move = (moveEvent: PointerEvent) => {
      const state = dragRef.current;
      if (!state) return;
      state.lastClientX = moveEvent.clientX;
      state.lastClientY = moveEvent.clientY;
      const dx = moveEvent.clientX - state.ox;
      const dy = moveEvent.clientY - state.oy;
      if (!state.moved && Math.hypot(dx, dy) < 4) return;
      if (!state.moved) {
        state.moved = true;
        dragMovedRef.current = true;
        window.getSelection()?.removeAllRanges();
        document.body.classList.add("is-canvas-dragging");
        shellRef.current?.closest(".memory-folder-pane")?.classList.add("is-file-dragging");
        for (const item of state.items) {
          const nodeEl = nodeEls.current[item.id];
          nodeEl?.classList.add("is-dragging");
          if (nodeEl) nodeEl.style.willChange = "transform";
        }
        ensureAutoScroll();
      }
      applyDragVisual(state);
      const dropId = dropTargetMemoryId(moveEvent.clientX, moveEvent.clientY);
      onFileDragTargetRef.current?.(dropId && dropId !== entryIdRef.current ? dropId : null);
    };
    const onScroll = () => {
      const state = dragRef.current;
      if (state?.moved) applyDragVisual(state);
    };
    const up = (upEvent: PointerEvent) => {
      const state = dragRef.current;
      if (state) {
        state.lastClientX = upEvent.clientX;
        state.lastClientY = upEvent.clientY;
      }
      finishDrag();
    };
    dragListenersRef.current = { move, up, scroll: onScroll, scroller };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
  }

  const boardHeight = Math.max(
    640,
    ...nodes.map((node) =>
      node.type === "file"
        ? node.y + node.h + 48
        : node.y + (nodeEls.current[node.id]?.offsetHeight ?? 120 * textScale(node)) + 48,
    ),
  );

  const selectedCount = selected.size;

  return (
    <>
    <div
      ref={shellRef}
      className="memory-canvas-shell"
      onPointerMove={(event) => {
        const node = (event.target as HTMLElement | null)?.closest?.("[data-node-id]");
        const id = node?.getAttribute("data-node-id") ?? null;
        hoverNodeIdRef.current = id;
        if (id) lastScaleTargetRef.current = id;
      }}
      onPointerDown={(event) => {
        const node = (event.target as HTMLElement | null)?.closest?.("[data-node-id]");
        const id = node?.getAttribute("data-node-id") ?? hoverNodeIdRef.current;
        hoverNodeIdRef.current = id;
        if (id) lastScaleTargetRef.current = id;
      }}
      onPointerOver={(event) => {
        const link = (event.target as HTMLElement | null)?.closest?.(".memory-folder-link");
        if (!(link instanceof HTMLElement) || link.classList.contains("is-missing")) return;
        if (dragRef.current || activeTextIdRef.current) return;
        folderPreview.showFromElement(link);
      }}
      onPointerOut={(event) => {
        const link = (event.target as HTMLElement | null)?.closest?.(".memory-folder-link");
        if (!(link instanceof HTMLElement)) return;
        folderPreview.leaveElement(link, event.relatedTarget);
      }}
      onPointerLeave={(event) => {
        hoverNodeIdRef.current = null;
        const next = event.relatedTarget;
        if (next instanceof Node && folderPreview.previewRef.current?.contains(next)) return;
        folderPreview.scheduleHide();
      }}
    >
      {selectedCount > 0 ? (
        <div className="memory-selection-bar">
          <span>
            {t("memory.selectedCount").replace("{count}", String(selectedCount))}
          </span>
          <div className="memory-selection-actions">
            <button
              type="button"
              className="memory-trash-btn"
              aria-label={t("memory.deleteSelected")}
              title={t("memory.deleteSelected")}
              disabled={disabled}
              onClick={() => deleteSelected()}
            >
              <IconTrash />
            </button>
            <IconDelete
              className="is-neutral"
              aria-label={t("memory.clearSelection")}
              title={t("memory.clearSelection")}
              onClick={clearSelection}
            />
          </div>
        </div>
      ) : null}
    <div
      ref={boardRef}
      className="memory-free-canvas"
      style={{ minHeight: boardHeight }}
      onContextMenu={onBoardContextMenu}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        setActiveTextId(null);
        if (multiSelectActive(event)) {
          startMarquee(event, null);
          return;
        }
        if (selectedRef.current.size > 0) {
          clearSelection();
        }
      }}
    >
      {marqueeBox ? (
        <div
          className="memory-marquee"
          style={{
            left: marqueeBox.x,
            top: marqueeBox.y,
            width: marqueeBox.w,
            height: marqueeBox.h,
          }}
        />
      ) : null}
      {nodes.map((node) => {
        if (node.type === "text") {
          const isActive = activeTextId === node.id;
          const isEmpty = !node.value.trim();
          const isSelected = selected.has(node.id);
          if (isEmpty && !isActive) return null;
          return (
            <div
              key={node.id}
              data-node-id={node.id}
              ref={(el) => {
                nodeEls.current[node.id] = el;
              }}
              className={`memory-free-node is-text${isActive ? " is-active" : " is-plain"}${isSelected ? " is-selected" : ""}`}
              style={{
                left: node.x,
                top: node.y,
              }}
              onPointerDown={(event) => startDrag(node, event)}
              onDoubleClick={(event) => {
                if (disabled || event.button !== 0) return;
                if ((event.target as HTMLElement).closest(".memory-md-task")) return;
                event.preventDefault();
                event.stopPropagation();
                editCaretPointRef.current = { x: event.clientX, y: event.clientY };
                beginEditText(node.id);
              }}
              onContextMenu={(event) => onTextContextMenu(node.id, event)}
            >
              <div
                ref={(el) => {
                  textRefs.current[node.id] = el;
                }}
                className="memory-note-editor memory-free-editor"
                contentEditable={!disabled && isActive}
                role="textbox"
                aria-multiline="true"
                aria-label={t("memory.note")}
                suppressContentEditableWarning
                style={{ fontSize: `${TEXT_FONT * textScale(node)}px` }}
                onFocus={() => {
                  if (activeTextIdRef.current !== node.id) return;
                  keepTextScroll();
                }}
                onInput={(event) => {
                  if (event.currentTarget.dataset.paint !== "edit") return;
                  const value = readEditorText(event.currentTarget);
                  rememberTextEdit(value);
                  updateNode(node.id, { value } as Partial<CanvasNode>);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.ctrlKey || event.metaKey || event.shiftKey) {
                    insertEditorNewline(event.currentTarget);
                    const value = readEditorText(event.currentTarget);
                    rememberTextEdit(value);
                    updateNode(node.id, { value } as Partial<CanvasNode>);
                    return;
                  }
                  event.currentTarget.blur();
                }}
                onClick={(event) => {
                  if (activeTextId === node.id || dragMovedRef.current) return;
                  const task = (event.target as HTMLElement).closest(".memory-md-task");
                  if (task instanceof HTMLElement && task.dataset.task != null) {
                    event.preventDefault();
                    event.stopPropagation();
                    const next = toggleNoteTask(node.value, Number(task.dataset.task));
                    updateNode(node.id, { value: next } as Partial<CanvasNode>);
                    return;
                  }
                  const urlLink = (event.target as HTMLElement).closest(".memory-url-link");
                  if (urlLink instanceof HTMLElement && urlLink.dataset.url) {
                    event.preventDefault();
                    event.stopPropagation();
                    void openExternalUrl(urlLink.dataset.url);
                    return;
                  }
                  const link = (event.target as HTMLElement).closest(".memory-folder-link");
                  if (!(link instanceof HTMLElement)) return;
                  const title = link.dataset.folderTitle ?? pendingFolderLinkRef.current ?? "";
                  const folder = findFolderByTitle(folders, title);
                  if (!folder) return;
                  event.preventDefault();
                  event.stopPropagation();
                  pendingFolderLinkRef.current = null;
                  onOpenFolder?.(folder.id);
                }}
                onBlur={() => {
                  if (activeTextIdRef.current !== node.id) return;
                  const el = textRefs.current[node.id];
                  const current = nodesRef.current.find((item) => item.id === node.id);
                  const raw =
                    el?.dataset.paint === "edit"
                      ? readEditorText(el)
                      : current?.type === "text"
                        ? current.value
                        : "";
                  const value = compactTextValue(raw);
                  if (!value) {
                    if (current?.type === "text" && current.value.trim()) {
                      if (el) paintTextEditor(el, compactTextValue(current.value), false, foldersRef.current);
                      setActiveTextId((cur) => (cur === node.id ? null : cur));
                      return;
                    }
                    removeTextNode(node.id);
                    return;
                  }
                  if (el) paintTextEditor(el, value, false, foldersRef.current);
                  if (current?.type === "text" && current.value !== value) {
                    updateNode(node.id, { value } as Partial<CanvasNode>);
                  }
                  setActiveTextId((cur) => (cur === node.id ? null : cur));
                  onTextCommit();
                }}
              />
            </div>
          );
        }

        const file = fileMap.get(node.id);
        if (!file) return null;
        const kind = fileKind(file);
        if (kind !== "image" && kind !== "video") {
          return (
            <CanvasFileNode
              key={node.id}
              node={node}
              selected={selected.has(node.id)}
              audio={kind === "audio"}
              nodeRef={(el) => {
                nodeEls.current[node.id] = el;
              }}
              onPointerDown={(event) => startDrag(node, event)}
              onDoubleClick={(event) => {
                if (disabled || kind === "audio" || event.button !== 0) return;
                if (dragMovedRef.current) return;
                event.preventDefault();
                event.stopPropagation();
                onOpenFile(file.id);
              }}
              onContextMenu={(event) => onFileContextMenu(node.id, event)}
            >
              <OtherFile
                file={file}
                playlist={audioPlaylist}
                memoryId={entryId}
                onOpen={() => onOpenFile(file.id)}
              />
            </CanvasFileNode>
          );
        }

        const isSelected = selected.has(node.id);
        return (
          <div
            key={node.id}
            data-node-id={node.id}
            ref={(el) => {
              nodeEls.current[node.id] = el;
            }}
            className={`memory-free-node is-media${isSelected ? " is-selected" : ""}`}
            style={{
              left: node.x,
              top: node.y,
              width: node.w || PHOTO_SIZE,
              height: node.h || PHOTO_SIZE,
            }}
            onPointerDown={(event) => startDrag(node, event)}
            onContextMenu={(event) => onFileContextMenu(node.id, event)}
          >
            <div className="memory-note-media-wrap" style={{ width: "100%", height: "100%" }}>
              <MediaThumb
                file={file}
                suppressClick={false}
                onOpen={() => {
                  if (dragMovedRef.current) return;
                  onOpenFile(file.id);
                }}
              />
            </div>
            {RESIZE_CORNERS.map((corner) => (
              <div
                key={corner}
                className={`memory-free-fold is-${corner}`}
                title={t("memory.resizePhoto")}
                aria-label={t("memory.resizePhoto")}
                onPointerDown={(event) => startResize(node, corner, event)}
              />
            ))}
          </div>
        );
      })}

      {menu?.kind === "empty" && (
        <div
          ref={menuRef}
          className="memory-file-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
        >
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const point = menu.point;
              setMenu(null);
              const nextBody = addTextNode(
                serializeCanvas({ v: 1, nodes: nodesRef.current }),
                point,
              );
              const next = loadCanvas(nextBody).nodes;
              const created = [...next].reverse().find((node) => node.type === "text");
              if (created) {
                focusNewTextRef.current = true;
                activeTextIdRef.current = created.id;
                setActiveTextId(created.id);
              }
              commitNodes(next);
            }}
          >
            {t("memory.addText")}
          </button>
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const point = menu.point;
              setMenu(null);
              onAttachAt(point);
            }}
          >
            {t("memory.attachHere")}
          </button>
        </div>
      )}

      {menu?.kind === "text" && (
        <div
          ref={menuRef}
          className="memory-file-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
          onMouseDown={(event) => {
            if (activeTextIdRef.current === menu.textId) event.preventDefault();
          }}
        >
          {menu.url ? (
            <button
              type="button"
              className="memory-file-menu-item"
              role="menuitem"
              onClick={() => {
                const url = menu.url;
                setMenu(null);
                if (url) void openExternalUrl(url);
              }}
            >
              {t("memory.openLink")}
            </button>
          ) : null}
          {menu.format ? (
            <>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("bold")}
              >
                {t("memory.mdBold")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("italic")}
              >
                {t("memory.mdItalic")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("heading")}
              >
                {t("memory.mdHeading")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("list")}
              >
                {t("memory.mdList")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("task")}
              >
                {t("memory.mdTask")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => applyTextFormat("code")}
              >
                {t("memory.mdCode")}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const id = menu.textId;
              setMenu(null);
              toggleSelected(id);
            }}
          >
            {selected.has(menu.textId) ? t("memory.deselect") : t("memory.select")}
          </button>
          {activeTextId === menu.textId ? null : (
            <button
              type="button"
              className="memory-file-menu-item"
              role="menuitem"
              onClick={() => {
                const id = menu.textId;
                setMenu(null);
                beginEditText(id);
              }}
            >
              {t("memory.editText")}
            </button>
          )}
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const id = menu.textId;
              setMenu(null);
              insertTextLink(id);
            }}
          >
            {t("memory.insertLink")}
          </button>
          {selectedCount > 0 ? (
            <button
              type="button"
              className="memory-file-menu-item is-danger"
              role="menuitem"
              onClick={() => deleteSelected()}
            >
              {t("memory.deleteSelected")}
            </button>
          ) : (
            <button
              type="button"
              className="memory-file-menu-item is-danger"
              role="menuitem"
              onClick={() => {
                const id = menu.textId;
                setMenu(null);
                removeTextNode(id);
              }}
            >
              {t("memory.removeFile")}
            </button>
          )}
        </div>
      )}

      {menu?.kind === "file" && (
        <div
          ref={menuRef}
          className="memory-file-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
        >
          {menu.view === "root" ? (
            <>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => {
                  const id = menu.fileId;
                  setMenu(null);
                  toggleSelected(id);
                }}
              >
                {selected.has(menu.fileId) ? t("memory.deselect") : t("memory.select")}
              </button>
              <button
                type="button"
                className="memory-file-menu-item"
                role="menuitem"
                onClick={() => setMenu({ ...menu, view: "folders" })}
              >
                {t("memory.forwardFile")}
              </button>
              {selectedCount > 0 ? (
                <button
                  type="button"
                  className="memory-file-menu-item is-danger"
                  role="menuitem"
                  onClick={() => deleteSelected()}
                >
                  {t("memory.deleteSelected")}
                </button>
              ) : (
                <button
                  type="button"
                  className="memory-file-menu-item is-danger"
                  role="menuitem"
                  onClick={() => {
                    const id = menu.fileId;
                    setMenu(null);
                    onRemoveFile(id);
                  }}
                >
                  {t("memory.removeFile")}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="memory-file-menu-item is-muted"
                role="menuitem"
                onClick={() => setMenu({ ...menu, view: "root" })}
              >
                {t("memory.forwardBack")}
              </button>
              <div className="memory-file-menu-label">{t("memory.forwardPick")}</div>
              {moveTargets.length === 0 ? (
                <div className="memory-file-menu-empty">{t("memory.forwardEmpty")}</div>
              ) : (
                <div className="memory-file-menu-list">
                  {moveTargets.map((folder) => (
                    <button
                      key={folder.id}
                      type="button"
                      className="memory-file-menu-item"
                      role="menuitem"
                      onClick={() => {
                        const id = menu.fileId;
                        setMenu(null);
                        onMoveFile(id, folder.id);
                      }}
                    >
                      {folder.title}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
    </div>
    {folderPreview.preview ? (
      <FolderLinkPreview
        preview={folderPreview.preview}
        previewRef={folderPreview.previewRef}
        anchorRef={folderPreview.anchorRef}
        onOpen={(id) => {
          folderPreview.hidePreview();
          onOpenFolder?.(id);
        }}
        onPointerEnter={folderPreview.onPreviewPointerEnter}
        onPointerLeave={folderPreview.onPreviewPointerLeave}
      />
    ) : null}
    </>
  );
}

function formatAudioTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function AudioCard({
  file,
  playlist,
  memoryId,
}: {
  file: StoredFileDto;
  playlist: AudioTrack[];
  memoryId: string;
}) {
  const player = useAudioPlayer();
  const [metaDuration, setMetaDuration] = useState(() => peekAudioDuration(file.id));
  const active = player.track?.id === file.id;
  const playing = active && player.playing;
  const current = active ? player.current : 0;
  const duration = active && player.duration > 0 ? player.duration : metaDuration;

  useEffect(() => {
    if (active && player.duration > 0) {
      rememberAudioDuration(file.id, player.duration);
      setMetaDuration(player.duration);
      return;
    }
    const cached = peekAudioDuration(file.id);
    if (cached > 0) {
      setMetaDuration(cached);
      return;
    }
    if (active || player.playing) return;
    let alive = true;
    void loadAudioDuration(file.id, file.mime).then((value) => {
      if (alive && value > 0) setMetaDuration(value);
    });
    return () => {
      alive = false;
    };
  }, [active, file.id, file.mime, player.duration, player.playing]);

  async function togglePlay(event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    await player.toggleTrack(file, playlist, memoryId);
  }

  function onSeek(event: ChangeEvent<HTMLInputElement>) {
    const next = Number(event.target.value);
    if (active) {
      player.seek(next);
      return;
    }
    void player.playTrack(file, playlist, memoryId, next);
  }

  function stopNodeDrag(event: { stopPropagation: () => void }) {
    event.stopPropagation();
  }

  return (
    <div className="memory-audio-card">
      <button
        type="button"
        className="memory-audio-play"
        aria-label={playing ? "Pause" : "Play"}
        onPointerDown={stopNodeDrag}
        onClick={(event) => void togglePlay(event)}
      >
        {playing ? <IconPause /> : <IconPlay />}
      </button>
      <strong className="memory-audio-name" title={file.name}>
        {file.name}
      </strong>
      <input
        type="range"
        className="memory-audio-range"
        min={0}
        max={duration || 0}
        step={0.1}
        value={Math.min(current, duration || 0)}
        disabled={duration <= 0}
        onPointerDown={stopNodeDrag}
        onChange={onSeek}
      />
      <span className="memory-audio-time">
        {formatAudioTime(current)} / {formatAudioTime(duration)}
      </span>
    </div>
  );
}

function OtherFile({
  file,
  playlist,
  memoryId,
  onOpen,
}: {
  file: StoredFileDto;
  playlist: AudioTrack[];
  memoryId: string;
  onOpen: () => void;
}) {
  const t = useT();
  const kind = fileKind(file);

  if (kind === "audio") return <AudioCard file={file} playlist={playlist} memoryId={memoryId} />;

  return (
    <div className="memory-note-extra">
      <div className="memory-file-card is-row">
        <div className="memory-file-card-main">
          <IconFile />
          <span className="memory-file-meta-text">
            <strong>{file.name}</strong>
            <em>
              {formatSize(file.sizeBytes)} ·{" "}
              <button
                type="button"
                className="memory-file-open"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpen();
                }}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                {t("memory.openFile")}
              </button>
            </em>
          </span>
        </div>
      </div>
    </div>
  );
}
