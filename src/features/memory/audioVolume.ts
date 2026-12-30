const KEY = "mmc.audio.volume";

function readStore(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

export function readTrackVolume(fileId: string) {
  const value = readStore()[fileId];
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

export function writeTrackVolume(fileId: string, volume: number) {
  const store = readStore();
  store[fileId] = Math.min(1, Math.max(0, volume));
  localStorage.setItem(KEY, JSON.stringify(store));
}
