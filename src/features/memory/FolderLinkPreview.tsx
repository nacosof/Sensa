import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listMemoryFiles, storedFileSrc, type StoredFileDto } from "../../shared/api/memory";
import { canvasPlainText, loadCanvas } from "./noteBlocks";
import { ensureMedia, peekMedia } from "./mediaCache";

export type FolderPreviewSource = {
  id: string;
  title: string;
  body: string;
};

const SHOW_DELAY = 220;
const PREVIEW_WIDTH = 280;
const PREVIEW_PAD = 8;

export type FolderPreviewState = {
  folderId: string;
  title: string;
  body: string;
  x: number;
  y: number;
};

function isImage(file: StoredFileDto) {
  return file.kind === "image" || file.mime.startsWith("image/");
}

function folderPreviewText(body: string) {
  const plain = canvasPlainText(body)
    .replace(/\[\[([^\[\]\n]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= 280) return plain;
  return `${plain.slice(0, 280).trimEnd()}…`;
}

function orderedPreviewFiles(body: string, files: StoredFileDto[]) {
  const byId = new Map(files.map((file) => [file.id, file]));
  const ordered: StoredFileDto[] = [];
  for (const node of loadCanvas(body).nodes) {
    if (node.type !== "file") continue;
    const file = byId.get(node.id);
    if (!file) continue;
    ordered.push(file);
    byId.delete(node.id);
  }
  for (const file of byId.values()) ordered.push(file);
  return ordered;
}

function firstPreviewImage(files: StoredFileDto[]) {
  return files.find(isImage) ?? null;
}

function previewListedFiles(files: StoredFileDto[]) {
  return files.filter((file) => !isImage(file));
}

async function previewImageSrc(fileId: string) {
  const cached = peekMedia(fileId);
  if (cached) return cached.src;
  if ("__TAURI_INTERNALS__" in window) {
    const path = await storedFileSrc(fileId);
    if (path) return convertFileSrc(path);
  }
  const loaded = await ensureMedia(fileId);
  return loaded.src;
}

function previewPos(rect: DOMRect, height: number) {
  let x = rect.left;
  let y = rect.bottom + 6;
  if (y + height > window.innerHeight - PREVIEW_PAD) y = rect.top - height - 6;
  x = Math.min(Math.max(PREVIEW_PAD, x), window.innerWidth - PREVIEW_WIDTH - PREVIEW_PAD);
  y = Math.max(PREVIEW_PAD, Math.min(y, window.innerHeight - height - PREVIEW_PAD));
  return { x, y };
}

export function useFolderLinkPreview(folders: FolderPreviewSource[]) {
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const previewRef = useRef<HTMLDivElement>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const anchorRef = useRef<DOMRect | null>(null);
  const hoverElRef = useRef<HTMLElement | null>(null);
  const suppressElRef = useRef<HTMLElement | null>(null);
  const [preview, setPreview] = useState<FolderPreviewState | null>(null);

  function clearTimers() {
    if (showTimerRef.current != null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }

  function hidePreview() {
    clearTimers();
    anchorRef.current = null;
    hoverElRef.current = null;
    setPreview(null);
  }

  function dismissPreview() {
    suppressElRef.current = hoverElRef.current;
    hidePreview();
  }

  function scheduleHide() {
    if (hideTimerRef.current != null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      hidePreview();
    }, 120);
  }

  function keepPreview() {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }

  function openPreview(folder: FolderPreviewSource, rect: DOMRect) {
    anchorRef.current = rect;
    const pos = previewPos(rect, 160);
    setPreview({
      folderId: folder.id,
      title: folder.title,
      body: folder.body,
      x: pos.x,
      y: pos.y,
    });
  }

  function showFromElement(el: HTMLElement) {
    if (suppressElRef.current === el) return;
    suppressElRef.current = null;
    if (hoverElRef.current === el) return;
    hoverElRef.current = el;
    const folderId = el.dataset.linkFolder ?? "";
    const title = el.dataset.folderTitle ?? "";
    const folder =
      foldersRef.current.find((item) => item.id === folderId) ??
      foldersRef.current.find((item) => item.title.trim().toLowerCase() === title.trim().toLowerCase()) ??
      null;
    if (!folder) {
      hoverElRef.current = null;
      return;
    }
    keepPreview();
    if (showTimerRef.current != null) window.clearTimeout(showTimerRef.current);
    const rect = el.getBoundingClientRect();
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      openPreview(folder, rect);
    }, SHOW_DELAY);
  }

  function leaveElement(el: HTMLElement, next: EventTarget | null) {
    if (next instanceof Node && (el.contains(next) || previewRef.current?.contains(next))) return;
    if (suppressElRef.current === el) suppressElRef.current = null;
    if (hoverElRef.current === el) hoverElRef.current = null;
    if (showTimerRef.current != null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    scheduleHide();
  }

  function onPreviewPointerEnter() {
    keepPreview();
  }

  function onPreviewPointerLeave(event: ReactPointerEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next instanceof Element && next.closest(".memory-folder-link, .memory-backlink")) return;
    scheduleHide();
  }

  useEffect(() => {
    if (!preview) return;
    function onScroll() {
      hidePreview();
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") hidePreview();
    }
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", hidePreview);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", hidePreview);
    };
  }, [preview]);

  useEffect(() => {
    function onContextMenu() {
      dismissPreview();
    }
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => window.removeEventListener("contextmenu", onContextMenu, true);
  }, []);

  useEffect(() => () => clearTimers(), []);

  return {
    preview,
    previewRef,
    showFromElement,
    leaveElement,
    hidePreview,
    dismissPreview,
    scheduleHide,
    keepPreview,
    onPreviewPointerEnter,
    onPreviewPointerLeave,
    anchorRef,
  };
}

export function FolderLinkPreview({
  preview,
  previewRef,
  anchorRef,
  onOpen,
  onPointerEnter,
  onPointerLeave,
}: {
  preview: FolderPreviewState;
  previewRef: RefObject<HTMLDivElement | null>;
  anchorRef: RefObject<DOMRect | null>;
  onOpen: (id: string) => void;
  onPointerEnter: () => void;
  onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [listedFiles, setListedFiles] = useState<StoredFileDto[]>([]);
  const text = folderPreviewText(preview.body);
  const shownFiles = listedFiles.slice(0, 6);
  const hiddenCount = Math.max(0, listedFiles.length - shownFiles.length);

  useEffect(() => {
    let alive = true;
    setImageSrc(null);
    setListedFiles([]);
    void listMemoryFiles(preview.folderId)
      .then(async (files) => {
        const ordered = orderedPreviewFiles(preview.body, files);
        if (alive) setListedFiles(previewListedFiles(ordered));
        const image = firstPreviewImage(ordered);
        if (!image) return;
        const src = await previewImageSrc(image.id);
        if (alive) setImageSrc(src);
      })
      .catch(() => {
        if (!alive) return;
        setImageSrc(null);
        setListedFiles([]);
      });
    return () => {
      alive = false;
    };
  }, [preview.folderId, preview.body]);

  useLayoutEffect(() => {
    const el = previewRef.current;
    const rect = anchorRef.current;
    if (!el || !rect) return;
    const pos = previewPos(rect, el.offsetHeight);
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
  }, [preview, imageSrc, text, listedFiles, previewRef, anchorRef]);

  return createPortal(
    <div
      ref={previewRef}
      className="memory-folder-preview"
      style={{ left: preview.x, top: preview.y }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => onOpen(preview.folderId)}
    >
      <strong>{preview.title}</strong>
      {text ? <p>{text}</p> : null}
      {imageSrc ? <img src={imageSrc} alt="" draggable={false} /> : null}
      {shownFiles.length > 0 ? (
        <ul>
          {shownFiles.map((file) => (
            <li key={file.id}>{file.name}</li>
          ))}
          {hiddenCount > 0 ? <li>+{hiddenCount}</li> : null}
        </ul>
      ) : null}
    </div>,
    document.body,
  );
}
