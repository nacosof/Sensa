import { useEffect } from "react";
import { useT } from "../../shared/i18n/useT";
import { isShortcutCapturing } from "../../shared/shortcuts";
import { IconDelete } from "../../shared/ui/IconDelete";
import { AppearanceSettingsPage } from "./AppearanceSettingsPage";
import { ApiSettingsPage } from "./ApiSettingsPage";
import { StorageSettingsPage } from "./StorageSettingsPage";
import { ShortcutsSettingsPage } from "./ShortcutsSettingsPage";
import { useModalPresence } from "../../shared/exclusiveModal";
import { useSettingsModal, type SettingsTab } from "./SettingsModalContext";

const TABS: SettingsTab[] = ["appearance", "api", "storage", "shortcuts"];

function tabLabel(
  tab: SettingsTab,
  t: (
    key:
      | "settings.appearance"
      | "settings.api"
      | "settings.storage"
      | "settings.shortcuts",
  ) => string,
) {
  if (tab === "appearance") return t("settings.appearance");
  if (tab === "api") return t("settings.api");
  if (tab === "storage") return t("settings.storage");
  return t("settings.shortcuts");
}

export function SettingsModal() {
  const t = useT();
  const { open, tab, setTab, closeSettings } = useSettingsModal();
  useModalPresence("settings", open, closeSettings);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (isShortcutCapturing()) return;
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, closeSettings]);

  if (!open) return null;

  return (
    <div className="settings-overlay" role="presentation" onMouseDown={closeSettings}>
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <aside className="settings-modal-side">
          <div className="settings-modal-side-top">
            <h2>{t("settings.title")}</h2>
          </div>
          <nav className="settings-modal-nav" aria-label={t("settings.title")}>
            {TABS.map((item) => (
              <button
                key={item}
                type="button"
                className={`settings-modal-nav-btn${tab === item ? " is-active" : ""}`}
                onClick={() => setTab(item)}
              >
                {tabLabel(item, t)}
              </button>
            ))}
          </nav>
        </aside>

        <div className="settings-modal-main">
          <div className="settings-modal-main-top">
            <h3>{tabLabel(tab, t)}</h3>
            <IconDelete
              className="is-neutral"
              aria-label={t("settings.close")}
              title={t("settings.close")}
              onClick={closeSettings}
            />
          </div>
          <div className="settings-modal-body">
            {tab === "appearance" ? (
              <AppearanceSettingsPage />
            ) : tab === "api" ? (
              <ApiSettingsPage />
            ) : tab === "storage" ? (
              <StorageSettingsPage />
            ) : (
              <ShortcutsSettingsPage />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
