import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { NowPlaying } from "../../features/memory/AudioPlayer";
import { GlobalSearch } from "../../features/memory/GlobalSearch";
import { QuickOpen } from "../../features/memory/QuickOpen";
import { useCaptureModal } from "../../features/capture/CaptureModalContext";
import { SettingsModal } from "../../features/settings/SettingsModal";
import { useSettingsModal } from "../../features/settings/SettingsModalContext";
import { watchModKeys } from "../hotkey";
import { matchesAction } from "../shortcuts";
import { useT } from "../i18n/useT";
import { IconChevron, IconMemory, IconPlus, IconSearch, IconSettings, IconTimeline, IconTools } from "../ui/icons";
import { TitleBar } from "./TitleBar";
import { readLastMainPath, rememberMainPath } from "./lastMainPath";
import { useSideNav } from "./useSideNav";

export function AppShell() {
  const t = useT();
  const { open: settingsOpen, openSettings } = useSettingsModal();
  const { openCapture } = useCaptureModal();
  const { width, collapsed, resizing, showLabels, toggleCollapsed, startResize } = useSideNav();
  const location = useLocation();
  const navigate = useNavigate();
  const onMemory = location.pathname.startsWith("/memory");
  const [navOpen, setNavOpen] = useState(false);
  const lastMainPath = readLastMainPath();
  const memoryFolderOpen = Boolean(new URLSearchParams(location.search).get("id"));
  const previewMainNav = onMemory && navOpen && !memoryFolderOpen;

  useEffect(() => {
    watchModKeys();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Backspace" && event.metaKey && !event.altKey && !event.ctrlKey) {
        const target = event.target as HTMLElement | null;
        if (!target?.closest("input, textarea, [contenteditable='true']")) {
          event.preventDefault();
        }
      }
      if (!matchesAction(event, "capture")) return;
      event.preventDefault();
      openCapture();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [openCapture]);

  useEffect(() => {
    if (onMemory) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!matchesAction(event, "folderFind")) return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onMemory]);

  useEffect(() => {
    rememberMainPath(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!navOpen || settingsOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setNavOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen, settingsOpen]);

  return (
    <div className={`app-frame${resizing ? " is-resizing" : ""}`}>
      <TitleBar navCollapsed={collapsed} onToggleNav={toggleCollapsed} />
      <div className={`app-shell${collapsed ? " is-collapsed" : ""}`}>
        <aside
          className={`side-nav${collapsed ? " is-collapsed" : ""}${onMemory ? " is-memory" : ""}${
            onMemory && navOpen ? " is-nav-open" : ""
          }${showLabels ? "" : " is-compact"}`}
          style={{ width: collapsed ? 0 : width }}
          aria-label={t("nav.main")}
          aria-hidden={collapsed}
        >
          <div className="side-nav-inner">
            <div id="side-nav-menu" className="side-nav-menu">
              <NavLink
                to="/"
                end
                className={({ isActive }) =>
                  `nav-btn${
                    isActive ||
                    (previewMainNav &&
                      !lastMainPath.startsWith("/timeline") &&
                      !lastMainPath.startsWith("/tools"))
                      ? " active"
                      : ""
                  }`
                }
                title={t("nav.ask")}
                tabIndex={collapsed || (onMemory && !navOpen) ? -1 : undefined}
                aria-hidden={onMemory && !navOpen}
              >
                <IconSearch />
                {showLabels && <span>{t("nav.ask")}</span>}
              </NavLink>
              <button
                type="button"
                className={`nav-btn nav-btn-memory${
                  onMemory && navOpen ? " is-open" : ""
                }`}
                title={t("nav.memory")}
                aria-expanded={onMemory ? navOpen : undefined}
                aria-controls={onMemory ? "side-nav-menu" : undefined}
                tabIndex={collapsed ? -1 : undefined}
                onClick={() => {
                  if (!onMemory) {
                    navigate("/memory");
                    return;
                  }
                  setNavOpen((open) => !open);
                }}
              >
                <IconMemory />
                {showLabels && <span>{t("nav.memory")}</span>}
                <IconChevron className="nav-menu-chevron" />
              </button>
              <NavLink
                to="/timeline"
                className={({ isActive }) =>
                  `nav-btn${isActive || (previewMainNav && lastMainPath.startsWith("/timeline")) ? " active" : ""}`
                }
                title={t("nav.timeline")}
                tabIndex={collapsed || (onMemory && !navOpen) ? -1 : undefined}
                aria-hidden={onMemory && !navOpen}
              >
                <IconTimeline />
                {showLabels && <span>{t("nav.timeline")}</span>}
              </NavLink>
              <NavLink
                to="/tools"
                className={({ isActive }) =>
                  `nav-btn${isActive || (previewMainNav && lastMainPath.startsWith("/tools")) ? " active" : ""}`
                }
                title={t("nav.tools")}
                tabIndex={collapsed || (onMemory && !navOpen) ? -1 : undefined}
                aria-hidden={onMemory && !navOpen}
              >
                <IconTools />
                {showLabels && <span>{t("nav.tools")}</span>}
              </NavLink>
              <button
                type="button"
                className="nav-btn"
                title={t("nav.add")}
                tabIndex={collapsed || (onMemory && !navOpen) ? -1 : undefined}
                aria-hidden={onMemory && !navOpen}
                onClick={() => {
                  setNavOpen(false);
                  openCapture();
                }}
              >
                <IconPlus />
                {showLabels && <span>{t("nav.add")}</span>}
              </button>
            </div>
            {onMemory ? <div id="side-nav-memory" className="side-nav-memory" /> : null}
            <div className="side-nav-footer">
              <button
                type="button"
                className="nav-btn nav-btn-settings"
                title={t("nav.settings")}
                tabIndex={collapsed ? -1 : undefined}
                onClick={() => openSettings("appearance")}
              >
                <IconSettings />
                {showLabels && <span>{t("nav.settings")}</span>}
              </button>
            </div>
          </div>
          <div
            className="side-nav-resizer"
            onPointerDown={startResize}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("nav.resize")}
            aria-hidden={collapsed}
          />
        </aside>

        <div className="app-main">
          <Outlet />
        </div>
      </div>
      <NowPlaying />
      <SettingsModal />
      <QuickOpen />
      <GlobalSearch />
    </div>
  );
}
