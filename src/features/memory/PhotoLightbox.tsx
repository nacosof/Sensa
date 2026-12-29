import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useModalPresence } from "../../shared/exclusiveModal";
import { useT } from "../../shared/i18n/useT";
import { IconDelete } from "../../shared/ui/IconDelete";
import { IconChevron } from "../../shared/ui/icons";
import type { StoredFileDto } from "../../shared/api/memory";
import { ensureMedia, peekMedia, type CachedMedia } from "./mediaCache";
import { VideoPlayer } from "./VideoPlayer";

type Props = {
  files: StoredFileDto[];
  index: number;
  onClose: () => void;
  onIndexChange: (index: number) => void;
};

function isImage(file: StoredFileDto) {
  return file.kind === "image" || file.mime.startsWith("image/");
}

function isVideo(file: StoredFileDto) {
  return file.kind === "video" || file.mime.startsWith("video/");
}

function isAudio(file: StoredFileDto) {
  return file.kind === "audio" || file.mime.startsWith("audio/");
}

const MIN_SCALE = 1;
const MAX_SCALE = 8;

function clampPhotoOffset(
  offset: { x: number; y: number },
  scale: number,
  img: HTMLImageElement | null,
  view: HTMLDivElement | null,
) {
  if (!img || !view || scale <= MIN_SCALE) return { x: 0, y: 0 };
  const maxX = Math.max(0, (img.offsetWidth * scale - view.clientWidth) / 2);
  const maxY = Math.max(0, (img.offsetHeight * scale - view.clientHeight) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, offset.x)),
    y: Math.min(maxY, Math.max(-maxY, offset.y)),
  };
}

function zoomPhotoOffset(
  offset: { x: number; y: number },
  prev: number,
  next: number,
  cursorX: number,
  cursorY: number,
  view: HTMLDivElement,
) {
  const rect = view.getBoundingClientRect();
  const cx = cursorX - rect.left - rect.width / 2;
  const cy = cursorY - rect.top - rect.height / 2;
  const ratio = next / prev;
  return {
    x: cx - (cx - offset.x) * ratio,
    y: cy - (cy - offset.y) * ratio,
  };
}

export function PhotoLightbox({ files, index, onClose, onIndexChange }: Props) {
  const t = useT();
  useModalPresence("lightbox", true, onClose);
  const current = files[index] ?? null;
  const zoomRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const scaleRef = useRef(MIN_SCALE);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  const holdRef = useRef(false);
  const [scale, setScale] = useState(MIN_SCALE);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [media, setMedia] = useState<CachedMedia | null>(() =>
    current ? peekMedia(current.id) : null,
  );
  const display =
    current && peekMedia(current.id)
      ? peekMedia(current.id)
      : media && current && media.id === current.id
        ? media
        : null;

  useEffect(() => {
    if (!current) {
      setMedia(null);
      return;
    }
    const cached = peekMedia(current.id);
    if (cached) setMedia(cached);

    let alive = true;
    const targets = [current.id];
    if (index > 0) targets.push(files[index - 1].id);
    if (index < files.length - 1) targets.push(files[index + 1].id);

    void Promise.all(targets.map((id) => ensureMedia(id)))
      .then(() => {
        if (!alive) return;
        const next = peekMedia(current.id);
        if (next) setMedia(next);
      })
      .catch(() => {
        if (alive && !peekMedia(current.id)) setMedia(null);
      });

    return () => {
      alive = false;
    };
  }, [current?.id, index, files]);

  useEffect(() => {
    scaleRef.current = MIN_SCALE;
    offsetRef.current = { x: 0, y: 0 };
    dragRef.current = null;
    setScale(MIN_SCALE);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
  }, [current?.id]);

  useEffect(() => {
    const el = zoomRef.current;
    if (!el || !current || !isImage(current)) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const prev = scaleRef.current;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev * factor));
      const view = zoomRef.current;
      if (!view || next === prev) return;
      const clamped = clampPhotoOffset(
        zoomPhotoOffset(offsetRef.current, prev, next, event.clientX, event.clientY, view),
        next,
        imgRef.current,
        view,
      );
      scaleRef.current = next;
      offsetRef.current = clamped;
      setScale(next);
      setOffset(clamped);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [current?.id, display?.src]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight" && index < files.length - 1) onIndexChange(index + 1);
      if (event.key === "ArrowLeft" && index > 0) onIndexChange(index - 1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, files.length, onClose, onIndexChange]);

  if (!current) return null;

  function stop(event: { stopPropagation: () => void }) {
    event.stopPropagation();
  }

  function isPhotoTarget(target: EventTarget | null) {
    return target instanceof Node && Boolean(imgRef.current?.contains(target));
  }

  function onZoomClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (holdRef.current || isPhotoTarget(event.target)) stop(event);
    holdRef.current = false;
  }

  function onZoomPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!isPhotoTarget(event.target)) return;
    holdRef.current = true;
    stop(event);
    if (scaleRef.current <= MIN_SCALE) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      px: event.clientX,
      py: event.clientY,
      ox: offsetRef.current.x,
      oy: offsetRef.current.y,
    };
    setDragging(true);
  }

  function onZoomPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const next = clampPhotoOffset(
      {
        x: drag.ox + event.clientX - drag.px,
        y: drag.oy + event.clientY - drag.py,
      },
      scaleRef.current,
      imgRef.current,
      zoomRef.current,
    );
    offsetRef.current = next;
    setOffset(next);
  }

  function onZoomPointerUp() {
    dragRef.current = null;
    setDragging(false);
    window.setTimeout(() => {
      holdRef.current = false;
    }, 0);
  }

  return (
    <div
      className="photo-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t("memory.closePhoto")}
      onClick={() => {
        if (holdRef.current) {
          holdRef.current = false;
          return;
        }
        onClose();
      }}
    >
      <div className="photo-lightbox-backdrop" aria-hidden="true" />
      <div className="photo-lightbox-stage">
        {!display ? (
          <div className="photo-lightbox-pending" />
        ) : isImage(current) ? (
          <div
            ref={zoomRef}
            className={`photo-lightbox-zoom${scale > MIN_SCALE ? " is-zoomed" : ""}${dragging ? " is-dragging" : ""}`}
            onClick={onZoomClick}
            onPointerDown={onZoomPointerDown}
            onPointerMove={onZoomPointerMove}
            onPointerUp={onZoomPointerUp}
            onPointerCancel={onZoomPointerUp}
          >
            <div
              className="photo-lightbox-zoom-inner"
              style={{
                transform:
                  scale === MIN_SCALE && offset.x === 0 && offset.y === 0
                    ? undefined
                    : `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              }}
            >
              <img ref={imgRef} src={display.src} alt="" draggable={false} />
            </div>
          </div>
        ) : isVideo(current) ? (
          <VideoPlayer key={display.id} src={display.src} onInteract={stop} />
        ) : isAudio(current) ? (
          <audio key={display.id} src={display.src} controls autoPlay onClick={stop} />
        ) : (
          <a
            className="photo-lightbox-download"
            href={display.src}
            download={current.name}
            onClick={stop}
          >
            {current.name}
          </a>
        )}
        {files.length > 1 && (
          <div className="photo-lightbox-meta" onClick={stop}>
            <span>
              {index + 1} / {files.length}
            </span>
          </div>
        )}
      </div>
      {index > 0 && (
        <button
          type="button"
          className="photo-lightbox-nav is-prev"
          aria-label={t("memory.prevPhoto")}
          onClick={(event) => {
            stop(event);
            onIndexChange(index - 1);
          }}
        >
          <IconChevron />
        </button>
      )}
      {index < files.length - 1 && (
        <button
          type="button"
          className="photo-lightbox-nav is-next"
          aria-label={t("memory.nextPhoto")}
          onClick={(event) => {
            stop(event);
            onIndexChange(index + 1);
          }}
        >
          <IconChevron />
        </button>
      )}
      <IconDelete
        className="is-neutral photo-lightbox-close"
        aria-label={t("memory.closePhoto")}
        title={t("memory.closePhoto")}
        onClick={onClose}
      />
    </div>
  );
}
