type DragPoint = {
  x: number;
  y: number;
  toLogical?: (scaleFactor: number) => { x: number; y: number };
};

function inViewport(x: number, y: number) {
  return x >= 0 && x <= window.innerWidth + 1 && y >= 0 && y <= window.innerHeight + 1;
}

function isAppleWebview() {
  return /Mac|iPhone|iPad/.test(navigator.platform);
}

/** Map a Tauri OS-drag position into CSS client coordinates. */
export function cssPointFromOsDrag(position: DragPoint) {
  const dpr = window.devicePixelRatio || 1;
  const raw = { x: position.x, y: position.y };
  const converted =
    typeof position.toLogical === "function"
      ? position.toLogical(dpr)
      : { x: raw.x / dpr, y: raw.y / dpr };

  const rawFits = inViewport(raw.x, raw.y);
  const convertedFits = inViewport(converted.x, converted.y);

  // wry on macOS reports Cocoa points, already in CSS space. Dividing by
  // devicePixelRatio maps a right-pane drop onto the left pane.
  if (isAppleWebview() && rawFits) return raw;
  if (!rawFits && convertedFits) return converted;
  if (rawFits && !convertedFits) return raw;
  return converted;
}

function paneIdFromElement(el: Element | null) {
  const pane = el?.closest("[data-pane-slot][data-memory-id]");
  if (!(pane instanceof HTMLElement)) return "";
  return pane.getAttribute("data-memory-id") ?? "";
}

function paneIdFromGridCell(clientX: number, clientY: number) {
  const main = document.querySelector(".memory-main");
  if (!(main instanceof HTMLElement)) return "";
  const rect = main.getBoundingClientRect();
  if (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  ) {
    return "";
  }

  const split = main.classList.contains("is-split");
  const quad = main.classList.contains("is-quad");
  const right = split && clientX >= rect.left + rect.width / 2;
  const bottom = quad && clientY >= rect.top + rect.height / 2;
  const slot = !split ? 0 : !quad ? (right ? 1 : 0) : right ? (bottom ? 3 : 1) : bottom ? 2 : 0;
  const paneAt = (n: number) => main.querySelector(`[data-pane-slot="${n}"][data-memory-id]`);
  const pane = paneAt(slot) ?? (right ? paneAt(1) : paneAt(0));
  return pane instanceof HTMLElement ? (pane.getAttribute("data-memory-id") ?? "") : "";
}

export function paneMemoryIdAtPoint(clientX: number, clientY: number) {
  const stack = document.elementsFromPoint(clientX, clientY);
  for (const el of stack) {
    const id = paneIdFromElement(el);
    if (id) return id;
  }

  const panes = document.querySelectorAll("[data-pane-slot][data-memory-id]");
  let bestId = "";
  let bestArea = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const pane of panes) {
    if (!(pane instanceof HTMLElement)) continue;
    const rect = pane.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      continue;
    }
    const id = pane.getAttribute("data-memory-id") ?? "";
    if (!id) continue;
    const area = rect.width * rect.height;
    const dist = Math.hypot(clientX - (rect.left + rect.width / 2), clientY - (rect.top + rect.height / 2));
    if (area < bestArea - 1 || (Math.abs(area - bestArea) <= 1 && dist < bestDist)) {
      bestArea = area;
      bestDist = dist;
      bestId = id;
    }
  }
  if (bestId) return bestId;
  return paneIdFromGridCell(clientX, clientY);
}
