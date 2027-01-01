import { useEffect, useMemo, useRef, useState } from "react";
import type { StoredFileDto } from "../../shared/api/memory";
import { takeModal, useModalPresence } from "../../shared/exclusiveModal";
import { watchModKeys } from "../../shared/hotkey";
import { useT } from "../../shared/i18n/useT";
import { ClearableInput } from "../../shared/ui/ClearableInput";
import { IconDelete } from "../../shared/ui/IconDelete";
import { matchesAction } from "../../shared/shortcuts";
import { searchFolder, type FolderHit } from "./searchHits";

type Props = {
  enabled: boolean;
  body: string;
  files: StoredFileDto[];
  onFocusNode: (nodeId: string | null) => void;
};

export function FolderFind({ enabled, body, files, onFocusNode }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastToggleRef = useRef(0);
  const openRef = useRef(open);
  const enabledRef = useRef(enabled);
  const hitsRef = useRef<FolderHit[]>([]);
  const onFocusNodeRef = useRef(onFocusNode);
  openRef.current = open;
  enabledRef.current = enabled;
  onFocusNodeRef.current = onFocusNode;

  const hits = useMemo(() => searchFolder(body, files, query), [body, files, query]);
  hitsRef.current = hits;

  function close() {
    setOpen(false);
    onFocusNodeRef.current(null);
  }

  const closeRef = useRef(close);
  closeRef.current = close;

  function focusHit(index: number) {
    const hit = hitsRef.current[index];
    if (!hit) {
      onFocusNodeRef.current(null);
      return;
    }
    onFocusNodeRef.current(hit.nodeId);
  }

  useEffect(() => {
    watchModKeys();
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesAction(event, "folderFind")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!enabledRef.current) return;
      const now = Date.now();
      if (now - lastToggleRef.current < 350) return;
      lastToggleRef.current = now;
      if (openRef.current) {
        closeRef.current();
        return;
      }
      if (!takeModal("folderFind")) return;
      setOpen(true);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    if (!enabled && openRef.current) closeRef.current();
  }, [enabled]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    onFocusNodeRef.current(null);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    setActive(0);
    if (!open) return;
    focusHit(0);
  }, [query, hits, open]);

  useModalPresence("folderFind", open, close);

  function step(delta: number) {
    if (hits.length === 0) return;
    const next = (active + delta + hits.length) % hits.length;
    setActive(next);
    focusHit(next);
  }

  if (!open || !enabled) return null;

  const countLabel =
    hits.length === 0 ? "0 / 0" : `${Math.min(active, hits.length - 1) + 1} / ${hits.length}`;

  return (
    <div className="memory-folder-find" role="search" aria-label={t("folderFind.title")}>
      <ClearableInput
        ref={inputRef}
        className="memory-folder-find-input"
        value={query}
        placeholder={t("folderFind.placeholder")}
        aria-label={t("folderFind.title")}
        onChange={setQuery}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            step(1);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            step(-1);
          }
        }}
      />
      <span className="memory-folder-find-count">{query.trim() ? countLabel : ""}</span>
      <button
        type="button"
        className="memory-folder-find-nav"
        aria-label={t("folderFind.prev")}
        title={t("folderFind.prev")}
        onClick={() => step(-1)}
        disabled={hits.length === 0}
      >
        ↑
      </button>
      <button
        type="button"
        className="memory-folder-find-nav"
        aria-label={t("folderFind.next")}
        title={t("folderFind.next")}
        onClick={() => step(1)}
        disabled={hits.length === 0}
      >
        ↓
      </button>
      <IconDelete
        className="is-neutral"
        aria-label={t("settings.close")}
        title={t("settings.close")}
        onClick={close}
      />
    </div>
  );
}
