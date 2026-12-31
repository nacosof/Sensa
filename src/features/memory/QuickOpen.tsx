import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listMemory, syncMemory } from "../../shared/api/memory";
import { onMemoryChanged } from "../../shared/api/memoryEvents";
import type { MemoryItem } from "../../shared/api/types";
import { watchModKeys } from "../../shared/hotkey";
import { matchesAction } from "../../shared/shortcuts";
import { useT } from "../../shared/i18n/useT";
import { ClearableInput } from "../../shared/ui/ClearableInput";
import { takeModal, useModalPresence } from "../../shared/exclusiveModal";
import { canvasPlainText } from "./noteBlocks";

export function QuickOpen() {
  const t = useT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastToggleRef = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    watchModKeys();
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesAction(event, "quickOpen")) return;
      event.preventDefault();
      event.stopPropagation();
      const now = Date.now();
      if (now - lastToggleRef.current < 350) return;
      lastToggleRef.current = now;
      if (openRef.current) {
        setOpen(false);
        return;
      }
      if (!takeModal("quickOpen")) return;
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
      .then(() => listMemory())
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    const stop = onMemoryChanged(() => {
      void listMemory()
        .then((list) => {
          if (!cancelled) setItems(list);
        })
        .catch(() => undefined);
    });
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      cancelled = true;
      stop();
    };
  }, [open]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const title = item.title.toLowerCase();
      const body = canvasPlainText(item.body).toLowerCase();
      const tags = item.tags.toLowerCase();
      return title.includes(q) || body.includes(q) || tags.includes(q);
    });
  }, [items, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  function close() {
    setOpen(false);
  }

  useModalPresence("quickOpen", open, close);

  function openItem(item: MemoryItem | undefined) {
    if (!item) return;
    close();
    navigate(`/memory?id=${encodeURIComponent(item.id)}`);
  }

  if (!open) return null;

  return (
    <div className="quick-open-overlay" role="presentation" onMouseDown={close}>
      <div
        className="quick-open"
        role="dialog"
        aria-modal="true"
        aria-label={t("quickOpen.title")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <ClearableInput
          ref={inputRef}
          className={`quick-open-input${visible.length > 0 || query.trim() ? "" : " is-alone"}`}
          value={query}
          placeholder={t("quickOpen.placeholder")}
          aria-label={t("quickOpen.title")}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
              return;
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) => Math.min(visible.length - 1, value + 1));
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              openItem(visible[active]);
            }
          }}
        />
        {(visible.length > 0 || query.trim()) && (
        <div className="quick-open-list" role="listbox">
          {visible.map((item, index) => (
            <button
              type="button"
              key={item.id}
              role="option"
              aria-selected={index === active}
              className={`quick-open-item${index === active ? " is-active" : ""}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => openItem(item)}
            >
              {item.title}
            </button>
          ))}
          {visible.length === 0 && <p className="empty">{t("quickOpen.empty")}</p>}
        </div>
        )}
      </div>
    </div>
  );
}
