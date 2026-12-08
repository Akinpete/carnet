// Word audio in the player. Each clip is fetched once per session and played
// from memory; the browser's HTTP cache keeps it across sessions (the server
// marks clips immutable for 30 days). Not the service worker: iOS asks for
// audio in byte ranges, which cached service-worker responses handle badly.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import s from "./Player.module.css";

type Sound = {
  /** Fetch a word's clip ahead of time (the next card's, while answering this one). */
  preload: (wordId: string) => void;
  /** Play it. Resolves false when the browser wants a tap first, or there's no audio. */
  play: (wordId: string) => Promise<boolean>;
  /** Words with no audio on this server (no voice configured, or it failed). */
  silent: ReadonlySet<string>;
  playing: string | null;
};

const SoundContext = createContext<Sound | null>(null);

export function SoundProvider({ children }: { children: ReactNode }) {
  const clips = useRef(new Map<string, Promise<string | null>>());
  const element = useRef<HTMLAudioElement | null>(null);
  const [silent, setSilent] = useState<ReadonlySet<string>>(new Set());
  const [playing, setPlaying] = useState<string | null>(null);

  const load = useCallback((wordId: string) => {
    let clip = clips.current.get(wordId);
    if (!clip) {
      // "wrd_x" is the word; "wrd_x/example" its example sentence.
      const path = wordId.split("/").map(encodeURIComponent).join("/");
      clip = fetch(`/api/audio/${path}`, { credentials: "same-origin" })
        .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
        .catch(() => null);
      clips.current.set(wordId, clip);
      void clip.then((url) => {
        if (url) return;
        clips.current.delete(wordId); // a failure may be temporary: try again next time
        setSilent((current) => new Set(current).add(wordId));
      });
    }
    return clip;
  }, []);

  const play = useCallback(
    async (wordId: string) => {
      const url = await load(wordId);
      if (!url) return false;
      // One element for the whole session: once a tap has unlocked it, iOS lets later clips play by themselves.
      const audio = (element.current ??= new Audio());
      audio.onended = () => setPlaying(null);
      audio.src = url;
      try {
        await audio.play();
        setPlaying(wordId);
        return true;
      } catch {
        setPlaying(null);
        return false;
      }
    },
    [load],
  );

  const value = useMemo<Sound>(() => ({ preload: (id) => void load(id), play, silent, playing }), [load, play, silent, playing]);
  return <SoundContext.Provider value={value}>{children}</SoundContext.Provider>;
}

export function useSound(): Sound {
  const sound = useContext(SoundContext);
  if (!sound) throw new Error("useSound needs a <SoundProvider> above it");
  return sound;
}

/** The play button. Shows "Tap to listen" when the browser blocked an automatic play. */
export function ListenButton({
  wordId,
  label = "Listen",
  blocked = false,
  big = false,
}: {
  wordId: string;
  label?: string;
  blocked?: boolean;
  /** The listening card's main control. */
  big?: boolean;
}) {
  const sound = useSound();
  if (sound.silent.has(wordId)) return null;
  const on = sound.playing === wordId;
  return (
    <button
      type="button"
      className={`${s.listen} ${big ? s.listenBig : ""} ${blocked && !on ? s.listenAsk : ""}`}
      onClick={() => void sound.play(wordId)}
      aria-label={`${label}${on ? " (playing)" : ""}`}
      aria-keyshortcuts="Space"
    >
      <svg width={big ? 22 : 15} height={big ? 22 : 15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8.5 2.5 5 5.5H2.5v5H5l3.5 3v-11Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M11 5.5a3.5 3.5 0 0 1 0 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <span>{blocked && !on ? "Tap to listen" : on ? "Playing" : label}</span>
    </button>
  );
}
