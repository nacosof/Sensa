import {
  bindingFromEvent,
  formatBinding,
  matchesBinding,
  type ShortcutBinding,
} from "./hotkey";

export type ShortcutAction =
  | "folderFind"
  | "globalSearch"
  | "quickOpen"
  | "capture"
  | "undo"
  | "insertLink";

export const SHORTCUT_ACTIONS = [
  "folderFind",
  "globalSearch",
  "quickOpen",
  "capture",
  "insertLink",
] as const satisfies readonly ShortcutAction[];

const ALL_SHORTCUT_ACTIONS: ShortcutAction[] = [...SHORTCUT_ACTIONS, "undo"];

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, ShortcutBinding> = {
  folderFind: { code: "KeyF", mod: true, shift: false, alt: false },
  globalSearch: { code: "KeyK", mod: true, shift: false, alt: false },
  quickOpen: { code: "KeyO", mod: true, shift: false, alt: false },
  capture: { code: "KeyN", mod: true, shift: false, alt: false },
  undo: { code: "KeyZ", mod: true, shift: false, alt: false },
  insertLink: { code: "KeyD", mod: true, shift: false, alt: false },
};

const SAVE_BINDING: ShortcutBinding = { code: "KeyS", mod: true, shift: false, alt: false };

const KEY = "mmc.shortcuts";

type StoredShortcuts = Partial<Record<ShortcutAction, ShortcutBinding>>;

let capturing = false;
const listeners = new Set<() => void>();

function isBinding(value: unknown): value is ShortcutBinding {
  if (!value || typeof value !== "object") return false;
  const item = value as ShortcutBinding;
  return (
    typeof item.code === "string" &&
    item.code.length > 0 &&
    typeof item.mod === "boolean" &&
    typeof item.shift === "boolean" &&
    typeof item.alt === "boolean"
  );
}

function loadStored(): StoredShortcuts {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredShortcuts;
    if (!parsed || typeof parsed !== "object") return {};
    const next: StoredShortcuts = {};
    for (const action of SHORTCUT_ACTIONS) {
      if (isBinding(parsed[action])) next[action] = parsed[action];
    }
    return next;
  } catch {
    return {};
  }
}

function saveStored(stored: StoredShortcuts) {
  localStorage.setItem(KEY, JSON.stringify(stored));
}

function notify() {
  for (const listener of listeners) listener();
}

export function getShortcutBinding(action: ShortcutAction): ShortcutBinding {
  return loadStored()[action] ?? DEFAULT_SHORTCUTS[action];
}

export function getShortcutBindings(): Record<ShortcutAction, ShortcutBinding> {
  const stored = loadStored();
  const next = { ...DEFAULT_SHORTCUTS };
  for (const action of SHORTCUT_ACTIONS) {
    if (stored[action]) next[action] = stored[action]!;
  }
  return next;
}

export function formatShortcut(action: ShortcutAction) {
  return formatBinding(getShortcutBinding(action));
}

export function shortcutBindingsEqual(a: ShortcutBinding, b: ShortcutBinding) {
  return a.code === b.code && a.mod === b.mod && a.shift === b.shift && a.alt === b.alt;
}

export function findShortcutConflict(
  action: ShortcutAction,
  binding: ShortcutBinding,
  current = getShortcutBindings(),
) {
  for (const other of ALL_SHORTCUT_ACTIONS) {
    if (other === action) continue;
    if (shortcutBindingsEqual(current[other], binding)) return true;
  }
  return shortcutBindingsEqual(SAVE_BINDING, binding);
}

export function setShortcutBinding(action: ShortcutAction, binding: ShortcutBinding) {
  if (findShortcutConflict(action, binding)) return false;
  const stored = loadStored();
  stored[action] = binding;
  saveStored(stored);
  notify();
  return true;
}

export function resetShortcutBinding(action: ShortcutAction) {
  const stored = loadStored();
  delete stored[action];
  saveStored(stored);
  notify();
}

export function resetAllShortcuts() {
  localStorage.removeItem(KEY);
  notify();
}

export function saveShortcutBindings(bindings: Record<ShortcutAction, ShortcutBinding>) {
  for (const action of SHORTCUT_ACTIONS) {
    if (findShortcutConflict(action, bindings[action], bindings)) return false;
  }
  const stored: StoredShortcuts = {};
  for (const action of SHORTCUT_ACTIONS) {
    stored[action] = bindings[action];
  }
  saveStored(stored);
  notify();
  return true;
}

export function subscribeShortcuts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function matchesAction(event: KeyboardEvent, action: ShortcutAction) {
  if (capturing) return false;
  return matchesBinding(event, getShortcutBinding(action));
}

export function matchesSaveShortcut(event: KeyboardEvent) {
  if (capturing) return false;
  return matchesBinding(event, SAVE_BINDING);
}

export function isShortcutCapturing() {
  return capturing;
}

export function setShortcutCapturing(value: boolean) {
  capturing = value;
}

export function captureShortcut(event: KeyboardEvent) {
  return bindingFromEvent(event);
}
