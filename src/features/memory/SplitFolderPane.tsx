import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  attachMemoryFiles,
  attachMemoryPaths,
  copyMemoryFiles,
  deleteMemoryFiles,
  listMemoryFiles,
  openStoredFile,
  updateMemoryBody,
  type StoredFileDto,
} from "../../shared/api/memory";
import { notifyMemoryChanged } from "../../shared/api/memoryEvents";
import type { MemoryItem } from "../../shared/api/types";
import {
  collectFromFileList,
  revokeAll,
  toChatAttachments,
  type PendingAttachment,
} from "../ask/attachments";
import { useT } from "../../shared/i18n/useT";
import { IconPlus } from "../../shared/ui/icons";
import { canvasPlainText } from "./noteBlocks";
import { textLinksToTitle } from "./folderLinks";
import { FolderFind } from "./FolderFind";
import { NoteCanvas, normalizeNoteBody } from "./NoteCanvas";
import { FolderLinkPreview, useFolderLinkPreview } from "./FolderLinkPreview";
import {
  createTextNodeId,
  defaultFileSize,
  FILE_STACK_GAP,
  loadCanvas,
  placeNodesBelow,
  removeFileFromBody,
  removeNodesFromBody,
  sanitizeNoteBody,
  TEXT_WIDTH,
  updateCanvasNodes,
  type CanvasClipboard,
  type CanvasNode,
} from "./noteBlocks";
import { prefetchMedia } from "./mediaCache";
import { PhotoLightbox } from "./PhotoLightbox";

export type SplitFolderPaneHandle = {
  removeFile: (fileId: string) => Promise<void>;
  removeFiles: (nodeIds: string[]) => Promise<void>;
  pasteText: (text: string) => Promise<void>;
  pasteClip: (clip: CanvasClipboard) => Promise<void>;
  pasteFiles: (list: File[]) => Promise<void>;
  attachPaths: (paths: string[]) => Promise<void>;
  reload: () => Promise<void>;
};

type Props = {
  item: MemoryItem;
  items: MemoryItem[];
  active: boolean;
  disabled: boolean;
  skipSelectedDelete: boolean;
  slot: number;
  span?: boolean;
  plusSlot?: number | null;
  plusHot?: boolean;
  onFocus: () => void;
  onBodySaved: (item: MemoryItem) => void;
  onError: (message: string | null) => void;
  onOpenFolder: (id: string) => void;
  onRemoveFileRequest: (fileId: string) => void;
  onRemoveFilesRequest: (ids: string[]) => void;
  onMoveFile: (fileId: string, memoryId: string) => void;
  onFileDragTarget: (memoryId: string | null) => void;
  dropTarget: boolean;
  dropHint: boolean;
};

function fileKind(file: StoredFileDto) {
  if (file.kind === "image" || file.mime.startsWith("image/")) return "image";
  if (file.kind === "video" || file.mime.startsWith("video/")) return "video";
  return "file";
}

function pasteTextPoint(nodes: { y: number; h?: number; type: string }[]) {
  let y = 16;
  for (const node of nodes) {
    const h = node.type === "file" ? (node.h ?? 48) : 48;
    y = Math.max(y, node.y + h + 16);
  }
  return { x: 16, y };
}

export const SplitFolderPane = forwardRef<SplitFolderPaneHandle, Props>(function SplitFolderPane(
  {
    item,
    items,
    active,
    disabled,
    skipSelectedDelete,
    slot,
    span,
    plusSlot,
    plusHot,
    onFocus,
    onBodySaved,
    onError,
    onOpenFolder,
    onRemoveFileRequest,
    onRemoveFilesRequest,
    onMoveFile,
    onFileDragTarget,
    dropTarget,
    dropHint,
  },
  ref,
) {
  const t = useT();
  const folderPreview = useFolderLinkPreview(items);
  const [files, setFiles] = useState<StoredFileDto[]>([]);
  const [filesReady, setFilesReady] = useState(false);
  const [bodyDraft, setBodyDraft] = useState(() => sanitizeNoteBody(item.body));
  const [canvasRev, setCanvasRev] = useState(0);
  const [findNodeId, setFindNodeId] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [bodySourceId, setBodySourceId] = useState(item.id);
  const filesRef = useRef(files);
  const bodyRef = useRef(bodyDraft);
  const lastSavedRef = useRef(sanitizeNoteBody(item.body));
  const timerRef = useRef<number | null>(null);
  const writeChainRef = useRef(Promise.resolve());
  filesRef.current = files;
  bodyRef.current = bodyDraft;

  if (item.id !== bodySourceId) {
    const nextBody = sanitizeNoteBody(item.body);
    setBodySourceId(item.id);
    setFiles([]);
    setFilesReady(false);
    setBodyDraft(nextBody);
    setCanvasRev((value) => value + 1);
    setFindNodeId(null);
    setLightboxIndex(null);
    bodyRef.current = nextBody;
    lastSavedRef.current = nextBody;
    filesRef.current = [];
  }

  const mediaFiles = useMemo(
    () => files.filter((file) => fileKind(file) === "image" || fileKind(file) === "video"),
    [files],
  );
  const backlinks = items.filter(
    (entry) => entry.id !== item.id && textLinksToTitle(canvasPlainText(entry.body), item.title),
  );

  function enqueueWrite<T>(task: () => Promise<T>) {
    const run = writeChainRef.current.then(task, task);
    writeChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function commitBody(nextBody = bodyRef.current) {
    const next = normalizeNoteBody(sanitizeNoteBody(nextBody), filesRef.current);
    const current = normalizeNoteBody(sanitizeNoteBody(item.body), filesRef.current);
    if (next === current || next === lastSavedRef.current) {
      lastSavedRef.current = next;
      return;
    }
    try {
      const updated = await enqueueWrite(() => updateMemoryBody(item.id, next));
      lastSavedRef.current = next;
      onBodySaved(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  function scheduleCommit() {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void commitBody();
    }, 320);
  }

  useEffect(() => {
    let cancelled = false;
    setFilesReady(false);
    listMemoryFiles(item.id)
      .then((list) => {
        if (cancelled) return;
        setFiles(list);
        setFilesReady(true);
        prefetchMedia(
          list
            .filter((file) => fileKind(file) === "image" || fileKind(file) === "video")
            .map((file) => file.id),
        );
        const loaded = normalizeNoteBody(
          sanitizeNoteBody(item.body),
          list,
        );
        lastSavedRef.current = loaded;
        bodyRef.current = loaded;
        setBodyDraft(loaded);
        if (loaded !== item.body) {
          void updateMemoryBody(item.id, loaded).then((updated) => {
            if (cancelled) return;
            onBodySaved(updated);
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setFiles([]);
        setFilesReady(true);
      });
    return () => {
      cancelled = true;
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      void commitBody();
    };
  }, [item.id]);

  useEffect(() => {
    if (!filesReady) return;
    const saved = normalizeNoteBody(sanitizeNoteBody(item.body), files);
    const draft = normalizeNoteBody(sanitizeNoteBody(bodyRef.current), files);
    if (saved === draft) {
      lastSavedRef.current = saved;
      return;
    }
    if (draft !== lastSavedRef.current) return;
    const next = sanitizeNoteBody(item.body);
    bodyRef.current = next;
    lastSavedRef.current = saved;
    setBodyDraft(next);
  }, [item.body, files, filesReady]);

  async function removeFile(fileId: string) {
    onError(null);
    try {
      await deleteMemoryFiles([fileId]);
      const nextFiles = await listMemoryFiles(item.id);
      const nextBody = normalizeNoteBody(
        removeFileFromBody(sanitizeNoteBody(bodyRef.current), fileId),
        nextFiles,
      );
      setFiles(nextFiles);
      bodyRef.current = nextBody;
      setBodyDraft(nextBody);
      await enqueueWrite(() => updateMemoryBody(item.id, nextBody));
      lastSavedRef.current = nextBody;
      onBodySaved({ ...item, body: nextBody });
      setCanvasRev((value) => value + 1);
      setLightboxIndex(null);
      notifyMemoryChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  async function removeFiles(nodeIds: string[]) {
    onError(null);
    try {
      const fileIds = nodeIds.filter((id) => filesRef.current.some((file) => file.id === id));
      if (fileIds.length > 0) await deleteMemoryFiles(fileIds);
      const nextFiles = await listMemoryFiles(item.id);
      const nextBody = normalizeNoteBody(
        removeNodesFromBody(sanitizeNoteBody(bodyRef.current), nodeIds),
        nextFiles,
      );
      setFiles(nextFiles);
      bodyRef.current = nextBody;
      setBodyDraft(nextBody);
      await enqueueWrite(() => updateMemoryBody(item.id, nextBody));
      lastSavedRef.current = nextBody;
      onBodySaved({ ...item, body: nextBody });
      setCanvasRev((value) => value + 1);
      setLightboxIndex(null);
      notifyMemoryChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  function pasteError(err: unknown) {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw === "TOO_MANY") onError(t("ask.attachTooMany"));
    else if (raw.startsWith("IMAGE_TOO_LARGE:")) onError(t("ask.attachImageTooLarge"));
    else if (raw.startsWith("FILE_TOO_LARGE:")) onError(t("ask.attachFileTooLarge"));
    else onError(raw);
  }

  async function pasteClip(clip: CanvasClipboard) {
    if (!filesReady || clip.nodes.length === 0) return;
    onError(null);
    try {
      const fileNodes = clip.nodes.filter(
        (node): node is Extract<CanvasNode, { type: "file" }> => node.type === "file",
      );
      if (filesRef.current.length + fileNodes.length > 40) {
        onError(t("ask.attachTooMany"));
        return;
      }
      const saved =
        fileNodes.length > 0
          ? await copyMemoryFiles(
              item.id,
              fileNodes.map((node) => node.id),
            )
          : [];
      const nextFiles = await listMemoryFiles(item.id);
      const idMap = new Map<string, string>();
      fileNodes.forEach((node, index) => {
        const nextId = saved[index]?.id;
        if (nextId) idMap.set(node.id, nextId);
      });
      const pasted: CanvasNode[] = [];
      for (const node of clip.nodes) {
        if (node.type === "text") {
          pasted.push({ ...node, id: createTextNodeId() });
          continue;
        }
        const nextId = idMap.get(node.id);
        if (!nextId) continue;
        pasted.push({ ...node, id: nextId });
      }
      const current = loadCanvas(sanitizeNoteBody(bodyRef.current)).nodes;
      const nextBody = normalizeNoteBody(
        updateCanvasNodes("", [...current, ...placeNodesBelow(current, pasted)]),
        nextFiles,
      );
      setFiles(nextFiles);
      bodyRef.current = nextBody;
      setBodyDraft(nextBody);
      await enqueueWrite(() => updateMemoryBody(item.id, nextBody));
      lastSavedRef.current = nextBody;
      onBodySaved({ ...item, body: nextBody });
      setCanvasRev((value) => value + 1);
      notifyMemoryChanged();
    } catch (err) {
      pasteError(err);
    }
  }

  async function attachAddedFiles(attachedIds: string[], currentFiles: StoredFileDto[]) {
    const nextFiles = await listMemoryFiles(item.id);
    const addedIds =
      attachedIds.length > 0
        ? attachedIds
        : nextFiles
            .filter((file) => !currentFiles.some((old) => old.id === file.id))
            .map((file) => file.id);
    const current = loadCanvas(sanitizeNoteBody(bodyRef.current)).nodes;
    const point = pasteTextPoint(current);
    const addedFiles = nextFiles.filter((file) => addedIds.includes(file.id));
    let y = point.y;
    const nextBody = normalizeNoteBody(
      updateCanvasNodes("", [
        ...current,
        ...addedFiles.map((file) => {
          const size = defaultFileSize(file);
          const node = {
            type: "file" as const,
            id: file.id,
            x: point.x,
            y,
            w: size.w,
            h: size.h,
          };
          y += size.h + FILE_STACK_GAP;
          return node;
        }),
      ]),
      nextFiles,
    );
    setFiles(nextFiles);
    bodyRef.current = nextBody;
    setBodyDraft(nextBody);
    await enqueueWrite(() => updateMemoryBody(item.id, nextBody));
    lastSavedRef.current = nextBody;
    onBodySaved({ ...item, body: nextBody });
    setCanvasRev((value) => value + 1);
    notifyMemoryChanged();
  }

  async function reload() {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const nextFiles = await listMemoryFiles(item.id);
    const nextBody = normalizeNoteBody(sanitizeNoteBody(bodyRef.current), nextFiles);
    setFiles(nextFiles);
    setFilesReady(true);
    bodyRef.current = nextBody;
    setBodyDraft(nextBody);
    lastSavedRef.current = nextBody;
    setCanvasRev((value) => value + 1);
    if (nextBody !== item.body) {
      const updated = await updateMemoryBody(item.id, nextBody);
      onBodySaved(updated);
    }
  }

  async function attachPaths(paths: string[]) {
    if (!filesReady || paths.length === 0) return;
    onError(null);
    try {
      const currentFiles = filesRef.current;
      const room = 40 - currentFiles.length;
      if (room <= 0) {
        onError(t("ask.attachTooMany"));
        return;
      }
      const attached = await attachMemoryPaths(item.id, paths, room);
      await attachAddedFiles(
        attached.map((file) => file.id),
        currentFiles,
      );
    } catch (err) {
      pasteError(err);
    }
  }

  async function pasteFiles(list: File[]) {
    if (!filesReady || list.length === 0) return;
    let pending: PendingAttachment[] = [];
    onError(null);
    try {
      pending = await collectFromFileList(list, filesRef.current.length);
      const attachments = toChatAttachments(pending);
      if (attachments.length === 0) return;
      const currentFiles = filesRef.current;
      if (currentFiles.length + attachments.length > 40) {
        onError(t("ask.attachTooMany"));
        return;
      }
      const attached = await attachMemoryFiles(item.id, attachments);
      await attachAddedFiles(
        attached.map((file) => file.id),
        currentFiles,
      );
    } catch (err) {
      pasteError(err);
    } finally {
      revokeAll(pending);
    }
  }

  async function pasteText(raw: string) {
    const text = raw.replace(/\r\n/g, "\n").trim();
    if (!text || !filesReady) return;
    const current = loadCanvas(sanitizeNoteBody(bodyRef.current)).nodes;
    const point = pasteTextPoint(current);
    const pastedId = createTextNodeId();
    const nextBody = normalizeNoteBody(
      updateCanvasNodes("", [
        ...current,
        { type: "text", id: pastedId, x: point.x, y: point.y, w: TEXT_WIDTH, value: text },
      ]),
      filesRef.current,
    );
    bodyRef.current = nextBody;
    setBodyDraft(nextBody);
    await enqueueWrite(() => updateMemoryBody(item.id, nextBody));
    lastSavedRef.current = nextBody;
    onBodySaved({ ...item, body: nextBody });
    setCanvasRev((value) => value + 1);
    notifyMemoryChanged();
  }

  useImperativeHandle(ref, () => ({
    removeFile,
    removeFiles,
    pasteText,
    pasteClip,
    pasteFiles,
    attachPaths,
    reload,
  }));

  return (
    <div
      className={`memory-folder-pane memory-pane-split${active ? " is-active" : ""}${
        span ? " is-span" : ""
      }${dropTarget ? " is-drop-target" : ""}`}
      data-pane-slot={slot}
      data-memory-id={item.id}
      onPointerDown={onFocus}
    >
      <FolderFind
        enabled
        body={bodyDraft}
        files={files}
        onFocusNode={setFindNodeId}
      />
      <div className="memory-main-body">
        {dropHint && <p className="memory-drop-hint">{t("memory.dropHint")}</p>}
        <NoteCanvas
          key={`${item.id}:${canvasRev}`}
          entryId={item.id}
          text={bodyDraft}
          files={files}
          filesReady={filesReady}
          folders={items.map((entry) => ({
            id: entry.id,
            title: entry.title,
            body: entry.id === item.id ? bodyDraft : entry.body,
          }))}
          focusNodeId={findNodeId}
          disabled={disabled || lightboxIndex != null}
          active={active}
          onTextChange={(value) => {
            bodyRef.current = value;
            setBodyDraft(value);
            scheduleCommit();
          }}
          onTextCommit={() => {
            if (!filesReady) return;
            void commitBody();
          }}
          onLayoutCommit={scheduleCommit}
          onAttachAt={() => undefined}
          onOpenFile={(fileId) => {
            const mediaIndex = mediaFiles.findIndex((file) => file.id === fileId);
            if (mediaIndex >= 0) {
              setLightboxIndex(mediaIndex);
              return;
            }
            void openStoredFile(fileId).catch((err) => {
              onError(err instanceof Error ? err.message : String(err));
            });
          }}
          onRemoveFile={(fileId) => onRemoveFileRequest(fileId)}
          onRemoveFiles={(ids) => {
            if (skipSelectedDelete) {
              void removeFiles(ids);
              return;
            }
            onRemoveFilesRequest(ids);
          }}
          onMoveFile={onMoveFile}
          onFileDragTarget={onFileDragTarget}
          onOpenFolder={onOpenFolder}
        />
        {backlinks.length > 0 && (
          <div className="memory-backlinks">
            <p>{t("memory.backlinks")}</p>
            {backlinks.map((entry) => (
              <button
                type="button"
                key={entry.id}
                className="memory-backlink"
                data-link-folder={entry.id}
                onPointerEnter={(event) => folderPreview.showFromElement(event.currentTarget)}
                onPointerLeave={(event) =>
                  folderPreview.leaveElement(event.currentTarget, event.relatedTarget)
                }
                onClick={() => onOpenFolder(entry.id)}
              >
                {entry.title}
              </button>
            ))}
          </div>
        )}
        {folderPreview.preview ? (
          <FolderLinkPreview
            preview={folderPreview.preview}
            previewRef={folderPreview.previewRef}
            anchorRef={folderPreview.anchorRef}
            onOpen={(id) => {
              folderPreview.hidePreview();
              onOpenFolder(id);
            }}
            onPointerEnter={folderPreview.onPreviewPointerEnter}
            onPointerLeave={folderPreview.onPreviewPointerLeave}
          />
        ) : null}
      </div>
      {lightboxIndex != null && mediaFiles.length > 0 && (
        <PhotoLightbox
          files={mediaFiles}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onIndexChange={setLightboxIndex}
        />
      )}
      {plusSlot != null && (
        <div className={`memory-pane-add${plusHot ? " is-hot" : ""}`} data-pane-plus={plusSlot}>
          <IconPlus />
        </div>
      )}
    </div>
  );
});
