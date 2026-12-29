let controlDown = false;
let metaDown = false;
let watching = false;

export type ShortcutBinding = {
  code: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
};

function onModKey(event: KeyboardEvent) {
  if (event.key === "Control" || event.code === "ControlLeft" || event.code === "ControlRight") {
    controlDown = event.type === "keydown";
  }
  if (event.key === "Meta" || event.code === "MetaLeft" || event.code === "MetaRight") {
    metaDown = event.type === "keydown";
  }
}

function onBlur() {
  controlDown = false;
  metaDown = false;
}

export function watchModKeys() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("keydown", onModKey, true);
  window.addEventListener("keyup", onModKey, true);
  window.addEventListener("blur", onBlur);
}

function modActive(event: KeyboardEvent) {
  return (
    event.ctrlKey ||
    event.metaKey ||
    event.getModifierState("Control") ||
    event.getModifierState("Meta") ||
    controlDown ||
    metaDown
  );
}

function latinFromCode(code: string) {
  if (code.startsWith("Key") && code.length === 4) return code.slice(3).toLowerCase();
  return "";
}

export function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  const platform =
    "userAgentData" in navigator &&
    navigator.userAgentData &&
    typeof navigator.userAgentData === "object" &&
    "platform" in navigator.userAgentData
      ? String((navigator.userAgentData as { platform?: string }).platform ?? "")
      : navigator.platform;
  return /mac/i.test(platform) || /Mac OS X/.test(navigator.userAgent);
}

export function isModifierCode(code: string) {
  return (
    code === "ControlLeft" ||
    code === "ControlRight" ||
    code === "MetaLeft" ||
    code === "MetaRight" ||
    code === "ShiftLeft" ||
    code === "ShiftRight" ||
    code === "AltLeft" ||
    code === "AltRight" ||
    code === "CapsLock" ||
    code === "OSLeft" ||
    code === "OSRight"
  );
}

export function matchesBinding(event: KeyboardEvent, binding: ShortcutBinding) {
  watchModKeys();
  if (event.repeat) return false;
  if (isModifierCode(event.code)) return false;
  if (Boolean(binding.mod) !== Boolean(modActive(event))) return false;
  if (Boolean(binding.shift) !== event.shiftKey) return false;
  if (Boolean(binding.alt) !== event.altKey) return false;
  if (event.code === binding.code) return true;
  const latin = latinFromCode(event.code);
  const boundLatin = latinFromCode(binding.code);
  if (latin && boundLatin && latin === boundLatin) return true;
  return false;
}

export function bindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  watchModKeys();
  if (isModifierCode(event.code)) return null;
  if (!event.code || event.code === "Unidentified") return null;
  const mod = Boolean(modActive(event));
  const shift = event.shiftKey;
  const alt = event.altKey;
  const functionKey = /^F([1-9]|1[0-2])$/.test(event.code);
  if (!mod && !shift && !alt && !functionKey) return null;
  return { code: event.code, mod, shift, alt };
}

export function formatBinding(binding: ShortcutBinding) {
  const parts: string[] = [];
  if (binding.mod) parts.push(isApplePlatform() ? "Cmd" : "Ctrl");
  if (binding.alt) parts.push(isApplePlatform() ? "Option" : "Alt");
  if (binding.shift) parts.push("Shift");
  parts.push(keyLabel(binding.code));
  return parts.join("+");
}

function keyLabel(code: string) {
  if (code.startsWith("Key") && code.length === 4) return code.slice(3);
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  if (code.startsWith("Numpad") && code.length > 6) return code.slice(6);
  if (code === "Space") return "Space";
  if (code === "Minus") return "-";
  if (code === "Equal") return "=";
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code === "Backslash") return "\\";
  if (code === "Semicolon") return ";";
  if (code === "Quote") return "'";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Slash") return "/";
  if (code === "Backquote") return "`";
  if (code === "ArrowUp") return "↑";
  if (code === "ArrowDown") return "↓";
  if (code === "ArrowLeft") return "←";
  if (code === "ArrowRight") return "→";
  return code;
}
