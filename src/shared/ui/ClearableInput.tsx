import { forwardRef, useRef, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { useT } from "../i18n/useT";
import { IconDelete } from "./IconDelete";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
  wrapClassName?: string;
  children?: ReactNode;
};

function assignRef<T>(ref: Ref<T> | undefined, node: T | null) {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

export const ClearableInput = forwardRef<HTMLInputElement, Props>(function ClearableInput(
  { value, onChange, wrapClassName, className, children, disabled, ...props },
  ref,
) {
  const t = useT();
  const innerRef = useRef<HTMLInputElement>(null);
  const filled = value.length > 0;

  return (
    <div className={`clearable-input${filled ? " is-filled" : ""}${wrapClassName ? ` ${wrapClassName}` : ""}`}>
      {children}
      <input
        {...props}
        ref={(node) => {
          innerRef.current = node;
          assignRef(ref, node);
        }}
        className={className}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {filled && !disabled ? (
        <IconDelete
          className="clearable-input-clear is-neutral"
          aria-label={t("input.clear")}
          title={t("input.clear")}
          onClick={() => {
            onChange("");
            innerRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
});
