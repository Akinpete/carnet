// Listening practice (M7), after Listening.dc.html: a real speaker saying one
// short sentence with a word you read on sight but have never passed by ear.
// Write what you hear, then the words: what you caught, what you missed. The
// sentence is shown only after you answer. Two replays, at 0.75× or 1×.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { ListeningAnswer, ListeningView } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { ApiError } from "../lib/api.ts";
import { useStartChat } from "../lib/ask.ts";
import { useAnswerListening, useRevealWord, useStartListening } from "../lib/skills.ts";
import p from "../session/Player.module.css";
import s from "./Listening.module.css";

const Thread = lazy(() => import("../ask/Thread.tsx").then((m) => ({ default: m.Thread })));

const REPLAYS = 2;
const SOURCE_NAMES = { tatoeba: "Tatoeba", common_voice: "Common Voice" } as const;

export default function Listening() {
  const navigate = useNavigate();
  const start = useStartListening();
  const reveal = useRevealWord();
  const answer = useAnswerListening();
  const startChat = useStartChat();
  const [view, setView] = useState<ListeningView | null>(null);
  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const [plays, setPlays] = useState(0);
  const [rate, setRate] = useState(0.75);
  const [revealed, setRevealed] = useState<string[]>([]);
  const [result, setResult] = useState<ListeningAnswer | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [heard, setHeard] = useState(0);
  const [done, setDone] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const shownAt = useRef(Date.now());
  const started = useRef(false);

  const begin = () => {
    setView(null);
    setIndex(0);
    setDone(false);
    setHeard(0);
    fresh();
    start.mutate(undefined, { onSuccess: setView });
  };

  const fresh = () => {
    setText("");
    setPlays(0);
    setRevealed([]);
    setResult(null);
    shownAt.current = Date.now();
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (asking) {
    return (
      <div className={p.player}>
        <Suspense fallback={null}>
          <Thread chatId={asking} onBack={() => setAsking(null)} />
        </Suspense>
      </div>
    );
  }

  if (start.isError) {
    const message = start.error instanceof ApiError ? start.error.message : "Couldn't find recordings just now.";
    return (
      <div className={p.player}>
        <div className={p.centre}>
          <p className={p.doneTitle}>{message}</p>
          <Button variant="ink" block onClick={() => navigate("/review/session?slot=skill&skill=listening")}>
            Practise listening with cards instead
          </Button>
          <Button variant="secondary" block onClick={() => navigate("/review?view=skills")}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className={p.player} aria-busy="true">
        <div className={p.centre}>
          <p className={p.mono}>Finding recordings of your words…</p>
        </div>
      </div>
    );
  }

  const total = view.clips.length;

  if (done) {
    return (
      <div className={p.player}>
        <div className={p.centre}>
          <p className={p.doneTitle}>
            You caught {heard} of {total}.
          </p>
          <p className={p.doneBody}>The words you missed come back in listening practice until you hear them.</p>
          <Button variant="ink" block onClick={begin}>
            More listening
          </Button>
          <Button variant="secondary" block onClick={() => navigate("/review?view=skills")}>
            Back to Review
          </Button>
        </div>
      </div>
    );
  }

  const clip = view.clips[index]!;
  const left = Math.max(0, REPLAYS + 1 - plays);

  const play = () => {
    const a = audio.current;
    if (!a || (plays > REPLAYS && !result)) return;
    a.currentTime = 0;
    a.playbackRate = rate;
    void a.play();
    if (!result) setPlays((n) => n + 1);
  };

  const check = () => {
    if (answer.isPending || result) return;
    answer.mutate(
      { sessionId: view.sessionId, wordId: clip.wordId, text, latencyMs: Date.now() - shownAt.current },
      {
        onSuccess: (r) => {
          setResult(r);
          if (r.heard && !r.revealed) setHeard((n) => n + 1);
        },
      },
    );
  };

  const next = () => {
    if (index + 1 >= total) {
      setDone(true);
      return;
    }
    setIndex((i) => i + 1);
    fresh();
  };

  const showWord = () =>
    reveal.mutate({ sessionId: view.sessionId, wordId: clip.wordId }, { onSuccess: (r) => setRevealed(r.revealed) });

  const ask = () => startChat.mutate({ sessionId: view.sessionId, wordId: clip.wordId }, { onSuccess: (c) => setAsking(c.id) });

  return (
    <div className={p.player}>
      <div className={s.top}>
        <button type="button" className={p.close} onClick={() => navigate("/review?view=skills")}>
          Close
        </button>
        <div className={s.titles}>
          <p className={s.title}>Listening</p>
          <p className={p.monoSmall}>{clip.reason === "never_heard" ? "Words you read but have never heard" : "Words you have read"}</p>
        </div>
        <span className={`${p.mono} ${s.count}`}>
          {index + 1} of {total}
        </span>
      </div>

      <div className={s.steps} aria-hidden="true">
        <span className={s.step}>
          <span className={s.stepBar} data-on="true" />
          <span className={result ? s.stepLabelDone : s.stepLabelOn}>Write what you hear</span>
        </span>
        <span className={s.step}>
          <span className={s.stepBar} data-on={result ? "true" : "false"} />
          <span className={result ? s.stepLabelOn : s.stepLabel}>The words</span>
        </span>
      </div>

      <main className={s.main}>
        <section className={s.clip} aria-label="The recording">
          <div className={s.clipHead}>
            <span className={p.monoSmall}>
              {SOURCE_NAMES[clip.source]} · {clip.licence}
            </span>
            <span className={`${p.monoSmall} ${s.count}`}>{clip.words} words</span>
          </div>
          <div className={s.player}>
            <button type="button" className={s.play} onClick={play} disabled={plays > REPLAYS && !result} aria-label="Play the sentence">
              <svg width="17" height="19" viewBox="0 0 14 16" fill="none" aria-hidden="true">
                <path d="M3 2.2 12 8l-9 5.8V2.2Z" fill="currentColor" />
              </svg>
            </button>
            <div className={s.rates} role="group" aria-label="Speed">
              {[0.75, 1].map((r) => (
                <button key={r} type="button" className={rate === r ? s.rateOn : s.rate} aria-pressed={rate === r} onClick={() => setRate(r)}>
                  {r}×
                </button>
              ))}
            </div>
            <span className={p.monoSmall}>{result ? "Replay freely" : plays === 0 ? "Play to start" : `Replay ×${Math.max(0, left)}`}</span>
          </div>
          <audio ref={audio} src={`/api/skills/clips/${clip.clipId}/audio`} preload="auto" />
          <p className={s.credit}>
            Recorded by{" "}
            {clip.attributionUrl ? (
              <a href={clip.attributionUrl} target="_blank" rel="noreferrer noopener">
                {clip.author}
              </a>
            ) : (
              clip.author
            )}
          </p>
        </section>

        {result ? (
          <section aria-live="polite" className={s.result}>
            <p className={s.sentence} lang="fr">
              {result.words.map((w, i) => (
                <span key={i}>
                  {i > 0 ? " " : ""}
                  <span className={w.word.toLowerCase() === result.form.toLowerCase() ? s.target : w.heard ? s.caught : s.missed}>
                    {w.word}
                    {w.heard ? null : <span className={s.hidden}> (missed)</span>}
                  </span>
                </span>
              ))}
            </p>
            <p className={s.legend}>Dotted: words you didn't write.</p>
            <p className={result.heard && !result.revealed ? s.good : s.amber}>
              {result.heard
                ? result.revealed
                  ? `You wrote « ${result.form} », but only once it was shown.`
                  : result.accent
                    ? `You heard « ${result.form} ». Mind the accent.`
                    : `You heard « ${result.form} ».`
                : `You didn't catch « ${result.form} ». Listen once more with the sentence in front of you.`}
            </p>
            <p className={p.monoSmall}>{result.practice ? "Practice · your schedule hasn't moved" : `Back in ${result.next.intervalDays} days`}</p>
          </section>
        ) : (
          <div className={s.write}>
            <label htmlFor="heard" className={s.prompt}>
              Write what you hear.
            </label>
            <textarea id="heard" className={s.field} lang="fr" rows={3} value={text} spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} />
            <div className={s.under}>
              <button type="button" className={s.reveal} onClick={showWord} disabled={reveal.isPending}>
                Reveal one word
              </button>
              {revealed.length > 0 ? (
                <span className={s.revealed} lang="fr">
                  {revealed.join(" ")} …
                </span>
              ) : null}
            </div>
          </div>
        )}
        {answer.isError ? (
          <p className={s.error} role="alert">
            {answer.error instanceof ApiError ? answer.error.message : "Couldn't check that just now."}
          </p>
        ) : null}
      </main>

      {result ? null : (
        <p className={s.why}>
          Picked because it contains{" "}
          <span lang="fr" className={s.whyWord}>
            {clip.lemma}
          </span>
          {clip.reason === "never_heard" ? " — a word you read on sight but have never heard spoken." : "."}
        </p>
      )}

      <div className={s.actions}>
        {result ? (
          <>
            <Button variant="secondary" onClick={ask} disabled={startChat.isPending}>
              Ask AI
            </Button>
            <Button variant="ink" block onClick={next}>
              {index + 1 >= total ? "Finish" : "Next"}
            </Button>
          </>
        ) : (
          <Button variant="ink" block onClick={check} disabled={answer.isPending || plays === 0}>
            {answer.isPending ? "Checking…" : "Check"}
          </Button>
        )}
      </div>
    </div>
  );
}
