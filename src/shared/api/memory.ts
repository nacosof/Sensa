import { invoke } from "@tauri-apps/api/core";
import type { AskResult, ChatAttachment, ChatResult, MemoryItem } from "./types";

export type StoredFileDto = {
  id: string;
  kind: string;
  name: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  relPath: string;
  createdAt: string;
  chatId?: string | null;
  messageId?: string | null;
};

export function syncMemory() {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return Promise.resolve();
  }
  return invoke<void>("sync_memory");
}

export function listMemory(kind?: string) {
  return invoke<MemoryItem[]>("list_memory", { kind: kind ?? null });
}

export function listTimeline() {
  return invoke<MemoryItem[]>("list_timeline");
}

export function getMemory(id: string) {
  return invoke<MemoryItem>("get_memory", { id });
}

export function deleteMemory(id: string) {
  return invoke<void>("delete_memory", { id });
}

export function renameMemory(id: string, title: string) {
  return invoke<MemoryItem>("rename_memory", { id, title });
}

export function createMemoryFolder(parentId: string, title: string) {
  return invoke<MemoryItem>("create_memory_folder", { parentId, title });
}

export function updateMemoryBody(id: string, body: string) {
  return invoke<MemoryItem>("update_memory_body", { id, body });
}

export function updateMemoryTags(id: string, tags: string) {
  return invoke<MemoryItem>("update_memory_tags", { id, tags });
}

export function setMemoryPinned(id: string, pinned: boolean) {
  return invoke<MemoryItem>("set_memory_pinned", { id, pinned });
}

export function reorderMemory(pinned: string[], rest: string[]) {
  return invoke<MemoryItem[]>("reorder_memory", { pinned, rest });
}

export function attachMemoryFiles(memoryId: string, attachments: ChatAttachment[]) {
  return invoke<StoredFileDto[]>("attach_memory_files", {
    memoryId,
    attachments,
  });
}

export function attachMemoryPaths(memoryId: string, paths: string[], limit?: number) {
  return invoke<StoredFileDto[]>("attach_memory_paths", {
    memoryId,
    paths,
    limit: limit ?? null,
  });
}

export function copyMemoryFiles(memoryId: string, fileIds: string[]) {
  return invoke<StoredFileDto[]>("copy_memory_files", {
    memoryId,
    fileIds,
  });
}

export function deleteMemoryFile(fileId: string) {
  return invoke<void>("delete_memory_file", { fileId });
}

export function deleteMemoryFiles(fileIds: string[]) {
  return invoke<void>("delete_memory_files", { fileIds });
}

export function detachMemoryFiles(memoryId: string, fileIds: string[]) {
  return invoke<void>("detach_memory_files", { memoryId, fileIds });
}

export function restoreMemoryFiles(memoryId: string, fileIds: string[]) {
  return invoke<void>("restore_memory_files", { memoryId, fileIds });
}

export function purgeMemoryFiles(fileIds: string[]) {
  if (fileIds.length === 0) return Promise.resolve();
  return invoke<void>("purge_memory_files", { fileIds });
}

export function moveMemoryFile(fileId: string, memoryId: string) {
  return invoke<void>("move_memory_file", { fileId, memoryId });
}

export function listMemoryFiles(memoryId: string) {
  return invoke<StoredFileDto[]>("list_memory_files", { memoryId });
}

export type MemoryFileIndexItem = {
  id: string;
  name: string;
  memoryId: string;
};

export function listMemoryFileIndex() {
  return invoke<MemoryFileIndexItem[]>("list_memory_file_index");
}

export function readStoredFile(fileId: string) {
  return invoke<{ mime: string; data: string }>("read_stored_file", { fileId });
}

export function storedFileSrc(fileId: string) {
  return invoke<string | null>("stored_file_src", { fileId });
}

export function openStoredFile(fileId: string) {
  return invoke<void>("open_stored_file", { fileId });
}

export function askMemory(query: string) {
  return invoke<AskResult>("ask_memory", { query });
}

export function chatMemory(
  chatId: string,
  message: string,
  attachments?: ChatAttachment[],
) {
  return invoke<ChatResult>("chat_memory", {
    chatId,
    message,
    attachments: attachments ?? null,
  });
}

export function prepareChatAttachments(paths: string[], limit?: number) {
  return invoke<ChatAttachment[]>("prepare_chat_attachments", {
    paths,
    limit: limit ?? null,
  });
}

export function openExternalUrl(url: string) {
  return invoke<void>("open_external_url", { url });
}

export function addMemory(item: {
  kind: string;
  title: string;
  body: string;
  related?: string;
}) {
  return invoke<MemoryItem>("add_memory", { item });
}

export function readClipboardText() {
  return invoke<string>("read_clipboard_text");
}

export function writeClipboard(text: string, fileIds: string[]) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return Promise.resolve();
  }
  return invoke<void>("write_clipboard", { text, fileIds });
}

export function captureMemory(input: {
  body: string;
  title?: string | null;
  kind?: string | null;
  tags?: string | null;
  attachments?: ChatAttachment[];
  parentId?: string | null;
}) {
  return invoke<MemoryItem>("capture_memory", {
    input: {
      body: input.body,
      title: input.title ?? null,
      kind: input.kind ?? null,
      tags: input.tags ?? null,
      attachments: input.attachments ?? [],
      parentId: input.parentId ?? null,
    },
  });
}
