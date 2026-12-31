import { loadAudioSrc } from "./audioSrc";

const durations = new Map<string, number>();
const inflight = new Map<string, Promise<number>>();

export function peekAudioDuration(fileId: string) {
  return durations.get(fileId) ?? 0;
}

export function rememberAudioDuration(fileId: string, duration: number) {
  if (!fileId || !Number.isFinite(duration) || duration <= 0) return;
  durations.set(fileId, duration);
}

export function loadAudioDuration(fileId: string, mime: string) {
  const cached = durations.get(fileId);
  if (cached && cached > 0) return Promise.resolve(cached);
  const pending = inflight.get(fileId);
  if (pending) return pending;

  const task = (async () => {
    const loaded = await loadAudioSrc(fileId, mime);
    const duration = await new Promise<number>((resolve) => {
      const audio = new Audio();
      audio.preload = "metadata";
      const finish = (value: number) => {
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.removeAttribute("src");
        audio.load();
        if (loaded.objectUrl) URL.revokeObjectURL(loaded.objectUrl);
        resolve(value);
      };
      audio.onloadedmetadata = () => finish(audio.duration || 0);
      audio.onerror = () => finish(0);
      audio.src = loaded.src;
    });
    if (duration > 0) durations.set(fileId, duration);
    inflight.delete(fileId);
    return duration;
  })().catch(() => {
    inflight.delete(fileId);
    return 0;
  });

  inflight.set(fileId, task);
  return task;
}
