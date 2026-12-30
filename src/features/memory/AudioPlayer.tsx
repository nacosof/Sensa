import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  next: () => void;
  prev: () => void;
};

const AudioPlayerContext = createContext<AudioPlayerValue | null>(null);

export function useAudioPlayer() {
  const value = useContext(AudioPlayerContext);
  if (!value) throw new Error("AudioPlayerProvider");
  return value;
}

export function AudioPlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const playlistRef = useRef<AudioTrack[]>([]);
  const trackRef = useRef<AudioTrack | null>(null);
  const memoryIdRef = useRef<string | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [memoryId, setMemoryId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volumes, setVolumes] = useState<Record<string, number>>({});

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
    }
  }, []);

  const loadTrack = useCallback(
    async (next: AudioTrack, startAt = 0) => {
      const audio = audioRef.current;
      if (!audio) return;
      releaseSrc();
      const loaded = await loadAudioSrc(next.id, next.mime);
      objectUrlRef.current = loaded.objectUrl;
      pendingSeekRef.current = startAt > 0 ? startAt : null;
      audio.src = loaded.src;
      applyTrackVolume(next.id);
      trackRef.current = next;
      setTrack(next);
      setCurrent(startAt);
      setDuration(0);
    },
    [applyTrackVolume, releaseSrc],
  );

  const playTrack = useCallback(
    async (next: AudioTrack, playlist: AudioTrack[], nextMemoryId: string, startAt = 0) => {
      playlistRef.current = playlist.length > 0 ? playlist : [next];
      memoryIdRef.current = nextMemoryId;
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
        memoryIdRef.current = nextMemoryId;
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

  const syncPlaylist = useCallback((nextMemoryId: string, playlist: AudioTrack[], ready: boolean) => {
    if (!ready) return;
    if (memoryIdRef.current !== nextMemoryId) return;
    playlistRef.current = playlist;
    const currentId = trackRef.current?.id;
    if (!currentId) return;
    if (playlist.some((item) => item.id === currentId)) return;
    const audio = audioRef.current;
    audio?.pause();
    releaseSrc();
    if (audio) audio.removeAttribute("src");
    trackRef.current = null;
    setTrack(null);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
  }, [releaseSrc]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setCurrent(audio.currentTime || 0);
    const onMeta = () => {
      setDuration(audio.duration || 0);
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
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
      releaseSrc();
    };
  }, [playIndex, releaseSrc]);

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
      next,
      prev,
    ],
  );

  return (
    <AudioPlayerContext.Provider value={value}>
      {children}
      <audio ref={audioRef} className="app-audio-player" preload="auto" />
    </AudioPlayerContext.Provider>
  );
}

export function NowPlaying() {
  const t = useT();
  const player = useAudioPlayer();
  const volumeWrapRef = useRef<HTMLDivElement>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const trackId = player.track?.id ?? "";
  const volume = trackId ? player.volumeOf(trackId) : 1;
  const muted = volume <= 0;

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

  return (
    <div className="now-playing-modal">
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
        <span className="now-playing-name" title={player.track.name}>
          {player.track.name}
        </span>
        <div
          ref={volumeWrapRef}
          className={`now-playing-volume${volumeOpen ? " is-open" : ""}`}
        >
          {volumeOpen ? (
            <div className="now-playing-volume-pop">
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
            onClick={() => setVolumeOpen((open) => !open)}
          >
            {muted ? <IconVolumeMute /> : <IconVolume />}
          </button>
        </div>
      </div>
    </div>
  );
}
