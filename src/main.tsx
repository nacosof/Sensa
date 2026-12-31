import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return !target.readOnly && !target.disabled;
  }
  const editable = target.closest("input, textarea, [contenteditable='true'], [contenteditable='']");
  if (!(editable instanceof HTMLElement)) return false;
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    return !editable.readOnly && !editable.disabled;
  }
  return editable.isContentEditable;
}

function blockHistoryDelete(event: KeyboardEvent) {
  if (event.key !== "Backspace" && event.key !== "Delete") return;
  if (isEditableTarget(event.target)) return;
  event.preventDefault();
}

window.addEventListener("keydown", blockHistoryDelete, true);
window.addEventListener("keyup", blockHistoryDelete, true);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
