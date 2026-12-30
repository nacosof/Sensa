import { convertFileSrc } from "@tauri-apps/api/core";
import { readStoredFile, storedFileSrc } from "../../shared/api/memory";

export async function loadAudioSrc(fileId: string, mime: string) {
  if ("__TAURI_INTERNALS__" in window) {
    const path = await storedFileSrc(fileId);
    if (path) return { src: convertFileSrc(path), objectUrl: null as string | null };
  }
  const content = await readStoredFile(fileId);
  const binary = atob(content.data);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const objectUrl = URL.createObjectURL(new Blob([bytes], { type: content.mime || mime }));
  return { src: objectUrl, objectUrl };
}
