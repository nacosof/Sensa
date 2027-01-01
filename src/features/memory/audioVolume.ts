const KEY = "mmc.audio.volume";

export function readAudioVolume() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return 1;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "number" && Number.isFinite(parsed)) {
      return Math.min(1, Math.max(0, parsed));
    }
    return 1;
  } catch {
    return 1;
  }
}

export function writeAudioVolume(volume: number) {
  localStorage.setItem(KEY, JSON.stringify(Math.min(1, Math.max(0, volume))));
}
