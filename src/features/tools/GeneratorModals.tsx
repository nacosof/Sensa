import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useT } from "../../shared/i18n/useT";
import { saveConvertedImage } from "../../shared/api/tools";
import { IconCopy, IconDownload } from "../../shared/ui/icons";
import { copyText, randomInt, ToolModal } from "./ToolModal";

type CloseProps = { onClose: () => void };

function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(id);
  }, [copied]);
  return { copied, markCopied: () => setCopied(true) };
}

export function QrModal({ onClose }: CloseProps) {
  const t = useT();
  const [text, setText] = useState("https://");
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    const value = text.trim();
    if (!value) {
      setError(t("tools.needText"));
      setImage(null);
      return;
    }
    try {
      const url = await QRCode.toDataURL(value, {
        margin: 1,
        width: 280,
        color: { dark: "#111111", light: "#ffffff" },
      });
      setImage(url);
      setError(null);
    } catch (err) {
      setImage(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function download() {
    if (!image) return;
    const data = image.replace(/^data:image\/png;base64,/, "");
    try {
      await saveConvertedImage("qr.png", data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <ToolModal title={t("tools.qr")} onClose={onClose}>
      <label className="tools-field">
        <span>{t("tools.qrText")}</span>
        <textarea
          className="is-short"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={1}
        />
      </label>
      <div className="tools-actions">
        <button type="button" className="capture-save" onClick={() => void generate()}>
          {t("tools.generate")}
        </button>
      </div>
      {image && (
        <div className="tools-preview">
          <div className="tools-preview-actions">
            <button
              type="button"
              className="tools-icon-btn"
              aria-label={t("tools.download")}
              title={t("tools.download")}
              onClick={() => void download()}
            >
              <IconDownload />
            </button>
          </div>
          <img src={image} alt="" />
        </div>
      )}
      {error && <p className="tools-error">{error}</p>}
    </ToolModal>
  );
}

export function PasswordModal({ onClose }: CloseProps) {
  const t = useT();
  const [length, setLength] = useState(16);
  const [upper, setUpper] = useState(true);
  const [lower, setLower] = useState(true);
  const [digits, setDigits] = useState(true);
  const [symbols, setSymbols] = useState(true);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { copied, markCopied } = useCopied();

  function generate() {
    const alphabet = [
      upper ? "ABCDEFGHJKLMNPQRSTUVWXYZ" : "",
      lower ? "abcdefghijkmnopqrstuvwxyz" : "",
      digits ? "23456789" : "",
      symbols ? "!@#$%^&*-_=+?" : "",
    ].join("");
    if (!alphabet) {
      setError(t("tools.needCharset"));
      setValue("");
      return;
    }
    let next = "";
    for (let index = 0; index < length; index += 1) {
      next += alphabet[randomInt(alphabet.length)];
    }
    setValue(next);
    setError(null);
  }

  return (
    <ToolModal title={t("tools.password")} onClose={onClose}>
      <label className="tools-field">
        <span>
          {t("tools.length")}: {length}
        </span>
        <input
          type="range"
          min={8}
          max={64}
          value={length}
          style={{ ["--range-progress" as string]: `${((length - 8) / (64 - 8)) * 100}%` }}
          onChange={(event) => setLength(Number(event.target.value))}
        />
      </label>
      <div className="tools-checks">
        <label>
          <input type="checkbox" checked={upper} onChange={(event) => setUpper(event.target.checked)} />
          {t("tools.upper")}
        </label>
        <label>
          <input type="checkbox" checked={lower} onChange={(event) => setLower(event.target.checked)} />
          {t("tools.lower")}
        </label>
        <label>
          <input type="checkbox" checked={digits} onChange={(event) => setDigits(event.target.checked)} />
          {t("tools.digits")}
        </label>
        <label>
          <input type="checkbox" checked={symbols} onChange={(event) => setSymbols(event.target.checked)} />
          {t("tools.symbols")}
        </label>
      </div>
      <div className="tools-actions">
        <button type="button" className="capture-save" onClick={generate}>
          {t("tools.generate")}
        </button>
      </div>
      {value && (
        <div className="tools-output">
          <p>{value}</p>
          <button
            type="button"
            className="tools-icon-btn"
            aria-label={t("tools.copy")}
            title={t("tools.copy")}
            onClick={() => void copyText(value).then(markCopied)}
          >
            <IconCopy />
          </button>
        </div>
      )}
      {error && <p className="tools-error">{error}</p>}
      {copied && <p className="tools-saved">{t("tools.copied")}</p>}
    </ToolModal>
  );
}

export function UuidModal({ onClose }: CloseProps) {
  const t = useT();
  const [count, setCount] = useState(1);
  const [value, setValue] = useState("");
  const { copied, markCopied } = useCopied();

  function generate() {
    const lines = Array.from({ length: count }, () => crypto.randomUUID());
    setValue(lines.join("\n"));
  }

  return (
    <ToolModal title={t("tools.uuid")} onClose={onClose} className="is-uuid">
      <label className="tools-field">
        <span>{t("tools.count")}</span>
        <input
          type="number"
          min={1}
          max={50}
          value={count}
          onChange={(event) => setCount(Math.min(50, Math.max(1, Number(event.target.value) || 1)))}
        />
      </label>
      <div className="tools-actions">
        <button type="button" className="capture-save" onClick={generate}>
          {t("tools.generate")}
        </button>
      </div>
      {value && (
        <div className="tools-output">
          <pre>{value}</pre>
          <button
            type="button"
            className="tools-icon-btn"
            aria-label={t("tools.copy")}
            title={t("tools.copy")}
            onClick={() => void copyText(value).then(markCopied)}
          >
            <IconCopy />
          </button>
        </div>
      )}
      {copied && <p className="tools-saved">{t("tools.copied")}</p>}
    </ToolModal>
  );
}
