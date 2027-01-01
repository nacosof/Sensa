import { useEffect, useRef } from "react";
import { useModalPresence } from "../exclusiveModal";

type Props = {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  busy?: boolean;
  skipLabel?: string;
  skipChecked?: boolean;
  onSkipChange?: (value: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  busy,
  skipLabel,
  skipChecked,
  onSkipChange,
  onConfirm,
  onCancel,
}: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useModalPresence("confirm", open, onCancel, busy === true);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (busy) return;
      if (event.key === "Escape") {
        onCancel();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        confirmRef.current?.focus();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        cancelRef.current?.focus();
        return;
      }
      if (event.key !== "Enter") return;
      if (event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      if (document.activeElement === confirmRef.current) onConfirm();
      else onCancel();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onCancel, onConfirm]);

  if (!open) return null;

  return (
    <div className="confirm-overlay" role="presentation">
      <button
        type="button"
        className="confirm-backdrop"
        aria-label={cancelLabel}
        disabled={busy}
        onClick={onCancel}
      />
      <div className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h2 id="confirm-title">{title}</h2>
        <p>{message}</p>
        {skipLabel && onSkipChange ? (
          <label className="confirm-skip">
            <input
              type="checkbox"
              checked={skipChecked === true}
              disabled={busy}
              onChange={(event) => onSkipChange(event.target.checked)}
            />
            <span>{skipLabel}</span>
          </label>
        ) : null}
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="confirm-btn"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`confirm-btn is-primary${danger ? " is-danger" : ""}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
