import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listMemory, listMemoryFileIndex, syncMemory, type MemoryFileIndexItem } from "../../shared/api/memory";
import { onMemoryChanged } from "../../shared/api/memoryEvents";
import type { MemoryItem } from "../../shared/api/types";
import { takeModal, useModalPresence } from "../../shared/exclusiveModal";
import { watchModKeys } from "../../shared/hotkey";
import { matchesAction } from "../../shared/shortcuts";
import { useT } from "../../shared/i18n/useT";
import { ClearableInput } from "../../shared/ui/ClearableInput";
import { searchMemory, type SearchHit, type SearchHitKind } from "./searchHits";

const KIND_LABEL: Record<SearchHitKind, "globalSearch.folder" | "globalSearch.tag" | "globalSearch.text" | "globalSearch.file"> = {
  folder: "globalSearch.folder",
  tag: "globalSearch.tag",
  text: "globalSearch.text",
  file: "globalSearch.file",
};

export function GlobalSearch() {
  const t = useT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [files, setFiles] = useState<MemoryFileIndexItem[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastToggleRef = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;

  function close() {
    setOpen(false);
  }

  useEffect(() => {
    watchModKeys();
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesAction(event, "globalSearch")) return;
      event.preventDefault();
      event.stopPropagation();
      const now = Date.now();
      if (now - lastToggleRef.current < 350) return;
      lastToggleRef.current = now;
      if (openRef.current) {
        setOpen(false);
        return;
      }
      if (!takeModal("search")) return;
      setOpen(true);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    let cancelled = false;
    void syncMemory()
      .catch(() => undefined)
      .then(() => Promise.all([listMemory(), listMemoryFileIndex()]))
      .then(([list, index]) => {
        if (cancelled) return;
        setItems(list);
        setFiles(index);
      })
      .catch(() => {
        if (cancelled) return;
        setItems([]);
        setFiles([]);
      });
    const stop = onMemoryChanged(() => {
      void Promise.all([listMemory(), listMemoryFileIndex()])
        .then(([list, index]) => {
          if (cancelled) return;
          setItems(list);
          setFiles(index);
        })
        .catch(() => undefined);
    });
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      cancelled = true;
      stop();
    };
  }, [open]);

  const hits = useMemo(() => searchMemory(items, files, query, t), [items, files, query, t]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useModalPresence("search", open, close);

  function openHit(hit: SearchHit | undefined) {
    if (!hit) return;
    close();
    const params = new URLSearchParams();
    params.set("id", hit.memoryId);
    if (hit.nodeId) params.set("node", hit.nodeId);
    navigate(`/memory?${params.toString()}`);
  }

  if (!open) return null;

  return (
    <div className="quick-open-overlay" role="presentation" onMouseDown={close}>
      <div
        className="quick-open global-search"
        role="dialog"
        aria-modal="true"
        aria-label={t("globalSearch.title")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <ClearableInput
          ref={inputRef}
          className={`quick-open-input${hits.length > 0 || query.trim() ? "" : " is-alone"}`}
          value={query}
          placeholder={t("globalSearch.placeholder")}
          aria-label={t("globalSearch.title")}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
              return;
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) => Math.min(hits.length - 1, value + 1));
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              openHit(hits[active]);
            }
          }}
        />
        {(hits.length > 0 || query.trim()) && (
        <div className="quick-open-list" role="listbox">
          {hits.map((hit, index) => (
            <button
              type="button"
              key={hit.key}
              role="option"
              aria-selected={index === active}
              className={`quick-open-item global-search-item${index === active ? " is-active" : ""}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => openHit(hit)}
            >
              <span className="global-search-title">{hit.title}</span>
              <span className="global-search-detail">
                {t(KIND_LABEL[hit.kind])} · {hit.detail}
              </span>
            </button>
          ))}
          {query.trim() && hits.length === 0 && <p className="empty">{t("globalSearch.empty")}</p>}
        </div>
        )}
      </div>
    </div>
  );
}
