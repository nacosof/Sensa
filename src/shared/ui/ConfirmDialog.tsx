import { useEffect } from "react";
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
  useModalPresence("confirm", open, onCancel, busy === true);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (busy) return;
      if (event.key === "Escape") onCancel();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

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
          <button type="button" className="confirm-btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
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
