import { DragEvent, MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useSearchParams } from "react-router-dom";
import {
  attachMemoryFiles,
  attachMemoryPaths,
  copyMemoryFiles,
  deleteMemory,
  detachMemoryFiles,
  purgeMemoryFiles,
  restoreMemoryFiles,
  listMemory,
  listMemoryFileIndex,
  listMemoryFiles,
  openStoredFile,
  syncMemory,
  moveMemoryFile,
  readClipboardText,
  renameMemory,
  reorderMemory,
  setMemoryPinned,
  updateMemoryBody,
  updateMemoryTags,
  type MemoryFileIndexItem,
  type StoredFileDto,
} from "../../shared/api/memory";
import { notifyMemoryChanged } from "../../shared/api/memoryEvents";
import { takeModal, useModalPresence } from "../../shared/exclusiveModal";
import { matchesAction, matchesSaveShortcut } from "../../shared/shortcuts";
import type { ChatAttachment, MemoryItem } from "../../shared/api/types";
import { useT } from "../../shared/i18n/useT";
import { formatTagsInput, tagsText } from "../../shared/memoryTags";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { TagInput } from "../../shared/ui/TagInput";
import { ClearableInput } from "../../shared/ui/ClearableInput";
import { IconChevron, IconFolder, IconPlus, IconSearch } from "../../shared/ui/icons";
import { cssPointFromOsDrag, paneMemoryIdAtPoint } from "./paneHit";
import {
  flattenFolderTree,
  folderAncestorIds,
  folderParentId,
  folderRoot,
  itemsFromFolderOrder,
  itemsWithSiblingOrder,
  readCollapsedFolders,
  visibleFolderRows,
  writeCollapsedFolders,
} from "./folderTree";
import {
  collectFromDataTransfer,
  collectFromFileList,
  type PendingAttachment,
  revokeAll,
  toChatAttachments,
} from "../ask/attachments";
import { useCaptureModal } from "../capture/CaptureModalContext";
import { prefetchMedia } from "./mediaCache";
import { searchMemory, type SearchHit, type SearchHitKind } from "./searchHits";
import { FolderFind } from "./FolderFind";
import { textLinksToTitle } from "./folderLinks";
import { NoteCanvas, type DropPoint } from "./NoteCanvas";
import { FolderLinkPreview, useFolderLinkPreview } from "./FolderLinkPreview";
import { SplitFolderPane, type SplitFolderPaneHandle } from "./SplitFolderPane";
import {
  canvasPlainText,
  createTextNodeId,
  insertFilesIntoBody,
  loadCanvas,
  placeNodesBelow,
  normalizeNoteBody,
  readCanvasClipboard,
  TEXT_WIDTH,
  removeFileFromBody,
  removeNodesFromBody,
  sanitizeNoteBody,
  updateCanvasNodes,
  type CanvasClipboard,
  type CanvasNode,
} from "./noteBlocks";
import { PhotoLightbox } from "./PhotoLightbox";

const KIND_LABEL: Record<SearchHitKind, "globalSearch.folder" | "globalSearch.tag" | "globalSearch.text" | "globalSearch.file"> = {
  folder: "globalSearch.folder",
  tag: "globalSearch.tag",
  text: "globalSearch.text",
  file: "globalSearch.file",
};

const LAST_FOLDER_KEY = "mmc.memory.lastId";

function readLastFolderId() {
  const id = localStorage.getItem(LAST_FOLDER_KEY)?.trim() ?? "";
  return id || null;
}

function writeLastFolderId(id: string | null) {
  if (id) localStorage.setItem(LAST_FOLDER_KEY, id);
  else localStorage.removeItem(LAST_FOLDER_KEY);
}

function folderMark(title: string) {
  const ch = [...title.trim()][0];
  return ch ? ch.toUpperCase() : "•";
}

function clipboardPlainText(data: DataTransfer | null) {
  const plain = data?.getData("text/plain") ?? "";
  if (plain.trim()) return plain;
  const html = data?.getData("text/html") ?? "";
  if (!html.trim()) return "";
  return new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
}

function shouldAttachClipboardFiles(files: File[], plain: string) {
  if (files.length === 0) return false;
  const text = plain.trim();
  if (!text) return true;
  if (files.some((file) => !file.type.startsWith("image/"))) return true;
  return /^https?:\/\/\S+$/i.test(text);
}

function nodePasteBox(node: CanvasNode) {
  const el = document.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
  return {
    x: node.x,
    y: node.y,
    w: el instanceof HTMLElement ? el.offsetWidth : node.w,
    h: el instanceof HTMLElement ? el.offsetHeight : node.type === "file" ? node.h : 48,
  };
}

function pasteTextPoint(nodes: CanvasNode[]) {
  let y = 16;
  for (const node of nodes) {
    const box = nodePasteBox(node);
    y = Math.max(y, box.y + box.h + 16);
  }
  return { x: 16, y };
}

function revealCanvasNode(id: string) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
}

function isPasteEditable(target: EventTarget | null) {
  return target instanceof HTMLElement
    ? Boolean(target.closest("input, textarea, [contenteditable='true']"))
    : false;
}

async function readSystemClipboardText() {
  try {
    const text = await navigator.clipboard.readText();
    if (text.trim()) return text;
  } catch {
    undefined;
  }
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    return readClipboardText().catch(() => "");
  }
  return "";
}

function fileKind(file: StoredFileDto) {
  if (file.kind === "image" || file.mime.startsWith("image/")) return "image";
  if (file.kind === "video" || file.mime.startsWith("video/")) return "video";
  if (file.kind === "audio" || file.mime.startsWith("audio/")) return "audio";
  return "file";
}

export function MemoryPage() {
  const t = useT();
  const { open: captureOpen, memoryEpoch, lastCapturedId, bumpMemory, openCapture } = useCaptureModal();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MemoryItem[]>([]);
  const folderPreview = useFolderLinkPreview(items);
  const [fileIndex, setFileIndex] = useState<MemoryFileIndexItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => params.get("id") || readLastFolderId(),
  );
  const [findNodeId, setFindNodeId] = useState<string | null>(null);
  const [files, setFiles] = useState<StoredFileDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const lastDropTargetRef = useRef<string | null>(null);
  const lastHtmlDragPointRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const [bodyDraft, setBodyDraft] = useState("");
  const bodyDraftRef = useRef("");
  const filesRef = useRef<StoredFileDto[]>([]);
  const attachingRef = useRef(false);
  const transferCountRef = useRef(0);
  const [transferring, setTransferring] = useState(false);
  const [bodySourceId, setBodySourceId] = useState<string | null>(null);
  const [filesReady, setFilesReady] = useState(false);
  const [canvasRev, setCanvasRev] = useState(0);
  const [skipSelectedDelete, setSkipSelectedDelete] = useState(
    () => localStorage.getItem("mmc.skipSelectedDeleteConfirm") === "1",
  );
  const [dontAskSelectedDelete, setDontAskSelectedDelete] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addFilesRef = useRef<(list: FileList | File[] | null) => Promise<void>>(async () => {});
  const attachDroppedRef = useRef<
    (attachments: ChatAttachment[], targetId?: string | null) => Promise<void>
  >(async () => {});
  const attachDroppedPathsRef = useRef<
    (paths: string[], room: number, targetId?: string | null) => Promise<void>
  >(async () => {});
  const pasteCanvasRef = useRef<(clip: CanvasClipboard) => Promise<void>>(async () => {});
  const pasteTextRef = useRef<(text: string) => Promise<void>>(async () => {});
  const undoRef = useRef<
    {
      memoryId: string;
      body: string;
      files: StoredFileDto[];
    }[]
  >([]);
  const undoBusyRef = useRef(false);
  const undoCanvasRef = useRef<() => Promise<void>>(async () => {});
  const pushBodyUndoRef = useRef<() => void>(() => {});
  const selectedIdRef = useRef(selectedId);
  const filesReadyRef = useRef(false);
  const captureOpenRef = useRef(captureOpen);
  const paramsIdRef = useRef(params.get("id"));
  const seenEpochRef = useRef(memoryEpoch);
  paramsIdRef.current = params.get("id");
  const dragDepth = useRef(0);
  const pendingDropRef = useRef<ChatAttachment[] | null>(null);
  const pendingDropPathsRef = useRef<{ paths: string[]; room: number } | null>(null);
  const pendingPasteRef = useRef<string | null>(null);
  const pasteStampRef = useRef(0);
  const dropPointRef = useRef<DropPoint | null>(null);
  selectedIdRef.current = selectedId;
  filesReadyRef.current = filesReady;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const selectedReady = Boolean(selectedId && items.some((item) => item.id === selectedId));
  captureOpenRef.current = captureOpen;
  const quietSaveTimerRef = useRef<number | null>(null);
  const quietDirtyRef = useRef(false);
  const folderSnapRef = useRef<{ id: string; body: string; fileIds: string[] } | null>(null);
  const busyRef = useRef<string | null>(null);
  const mutatingRef = useRef(false);
  const writeChainRef = useRef(Promise.resolve());
  const lastSavedBodyRef = useRef("");

  function markBusy(id: string | null) {
    busyRef.current = id;
    setBusyId(id);
  }

  function rememberFolderSnap() {
    const snap = folderSnapRef.current;
    const memoryId = selectedIdRef.current;
    if (!snap || !memoryId || snap.id !== memoryId || !filesReadyRef.current) return;
    folderSnapRef.current = {
      id: memoryId,
      body: bodyDraftRef.current,
      fileIds: filesRef.current.map((file) => file.id),
    };
  }

  function writeBodyDraft(value: string) {
    bodyDraftRef.current = value;
    setBodyDraft(value);
    rememberFolderSnap();
  }

  function writeFiles(next: StoredFileDto[]) {
    filesRef.current = next;
    setFiles(next);
    rememberFolderSnap();
  }

  function enqueueBodyWrite<T>(task: () => Promise<T>) {
    const run = writeChainRef.current.then(task, task);
    writeChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function cancelQuietCommit() {
    if (quietSaveTimerRef.current != null) {
      window.clearTimeout(quietSaveTimerRef.current);
      quietSaveTimerRef.current = null;
    }
  }
  const [confirm, setConfirm] = useState<
    | { kind: "folder"; id: string }
    | { kind: "file"; id: string; memoryId?: string }
    | { kind: "files"; ids: string[]; memoryId?: string }
    | null
  >(null);
  const [folderMenu, setFolderMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [folderEdit, setFolderEdit] = useState<{
    kind: "rename" | "tags";
    id: string;
    value: string;
  } | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState(readCollapsedFolders);
  const folderMenuRef = useRef<HTMLDivElement>(null);
  const folderNavRef = useRef<HTMLElement>(null);
  const [navHost, setNavHost] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = document.getElementById("side-nav-memory");
    setNavHost((prev) => (prev === el ? prev : el));
  });

  useLayoutEffect(() => {
    const nav = folderNavRef.current;
    const footer = document.querySelector(".side-nav-footer");
    const host = navHost;
    if (!nav || !footer || !host) return;

    const update = () => {
      const visible =
        host.getBoundingClientRect().height > 12 && getComputedStyle(host).visibility !== "hidden";
      const reaches = visible && nav.scrollHeight > nav.clientHeight + 2;
      footer.classList.toggle("is-flush", reaches);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    observer.observe(host);
    nav.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      nav.removeEventListener("scroll", update);
      footer.classList.remove("is-flush");
    };
  }, [navHost, items, query]);
  const folderDragRef = useRef<{
    id: string;
    x: number;
    y: number;
    moved: boolean;
    dropping: boolean;
    pinned: boolean;
    pointerId: number;
    grabOffsetX: number;
    grabOffsetY: number;
    height: number;
    left: number;
    width: number;
  } | null>(null);
  const folderDragOrderRef = useRef<string[] | null>(null);
  const folderDragFxTopRef = useRef(0);
  const folderDragPointerYRef = useRef(0);
  const folderDragPointerXRef = useRef(0);
  const folderDragOriginRef = useRef<string[] | null>(null);
  const splitPreviewRef = useRef(false);
  const splitHotRef = useRef(false);
  const extraIdsRef = useRef<[string | null, string | null, string | null]>([null, null, null]);
  const focusSlotRef = useRef<0 | 1 | 2 | 3>(0);
  const dropHintRef = useRef<{ slot: number; mode: "split" | "add" | "replace" } | null>(null);
  const extraPaneRefs = useRef<Record<string, SplitFolderPaneHandle | null>>({});
  const folderFlipTopsRef = useRef<Map<string, number> | null>(null);
  const folderReorderLockRef = useRef(false);
  const folderFlipFrameRef = useRef<number | null>(null);
  const folderFlipTimerRef = useRef<number | null>(null);
  const folderFlipPlayTimerRef = useRef<number | null>(null);
  const folderDropTimerRef = useRef<number | null>(null);
  const suppressFolderClickRef = useRef(false);
  const startFolderDragRef = useRef<(drag: NonNullable<typeof folderDragRef.current>) => boolean>(() => false);
  const applyFolderDragYRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  const endFolderDragRef = useRef<() => void>(() => {});
  const [folderDragId, setFolderDragId] = useState<string | null>(null);
  const [folderDragOrder, setFolderDragOrder] = useState<string[] | null>(null);
  const [extraIds, setExtraIds] = useState<[string | null, string | null, string | null]>([
    null,
    null,
    null,
  ]);
  const [splitPreview, setSplitPreview] = useState(false);
  const [splitHot, setSplitHot] = useState(false);
  const [focusSlot, setFocusSlot] = useState<0 | 1 | 2 | 3>(0);
  const [dropHint, setDropHint] = useState<{ slot: number; mode: "split" | "add" | "replace" } | null>(
    null,
  );
  extraIdsRef.current = extraIds;
  splitPreviewRef.current = splitPreview;
  splitHotRef.current = splitHot;
  focusSlotRef.current = focusSlot;
  dropHintRef.current = dropHint;
  const [folderDragFx, setFolderDragFx] = useState<{
    id: string;
    title: string;
    active: boolean;
    top: number;
    left: number;
    width: number;
    height: number;
    scale: number;
    dropping: boolean;
  } | null>(null);

  async function reload(preferId?: string | null) {
    try {
      await syncMemory().catch(() => undefined);
      const list = await listMemory();
      const index = await listMemoryFileIndex().catch(() => [] as MemoryFileIndexItem[]);
      setItems(list);
      setFileIndex(index);
      setError(null);
      setSelectedId((cur) => {
        if (preferId && list.some((item) => item.id === preferId)) return preferId;
        const fromUrl = paramsIdRef.current;
        if (fromUrl && list.some((item) => item.id === fromUrl)) return fromUrl;
        if (cur && list.some((item) => item.id === cur)) return cur;
        const stored = readLastFolderId();
        if (stored && list.some((item) => item.id === stored)) return stored;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (seenEpochRef.current === memoryEpoch) return;
    seenEpochRef.current = memoryEpoch;
    void reload(lastCapturedId);
  }, [memoryEpoch, lastCapturedId]);

  useEffect(() => {
    const id = params.get("id");
    if (id) setSelectedId(id);
  }, [params]);

  useEffect(() => {
    writeLastFolderId(selectedId);
  }, [selectedId]);

  useEffect(() => {
    setFindNodeId(null);
  }, [selectedId]);

  useEffect(() => {
    const openIds = [selectedId, ...extraIds].filter((id): id is string => Boolean(id));
    if (openIds.length === 0) return;
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const id of openIds) {
        for (const ancestor of folderAncestorIds(items, id)) {
          if (next.delete(ancestor)) changed = true;
        }
      }
      if (!changed) return prev;
      writeCollapsedFolders(next);
      return next;
    });
  }, [selectedId, extraIds, items]);

  useEffect(() => {
    if (!extraIds.some(Boolean)) {
      setFocusSlot(0);
      return;
    }
    setExtraIds((prev) => {
      const next: [string | null, string | null, string | null] = prev.map((id) =>
        id && id !== selectedId && items.some((item) => item.id === id) ? id : null,
      ) as [string | null, string | null, string | null];
      return next[0] === prev[0] && next[1] === prev[1] && next[2] === prev[2] ? prev : next;
    });
  }, [items, selectedId, extraIds]);

  function paneIdsNow() {
    return [selectedId, extraIds[0], extraIds[1], extraIds[2]];
  }

  function openFolder(id: string) {
    const slot = paneIdsNow().indexOf(id);
    if (slot >= 0) {
      setFocusSlot(slot as 0 | 1 | 2 | 3);
      focusSlotRef.current = slot as 0 | 1 | 2 | 3;
      return;
    }
    setExtraIds([null, null, null]);
    setFocusSlot(0);
    focusSlotRef.current = 0;
    setSelectedId(id);
  }

  function openFolderSolo(id: string) {
    setExtraIds([null, null, null]);
    setFocusSlot(0);
    focusSlotRef.current = 0;
    setSelectedId(id);
  }

  const openFolderRef = useRef(selectedId);
  useEffect(() => {
    const previous = openFolderRef.current;
    const snap = folderSnapRef.current;
    openFolderRef.current = selectedId;
    if (previous && previous !== selectedId && snap?.id === previous) {
      flushQuietCommit(previous, snap.body, snap.fileIds);
    }
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) {
      writeFiles([]);
      setFilesReady(false);
      setLightboxIndex(null);
      writeBodyDraft("");
      return;
    }
    if (params.get("id") !== selectedId) {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set("id", selectedId);
        return next;
      }, { replace: true });
    }
    if (!selectedReady) return;
    setFilesReady(false);
    let cancelled = false;
    listMemoryFiles(selectedId)
      .then((list) => {
        if (cancelled) return;
        writeFiles(list);
        setFilesReady(true);
        const item = itemsRef.current.find((entry) => entry.id === selectedId);
        const source = item ? item.body : bodyDraftRef.current;
        const loadedBody = normalizeNoteBody(
          sanitizeNoteBody(source),
          list,
        );
        lastSavedBodyRef.current = loadedBody;
        writeBodyDraft(loadedBody);
        if (item && loadedBody !== item.body) {
          void updateMemoryBody(selectedId, loadedBody).then((updated) => {
            if (cancelled) return;
            setItems((prev) =>
              prev.map((entry) => (entry.id === updated.id ? updated : entry)),
            );
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        writeFiles([]);
        setFilesReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedReady]);

  const hits = useMemo(() => searchMemory(items, fileIndex, query), [items, fileIndex, query]);
  const searching = Boolean(query.trim());
  const folderSource = folderDragOrder ? itemsFromFolderOrder(items, folderDragOrder) : items;
  const folderRows = visibleFolderRows(folderSource, new Set());
  const pinnedVisible = folderRows.filter((row) => folderRoot(folderSource, row.item.id)?.pinned);
  const restVisible = folderRows.filter((row) => !folderRoot(folderSource, row.item.id)?.pinned);
  const canReorderFolders = !searching;

  function openSearchHit(hit: SearchHit) {
    setExtraIds([null, null, null]);
    setFocusSlot(0);
    focusSlotRef.current = 0;
    setSelectedId(hit.memoryId);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("id", hit.memoryId);
        if (hit.nodeId) next.set("node", hit.nodeId);
        else next.delete("node");
        return next;
      },
      { replace: true },
    );
  }

  const selected = items.find((item) => item.id === selectedId) ?? null;
  const backlinks = selected
    ? items.filter(
        (item) =>
          item.id !== selected.id && textLinksToTitle(canvasPlainText(item.body), selected.title),
      )
    : [];
  const selectedBodyId = selected?.id ?? null;

  if (selectedBodyId !== bodySourceId) {
    const keepLoadedFiles =
      bodySourceId == null &&
      selectedBodyId != null &&
      filesRef.current.length > 0;
    setBodySourceId(selectedBodyId);
    dropPointRef.current = null;
    if (!keepLoadedFiles) {
      filesRef.current = [];
      setFiles([]);
      setFilesReady(false);
    }
    const nextBody = selected ? sanitizeNoteBody(selected.body) : "";
    bodyDraftRef.current = nextBody;
    lastSavedBodyRef.current = nextBody;
    setBodyDraft(nextBody);
  }

  const mediaFiles = useMemo(
    () =>
      files.filter((file) => {
        const kind = fileKind(file);
        return kind === "image" || kind === "video";
      }),
    [files],
  );

  useEffect(() => {
    prefetchMedia(mediaFiles.map((file) => file.id));
  }, [mediaFiles]);

  useEffect(() => {
    if (!selected) return;
    const saved = normalizeNoteBody(sanitizeNoteBody(selected.body), files);
    const draft = normalizeNoteBody(sanitizeNoteBody(bodyDraftRef.current), files);
    if (saved === draft) {
      lastSavedBodyRef.current = saved;
      return;
    }
    const lastSaved = normalizeNoteBody(sanitizeNoteBody(lastSavedBodyRef.current), files);
    if (draft !== lastSaved) return;
    writeBodyDraft(sanitizeNoteBody(selected.body));
    lastSavedBodyRef.current = saved;
  }, [selected?.body, files]);

  useEffect(() => {
    if (!selectedId || !filesReady) return;
    folderSnapRef.current = {
      id: selectedId,
      body: bodyDraftRef.current,
      fileIds: files.map((file) => file.id),
    };
  }, [selectedId, filesReady, bodyDraft, files]);

  async function onDelete(id: string) {
    if (busyRef.current) return;
    markBusy(id);
    setError(null);
    try {
      await deleteMemory(id);
      setConfirm(null);
      bumpMemory();
      notifyMemoryChanged();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      markBusy(null);
    }
  }

  function beginTransfer() {
    transferCountRef.current += 1;
    setTransferring(true);
  }

  function endTransfer() {
    transferCountRef.current = Math.max(0, transferCountRef.current - 1);
    if (transferCountRef.current === 0) setTransferring(false);
  }

  function toggleFolderCollapsed(id: string) {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeCollapsedFolders(next);
      return next;
    });
  }

  async function saveFolderEdit() {
    if (!folderEdit || busyRef.current) return;
    const item = items.find((entry) => entry.id === folderEdit.id);
    if (!item) {
      setFolderEdit(null);
      return;
    }
    if (folderEdit.kind === "rename") {
      const next = folderEdit.value.trim();
      if (!next) {
        setError(t("memory.titleEmpty"));
        return;
      }
      if (next === item.title) {
        setFolderEdit(null);
        return;
      }
      markBusy(item.id);
      setError(null);
      try {
        const updated = await renameMemory(item.id, next);
        setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
        setFolderEdit(null);
        bumpMemory(updated.id);
        notifyMemoryChanged();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        markBusy(null);
      }
      return;
    }
    const next = folderEdit.value.trim();
    if (next === tagsText(item)) {
      setFolderEdit(null);
      return;
    }
    markBusy(item.id);
    setError(null);
    try {
      const updated = await updateMemoryTags(item.id, next);
      setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
      setFolderEdit(null);
      bumpMemory(updated.id);
      notifyMemoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      markBusy(null);
    }
  }

  async function commitBody(options?: {
    quiet?: boolean;
    memoryId?: string;
    body?: string;
    fileIds?: string[];
  }) {
    const memoryId = options?.memoryId ?? selectedIdRef.current;
    if (!memoryId) return;
    const quiet = Boolean(options?.quiet);
    await enqueueBodyWrite(async () => {
      const item = itemsRef.current.find((entry) => entry.id === memoryId);
      if (!item) return;
      if (
        memoryId === selectedIdRef.current &&
        !filesReadyRef.current &&
        options?.fileIds == null
      ) {
        return;
      }
      const fileIds =
        options?.fileIds ??
        (memoryId === selectedIdRef.current ? filesRef.current.map((file) => file.id) : null);
      if (fileIds == null) return;
      const sourceBody =
        options?.body ??
        (memoryId === selectedIdRef.current ? bodyDraftRef.current : item.body);
      const bodyFiles =
        memoryId === selectedIdRef.current ? filesRef.current : fileIds;
      const next = normalizeNoteBody(sanitizeNoteBody(sourceBody), bodyFiles);
      const current = normalizeNoteBody(sanitizeNoteBody(item.body), bodyFiles);
      if (next === current) {
        quietDirtyRef.current = false;
        lastSavedBodyRef.current = next;
        return;
      }
      if (!quiet) {
        markBusy(memoryId);
        setError(null);
      }
      try {
        const updated = await updateMemoryBody(memoryId, next);
        if (memoryId === selectedIdRef.current) {
          const latest = normalizeNoteBody(
            sanitizeNoteBody(bodyDraftRef.current),
            filesRef.current,
          );
          if (latest !== next) {
            quietDirtyRef.current = true;
            scheduleQuietCommit();
            return;
          }
          lastSavedBodyRef.current = next;
        }
        setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
        if (!quiet && selectedIdRef.current === memoryId) {
          writeBodyDraft(normalizeNoteBody(sanitizeNoteBody(updated.body), bodyFiles));
        }
        if (!quiet) {
          bumpMemory(updated.id);
          notifyMemoryChanged();
        }
      } catch (err) {
        if (!quiet && selectedIdRef.current === memoryId) {
          writeBodyDraft(current);
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!quiet && !mutatingRef.current) markBusy(null);
        if (quietDirtyRef.current) {
          quietDirtyRef.current = false;
          scheduleQuietCommit();
        }
      }
    });
  }

  function scheduleQuietCommit() {
    const memoryId = selectedIdRef.current;
    if (!memoryId || !filesReadyRef.current) return;
    cancelQuietCommit();
    quietSaveTimerRef.current = window.setTimeout(() => {
      quietSaveTimerRef.current = null;
      if (selectedIdRef.current !== memoryId || !filesReadyRef.current) return;
      void commitBody({
        quiet: true,
        memoryId,
      });
    }, 320);
  }

  function flushQuietCommit(memoryId?: string, body?: string, fileIds?: string[]) {
    cancelQuietCommit();
    void commitBody({ quiet: true, memoryId, body, fileIds });
  }

  useEffect(() => {
    return () => {
      flushQuietCommit(selectedIdRef.current ?? undefined);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesSaveShortcut(event)) return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    const pending = undoRef.current.flatMap((entry) => entry.files.map((file) => file.id));
    undoRef.current = [];
    if (pending.length > 0) void purgeMemoryFiles(pending);
  }, [selectedId]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesAction(event, "undo")) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      if (undoRef.current.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void undoCanvasRef.current();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    if (!folderMenu) return;
    function onPointerDown(event: PointerEvent) {
      if (folderMenuRef.current?.contains(event.target as Node)) return;
      setFolderMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setFolderMenu(null);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [folderMenu]);

  useEffect(() => {
    if (!folderEdit) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busyId) setFolderEdit(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [folderEdit, busyId]);

  useModalPresence("folderEdit", folderEdit != null, () => setFolderEdit(null), busyId != null);
  useModalPresence("transfer", transferring, () => undefined, true);

  async function onToggleFolderPin(id: string) {
    const item = items.find((entry) => entry.id === id);
    if (!item || busyRef.current) return;
    setFolderMenu(null);
    markBusy(id);
    setError(null);
    try {
      await setMemoryPinned(id, !item.pinned);
      const list = await listMemory();
      setItems(list);
      bumpMemory(id);
      notifyMemoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      markBusy(null);
    }
  }

  function writeFolderDragOrder(next: string[] | null) {
    folderDragOrderRef.current = next;
    setFolderDragOrder(next);
  }

  function clampFolderDragTop(top: number, height: number) {
    const nav = folderNavRef.current;
    if (!nav) return top;
    const side = nav.closest(".memory-side") ?? nav.closest(".side-nav");
    const rect = (side ?? nav).getBoundingClientRect();
    const search = side?.querySelector(".memory-search");
    const searchBottom = search?.getBoundingClientRect().bottom ?? nav.getBoundingClientRect().top;
    const minTop = Math.max(rect.top + 8, searchBottom - 10);
    const maxTop = rect.bottom - height - 8;
    if (maxTop < minTop) return minTop;
    const zone = 32;
    if (top < minTop + zone) {
      const dist = minTop + zone - top;
      return minTop + zone - zone * (1 - Math.exp(-dist / zone));
    }
    if (top > maxTop - zone) {
      const dist = top - (maxTop - zone);
      return maxTop - zone + zone * (1 - Math.exp(-dist / zone));
    }
    return top;
  }

  function currentFolderIds() {
    return flattenFolderTree(itemsRef.current).map((item) => item.id);
  }

  async function persistFolderOrder(order: string[], dragId: string) {
    const current = itemsRef.current;
    const pinned = order.filter((id) => folderRoot(current, id)?.pinned);
    const rest = order.filter((id) => !folderRoot(current, id)?.pinned);
    const currentFlat = flattenFolderTree(current);
    const currentPinned = currentFlat.filter((item) => folderRoot(current, item.id)?.pinned).map((item) => item.id);
    const currentRest = currentFlat.filter((item) => !folderRoot(current, item.id)?.pinned).map((item) => item.id);
    if (pinned.join("\0") === currentPinned.join("\0") && rest.join("\0") === currentRest.join("\0")) {
      return;
    }
    const nextItems = itemsFromFolderOrder(current, order);
    setItems(nextItems);
    markBusy(dragId);
    setError(null);
    try {
      const list = await reorderMemory(pinned, rest);
      setItems(list);
      bumpMemory();
      notifyMemoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload(selectedIdRef.current);
    } finally {
      markBusy(null);
    }
  }

  function readFolderSlotLayout(slot: HTMLElement) {
    const rect = slot.getBoundingClientRect();
    const transform = getComputedStyle(slot).transform;
    const shiftY = transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0;
    const top = rect.top - shiftY;
    return { top, height: rect.height, bottom: top + rect.height };
  }

  function paneIdAt(slot: number) {
    if (slot === 0) return selectedIdRef.current;
    return extraIdsRef.current[slot - 1] ?? null;
  }

  function openPaneCount() {
    return [selectedIdRef.current, ...extraIdsRef.current].filter(Boolean).length;
  }

  function slotOfFolder(id: string) {
    if (selectedIdRef.current === id) return 0;
    const index = extraIdsRef.current.indexOf(id);
    return index >= 0 ? index + 1 : -1;
  }

  function belowSlot(slot: number) {
    if (slot === 0) return 2;
    if (slot === 1) return 3;
    return null;
  }

  function canAddBelow(slot: number) {
    const below = belowSlot(slot);
    if (below == null || !paneIdAt(slot) || paneIdAt(below)) return false;
    const count = openPaneCount();
    return count >= 2 && count < 4;
  }

  function canSplitFolder(dragId: string) {
    const openId = selectedIdRef.current;
    if (!openId) return false;
    if (openPaneCount() < 2) return dragId !== openId;
    return true;
  }

  function setDropHintState(next: { slot: number; mode: "split" | "add" | "replace" } | null) {
    const prev = dropHintRef.current;
    if (prev?.slot === next?.slot && prev?.mode === next?.mode) return;
    dropHintRef.current = next;
    setDropHint(next);
    setSplitPreviewState(next?.mode === "split");
    if (next?.mode !== "split") setSplitHotState(false);
  }

  function readDropHint(clientX: number, clientY: number, dragId: string) {
    if (!canSplitFolder(dragId) || !isOverMemoryMain(clientX, clientY)) return null;
    const hit = document.elementFromPoint(clientX, clientY);
    const plus = hit instanceof Element ? hit.closest("[data-pane-plus]") : null;
    if (plus) {
      const slot = Number(plus.getAttribute("data-pane-plus"));
      if (canAddBelow(slot)) return { slot, mode: "add" as const };
    }
    if (openPaneCount() < 2) return { slot: 1, mode: "split" as const };
    const pane = hit instanceof Element ? hit.closest("[data-pane-slot]") : null;
    if (!pane) return null;
    const slot = Number(pane.getAttribute("data-pane-slot"));
    return { slot, mode: "replace" as const };
  }

  function folderDropPane(clientX: number, clientY: number) {
    return readDropHint(clientX, clientY, folderDragRef.current?.id ?? "");
  }

  function isOverMemoryMain(clientX: number, clientY: number) {
    const main = document.querySelector(".memory-main");
    if (!(main instanceof HTMLElement)) return false;
    const rect = main.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  function isOverSplitTarget(clientX: number, clientY: number) {
    const slot = document.querySelector(".memory-split-slot");
    if (slot instanceof HTMLElement) {
      const rect = slot.getBoundingClientRect();
      return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    }
    const main = document.querySelector(".memory-main");
    if (!(main instanceof HTMLElement)) return false;
    const rect = main.getBoundingClientRect();
    return (
      clientX >= rect.left + rect.width / 2 &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }

  function setSplitHotState(next: boolean) {
    if (splitHotRef.current === next) return;
    splitHotRef.current = next;
    setSplitHot(next);
  }

  function isOverFolderNav(clientX: number, clientY: number) {
    const nav = folderNavRef.current;
    const side = nav?.closest(".memory-side") ?? nav?.closest(".side-nav");
    if (!(side instanceof HTMLElement)) return false;
    const rect = side.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  function setSplitPreviewState(next: boolean) {
    if (splitPreviewRef.current === next) return;
    splitPreviewRef.current = next;
    setSplitPreview(next);
  }

  function applyFolderDragY(clientX: number, clientY: number) {
    const drag = folderDragRef.current;
    if (!drag?.moved || drag.dropping) return;
    folderDragPointerXRef.current = clientX;
    folderDragPointerYRef.current = clientY;
    const overMain = isOverMemoryMain(clientX, clientY);
    setDropHintState(readDropHint(clientX, clientY, drag.id));
    setSplitHotState(dropHintRef.current?.mode === "split" && isOverSplitTarget(clientX, clientY));
    const left = clientX - drag.grabOffsetX;
    const rawTop = clientY - drag.grabOffsetY;
    const overNav = isOverFolderNav(clientX, clientY);
    const top = overNav && !overMain ? clampFolderDragTop(rawTop, drag.height) : rawTop;
    folderDragFxTopRef.current = top;
    setFolderDragFx((prev) =>
      prev && prev.id === drag.id ? { ...prev, left, top, scale: 1.04 } : prev,
    );
    if (overMain || !overNav) return;
    if (folderReorderLockRef.current) return;
    const nav = folderNavRef.current;
    const order = folderDragOrderRef.current;
    if (!nav || !order) return;
    const dragItem = itemsRef.current.find((entry) => entry.id === drag.id);
    const parentId = dragItem ? folderParentId(dragItem) : "";
    const slots = [...nav.querySelectorAll<HTMLElement>("[data-folder-slot]")].filter((slot) => {
      if ((slot.dataset.parent ?? "") !== parentId) return false;
      if (parentId) return true;
      return (slot.dataset.pinned === "1") === drag.pinned;
    });
    if (slots.length === 0) return;
    const rendered = slots.flatMap((slot) => (slot.dataset.folderSlot ? [slot.dataset.folderSlot] : []));
    const from = rendered.indexOf(drag.id);
    if (from < 0) return;
    const swapSlack = 4;
    const dragTop = rawTop;
    let to = from;
    while (to < slots.length - 1) {
      const next = readFolderSlotLayout(slots[to + 1]!);
      if (dragTop > next.top + swapSlack) to += 1;
      else break;
    }
    if (to === from) {
      while (to > 0) {
        const prev = readFolderSlotLayout(slots[to - 1]!);
        if (dragTop < prev.top - swapSlack) to -= 1;
        else break;
      }
    }
    if (to === from) return;
    const nextGroup = rendered.slice();
    const [moved] = nextGroup.splice(from, 1);
    if (!moved) return;
    nextGroup.splice(to, 0, moved);
    const nextItems = itemsWithSiblingOrder(itemsRef.current, parentId, nextGroup);
    folderReorderLockRef.current = true;
    writeFolderDragOrder(flattenFolderTree(nextItems).map((item) => item.id));
  }

  function folderDragCaptureTarget(id: string) {
    return (
      folderNavRef.current?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(id)}"]`) ??
      folderNavRef.current
    );
  }

  function captureFolderDrag(drag: NonNullable<typeof folderDragRef.current>) {
    try {
      folderDragCaptureTarget(drag.id)?.setPointerCapture(drag.pointerId);
    } catch {
      return;
    }
  }

  function releaseFolderDrag(drag: NonNullable<typeof folderDragRef.current>) {
    const target = folderDragCaptureTarget(drag.id);
    try {
      if (target?.hasPointerCapture(drag.pointerId)) target.releasePointerCapture(drag.pointerId);
    } catch {
      return;
    }
  }

  function startFolderDrag(drag: NonNullable<typeof folderDragRef.current>) {
    const item = itemsRef.current.find((entry) => entry.id === drag.id);
    const slot = folderNavRef.current?.querySelector<HTMLElement>(
      `[data-folder-slot="${CSS.escape(drag.id)}"]`,
    );
    const button = slot?.querySelector<HTMLElement>("[data-folder-id]");
    const rect = (button ?? slot)?.getBoundingClientRect();
    if (!item || !rect) return false;
    drag.moved = true;
    drag.pinned = Boolean(item.pinned);
    drag.grabOffsetX = Math.min(Math.max(0, drag.x - rect.left), Math.max(1, rect.width - 1));
    drag.grabOffsetY = Math.min(Math.max(0, drag.y - rect.top), Math.max(1, rect.height - 1));
    drag.height = rect.height;
    drag.left = rect.left;
    drag.width = rect.width;
    const top = clampFolderDragTop(drag.y - drag.grabOffsetY, rect.height);
    folderDragFxTopRef.current = top;
    folderDragPointerXRef.current = drag.x;
    folderDragPointerYRef.current = drag.y;
    folderDragOriginRef.current = currentFolderIds();
    setDropHintState(null);
    captureFolderDrag(drag);
    setFolderDragId(drag.id);
    writeFolderDragOrder(currentFolderIds());
    setFolderDragFx({
      id: drag.id,
      title: item.title,
      active: drag.id === selectedIdRef.current,
      top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      scale: 1.06,
      dropping: false,
    });
    window.requestAnimationFrame(() => {
      setFolderDragFx((prev) =>
        prev && prev.id === drag.id && !prev.dropping ? { ...prev, scale: 1.04 } : prev,
      );
    });
    return true;
  }

  function endFolderDrag() {
    const drag = folderDragRef.current;
    if (!drag) return;
    if (!drag.moved) {
      releaseFolderDrag(drag);
      folderDragRef.current = null;
      return;
    }
    if (drag.dropping) return;
    drag.dropping = true;
    releaseFolderDrag(drag);
    suppressFolderClickRef.current = true;
    const dropPane = folderDropPane(folderDragPointerXRef.current, folderDragPointerYRef.current);
    const splitDrop = Boolean(dropPane) && canSplitFolder(drag.id);
    if (splitDrop && dropPane) {
      const origin = folderDragOriginRef.current;
      folderDragRef.current = null;
      writeFolderDragOrder(null);
      setFolderDragId(null);
      setFolderDragFx(null);
      folderFlipTopsRef.current = null;
      setDropHintState(null);
      folderDragOriginRef.current = origin;
      const fromSlot = slotOfFolder(drag.id);
      if (dropPane.mode === "split") {
        setExtraIds((prev) => [drag.id, prev[1], prev[2]]);
        setFocusSlot(1);
        focusSlotRef.current = 1;
      } else if (dropPane.mode === "add") {
        const target = belowSlot(dropPane.slot);
        if (target != null && !paneIdAt(target)) {
          const nextExtra: [string | null, string | null, string | null] = [...extraIdsRef.current];
          if (fromSlot === 0) {
            const replacement = nextExtra.find((id) => id && id !== drag.id) ?? null;
            if (replacement) {
              nextExtra[nextExtra.indexOf(replacement)] = null;
              setSelectedId(replacement);
            }
          } else if (fromSlot > 0) {
            nextExtra[fromSlot - 1] = null;
          }
          nextExtra[target - 1] = drag.id;
          setExtraIds(nextExtra);
          setFocusSlot(target as 0 | 1 | 2 | 3);
          focusSlotRef.current = target as 0 | 1 | 2 | 3;
        }
      } else {
        const targetId = paneIdAt(dropPane.slot);
        const oldPrimary = selectedIdRef.current;
        if (fromSlot >= 0 && fromSlot !== dropPane.slot) {
          if (dropPane.slot === 0) {
            setSelectedId(drag.id);
            if (fromSlot > 0) {
              setExtraIds((prev) => {
                const next: [string | null, string | null, string | null] = [...prev];
                next[fromSlot - 1] = oldPrimary;
                return next;
              });
            }
          } else if (fromSlot === 0 && targetId) {
            setSelectedId(targetId);
            setExtraIds((prev) => {
              const next: [string | null, string | null, string | null] = [...prev];
              next[dropPane.slot - 1] = drag.id;
              return next;
            });
          } else if (fromSlot > 0) {
            setExtraIds((prev) => {
              const next: [string | null, string | null, string | null] = [...prev];
              next[fromSlot - 1] = targetId;
              next[dropPane.slot - 1] = drag.id;
              return next;
            });
          }
        } else if (dropPane.slot === 0) {
          setSelectedId(drag.id);
        } else {
          setExtraIds((prev) => {
            const next: [string | null, string | null, string | null] = [...prev];
            next[dropPane.slot - 1] = drag.id;
            return next;
          });
        }
        setFocusSlot(dropPane.slot as 0 | 1 | 2 | 3);
        focusSlotRef.current = dropPane.slot as 0 | 1 | 2 | 3;
      }
      const nav = folderNavRef.current;
      if (nav) {
        for (const slot of nav.querySelectorAll<HTMLElement>("[data-folder-slot]")) {
          slot.style.transition = "";
          slot.style.transform = "";
        }
      }
      window.setTimeout(() => {
        suppressFolderClickRef.current = false;
      }, 0);
      return;
    }
    setDropHintState(null);
    const slot = folderNavRef.current?.querySelector<HTMLElement>(
      `[data-folder-slot="${CSS.escape(drag.id)}"]`,
    );
    const targetTop = slot ? readFolderSlotLayout(slot).top : folderDragFxTopRef.current;
    const order = folderDragOrderRef.current;
    const dragId = drag.id;
    setFolderDragFx((prev) =>
      prev && prev.id === dragId ? { ...prev, top: targetTop, scale: 1, dropping: true } : prev,
    );
    if (folderDropTimerRef.current != null) window.clearTimeout(folderDropTimerRef.current);
    folderDropTimerRef.current = window.setTimeout(() => {
      folderDropTimerRef.current = null;
      folderDragRef.current = null;
      writeFolderDragOrder(null);
      setFolderDragId(null);
      setFolderDragFx(null);
      folderFlipTopsRef.current = null;
      const nav = folderNavRef.current;
      if (nav) {
        for (const slot of nav.querySelectorAll<HTMLElement>("[data-folder-slot]")) {
          slot.style.transition = "";
          slot.style.transform = "";
        }
      }
      suppressFolderClickRef.current = false;
      if (order) void persistFolderOrder(order, dragId);
    }, 120);
  }

  useLayoutEffect(() => {
    const nav = folderNavRef.current;
    if (!nav || !folderDragId) {
      folderFlipTopsRef.current = null;
      folderReorderLockRef.current = false;
      if (nav) {
        for (const slot of nav.querySelectorAll<HTMLElement>("[data-folder-slot]")) {
          slot.style.transition = "";
          slot.style.transform = "";
        }
      }
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const slots = [...nav.querySelectorAll<HTMLElement>("[data-folder-slot]")];
    const nextTops = new Map<string, number>();
    for (const slot of slots) {
      const id = slot.dataset.folderSlot;
      if (!id) continue;
      slot.style.transition = "none";
      slot.style.transform = "none";
      nextTops.set(id, slot.getBoundingClientRect().top);
    }
    let flipped = false;
    for (const slot of slots) {
      const id = slot.dataset.folderSlot;
      if (!id) continue;
      const top = nextTops.get(id);
      const prev = folderFlipTopsRef.current?.get(id);
      if (top == null || reduce || prev == null || Math.abs(prev - top) < 1) {
        slot.style.transform = "";
        continue;
      }
      flipped = true;
      slot.style.transition = "none";
      slot.style.transform = `translateY(${prev - top}px)`;
      void slot.offsetHeight;
    }
    folderFlipTopsRef.current = nextTops;
    if (folderFlipFrameRef.current != null) window.cancelAnimationFrame(folderFlipFrameRef.current);
    if (folderFlipTimerRef.current != null) window.clearTimeout(folderFlipTimerRef.current);
    if (folderFlipPlayTimerRef.current != null) window.clearTimeout(folderFlipPlayTimerRef.current);
    if (!flipped || reduce) {
      folderReorderLockRef.current = false;
      folderFlipFrameRef.current = window.requestAnimationFrame(() => {
        folderFlipFrameRef.current = null;
        const drag = folderDragRef.current;
        if (drag?.moved && !drag.dropping) {
          applyFolderDragYRef.current(folderDragPointerXRef.current, folderDragPointerYRef.current);
        }
      });
      return;
    }
    folderReorderLockRef.current = true;
    let played = false;
    const playFlip = () => {
      if (played) return;
      played = true;
      if (folderFlipFrameRef.current != null) {
        window.cancelAnimationFrame(folderFlipFrameRef.current);
        folderFlipFrameRef.current = null;
      }
      if (folderFlipPlayTimerRef.current != null) {
        window.clearTimeout(folderFlipPlayTimerRef.current);
        folderFlipPlayTimerRef.current = null;
      }
      for (const slot of slots) {
        if (!slot.style.transform) continue;
        void slot.offsetHeight;
        slot.style.transition = "transform 0.12s cubic-bezier(0.2, 0.9, 0.2, 1)";
        slot.style.transform = "";
      }
      folderFlipTimerRef.current = window.setTimeout(() => {
        folderFlipTimerRef.current = null;
        folderReorderLockRef.current = false;
        const drag = folderDragRef.current;
        if (drag?.moved && !drag.dropping) {
          applyFolderDragYRef.current(folderDragPointerXRef.current, folderDragPointerYRef.current);
        }
      }, 120);
    };
    folderFlipFrameRef.current = window.requestAnimationFrame(playFlip);
    folderFlipPlayTimerRef.current = window.setTimeout(playFlip, 16);
  }, [folderDragId, folderDragOrder]);

  startFolderDragRef.current = startFolderDrag;
  applyFolderDragYRef.current = applyFolderDragY;
  endFolderDragRef.current = endFolderDrag;

  useEffect(() => {
    function onDragMove(clientX: number, clientY: number, prevent: () => void) {
      const drag = folderDragRef.current;
      if (!drag || drag.dropping) return;
      if (!drag.moved) {
        const dx = clientX - drag.x;
        const dy = clientY - drag.y;
        if (dx * dx + dy * dy < 16) return;
        if (!startFolderDragRef.current(drag)) {
          folderDragRef.current = null;
          return;
        }
      }
      prevent();
      applyFolderDragYRef.current(clientX, clientY);
    }
    function onPointerMove(event: PointerEvent) {
      onDragMove(event.clientX, event.clientY, () => event.preventDefault());
    }
    function onMouseMove(event: MouseEvent) {
      if (!folderDragRef.current?.moved) return;
      onDragMove(event.clientX, event.clientY, () => event.preventDefault());
    }
    function onPointerUp() {
      endFolderDragRef.current();
    }
    function onPointerCancel() {
      if (folderDragRef.current?.moved) return;
      endFolderDragRef.current();
    }
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mouseup", onPointerUp, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("mouseup", onPointerUp, true);
      if (folderDropTimerRef.current != null) window.clearTimeout(folderDropTimerRef.current);
      if (folderFlipTimerRef.current != null) window.clearTimeout(folderFlipTimerRef.current);
      if (folderFlipPlayTimerRef.current != null) window.clearTimeout(folderFlipPlayTimerRef.current);
      if (folderFlipFrameRef.current != null) window.cancelAnimationFrame(folderFlipFrameRef.current);
    };
  }, []);

  function onFolderContextMenu(id: string, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const pad = 8;
    const width = 200;
    const height = 168;
    const x = Math.min(event.clientX, window.innerWidth - width - pad);
    const y = Math.min(event.clientY, window.innerHeight - height - pad);
    setFolderMenu({ id, x: Math.max(pad, x), y: Math.max(pad, y) });
  }

  function onNavContextMenu(event: ReactMouseEvent) {
    if ((event.target as HTMLElement).closest("[data-folder-id], .memory-search-hit, .memory-nav-twist"))
      return;
    event.preventDefault();
    const pad = 8;
    const width = 200;
    const height = 52;
    const x = Math.min(event.clientX, window.innerWidth - width - pad);
    const y = Math.min(event.clientY, window.innerHeight - height - pad);
    setFolderMenu({ id: "", x: Math.max(pad, x), y: Math.max(pad, y) });
  }

  async function attachToSelected(attachments: ChatAttachment[]) {
    const memoryId = selectedIdRef.current;
    if (!memoryId || attachingRef.current || mutatingRef.current || attachments.length === 0) return;
    attachingRef.current = true;
    mutatingRef.current = true;
    beginTransfer();
    cancelQuietCommit();
    markBusy(memoryId);
    setError(null);
    try {
      const currentFiles = filesRef.current;
      if (currentFiles.length + attachments.length > 40) {
        setError(t("ask.attachTooMany"));
        return;
      }
      const attached = await attachMemoryFiles(memoryId, attachments);
      const nextFiles = await listMemoryFiles(memoryId);
      const addedIds =
        attached.length > 0
          ? attached.map((file) => file.id)
          : nextFiles
              .filter((file) => !currentFiles.some((old) => old.id === file.id))
              .map((file) => file.id);
      const addedFiles = nextFiles.filter((file) => addedIds.includes(file.id));
      const nextBody = normalizeNoteBody(
        insertFilesIntoBody(
          sanitizeNoteBody(bodyDraftRef.current),
          addedFiles,
          dropPointRef.current,
        ),
        nextFiles,
      );
      dropPointRef.current = null;
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === memoryId ? { ...item, body: nextBody } : item)),
      );
      bumpMemory(memoryId);
      notifyMemoryChanged();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
      else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
      else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
      else setError(raw);
    } finally {
      attachingRef.current = false;
      mutatingRef.current = false;
      endTransfer();
      markBusy(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function attachPathsToSelected(paths: string[], room: number) {
    const memoryId = selectedIdRef.current;
    if (!memoryId || attachingRef.current || mutatingRef.current || paths.length === 0) return;
    attachingRef.current = true;
    mutatingRef.current = true;
    beginTransfer();
    cancelQuietCommit();
    markBusy(memoryId);
    setError(null);
    try {
      const currentFiles = filesRef.current;
      if (currentFiles.length >= 40) {
        setError(t("ask.attachTooMany"));
        return;
      }
      const attached = await attachMemoryPaths(memoryId, paths, room);
      const nextFiles = await listMemoryFiles(memoryId);
      const addedIds =
        attached.length > 0
          ? attached.map((file) => file.id)
          : nextFiles
              .filter((file) => !currentFiles.some((old) => old.id === file.id))
              .map((file) => file.id);
      const addedFiles = nextFiles.filter((file) => addedIds.includes(file.id));
      const nextBody = normalizeNoteBody(
        insertFilesIntoBody(
          sanitizeNoteBody(bodyDraftRef.current),
          addedFiles,
          dropPointRef.current,
        ),
        nextFiles,
      );
      dropPointRef.current = null;
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === memoryId ? { ...item, body: nextBody } : item)),
      );
      bumpMemory(memoryId);
      notifyMemoryChanged();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
      else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
      else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
      else setError(raw);
    } finally {
      attachingRef.current = false;
      mutatingRef.current = false;
      endTransfer();
      markBusy(null);
    }
  }

  function paneMemoryIdAt(clientX: number, clientY: number) {
    return paneMemoryIdAtPoint(clientX, clientY) || null;
  }

  function dropPaneId(clientX: number, clientY: number) {
    return (
      hoverOpenPaneId(clientX, clientY) ??
      lastDropTargetRef.current ??
      (extraIdsRef.current.some(Boolean) ? null : selectedIdRef.current)
    );
  }

  function hoverOpenPaneId(clientX: number, clientY: number) {
    const id = paneMemoryIdAt(clientX, clientY);
    if (!id) return null;
    if (id === selectedIdRef.current || extraIdsRef.current.includes(id)) return id;
    return null;
  }

  function setDropTargetPane(id: string | null) {
    if (id) lastDropTargetRef.current = id;
    setDropTargetId((prev) => (prev === id ? prev : id));
  }

  function onFileDragTarget(memoryId: string | null) {
    if (!memoryId) {
      setDropTargetPane(null);
      return;
    }
    const open = memoryId === selectedIdRef.current || extraIdsRef.current.includes(memoryId);
    setDropTargetPane(open ? memoryId : null);
  }

  function logicalDragPoint(position: {
    x: number;
    y: number;
    toLogical?: (scaleFactor: number) => { x: number; y: number };
  }) {
    const html = lastHtmlDragPointRef.current;
    if (html && performance.now() - html.at < 160) return { x: html.x, y: html.y };
    return cssPointFromOsDrag(position);
  }

  async function receiveDropped(attachments: ChatAttachment[], targetId = selectedIdRef.current) {
    if (captureOpenRef.current || attachments.length === 0) return;
    if (!targetId) {
      setError(t("memory.dropNeedFolder"));
      return;
    }
    if (targetId !== selectedIdRef.current) {
      return;
    }
    if (!filesReadyRef.current) {
      pendingDropRef.current = attachments;
      return;
    }
    await attachToSelected(attachments);
  }

  async function receiveDroppedPaths(
    paths: string[],
    room: number,
    targetId = selectedIdRef.current,
  ) {
    if (captureOpenRef.current || paths.length === 0) return;
    if (!targetId) {
      setError(t("memory.dropNeedFolder"));
      return;
    }
    if (targetId !== selectedIdRef.current) {
      const pane = extraPaneRefs.current[targetId];
      if (!pane) return;
      const slot = extraIdsRef.current.findIndex((id) => id === targetId);
      if (slot >= 0) focusPaneSlot((slot + 1) as 1 | 2 | 3);
      beginTransfer();
      try {
        await pane.attachPaths(paths);
      } finally {
        endTransfer();
      }
      return;
    }
    if (!filesReadyRef.current) {
      pendingDropPathsRef.current = { paths, room };
      return;
    }
    await attachPathsToSelected(paths, room);
  }

  async function onAddFiles(list: FileList | File[] | null) {
    if (!selectedIdRef.current || attachingRef.current || !list || list.length === 0) return;
    let pending: PendingAttachment[] = [];
    beginTransfer();
    try {
      pending = await collectFromFileList(list, filesRef.current.length);
      await attachToSelected(toChatAttachments(pending));
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
      else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
      else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
      else setError(raw);
    } finally {
      revokeAll(pending);
      endTransfer();
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  addFilesRef.current = onAddFiles;
  attachDroppedRef.current = receiveDropped;
  attachDroppedPathsRef.current = receiveDroppedPaths;

  async function pasteCanvasClip(clip: CanvasClipboard) {
    const memoryId = selectedIdRef.current;
    if (!memoryId || attachingRef.current || mutatingRef.current || clip.nodes.length === 0) return;
    attachingRef.current = true;
    mutatingRef.current = true;
    cancelQuietCommit();
    markBusy(memoryId);
    setError(null);
    try {
      const fileNodes = clip.nodes.filter(
        (node): node is Extract<CanvasClipboard["nodes"][number], { type: "file" }> =>
          node.type === "file",
      );
      if (filesRef.current.length + fileNodes.length > 40) {
        setError(t("ask.attachTooMany"));
        return;
      }
      const saved =
        fileNodes.length > 0
          ? await copyMemoryFiles(
              memoryId,
              fileNodes.map((node) => node.id),
            )
          : [];
      const nextFiles = await listMemoryFiles(memoryId);
      const idMap = new Map<string, string>();
      fileNodes.forEach((node, index) => {
        const nextId = saved[index]?.id;
        if (nextId) idMap.set(node.id, nextId);
      });
      const pasted: CanvasNode[] = [];
      for (const node of clip.nodes) {
        if (node.type === "text") {
          pasted.push({
            ...node,
            id: createTextNodeId(),
          });
          continue;
        }
        const nextId = idMap.get(node.id);
        if (!nextId) continue;
        pasted.push({ ...node, id: nextId });
      }
      const current = loadCanvas(sanitizeNoteBody(bodyDraftRef.current)).nodes;
      const nextBody = normalizeNoteBody(
        updateCanvasNodes("", [...current, ...placeNodesBelow(current, pasted)]),
        nextFiles,
      );
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === memoryId ? { ...item, body: nextBody } : item)),
      );
      setCanvasRev((value) => value + 1);
      bumpMemory(memoryId);
      notifyMemoryChanged();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
      else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
      else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
      else setError(raw);
    } finally {
      attachingRef.current = false;
      mutatingRef.current = false;
      markBusy(null);
    }
  }
  pasteCanvasRef.current = pasteCanvasClip;

  async function pastePlainText(raw: string) {
    const memoryId = selectedIdRef.current;
    const text = raw.replace(/\r\n/g, "\n").trim();
    if (!memoryId || !text || attachingRef.current || mutatingRef.current) return;
    if (!filesReadyRef.current) {
      pendingPasteRef.current = text;
      return;
    }
    attachingRef.current = true;
    mutatingRef.current = true;
    cancelQuietCommit();
    markBusy(memoryId);
    setError(null);
    try {
      const current = loadCanvas(sanitizeNoteBody(bodyDraftRef.current)).nodes;
      const point = pasteTextPoint(current);
      const pastedId = createTextNodeId();
      const nextBody = normalizeNoteBody(
        updateCanvasNodes("", [
          ...current,
          {
            type: "text",
            id: pastedId,
            x: point.x,
            y: point.y,
            w: TEXT_WIDTH,
            value: text,
          },
        ]),
        filesRef.current,
      );
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === memoryId ? { ...item, body: nextBody } : item)),
      );
      setCanvasRev((value) => value + 1);
      bumpMemory(memoryId);
      notifyMemoryChanged();
      revealCanvasNode(pastedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      attachingRef.current = false;
      mutatingRef.current = false;
      markBusy(null);
    }
  }
  pasteTextRef.current = pastePlainText;

  useEffect(() => {
    if (!filesReady || !pendingDropRef.current) return;
    const pending = pendingDropRef.current;
    pendingDropRef.current = null;
    void attachDroppedRef.current(pending);
  }, [filesReady, selectedId]);

  useEffect(() => {
    if (!filesReady || !pendingDropPathsRef.current) return;
    const pending = pendingDropPathsRef.current;
    pendingDropPathsRef.current = null;
    void attachDroppedPathsRef.current(pending.paths, pending.room);
  }, [filesReady, selectedId]);

  useEffect(() => {
    if (!filesReady || !pendingPasteRef.current) return;
    const pending = pendingPasteRef.current;
    pendingPasteRef.current = null;
    void pasteTextRef.current(pending);
  }, [filesReady, selectedId]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    if (!("__TAURI_INTERNALS__" in window)) return;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!alive || captureOpenRef.current) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragOver(true);
          const point = logicalDragPoint(payload.position);
          setDropTargetPane(hoverOpenPaneId(point.x, point.y));
          return;
        }
        if (payload.type === "leave") {
          setDragOver(false);
          setDropTargetPane(null);
          lastDropTargetRef.current = null;
          lastHtmlDragPointRef.current = null;
          return;
        }
        if (payload.type !== "drop") return;
        setDragOver(false);
        const point = logicalDragPoint(payload.position);
        const targetId = dropPaneId(point.x, point.y);
        setDropTargetPane(null);
        lastDropTargetRef.current = null;
        lastHtmlDragPointRef.current = null;
        const room = 40 - filesRef.current.length;
        if (targetId === selectedIdRef.current && room <= 0) {
          setError(t("ask.attachTooMany"));
          return;
        }
        void attachDroppedPathsRef.current(payload.paths, room, targetId);
      })
      .then((fn) => {
        if (!alive) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      alive = false;
      setDragOver(false);
      unlisten?.();
    };
  }, [t]);

  function onHtmlDragEnter(event: DragEvent<HTMLElement>) {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    dragDepth.current += 1;
    lastHtmlDragPointRef.current = { x: event.clientX, y: event.clientY, at: performance.now() };
    setDragOver(true);
    setDropTargetPane(hoverOpenPaneId(event.clientX, event.clientY));
  }

  function onHtmlDragOver(event: DragEvent<HTMLElement>) {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    lastHtmlDragPointRef.current = { x: event.clientX, y: event.clientY, at: performance.now() };
    setDropTargetPane(hoverOpenPaneId(event.clientX, event.clientY));
  }

  function onHtmlDragLeave(event: DragEvent<HTMLElement>) {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) {
      setDragOver(false);
      setDropTargetPane(null);
      lastDropTargetRef.current = null;
      lastHtmlDragPointRef.current = null;
    }
  }

  async function onHtmlDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const targetId = dropPaneId(event.clientX, event.clientY);
    setDropTargetPane(null);
    lastDropTargetRef.current = null;
    lastHtmlDragPointRef.current = null;
    if (captureOpenRef.current) return;
    if ((event.dataTransfer.files?.length ?? 0) === 0) return;
    beginTransfer();
    if (targetId && targetId !== selectedIdRef.current) {
      const pane = extraPaneRefs.current[targetId];
      const slot = extraIdsRef.current.findIndex((id) => id === targetId);
      if (slot >= 0) focusPaneSlot((slot + 1) as 1 | 2 | 3);
      try {
        if (pane) await pane.pasteFiles(Array.from(event.dataTransfer.files));
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
        else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
        else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
        else setError(raw);
      } finally {
        endTransfer();
      }
      return;
    }
    try {
      const pending = await collectFromDataTransfer(event.dataTransfer, filesRef.current.length);
      await receiveDropped(toChatAttachments(pending), targetId);
      revokeAll(pending);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw === "TOO_MANY") setError(t("ask.attachTooMany"));
      else if (raw.startsWith("IMAGE_TOO_LARGE:")) setError(t("ask.attachImageTooLarge"));
      else if (raw.startsWith("FILE_TOO_LARGE:")) setError(t("ask.attachFileTooLarge"));
      else setError(raw);
    } finally {
      endTransfer();
    }
  }

  useEffect(() => {
    if (!selectedId) return;
    function extraPasteId(target: EventTarget | null) {
      if (target instanceof Element) {
        const pane = target.closest("[data-pane-slot]");
        if (pane) {
          const slot = Number(pane.getAttribute("data-pane-slot"));
          return slot > 0 ? extraIdsRef.current[slot - 1] : null;
        }
      }
      const slot = focusSlotRef.current;
      return slot > 0 ? extraIdsRef.current[slot - 1] : null;
    }
    function pasteToSplit(target: EventTarget | null) {
      return Boolean(extraPasteId(target));
    }
    function onWindowPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      const clip = readCanvasClipboard(event.clipboardData);
      if (clip) {
        if (target?.closest("input, textarea")) return;
        if (!pasteToSplit(target) && target?.closest("[contenteditable='true']")) {
          const plain = clip.nodes
            .filter((node) => node.type === "text")
            .map((node) => (node.type === "text" ? node.value : ""))
            .filter(Boolean)
            .join("\n\n");
          if (plain) return;
        }
        event.preventDefault();
        event.stopPropagation();
        pasteStampRef.current = Date.now();
        if (pasteToSplit(target)) {
          const extraId = extraPasteId(target);
          if (extraId) void extraPaneRefs.current[extraId]?.pasteClip(clip);
          return;
        }
        void pasteCanvasRef.current(clip);
        return;
      }
      const fromFiles = Array.from(event.clipboardData?.files ?? []);
      const fromItems: File[] = [];
      for (const item of Array.from(event.clipboardData?.items ?? [])) {
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file) fromItems.push(file);
      }
      const list = fromFiles.length > 0 ? fromFiles : fromItems;
      const plain = clipboardPlainText(event.clipboardData);
      if (shouldAttachClipboardFiles(list, plain)) {
        event.preventDefault();
        pasteStampRef.current = Date.now();
        if (pasteToSplit(target)) {
          const extraId = extraPasteId(target);
          if (extraId) {
            beginTransfer();
            void extraPaneRefs.current[extraId]?.pasteFiles(list).finally(() => endTransfer());
          }
          return;
        }
        void addFilesRef.current(list);
        return;
      }
      if (!pasteToSplit(target) && isPasteEditable(target)) return;
      if (target?.closest(".photo-lightbox, .confirm-overlay")) return;
      if (captureOpenRef.current) return;
      if (!plain.trim()) return;
      event.preventDefault();
      pasteStampRef.current = Date.now();
      if (pasteToSplit(target)) {
        const extraId = extraPasteId(target);
        if (extraId) void extraPaneRefs.current[extraId]?.pasteText(plain);
        return;
      }
      void pasteTextRef.current(plain);
    }
    function onPasteKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.code !== "KeyV") return;
      if (isPasteEditable(event.target)) return;
      if (captureOpenRef.current) return;
      const stamp = Date.now();
      window.setTimeout(() => {
        if (pasteStampRef.current >= stamp) return;
        void (async () => {
          const plain = await readSystemClipboardText();
          if (!plain.trim()) return;
          pasteStampRef.current = Date.now();
          if (pasteToSplit(event.target)) {
            const extraId = extraPasteId(event.target);
            if (extraId) await extraPaneRefs.current[extraId]?.pasteText(plain);
            return;
          }
          await pasteTextRef.current(plain);
        })();
      }, 40);
    }
    window.addEventListener("paste", onWindowPaste, true);
    window.addEventListener("keydown", onPasteKey, true);
    return () => {
      window.removeEventListener("paste", onWindowPaste, true);
      window.removeEventListener("keydown", onPasteKey, true);
    };
  }, [selectedId]);

  function dropUndoOverflow() {
    while (undoRef.current.length > 40) {
      const dropped = undoRef.current.shift();
      if (!dropped || dropped.files.length === 0) continue;
      void purgeMemoryFiles(dropped.files.map((file) => file.id));
    }
  }

  function pushBodyUndo() {
    const memoryId = selectedIdRef.current;
    if (!memoryId) return;
    undoRef.current.push({
      memoryId,
      body: sanitizeNoteBody(bodyDraftRef.current),
      files: [],
    });
    dropUndoOverflow();
  }
  pushBodyUndoRef.current = pushBodyUndo;

  function captureFileUndo(fileIds: string[]) {
    const memoryId = selectedIdRef.current;
    if (!memoryId || fileIds.length === 0) return null;
    const files = fileIds
      .map((fileId) => filesRef.current.find((item) => item.id === fileId))
      .filter((file): file is StoredFileDto => Boolean(file));
    return {
      memoryId,
      body: sanitizeNoteBody(bodyDraftRef.current),
      files,
    };
  }

  function rememberUndo(entry: {
    memoryId: string;
    body: string;
    files: StoredFileDto[];
  } | null) {
    if (!entry) return;
    undoRef.current.push(entry);
    dropUndoOverflow();
  }

  async function undoCanvas() {
    if (undoBusyRef.current || attachingRef.current || mutatingRef.current) return;
    const entry = undoRef.current.pop();
    if (!entry) return;
    if (entry.memoryId !== selectedIdRef.current) {
      undoRef.current.push(entry);
      return;
    }
    undoBusyRef.current = true;
    attachingRef.current = true;
    mutatingRef.current = true;
    cancelQuietCommit();
    markBusy(entry.memoryId);
    setError(null);
    try {
      if (entry.files.length > 0) {
        await restoreMemoryFiles(
          entry.memoryId,
          entry.files.map((file) => file.id),
        );
      }
      const nextFiles = await listMemoryFiles(entry.memoryId);
      const nextBody = normalizeNoteBody(entry.body, nextFiles);
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(entry.memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === entry.memoryId ? { ...item, body: nextBody } : item)),
      );
      setCanvasRev((value) => value + 1);
      bumpMemory(entry.memoryId);
      notifyMemoryChanged();
    } catch (err) {
      undoRef.current.push(entry);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      undoBusyRef.current = false;
      attachingRef.current = false;
      mutatingRef.current = false;
      markBusy(null);
    }
  }
  undoCanvasRef.current = undoCanvas;

  async function onRemoveFile(fileId: string) {
    if (!selected || mutatingRef.current) return;
    mutatingRef.current = true;
    cancelQuietCommit();
    markBusy(selected.id);
    setError(null);
    try {
      const undoEntry = captureFileUndo([fileId]);
      await detachMemoryFiles(selected.id, [fileId]);
      const nextFiles = await listMemoryFiles(selected.id);
      const nextBody = normalizeNoteBody(
        removeFileFromBody(sanitizeNoteBody(bodyDraftRef.current), fileId),
        nextFiles,
      );
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(selected.id, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === selected.id ? { ...item, body: nextBody } : item)),
      );
      setLightboxIndex(null);
      setConfirm(null);
      rememberUndo(undoEntry);
      setCanvasRev((value) => value + 1);
      bumpMemory(selected.id);
      notifyMemoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      mutatingRef.current = false;
      markBusy(null);
    }
  }

  async function onRemoveFiles(nodeIds: string[]) {
    if (!selected || mutatingRef.current || nodeIds.length === 0) return;
    mutatingRef.current = true;
    cancelQuietCommit();
    markBusy(selected.id);
    setError(null);
    try {
      const fileIds = nodeIds.filter((id) =>
        filesRef.current.some((file) => file.id === id),
      );
      const undoEntry =
        fileIds.length > 0
          ? captureFileUndo(fileIds)
          : {
              memoryId: selected.id,
              body: sanitizeNoteBody(bodyDraftRef.current),
              files: [],
            };
      if (fileIds.length > 0) {
        await detachMemoryFiles(selected.id, fileIds);
      }
      const nextFiles = await listMemoryFiles(selected.id);
      const nextBody = normalizeNoteBody(
        removeNodesFromBody(sanitizeNoteBody(bodyDraftRef.current), nodeIds),
        nextFiles,
      );
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(selected.id, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === selected.id ? { ...item, body: nextBody } : item)),
      );
      setLightboxIndex(null);
      setConfirm(null);
      rememberUndo(undoEntry);
      setCanvasRev((value) => value + 1);
      bumpMemory(selected.id);
      notifyMemoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      mutatingRef.current = false;
      markBusy(null);
    }
  }

  const moveChainRef = useRef(Promise.resolve());

  async function refreshPaneAfterMove(memoryId: string, removedFileId?: string) {
    if (memoryId === selectedIdRef.current) {
      const nextFiles = await listMemoryFiles(memoryId);
      const sourceBody = removedFileId
        ? removeFileFromBody(sanitizeNoteBody(bodyDraftRef.current), removedFileId)
        : sanitizeNoteBody(bodyDraftRef.current);
      const nextBody = normalizeNoteBody(sourceBody, nextFiles);
      writeFiles(nextFiles);
      setFilesReady(true);
      writeBodyDraft(nextBody);
      await enqueueBodyWrite(() => updateMemoryBody(memoryId, nextBody));
      lastSavedBodyRef.current = nextBody;
      setItems((prev) =>
        prev.map((item) => (item.id === memoryId ? { ...item, body: nextBody } : item)),
      );
      setCanvasRev((value) => value + 1);
      return;
    }
    await extraPaneRefs.current[memoryId]?.reload();
  }

  function onMoveFile(fileId: string, memoryId: string, fromId = selectedIdRef.current) {
    if (!fromId || memoryId === fromId) return;
    moveChainRef.current = moveChainRef.current
      .then(async () => {
        cancelQuietCommit();
        setError(null);
        await moveMemoryFile(fileId, memoryId);
        await refreshPaneAfterMove(fromId, fileId);
        await refreshPaneAfterMove(memoryId);
        setLightboxIndex(null);
        bumpMemory(fromId);
        bumpMemory(memoryId);
        notifyMemoryChanged();
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }

  const extraOpen = extraIds.some(Boolean);
  const gridQuad = Boolean(extraIds[1] || extraIds[2]);
  const paneCount = [selectedId, extraIds[0], extraIds[1], extraIds[2]].filter(Boolean).length;
  const spanLeft = gridQuad && !extraIds[1] && Boolean(extraIds[0] && extraIds[2]);
  const spanRight = gridQuad && Boolean(extraIds[0] && extraIds[1] && !extraIds[2]);

  function showAddPlus(slot: number) {
    if (!folderDragId || paneCount < 2 || paneCount >= 4) return false;
    if (dropHint?.slot !== slot) return false;
    if (slot === 0) return Boolean(selectedId) && !extraIds[1];
    if (slot === 1) return Boolean(extraIds[0]) && !extraIds[2];
    return false;
  }

  function focusPaneSlot(slot: 0 | 1 | 2 | 3) {
    focusSlotRef.current = slot;
    setFocusSlot(slot);
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const pane = active.closest("[data-pane-slot]");
    if (pane && Number(pane.getAttribute("data-pane-slot")) !== slot) active.blur();
  }

  function renderAddPlus(slot: number) {
    if (!showAddPlus(slot)) return null;
    return (
      <div
        className={`memory-pane-add${
          dropHint?.mode === "add" && dropHint.slot === slot ? " is-hot" : ""
        }`}
        data-pane-plus={slot}
      >
        <IconPlus />
      </div>
    );
  }

  function renderExtraPane(slot: 1 | 2 | 3) {
    const id = extraIds[slot - 1];
    const item = id ? items.find((entry) => entry.id === id) : null;
    if (!item && slot === 1 && splitPreview) {
      return (
        <div className="memory-split-slot" data-pane-slot="1">
          <div className="memory-split-plus" aria-hidden="true">
            <IconPlus />
          </div>
        </div>
      );
    }
    if (!item || !id) return null;
    return (
      <SplitFolderPane
        key={id}
        ref={(node) => {
          extraPaneRefs.current[id] = node;
        }}
        item={item}
        items={items}
        active={focusSlot === slot}
        disabled={busyId === id || confirm != null}
        skipSelectedDelete={skipSelectedDelete}
        slot={slot}
        span={slot === 1 && spanRight}
        plusSlot={showAddPlus(slot) ? slot : null}
        plusHot={dropHint?.mode === "add" && dropHint.slot === slot}
        onFocus={() => focusPaneSlot(slot)}
        onBodySaved={(updated) => {
          setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
        }}
        onError={setError}
        onOpenFolder={openFolder}
        onRemoveFileRequest={(fileId) => setConfirm({ kind: "file", id: fileId, memoryId: id })}
        onRemoveFilesRequest={(ids) => {
          setDontAskSelectedDelete(false);
          setConfirm({ kind: "files", ids, memoryId: id });
        }}
        onMoveFile={(fileId, memoryId) => {
          onMoveFile(fileId, memoryId, id);
        }}
        onFileDragTarget={onFileDragTarget}
        dropTarget={dropTargetId === id}
        dropHint={dragOver && dropTargetId === id}
      />
    );
  }

  return (
    <section
      className="memory-page"
      onDragEnter={onHtmlDragEnter}
      onDragOver={onHtmlDragOver}
      onDragLeave={onHtmlDragLeave}
      onDrop={(event) => {
        void onHtmlDrop(event);
      }}
    >
      <div className="memory-library">
        {navHost
          ? createPortal(
              <aside className={`memory-side${folderDragFx ? " is-reordering" : ""}`}>
          <ClearableInput
            wrapClassName={`memory-search-wrap${query.trim() ? " is-active" : ""}`}
            className="memory-search"
            type="search"
            value={query}
            disabled={Boolean(folderDragFx)}
            readOnly={Boolean(folderDragFx)}
            tabIndex={folderDragFx ? -1 : undefined}
            onChange={setQuery}
            placeholder={t("globalSearch.placeholder")}
            aria-label={t("globalSearch.placeholder")}
          >
            <IconSearch className="memory-search-icon" />
          </ClearableInput>

          {error && <p className="ask-error memory-side-error">{error}</p>}

          <nav
            ref={folderNavRef}
            className={`memory-nav${folderDragFx ? " is-reordering" : ""}`}
            aria-label={t("memory.title")}
            onContextMenu={onNavContextMenu}
          >
            {searching
              ? hits.map((hit) => (
                  <button
                    type="button"
                    key={hit.key}
                    className={`memory-nav-btn memory-search-hit${
                      hit.memoryId === selectedId && (!hit.nodeId || hit.nodeId === params.get("node"))
                        ? " is-active"
                        : ""
                    }`}
                    onClick={() => openSearchHit(hit)}
                    title={hit.title}
                  >
                    <span className="memory-nav-letter">{folderMark(hit.title)}</span>
                    <IconFolder />
                    <span className="memory-search-hit-copy">
                      <span className="memory-search-hit-title">{hit.title}</span>
                      <span className="memory-search-hit-detail">
                        {t(KIND_LABEL[hit.kind])} · {hit.detail}
                      </span>
                    </span>
                  </button>
                ))
              : (() => {
                  const visibleNav = [...pinnedVisible, ...restVisible];
                  const groups: (typeof visibleNav)[] = [];
                  for (const row of visibleNav) {
                    if (row.depth === 0 || groups.length === 0) groups.push([row]);
                    else groups[groups.length - 1]!.push(row);
                  }
                  const renderSlot = (row: (typeof visibleNav)[number]) => {
                  const item = row.item;
                  const index = visibleNav.indexOf(row);
                  const rootPinned = Boolean(folderRoot(folderSource, item.id)?.pinned);
                  const collapsed = collapsedFolders.has(item.id);
                  const showSplit =
                    pinnedVisible.length > 0 &&
                    restVisible.length > 0 &&
                    index === pinnedVisible.length &&
                    row.depth === 0;
                  const dragging = folderDragId === item.id && folderDragFx;
                  return (
                    <div
                      key={item.id}
                      className={`memory-nav-slot${row.hasChildren ? " has-children" : ""}${
                        row.depth > 0 ? " is-nested" : ""
                      }`}
                      data-folder-slot={item.id}
                      data-parent={folderParentId(item)}
                      data-pinned={rootPinned ? "1" : "0"}
                      style={{ paddingLeft: row.depth ? row.depth * 10 : undefined }}
                    >
                      {showSplit && <div className="memory-nav-split" data-folder-split="" />}
                      <div className="memory-nav-row">
                        <button
                          type="button"
                          className={`memory-nav-btn${
                            item.id === selectedId || extraIds.includes(item.id) ? " is-active" : ""
                          } is-tight${dragging ? " is-dragging" : ""}`}
                          data-folder-id={item.id}
                          data-pinned={rootPinned ? "1" : "0"}
                          onPointerDown={(event) => {
                            if (!canReorderFolders || event.button !== 0 || folderDragRef.current?.dropping)
                              return;
                            try {
                              event.currentTarget.setPointerCapture(event.pointerId);
                            } catch {
                              folderNavRef.current?.setPointerCapture(event.pointerId);
                            }
                            folderDragRef.current = {
                              id: item.id,
                              x: event.clientX,
                              y: event.clientY,
                              moved: false,
                              dropping: false,
                              pinned: rootPinned,
                              pointerId: event.pointerId,
                              grabOffsetX: 0,
                              grabOffsetY: 0,
                              height: 0,
                              left: 0,
                              width: 0,
                            };
                          }}
                          onClick={() => {
                            if (suppressFolderClickRef.current) {
                              suppressFolderClickRef.current = false;
                              return;
                            }
                            openFolderSolo(item.id);
                          }}
                          onContextMenu={(event) => onFolderContextMenu(item.id, event)}
                          title={item.title}
                        >
                          <span className="memory-nav-letter">{folderMark(item.title)}</span>
                          <IconFolder />
                          <span>{item.title}</span>
                        </button>
                        {row.hasChildren ? (
                          <button
                            type="button"
                            className={`memory-nav-twist${collapsed ? "" : " is-open"}`}
                            aria-label={collapsed ? t("memory.expandFolder") : t("memory.collapseFolder")}
                            title={collapsed ? t("memory.expandFolder") : t("memory.collapseFolder")}
                            onClick={() => toggleFolderCollapsed(item.id)}
                          >
                            <IconChevron />
                          </button>
                        ) : null}
                      </div>
                      {dragging ? (
                        <div
                          className="memory-nav-ghost"
                          style={{ height: folderDragFx.height }}
                          aria-hidden
                        />
                      ) : null}
                    </div>
                  );
                  };
                  const renderBranch = (rows: typeof visibleNav, depth: number) => {
                    const nodes = [];
                    let i = 0;
                    while (i < rows.length) {
                      const row = rows[i]!;
                      if (row.depth !== depth) {
                        i += 1;
                        continue;
                      }
                      nodes.push(renderSlot(row));
                      let end = i + 1;
                      while (end < rows.length && rows[end]!.depth > depth) end += 1;
                      if (row.hasChildren) {
                        const shut = collapsedFolders.has(row.item.id);
                        nodes.push(
                          <div
                            key={`${row.item.id}-kids`}
                            className={`memory-nav-children${shut ? " is-collapsed" : ""}`}
                            inert={shut || undefined}
                          >
                            <div className="memory-nav-children-inner">
                              {renderBranch(rows.slice(i + 1, end), depth + 1)}
                            </div>
                          </div>,
                        );
                      }
                      i = end;
                    }
                    return nodes;
                  };
                  return groups.map((group) => (
                    <div key={group[0]!.item.id} className="memory-nav-group">
                      {renderBranch(group, 0)}
                    </div>
                  ));
                })()}
            {!error && (searching ? hits.length === 0 : items.length === 0) && (
              <p className="empty">{searching ? t("memory.searchEmpty") : t("memory.empty")}</p>
            )}
          </nav>
          {folderDragFx ? <div className="memory-side-drag-shield" aria-hidden /> : null}
              </aside>,
              navHost,
            )
          : null}
        {folderDragFx
          ? createPortal(
              <div
                className={`memory-nav-btn memory-nav-float${folderDragFx.active ? " is-active" : ""}${
                  folderDragFx.width <= 44 ? " is-compact-float" : ""
                }`}
                style={{
                  left: folderDragFx.left,
                  top: folderDragFx.top,
                  width: folderDragFx.width,
                  height: folderDragFx.height,
                  transform: `scale(${folderDragFx.scale})`,
                  transition: folderDragFx.dropping
                    ? "top 0.12s cubic-bezier(0.2, 0.9, 0.2, 1), transform 0.12s cubic-bezier(0.2, 0.9, 0.2, 1)"
                    : "transform 0.12s cubic-bezier(0.2, 0.9, 0.2, 1)",
                }}
                aria-hidden
              >
                <span className="memory-nav-letter">{folderMark(folderDragFx.title)}</span>
                <IconFolder />
                <span>{folderDragFx.title}</span>
              </div>,
              document.body,
            )
          : null}

        <div
          className={`memory-main${
            splitPreview || extraOpen ? " is-split" : ""
          }${gridQuad ? " is-quad" : ""}${splitPreview ? " is-split-preview" : ""}${
            splitHot ? " is-split-hot" : ""
          }`}
          aria-label={t("memory.detail")}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => onAddFiles(event.target.files)}
          />
          <div
            className={`memory-folder-pane memory-pane-main${
              focusSlot === 0 || !extraOpen ? " is-active" : ""
            }${spanLeft ? " is-span" : ""}${
              dropTargetId && dropTargetId === selectedId ? " is-drop-target" : ""
            }`}
            data-pane-slot="0"
            data-memory-id={selectedId ?? ""}
            onPointerDown={() => focusPaneSlot(0)}
          >
          <FolderFind
            enabled={Boolean(selected)}
            body={
              selected
                ? selectedBodyId === bodySourceId
                  ? bodyDraft
                  : sanitizeNoteBody(selected.body)
                : ""
            }
            files={files}
            onFocusNode={setFindNodeId}
          />
          {selected ? (
            <>
              <div className="memory-main-body">
                {dragOver && dropTargetId === selectedId && (
                  <p className="memory-drop-hint">{t("memory.dropHint")}</p>
                )}
                <NoteCanvas
                  key={`${selected.id}:${canvasRev}`}
                  entryId={selected.id}
                  text={
                    selectedBodyId === bodySourceId
                      ? bodyDraft
                      : sanitizeNoteBody(selected.body)
                  }
                  files={files}
                  filesReady={filesReady}
                  folders={items.map((item) => ({
                    id: item.id,
                    title: item.title,
                    body:
                      item.id === selected?.id && selectedBodyId === bodySourceId
                        ? bodyDraft
                        : item.body,
                  }))}
                  focusNodeId={findNodeId ?? params.get("node")}
                  disabled={busyId === selected.id || lightboxIndex != null || confirm != null}
                  active={focusSlot === 0 || !extraOpen}
                  onTextChange={(value) => {
                    writeBodyDraft(value);
                    scheduleQuietCommit();
                  }}
                  onTextCommit={() => {
                    if (selectedIdRef.current !== selected.id || !filesReadyRef.current) return;
                    void commitBody({ memoryId: selected.id });
                  }}
                  onLayoutCommit={scheduleQuietCommit}
                  onAttachAt={(point) => {
                    dropPointRef.current = point;
                    fileInputRef.current?.click();
                  }}
                  onOpenFile={(fileId) => {
                    const mediaIndex = mediaFiles.findIndex((item) => item.id === fileId);
                    if (mediaIndex >= 0) {
                      if (takeModal("lightbox")) setLightboxIndex(mediaIndex);
                      return;
                    }
                    void openStoredFile(fileId).catch((err) => {
                      setError(err instanceof Error ? err.message : String(err));
                    });
                  }}
                  onRemoveFile={(fileId) => {
                    setConfirm({ kind: "file", id: fileId });
                  }}
                  onRemoveFiles={(ids) => {
                    if (skipSelectedDelete) {
                      void onRemoveFiles(ids);
                      return;
                    }
                    setDontAskSelectedDelete(false);
                    setConfirm({ kind: "files", ids });
                  }}
                  onUndoPoint={() => pushBodyUndoRef.current()}
                  onMoveFile={(fileId, memoryId) => {
                    onMoveFile(fileId, memoryId, selectedId ?? "");
                  }}
                  onFileDragTarget={onFileDragTarget}
                  onOpenFolder={(id) => openFolder(id)}
                />
                {backlinks.length > 0 && (
                  <div className="memory-backlinks">
                    <p>{t("memory.backlinks")}</p>
                    {backlinks.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        className="memory-backlink"
                        data-link-folder={item.id}
                        onPointerEnter={(event) => folderPreview.showFromElement(event.currentTarget)}
                        onPointerLeave={(event) =>
                          folderPreview.leaveElement(event.currentTarget, event.relatedTarget)
                        }
                        onClick={() => openFolder(item.id)}
                      >
                        {item.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="memory-main-body">
              <p className="empty">{dragOver ? t("memory.dropNeedFolder") : t("memory.pick")}</p>
            </div>
          )}
            {renderAddPlus(0)}
          </div>
          {renderExtraPane(1)}
          {renderExtraPane(2)}
          {renderExtraPane(3)}
        </div>
      </div>

      {lightboxIndex != null && mediaFiles.length > 0 && (
        <PhotoLightbox
          files={mediaFiles}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onIndexChange={setLightboxIndex}
        />
      )}

      {folderMenu && (
        <div
          ref={folderMenuRef}
          className="memory-file-menu"
          style={{ left: folderMenu.x, top: folderMenu.y }}
          role="menu"
        >
          {folderMenu.id ? (
            <>
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const item = items.find((entry) => entry.id === folderMenu.id);
              setFolderMenu(null);
              if (!item) return;
              if (!takeModal("folderEdit")) return;
              setFolderEdit({ kind: "rename", id: item.id, value: item.title });
            }}
          >
            {t("memory.renameFolder")}
          </button>
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const item = items.find((entry) => entry.id === folderMenu.id);
              setFolderMenu(null);
              if (!item) return;
              if (!takeModal("folderEdit")) return;
              setFolderEdit({ kind: "tags", id: item.id, value: formatTagsInput(tagsText(item)) });
            }}
          >
            {t("memory.tags")}
          </button>
          <button
            type="button"
            className="memory-file-menu-item"
            role="menuitem"
            onClick={() => {
              const id = folderMenu.id;
              setFolderMenu(null);
              openCapture(id);
            }}
          >
            {t("memory.createInside")}
          </button>
          {!folderParentId(items.find((entry) => entry.id === folderMenu.id) ?? { id: "", kind: "", title: "", body: "", createdAt: "", related: "", tags: "" }) ? (
            <button
              type="button"
              className="memory-file-menu-item"
              role="menuitem"
              onClick={() => {
                void onToggleFolderPin(folderMenu.id);
              }}
            >
              {items.find((entry) => entry.id === folderMenu.id)?.pinned
                ? t("memory.unpinFolder")
                : t("memory.pinFolder")}
            </button>
          ) : null}
          <button
            type="button"
            className="memory-file-menu-item is-danger"
            role="menuitem"
            onClick={() => {
              const id = folderMenu.id;
              setFolderMenu(null);
              setConfirm({ kind: "folder", id });
            }}
          >
            {t("memory.deleteFolder")}
          </button>
            </>
          ) : (
            <button
              type="button"
              className="memory-file-menu-item"
              role="menuitem"
              onClick={() => {
                setFolderMenu(null);
                openCapture();
              }}
            >
              {t("nav.add")}
            </button>
          )}
        </div>
      )}

      {transferring && (
        <div className="confirm-overlay" role="presentation">
          <div className="confirm-backdrop" />
          <div
            className="confirm-modal memory-transfer-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="memory-transfer-title"
          >
            <h2 id="memory-transfer-title">{t("memory.transferring")}</h2>
            <p>{t("memory.transferringHint")}</p>
            <div className="memory-transfer-track" aria-hidden>
              <span />
            </div>
          </div>
        </div>
      )}

      {folderEdit && (
        <div className="confirm-overlay" role="presentation">
          <button
            type="button"
            className="confirm-backdrop"
            aria-label={t("memory.cancel")}
            disabled={busyId != null}
            onClick={() => {
              if (busyId) return;
              setFolderEdit(null);
            }}
          />
          <form
            className="confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="folder-edit-title"
            onSubmit={(event) => {
              event.preventDefault();
              void saveFolderEdit();
            }}
          >
            <h2 id="folder-edit-title">
              {folderEdit.kind === "rename" ? t("memory.renameFolder") : t("memory.tags")}
            </h2>
            {folderEdit.kind === "tags" ? (
              <TagInput
                className="memory-edit-input"
                value={folderEdit.value}
                autoFocus
                aria-label={t("memory.tags")}
                placeholder={t("memory.tagsPlaceholder")}
                disabled={busyId != null}
                onChange={(value) => setFolderEdit((cur) => (cur ? { ...cur, value } : cur))}
              />
            ) : (
              <input
                className="memory-edit-input"
                value={folderEdit.value}
                autoFocus
                aria-label={t("memory.rename")}
                disabled={busyId != null}
                onChange={(event) =>
                  setFolderEdit((cur) => (cur ? { ...cur, value: event.target.value } : cur))
                }
              />
            )}
            <div className="confirm-actions">
              <button
                type="button"
                className="confirm-btn"
                disabled={busyId != null}
                onClick={() => setFolderEdit(null)}
              >
                {t("memory.cancel")}
              </button>
              <button type="submit" className="confirm-btn" disabled={busyId != null}>
                {t("memory.save")}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirm != null}
        title={
          confirm?.kind === "folder"
            ? t("memory.confirmDeleteTitle")
            : confirm?.kind === "files"
              ? t("memory.confirmRemoveSelectedTitle")
              : t("memory.confirmRemoveFileTitle")
        }
        message={
          confirm?.kind === "folder"
            ? t("memory.confirmDelete")
            : confirm?.kind === "files"
              ? t("memory.confirmRemoveSelected")
              : t("memory.confirmRemoveFile")
        }
        confirmLabel={t("memory.confirmAction")}
        cancelLabel={t("memory.cancel")}
        danger
        busy={busyId != null}
        skipLabel={confirm?.kind === "files" ? t("memory.dontAskAgain") : undefined}
        skipChecked={dontAskSelectedDelete}
        onSkipChange={confirm?.kind === "files" ? setDontAskSelectedDelete : undefined}
        onCancel={() => {
          if (busyId) return;
          setConfirm(null);
          setDontAskSelectedDelete(false);
        }}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === "folder") void onDelete(confirm.id);
          else if (confirm.kind === "files") {
            if (dontAskSelectedDelete) {
              localStorage.setItem("mmc.skipSelectedDeleteConfirm", "1");
              setSkipSelectedDelete(true);
            }
            if (confirm.memoryId && extraIds.includes(confirm.memoryId)) {
              void extraPaneRefs.current[confirm.memoryId]?.removeFiles(confirm.ids);
              setConfirm(null);
            } else void onRemoveFiles(confirm.ids);
          } else if (confirm.memoryId && extraIds.includes(confirm.memoryId)) {
            void extraPaneRefs.current[confirm.memoryId]?.removeFile(confirm.id);
            setConfirm(null);
          } else void onRemoveFile(confirm.id);
        }}
      />
      {folderPreview.preview ? (
        <FolderLinkPreview
          preview={folderPreview.preview}
          previewRef={folderPreview.previewRef}
          anchorRef={folderPreview.anchorRef}
          onOpen={(id) => {
            folderPreview.hidePreview();
            openFolder(id);
          }}
          onPointerEnter={folderPreview.onPreviewPointerEnter}
          onPointerLeave={folderPreview.onPreviewPointerLeave}
        />
      ) : null}
    </section>
  );
}
