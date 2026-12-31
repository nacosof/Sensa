import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  readSideNavCollapsed,
  readSideNavWidth,
  SIDE_NAV_MAX,
  SIDE_NAV_MIN,
  writeSideNavCollapsed,
  writeSideNavWidth,
} from "./sideNavStorage";

export function useSideNav() {
  const [width, setWidth] = useState(readSideNavWidth);
  const [collapsed, setCollapsed] = useState(readSideNavCollapsed);
  const [resizing, setResizing] = useState(false);
  const dragging = useRef(false);

  useEffect(() => {
    setWidth(readSideNavWidth());
  }, []);

  useEffect(() => {
    setWidth((current) => Math.min(SIDE_NAV_MAX, Math.max(SIDE_NAV_MIN, current)));
  }, []);

  useEffect(() => {
    writeSideNavWidth(Math.min(SIDE_NAV_MAX, Math.max(SIDE_NAV_MIN, width)));
  }, [width]);

  useEffect(() => {
    writeSideNavCollapsed(collapsed);
  }, [collapsed]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((value) => !value);
  }, []);

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (collapsed) return;
      event.preventDefault();
      dragging.current = true;
      setResizing(true);
      event.currentTarget.classList.add("is-dragging");
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add("is-side-nav-resizing");
      const startX = event.clientX;
      const startWidth = width;

      const onMove = (moveEvent: PointerEvent) => {
        if (!dragging.current) return;
        const next = startWidth + (moveEvent.clientX - startX);
        setWidth(Math.min(SIDE_NAV_MAX, Math.max(SIDE_NAV_MIN, next)));
      };

      const onUp = () => {
        dragging.current = false;
        setResizing(false);
        handle.classList.remove("is-dragging");
        document.body.classList.remove("is-side-nav-resizing");
        if (handle.hasPointerCapture(event.pointerId)) {
          handle.releasePointerCapture(event.pointerId);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [collapsed, width],
  );

  const visibleWidth = Math.min(SIDE_NAV_MAX, Math.max(SIDE_NAV_MIN, width));

  return {
    width: visibleWidth,
    collapsed,
    resizing,
    showLabels: !collapsed && visibleWidth >= 88,
    toggleCollapsed,
    startResize,
  };
}
