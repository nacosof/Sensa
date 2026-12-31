import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { StoredFileDto } from "../../shared/api/memory";
import { useT } from "../../shared/i18n/useT";
import {
  IconPause,
  IconPlay,
  IconSkipBack,
  IconSkipForward,
  IconVolume,
  IconVolumeMute,
} from "../../shared/ui/icons";
import { loadAudioSrc } from "./audioSrc";
import { rememberAudioDuration } from "./audioMeta";
import { readTrackVolume, writeTrackVolume } from "./audioVolume";

export type AudioTrack = Pick<StoredFileDto, "id" | "name" | "mime" | "kind">;

type AudioPlayerValue = {
  track: AudioTrack | null;
  memoryId: string | null;
  playing: boolean;
  current: number;
  duration: number;
  volumeOf: (fileId: string) => number;
  playTrack: (
    track: AudioTrack,
    playlist: AudioTrack[],
    memoryId: string,
    startAt?: number,
  ) => Promise<void>;
  toggleTrack: (track: AudioTrack, playlist: AudioTrack[], memoryId: string) => Promise<void>;
  toggle: () => Promise<void>;
  seek: (time: number) => void;
  setTrackVolume: (fileId: string, volume: number) => void;
  syncPlaylist: (memoryId: string, playlist: AudioTrack[], ready: boolean) => void;
  dismiss: () => void;
  next: () => void;
  prev: () => void;
};

const AudioPlayerContext = createContext<AudioPlayerValue | null>(null);

const audioHost = {
  el: null as HTMLAudioElement | null,
  objectUrl: null as string | null,
  playlist: [] as AudioTrack[],
  track: null as AudioTrack | null,
  memoryId: null as string | null,
};

function getPlayerAudio() {
  if (audioHost.el?.isConnected) return audioHost.el;
  const existing = document.querySelector("audio.app-audio-player");
  if (existing instanceof HTMLAudioElement) {
    audioHost.el = existing;
    return existing;
  }
  const audio = document.createElement("audio");
  audio.className = "app-audio-player";
  audio.preload = "auto";
  document.body.appendChild(audio);
  audioHost.el = audio;
  return audio;
}

export function useAudioPlayer() {
  const value = useContext(AudioPlayerContext);
  if (!value) throw new Error("AudioPlayerProvider");
  return value;
}

export function AudioPlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(audioHost.objectUrl);
  const playlistRef = useRef<AudioTrack[]>(audioHost.playlist);
  const trackRef = useRef<AudioTrack | null>(audioHost.track);
  const memoryIdRef = useRef<string | null>(audioHost.memoryId);
  const pendingSeekRef = useRef<number | null>(null);
  const [track, setTrack] = useState<AudioTrack | null>(audioHost.track);
  const [memoryId, setMemoryId] = useState<string | null>(audioHost.memoryId);
  const [playing, setPlaying] = useState(() =>
    Boolean(audioHost.track && audioHost.el && !audioHost.el.paused),
  );
  const [current, setCurrent] = useState(() => audioHost.el?.currentTime || 0);
  const [duration, setDuration] = useState(() => audioHost.el?.duration || 0);
  const [volumes, setVolumes] = useState<Record<string, number>>({});

  if (typeof document !== "undefined" && !audioRef.current) {
    audioRef.current = getPlayerAudio();
  }

  const volumeOf = useCallback(
    (fileId: string) => volumes[fileId] ?? readTrackVolume(fileId),
    [volumes],
  );

  const applyTrackVolume = useCallback((fileId: string) => {
    const audio = audioRef.current;
    if (!audio) return;
    const volume = readTrackVolume(fileId);
    audio.volume = volume;
    audio.muted = volume <= 0;
  }, []);

  const releaseSrc = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      audioHost.objectUrl = null;
    }
  }, []);

  const loadTrack = useCallback(
    async (next: AudioTrack, startAt = 0) => {
      const audio = audioRef.current ?? getPlayerAudio();
      audioRef.current = audio;
      releaseSrc();
      const loaded = await loadAudioSrc(next.id, next.mime);
      objectUrlRef.current = loaded.objectUrl;
      audioHost.objectUrl = loaded.objectUrl;
      pendingSeekRef.current = startAt > 0 ? startAt : null;
      audio.src = loaded.src;
      applyTrackVolume(next.id);
      trackRef.current = next;
      audioHost.track = next;
      setTrack(next);
      setCurrent(startAt);
      setDuration(0);
    },
    [applyTrackVolume, releaseSrc],
  );

  const playTrack = useCallback(
    async (next: AudioTrack, playlist: AudioTrack[], nextMemoryId: string, startAt = 0) => {
      playlistRef.current = playlist.length > 0 ? playlist : [next];
      audioHost.playlist = playlistRef.current;
      memoryIdRef.current = nextMemoryId;
      audioHost.memoryId = nextMemoryId;
      setMemoryId(nextMemoryId);
      const audio = audioRef.current;
      if (!audio) return;
      if (trackRef.current?.id !== next.id) {
        await loadTrack(next, startAt);
      } else if (startAt > 0) {
        audio.currentTime = startAt;
        setCurrent(startAt);
      }
      applyTrackVolume(next.id);
      try {
        await audio.play();
        setPlaying(true);
      } catch {
        setPlaying(false);
      }
    },
    [applyTrackVolume, loadTrack],
  );

  const toggle = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    if (audio.paused) {
      try {
        await audio.play();
        setPlaying(true);
      } catch {
        setPlaying(false);
      }
      return;
    }
    audio.pause();
    setPlaying(false);
  }, []);

  const toggleTrack = useCallback(
    async (next: AudioTrack, playlist: AudioTrack[], nextMemoryId: string) => {
      if (trackRef.current?.id === next.id) {
        playlistRef.current = playlist.length > 0 ? playlist : [next];
        audioHost.playlist = playlistRef.current;
        memoryIdRef.current = nextMemoryId;
        audioHost.memoryId = nextMemoryId;
        setMemoryId(nextMemoryId);
        await toggle();
        return;
      }
      await playTrack(next, playlist, nextMemoryId);
    },
    [playTrack, toggle],
  );

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = time;
    setCurrent(time);
  }, []);

  const setTrackVolume = useCallback(
    (fileId: string, volume: number) => {
      const clamped = Math.min(1, Math.max(0, volume));
      writeTrackVolume(fileId, clamped);
      setVolumes((prev) => ({ ...prev, [fileId]: clamped }));
      if (trackRef.current?.id === fileId) applyTrackVolume(fileId);
    },
    [applyTrackVolume],
  );

  const playIndex = useCallback(
    async (index: number) => {
      const playlist = playlistRef.current;
      const nextMemoryId = memoryIdRef.current;
      if (!nextMemoryId || playlist.length === 0) return;
      const wrapped = (index + playlist.length) % playlist.length;
      const next = playlist[wrapped];
      if (!next) return;
      await playTrack(next, playlist, nextMemoryId);
    },
    [playTrack],
  );

  const next = useCallback(() => {
    const playlist = playlistRef.current;
    const currentId = trackRef.current?.id;
    const index = playlist.findIndex((item) => item.id === currentId);
    void playIndex(index < 0 ? 0 : index + 1);
  }, [playIndex]);

  const prev = useCallback(() => {
    const playlist = playlistRef.current;
    const currentId = trackRef.current?.id;
    const index = playlist.findIndex((item) => item.id === currentId);
    void playIndex(index < 0 ? 0 : index - 1);
  }, [playIndex]);

  const dismiss = useCallback(() => {
    const audio = audioRef.current;
    audio?.pause();
    releaseSrc();
    if (audio) audio.removeAttribute("src");
    trackRef.current = null;
    audioHost.track = null;
    memoryIdRef.current = null;
    audioHost.memoryId = null;
    playlistRef.current = [];
    audioHost.playlist = [];
    setTrack(null);
    setMemoryId(null);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
  }, [releaseSrc]);

  const syncPlaylist = useCallback((nextMemoryId: string, playlist: AudioTrack[], ready: boolean) => {
    if (!ready) return;
    if (memoryIdRef.current !== nextMemoryId) return;
    playlistRef.current = playlist;
    audioHost.playlist = playlist;
    const currentId = trackRef.current?.id;
    if (!currentId) return;
    if (playlist.some((item) => item.id === currentId)) return;
    const audio = audioRef.current;
    audio?.pause();
    releaseSrc();
    if (audio) audio.removeAttribute("src");
    trackRef.current = null;
    audioHost.track = null;
    setTrack(null);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
  }, [releaseSrc]);

  useEffect(() => {
    const audio = audioRef.current ?? getPlayerAudio();
    audioRef.current = audio;
    const onTime = () => setCurrent(audio.currentTime || 0);
    const onMeta = () => {
      const nextDuration = audio.duration || 0;
      setDuration(nextDuration);
      if (trackRef.current) rememberAudioDuration(trackRef.current.id, nextDuration);
      const pending = pendingSeekRef.current;
      if (pending != null) {
        audio.currentTime = pending;
        setCurrent(pending);
        pendingSeekRef.current = null;
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      const playlist = playlistRef.current;
      const currentId = trackRef.current?.id;
      const index = playlist.findIndex((item) => item.id === currentId);
      if (index >= 0 && index < playlist.length - 1) {
        void playIndex(index + 1);
        return;
      }
      setPlaying(false);
      setCurrent(0);
      audio.currentTime = 0;
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    if (trackRef.current && audio.duration) {
      setDuration(audio.duration);
      rememberAudioDuration(trackRef.current.id, audio.duration);
    }
    setPlaying(!audio.paused && Boolean(trackRef.current));
    setCurrent(audio.currentTime || 0);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
    };
  }, [playIndex]);

  const value = useMemo(
    () => ({
      track,
      memoryId,
      playing,
      current,
      duration,
      volumeOf,
      playTrack,
      toggleTrack,
      toggle,
      seek,
      setTrackVolume,
      syncPlaylist,
      dismiss,
      next,
      prev,
    }),
    [
      track,
      memoryId,
      playing,
      current,
      duration,
      volumeOf,
      playTrack,
      toggleTrack,
      toggle,
      seek,
      setTrackVolume,
      syncPlaylist,
      dismiss,
      next,
      prev,
    ],
  );

  return (
    <AudioPlayerContext.Provider value={value}>
      {children}
    </AudioPlayerContext.Provider>
  );
}

function playerBounds(width: number, height: number) {
  const title = document.querySelector(".title-bar");
  const nav = document.querySelector(".side-nav");
  const titleBottom = title instanceof HTMLElement ? title.getBoundingClientRect().bottom : 36;
  const navRight =
    nav instanceof HTMLElement && nav.getBoundingClientRect().width > 1
      ? nav.getBoundingClientRect().right
      : 0;
  const pad = 8;
  return {
    minX: navRight + pad,
    minY: titleBottom + pad,
    maxX: Math.max(navRight + pad, window.innerWidth - width - pad),
    maxY: Math.max(titleBottom + pad, window.innerHeight - height - pad),
  };
}

function clampPlayerPos(x: number, y: number, width: number, height: number) {
  const bounds = playerBounds(width, height);
  return {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, y)),
  };
}

export function NowPlaying() {
  const t = useT();
  const player = useAudioPlayer();
  const modalRef = useRef<HTMLDivElement>(null);
  const volumeWrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [volumeUp, setVolumeUp] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const trackId = player.track?.id ?? "";
  const volume = trackId ? player.volumeOf(trackId) : 1;
  const muted = volume <= 0;

  useLayoutEffect(() => {
    if (!pos) return;
    const modal = modalRef.current;
    if (!modal) return;
    const next = clampPlayerPos(pos.x, pos.y, modal.offsetWidth, modal.offsetHeight);
    if (next.x !== pos.x || next.y !== pos.y) setPos(next);
  }, [pos]);

  useEffect(() => {
    function onResize() {
      setPos((prev) => {
        if (!prev) return prev;
        const modal = modalRef.current;
        if (!modal) return prev;
        return clampPlayerPos(prev.x, prev.y, modal.offsetWidth, modal.offsetHeight);
      });
    }
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!volumeOpen) return;
    function onDown(event: MouseEvent) {
      if (volumeWrapRef.current?.contains(event.target as Node)) return;
      setVolumeOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setVolumeOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [volumeOpen]);

  if (!player.track) return null;

  function applyVolume(next: number) {
    if (!trackId) return;
    player.setTrackVolume(trackId, next);
  }

  function volumeFromPointer(clientY: number, track: HTMLElement) {
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    applyVolume(1 - (clientY - rect.top) / rect.height);
  }

  function startDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    if (event.button !== 0) return;
    const modal = modalRef.current;
    if (!modal) return;
    const rect = modal.getBoundingClientRect();
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    const drag = dragRef.current;
    const modal = modalRef.current;
    if (!drag || !modal) return;
    setPos(
      clampPlayerPos(
        event.clientX - drag.dx,
        event.clientY - drag.dy,
        modal.offsetWidth,
        modal.offsetHeight,
      ),
    );
  }

  function stopDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function placeVolume() {
    const modal = modalRef.current;
    if (!modal) return;
    const rect = modal.getBoundingClientRect();
    setVolumeUp(window.innerHeight - rect.bottom < 112);
  }

  return (
    <div
      ref={modalRef}
      className="now-playing-modal"
      style={pos ? { left: pos.x, top: pos.y, right: "auto" } : undefined}
    >
      <div className="now-playing-row">
        <button
          type="button"
          className="now-playing-btn"
          title={t("player.prev")}
          aria-label={t("player.prev")}
          onClick={player.prev}
        >
          <IconSkipBack />
        </button>
        <button
          type="button"
          className="now-playing-btn"
          title={player.playing ? t("player.pause") : t("player.play")}
          aria-label={player.playing ? t("player.pause") : t("player.play")}
          onClick={() => void player.toggle()}
        >
          {player.playing ? <IconPause /> : <IconPlay />}
        </button>
        <button
          type="button"
          className="now-playing-btn"
          title={t("player.next")}
          aria-label={t("player.next")}
          onClick={player.next}
        >
          <IconSkipForward />
        </button>
        <span
          className="now-playing-name"
          title={player.track.name}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
        >
          {player.track.name}
        </span>
        <div
          ref={volumeWrapRef}
          className={`now-playing-volume${volumeOpen ? " is-open" : ""}`}
        >
          {volumeOpen ? (
            <div className={`now-playing-volume-pop${volumeUp ? " is-up" : ""}`}>
              <div
                className="now-playing-volume-track"
                role="slider"
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(volume * 100)}
                tabIndex={0}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  volumeFromPointer(event.clientY, event.currentTarget);
                }}
                onPointerMove={(event) => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                  volumeFromPointer(event.clientY, event.currentTarget);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    applyVolume(volume + 0.05);
                  }
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    applyVolume(volume - 0.05);
                  }
                }}
              >
                <div
                  className="now-playing-volume-fill"
                  style={{ height: `${volume * 100}%` }}
                />
                <div
                  className="now-playing-volume-thumb"
                  style={{ bottom: `${volume * 100}%` }}
                />
              </div>
            </div>
          ) : null}
          <button
            type="button"
            className="now-playing-btn"
            aria-label="Volume"
            aria-expanded={volumeOpen}
            onClick={() => {
              placeVolume();
              setVolumeOpen((open) => !open);
            }}
          >
            {muted ? <IconVolumeMute /> : <IconVolume />}
          </button>
        </div>
        <button
          type="button"
          className="now-playing-btn now-playing-close"
          title={t("player.close")}
          aria-label={t("player.close")}
          onClick={player.dismiss}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 3l6 6M9 3L3 9" />
          </svg>
        </button>
      </div>
    </div>
  );
}
