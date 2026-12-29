import { useEffect, useState } from "react";
import { formatBinding } from "../../shared/hotkey";
import { useT } from "../../shared/i18n/useT";
import type { MessageKey } from "../../shared/i18n/messages";
import {
  captureShortcut,
  DEFAULT_SHORTCUTS,
  findShortcutConflict,
  getShortcutBindings,
  isShortcutCapturing,
  saveShortcutBindings,
  setShortcutCapturing,
  SHORTCUT_ACTIONS,
  shortcutBindingsEqual,
  subscribeShortcuts,
  type ShortcutAction,
} from "../../shared/shortcuts";

const ACTION_LABEL: Record<(typeof SHORTCUT_ACTIONS)[number], MessageKey> = {
  folderFind: "shortcuts.folderFind",
  globalSearch: "shortcuts.globalSearch",
  quickOpen: "shortcuts.quickOpen",
  capture: "shortcuts.capture",
  insertLink: "shortcuts.insertLink",
};

function bindingsEqual(
  left: Record<ShortcutAction, (typeof DEFAULT_SHORTCUTS)[ShortcutAction]>,
  right: Record<ShortcutAction, (typeof DEFAULT_SHORTCUTS)[ShortcutAction]>,
) {
  return SHORTCUT_ACTIONS.every((action) => shortcutBindingsEqual(left[action], right[action]));
}

export function ShortcutsSettingsPage() {
  const t = useT();
  const [saved, setSaved] = useState(getShortcutBindings);
  const [draft, setDraft] = useState(getShortcutBindings);
  const [listening, setListening] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = !bindingsEqual(draft, saved);

  useEffect(
    () =>
      subscribeShortcuts(() => {
        const next = getShortcutBindings();
        setSaved(next);
        setDraft(next);
      }),
    [],
  );

  useEffect(() => {
    setShortcutCapturing(listening != null);
    return () => setShortcutCapturing(false);
  }, [listening]);

  useEffect(() => {
    if (!listening) return;
    const action = listening;
    function onKeyDown(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setListening(null);
        setError(null);
        return;
      }
      const next = captureShortcut(event);
      if (!next) return;
      const conflict = findShortcutConflict(action, next, draft);
      if (conflict) {
        setError(t("shortcuts.conflict"));
        return;
      }
      setDraft((current) => ({ ...current, [action]: next }));
      setListening(null);
      setError(null);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [listening, draft, t]);

  return (
    <div>
      <section className="appearance-section">
        <div className="shortcuts-list">
          {SHORTCUT_ACTIONS.map((action) => (
            <div key={action} className="shortcuts-row">
              <span>{t(ACTION_LABEL[action])}</span>
              <button
                type="button"
                className={`shortcuts-bind${listening === action ? " is-listening" : ""}`}
                onClick={() => {
                  setError(null);
                  setListening((current) => (current === action ? null : action));
                }}
              >
                {listening === action ? t("shortcuts.press") : formatBinding(draft[action])}
              </button>
            </div>
          ))}
        </div>
        {error && <p className="shortcuts-error">{error}</p>}
        <div className="shortcuts-actions">
          <button
            type="button"
            className="shortcuts-reset"
            onClick={() => {
              if (isShortcutCapturing()) setListening(null);
              setDraft({ ...DEFAULT_SHORTCUTS });
              setError(null);
            }}
          >
            {t("shortcuts.reset")}
          </button>
          <button
            type="button"
            className="shortcuts-accept"
            disabled={!dirty}
            onClick={() => {
              if (!dirty) return;
              if (isShortcutCapturing()) setListening(null);
              if (!saveShortcutBindings(draft)) {
                setError(t("shortcuts.conflict"));
                return;
              }
              setSaved(draft);
              setError(null);
            }}
          >
            {t("shortcuts.accept")}
          </button>
        </div>
      </section>
    </div>
  );
}
