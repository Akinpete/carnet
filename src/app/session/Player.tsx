// The card player: full screen, no tab bar, one exit ("Close"). Rungs 1–2
// are graded on the device for instant feedback; the server's grade is the
// record and reconciles if it ever disagrees. An answer that fails to save
// is retried and never stops the session. Rung 3 is judged by the model and
// is never optimistic: it shows "Checking…" until the grade arrives.
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { contrastChoice, gradeLocally, isLocal, stripAccents, type Card, type LocalAnswer, type LocalResult } from "../../shared/cards.ts";
import type { AnswerResult, SessionView } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { AskIcon } from "../components/icons.tsx";
import { Sheet } from "../components/Sheet.tsx";
import { useToast } from "../components/Toast.tsx";
import { ApiError } from "../lib/api.ts";
import { typeAccents } from "../lib/journal.ts";
import { posLabel } from "../lib/labels.ts";
import { useStartChat } from "../lib/ask.ts";
import { isPlaySlot, useAnswer, useCompleteSession, useStartSession } from "../lib/review.ts";
import { Correction } from "./Correction.tsx";
import { Pass } from "./Pass.tsx";
import s from "./Player.module.css";
import { ListenButton, SoundProvider, useSound } from "./sound.tsx";
import { ProductionView, type SpokenAnswer } from "./Speaking.tsx";
import { isSkill, SKILL_NAMES } from "../../shared/skills.ts";

const PASS_ADVANCE_MS = 600;

// Ask (M6) opens over the session, so the card is still there to come back to.
const Thread = lazy(() => import("../ask/Thread.tsx").then((m) => ({ default: m.Thread })));

/** Asks about the card on screen; null when there's nothing answered to ask about. */
const AskAbout = createContext<{ ask: () => void; busy: boolean } | null>(null);

/** "Ask about this", under quick verdicts. */
function AskAboutLink() {
  const about = useContext(AskAbout);
  if (!about) return null;
  return (
    <button type="button" className={s.askAbout} onClick={about.ask} disabled={about.busy}>
      <AskIcon />
      {about.busy ? "Opening…" : "Ask about this"}
    </button>
  );
}

type Shown = LocalResult & {
  chosen: number | null;
  judged?: AnswerResult["judged"];
  /** Model-graded cards: the whole result, and what the learner gave. */
  result?: AnswerResult;
  given?: string;
};

/** Model-graded answers that weren't simply right get the correction slide. */
const needsCorrection = (shown: Shown) => !!shown.result && (!shown.result.correct || !!shown.result.judged?.close);
/** Simply right on a model-graded card: the pass screen. */
const isCleanPass = (shown: Shown) => !!shown.result?.judged && shown.result.correct && !shown.result.judged.close;

type Given = LocalAnswer | (SpokenAnswer & { text: string }) | { skipped: true };

export default function Player() {
  return (
    <SoundProvider>
      <Session />
    </SoundProvider>
  );
}

function Session() {
  const navigate = useNavigate();
  const sound = useSound();
  const [autoBlocked, setAutoBlocked] = useState(false);
  const [params] = useSearchParams();
  const requested = params.get("slot");
  const slot = isPlaySlot(requested) ? requested : "morning";
  const practice = slot === "practice";
  const drill = slot === "grammar";
  const requestedSkill = params.get("skill");
  const skill = slot === "skill" && isSkill(requestedSkill) ? requestedSkill : null;
  const toast = useToast();
  const start = useStartSession();
  const answer = useAnswer();
  const complete = useCompleteSession();
  const startChat = useStartChat();
  const [asking, setAsking] = useState<string | null>(null);
  /** The card whose chat was opened: back on its result, nothing moves on by itself. */
  const [askedAbout, setAskedAbout] = useState<string | null>(null);

  const [session, setSession] = useState<SessionView | null>(null);
  const [index, setIndex] = useState(0);
  // A ref, not state: the auto-advance timer must read the latest count.
  const correctCount = useRef(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [finished, setFinished] = useState<{ correct: number; total: number } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [judging, setJudging] = useState(false);
  const [judgeError, setJudgeError] = useState<string | null>(null);
  const shownAt = useRef(Date.now());
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const started = useRef(false);

  const finish = useCallback(
    (s: SessionView) => {
      setFinished({ correct: correctCount.current, total: s.cards.length });
      complete.mutate(s.id);
    },
    [complete],
  );

  // Open (or resume) today's session once.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    start.mutate({ slot, skill }, {
      onSuccess: (s) => {
        setSession(s);
        const done = new Set(s.answered.map((a) => a.wordId));
        const resumeAt = s.cards.findIndex((c) => !done.has(c.wordId));
        correctCount.current = s.answered.filter((a) => a.correct).length;
        if (resumeAt === -1) finish(s);
        else setIndex(resumeAt);
        shownAt.current = Date.now();
      },
    });
  }, [start, finish, slot, skill]);

  useEffect(() => () => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
  }, []);

  const card: Card | undefined = session?.cards[index];
  const nextCard: Card | undefined = session?.cards[index + 1];

  // Audio: the French plays once when a recognition card opens; the next card's clip loads meanwhile.
  useEffect(() => {
    if (!card) return;
    setAutoBlocked(false);
    const clipOf = (c: Card) => (c.type === "listening" ? `${c.wordId}/example` : c.wordId);
    sound.preload(clipOf(card));
    if (nextCard) sound.preload(clipOf(nextCard));
    if (card.type === "recognition" || card.type === "listening") {
      const clip = card.type === "listening" ? `${card.wordId}/example` : card.wordId;
      void sound.play(clip).then((played) => setAutoBlocked(!played));
    }
  }, [card?.wordId]);

  // Space replays the word, except while typing.
  useEffect(() => {
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || (e.target instanceof HTMLElement && e.target.closest("input, textarea, button"))) return;
      if ((card.type === "recall" || card.type === "fill") && !shown) return; // the French is the answer
      e.preventDefault();
      void sound.play(card.type === "listening" ? `${card.wordId}/example` : card.wordId);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card, shown, sound]);

  const advance = useCallback(() => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    if (!session) return;
    setShown(null);
    setJudgeError(null);
    if (index + 1 >= session.cards.length) finish(session);
    else {
      setIndex(index + 1);
      shownAt.current = Date.now();
    }
  }, [session, index, finish]);

  /** Rungs 3–4: wait for the model's judgement. A failure keeps the answer, to try again. */
  const submitJudged = (given: Given) => {
    if (!session || !card || shown || judging) return;
    setJudging(true);
    setJudgeError(null);
    answer.mutate(
      { sessionId: session.id, wordId: card.wordId, latencyMs: Date.now() - shownAt.current, idempotencyKey: crypto.randomUUID(), ...given },
      {
        onSuccess: (server) => {
          if (server.stageUp) toast("Stage passed. The next one is open in Grammar.");
          if ("skipped" in given) return advance(); // skipping isn't a mistake to correct
          if (server.correct) correctCount.current += 1;
          setShown({
            correct: server.correct,
            expected: server.expected,
            accentSlip: false,
            chosen: null,
            judged: server.judged,
            result: server,
            given: "text" in given ? given.text : "dontKnow" in given ? "I don't know" : "",
          });
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === "already_answered") return advance();
          setJudgeError(err instanceof ApiError ? err.message : "Couldn't check that answer just now. Try again.");
        },
        onSettled: () => setJudging(false),
      },
    );
  };

  const submit = (given: LocalAnswer) => {
    if (!session || !card || shown) return;
    if (!isLocal(card)) return submitJudged(given);
    const local = gradeLocally(card, given);
    setShown({ ...local, chosen: "choice" in given ? given.choice : null });
    if (local.correct) correctCount.current += 1;

    answer.mutate(
      { sessionId: session.id, wordId: card.wordId, latencyMs: Date.now() - shownAt.current, idempotencyKey: crypto.randomUUID(), ...given },
      {
        onSuccess: (server) => {
          // The server's grade is the record. If it disagrees, show and count its result.
          if (server.correct !== local.correct) {
            correctCount.current += server.correct ? 1 : -1;
            setShown((current) => (current ? { ...current, correct: server.correct, accentSlip: server.accentSlip } : current));
          }
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === "already_answered") return;
          toast("Couldn't save that answer. It will count from your next session.");
        },
      },
    );

    // A clean pass moves on by itself, unless there's a note worth reading.
    if (local.correct && !local.accentSlip && !local.formSlip && !card.usageNote) {
      advanceTimer.current = setTimeout(advance, PASS_ADVANCE_MS);
    }
  };

  /** Opens (or reopens) the chat about the answered card. The card stays underneath. */
  const askAbout = (wordId: string) => {
    if (!session || startChat.isPending) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    startChat.mutate(
      { sessionId: session.id, wordId },
      {
        onSuccess: ({ id }) => {
          setAskedAbout(wordId);
          setAsking(id);
        },
        onError: (err) => toast(err instanceof ApiError ? err.message : "Couldn't open Ask just now."),
      },
    );
  };

  const close = () => {
    const left = session ? session.cards.length - index - (shown ? 1 : 0) : 0;
    if (left > 0 && !finished) setConfirmClose(true);
    else navigate("/review");
  };

  if (start.isError) {
    const message = start.error instanceof ApiError ? start.error.message : "Couldn't open today's session.";
    return (
      <div className={s.player}>
        <div className={s.centre}>
          <p className={s.doneTitle}>{message}</p>
          <Button variant="secondary" onClick={() => navigate("/review")}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (finished) {
    return (
      <div className={s.player}>
        <div className={s.centre}>
          <p className={s.mono}>{drill ? "Drill done" : practice ? "Practice done" : skill ? `${SKILL_NAMES[skill]} done` : "Session done"}</p>
          <h1 className={s.doneTitle}>
            {finished.correct} of {finished.total} right.
          </h1>
          <p className={s.doneLine}>
            {drill
              ? "Right sentences count toward the stage's gate; grammar slips count against it. Your words' schedule didn't move."
              : practice
                ? "Practice doesn't change when words come back. Your sessions still decide that."
                : skill
                  ? "Words that were due moved on as in any session. The others were practice: their schedule didn't move."
                  : "Words you add later today can go into another session. The rest come back when they're due."}
          </p>
          <Button variant="ink" block onClick={() => navigate(drill ? "/grammar" : skill ? "/review?view=skills" : "/review")}>
            {drill ? "Back to Grammar" : "Back to Review"}
          </Button>
        </div>
      </div>
    );
  }

  if (!session || !card) return <div className={s.player} aria-busy="true" />;

  const progress = `${drill ? "Grammar" : practice ? "Practice" : skill ? SKILL_NAMES[skill] : "Today"} · ${index + 1} of ${session.cards.length}`;

  if (asking) {
    return (
      <div className={s.player}>
        <Suspense fallback={null}>
          <Thread chatId={asking} onBack={() => setAsking(null)} />
        </Suspense>
      </div>
    );
  }

  const about = shown ? { ask: () => askAbout(card.wordId), busy: startChat.isPending } : null;

  if (shown && shown.result && isCleanPass(shown) && (card.type === "comprehension" || card.type === "listening" || card.type === "production" || card.type === "inflection")) {
    return (
      <div className={`${s.player} ${s.passGround}`}>
        <Pass
          key={card.wordId}
          card={card}
          answer={shown.given ?? ""}
          result={shown.result}
          progress={progress}
          onNext={advance}
          onAsk={() => askAbout(card.wordId)}
          asking={startChat.isPending}
          countdown={askedAbout !== card.wordId}
        />
      </div>
    );
  }

  if (
    shown &&
    needsCorrection(shown) &&
    shown.result &&
    (card.type === "comprehension" || card.type === "listening" || card.type === "production" || card.type === "inflection")
  ) {
    return (
      <div className={`${s.player} ${s.warm}`}>
        <Correction
          card={card}
          answer={shown.given ?? ""}
          result={shown.result}
          sessionId={session.id}
          progress={progress}
          onContinue={advance}
          onAsk={() => askAbout(card.wordId)}
          asking={startChat.isPending}
        />
      </div>
    );
  }

  return (
    <AskAbout.Provider value={about}>
    <div className={`${s.player} ${card.type === "production" || card.type === "inflection" ? s.dark : ""}`}>
      <div className={s.top}>
        <div className={s.topRow}>
          <button type="button" className={s.close} onClick={close}>
            Close
          </button>
          <span className={s.mono}>
            {progress}
          </span>
        </div>
        <div
          className={s.progress}
          role="progressbar"
          aria-label="Session progress"
          aria-valuemin={0}
          aria-valuemax={session.cards.length}
          aria-valuenow={index}
        >
          <span style={{ width: `${(index / session.cards.length) * 100}%` }} />
        </div>
      </div>

      <main className={s.stage}>
        {card.type === "recognition" ? (
          <RecognitionView key={card.wordId} card={card} shown={shown} onAnswer={submit} onContinue={advance} autoBlocked={autoBlocked} />
        ) : card.type === "recall" ? (
          <RecallView key={card.wordId} card={card} shown={shown} onAnswer={submit} onContinue={advance} />
        ) : card.type === "translation" ? (
          <TranslationView
            key={card.wordId}
            card={card}
            shown={shown}
            judging={judging}
            error={judgeError}
            onAnswer={submit}
            onContinue={advance}
          />
        ) : card.type === "listening" ? (
          <ListeningView
            key={card.wordId}
            card={card}
            shown={shown}
            judging={judging}
            error={judgeError}
            autoBlocked={autoBlocked}
            onAnswer={submit}
            onContinue={advance}
          />
        ) : card.type === "fill" ? (
          <FillView key={card.wordId} card={card} shown={shown} onAnswer={submit} onContinue={advance} />
        ) : card.type === "contrast" ? (
          <ContrastView key={card.wordId} card={card} shown={shown} onAnswer={submit} onContinue={advance} />
        ) : card.type === "production" || card.type === "inflection" ? (
          shown ? (
            <ProductionRight key={card.wordId} shown={shown} onContinue={advance} />
          ) : (
            <ProductionView
              key={card.wordId}
              card={card}
              judging={judging}
              error={judgeError}
              onSend={(spoken) => submitJudged(spoken)}
              onSkip={() => submitJudged({ skipped: true })}
              typeFirst={skill === "writing"}
            />
          )
        ) : (
          <ComprehensionView
            key={card.wordId}
            card={card}
            shown={shown}
            judging={judging}
            error={judgeError}
            onAnswer={submit}
            onContinue={advance}
          />
        )}
      </main>

      <Sheet open={confirmClose} onClose={() => setConfirmClose(false)} title="Leave the session?">
        <p className={s.doneLine}>
          {practice || drill
            ? "Drills and practice don't change your schedule, so nothing is lost."
            : skill
              ? "Your answers so far are saved. The rest of this round is dropped."
              : "Your answers so far are saved. You can finish it later today."}
        </p>
        <Button variant="ink" block onClick={() => navigate("/review")}>
          Leave
        </Button>
        <Button variant="secondary" block onClick={() => setConfirmClose(false)}>
          Keep going
        </Button>
      </Sheet>
    </div>
    </AskAbout.Provider>
  );
}

type ViewProps<C extends Card> = {
  card: C;
  shown: Shown | null;
  onAnswer: (answer: LocalAnswer) => void;
  onContinue: () => void;
};

function Verdict({ shown, note, onContinue }: { shown: Shown; note: string | null; onContinue: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const waits = !shown.correct || shown.accentSlip || !!shown.formSlip || !!note;
  useEffect(() => {
    if (waits) ref.current?.focus();
  }, [waits]);
  return (
    <div className={s.verdict} role="status">
      <p className={shown.correct ? s.right : s.wrong}>
        {shown.correct ? <CheckIcon /> : <CrossIcon />}
        {shown.correct && shown.formSlip
          ? <span>Right word. Here it's <strong lang="fr">{shown.expected}</strong>.</span>
          : shown.correct
          ? shown.accentSlip
            ? <span>Right. Watch the accents: <strong lang="fr">{shown.expected}</strong></span>
            : <span>Right.</span>
          : <span>Not quite. It's <strong>{shown.expected}</strong>.</span>}
      </p>
      {note ? <p className={s.note}>{note}</p> : null}
      {waits ? (
        <Button ref={ref} variant="ink" block onClick={onContinue}>
          Continue
        </Button>
      ) : null}
      <AskAboutLink />
    </div>
  );
}

function RecognitionView({
  card,
  shown,
  onAnswer,
  onContinue,
  autoBlocked,
}: ViewProps<Extract<Card, { type: "recognition" }>> & { autoBlocked: boolean }) {
  // Keys 1–4 choose, before an answer is given.
  useEffect(() => {
    if (shown) return;
    const onKey = (e: KeyboardEvent) => {
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= card.choices.length) onAnswer({ choice: n - 1 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card, shown, onAnswer]);

  return (
    <>
      <section className={s.card} aria-label="Recognition card">
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{posLabel(card.pos, card.gender)}</span>
          <span className={s.monoSmall}>Rung 1 · Recognition</span>
        </div>
        <p className={s.word} lang="fr">
          {card.prompt}
        </p>
        <ListenButton wordId={card.wordId} blocked={autoBlocked} />
        <hr className={s.rule} />
        <p className={s.ask}>What does it mean?</p>
        <div className={s.choices}>
          {card.choices.map((choice, i) => {
            const state = !shown
              ? ""
              : i === card.answerIndex
                ? s.choiceRight
                : i === shown.chosen
                  ? s.choiceWrong
                  : s.choiceIdle;
            return (
              <button
                key={choice}
                type="button"
                className={`${s.choice} ${state}`}
                disabled={!!shown}
                onClick={() => onAnswer({ choice: i })}
                aria-keyshortcuts={String(i + 1)}
              >
                {choice}
              </button>
            );
          })}
        </div>
        {shown ? <Verdict shown={shown} note={card.usageNote ?? null} onContinue={onContinue} /> : null}
      </section>
      {!shown ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I don't know this one
        </Button>
      ) : null}
    </>
  );
}

function RecallView({ card, shown, onAnswer, onContinue }: ViewProps<Extract<Card, { type: "recall" }>>) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onAnswer({ text });
  };
  return (
    <>
      <section className={s.card} aria-label="Recall card">
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{posLabel(card.pos, card.gender)}</span>
          <span className={s.monoSmall}>Rung 2 · Recall</span>
        </div>
        <p className={s.ask}>Say it in French</p>
        <p className={s.english}>{card.prompt}</p>
        {card.gloss ? <p className={s.gloss}>{card.gloss}</p> : null}
        <hr className={s.rule} />
        <form className={s.recallForm} onSubmit={submit}>
          <label htmlFor="recall" className="visually-hidden">
            The French
          </label>
          <input
            id="recall"
            className={s.recallInput}
            lang="fr"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder="Type the French"
            value={text}
            readOnly={!!shown}
            onChange={(e) => setText(e.target.value)}
          />
          {!shown ? (
            <Button type="submit" variant="primary" block disabled={!text.trim()}>
              Check
            </Button>
          ) : null}
        </form>
        {shown ? <Verdict shown={shown} note={card.usageNote ?? null} onContinue={onContinue} /> : null}
      </section>
      {!shown ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I don't know this one
        </Button>
      ) : null}
    </>
  );
}

/** Marks each of the practised words where it sits in the French sentence. */
function highlightAll(sentence: string, forms: readonly string[]) {
  const fold = (t: string) => stripAccents(t.toLowerCase());
  const folded = fold(sentence);
  if (folded.length !== sentence.length) return sentence;
  const spans = forms
    .map((f) => ({ at: folded.indexOf(fold(f)), len: f.length }))
    .filter((r) => r.at !== -1)
    .sort((a, b) => a.at - b.at);
  const out: ReactNode[] = [];
  let cursor = 0;
  for (const r of spans) {
    if (r.at < cursor) continue;
    out.push(sentence.slice(cursor, r.at), <mark key={r.at} className={s.mark}>{sentence.slice(r.at, r.at + r.len)}</mark>);
    cursor = r.at + r.len;
  }
  out.push(sentence.slice(cursor));
  return out;
}

const VERDICT = (grade: number) => (grade >= 3 ? "✓" : grade === 2 ? "≈" : "✗");

/** Translation (M4): a sentence made from two or three of the learner's words, one way or the other. */
function TranslationView({
  card,
  shown,
  judging,
  error,
  onAnswer,
  onContinue,
}: ViewProps<Extract<Card, { type: "translation" }>> & { judging: boolean; error: string | null }) {
  const [text, setText] = useState("");
  const toFrench = card.direction === "en-fr";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const answer = toFrench ? typeAccents(text) : text;
    if (answer.trim() && !judging) onAnswer({ text: answer });
  };
  const t = shown?.result?.translation;
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shown) next.current?.focus();
  }, [shown]);
  return (
    <>
      <section className={s.card} aria-label="Translation card" aria-busy={judging || undefined}>
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{toFrench ? "English → French" : "French → English"}</span>
          <span className={s.monoSmall}>Translate · {card.words.length} of your words</span>
        </div>
        <p className={s.sentence} lang={toFrench ? "en" : "fr"}>
          {toFrench ? card.prompt : highlightAll(card.prompt, card.words.map((w) => w.form))}
        </p>
        {toFrench ? (
          <p className={s.gloss}>
            Use{" "}
            {card.words.map((w, i) => (
              <span key={w.wordId}>
                {i > 0 ? " · " : ""}
                <strong lang="fr">{w.lemma}</strong>
              </span>
            ))}
          </p>
        ) : null}
        <hr className={s.rule} />
        <form className={s.recallForm} onSubmit={submit}>
          <label htmlFor="translation" className="visually-hidden">
            {toFrench ? "Your French" : "Your English"}
          </label>
          <textarea
            id="translation"
            className={s.translationInput}
            lang={toFrench ? "fr" : "en"}
            rows={2}
            autoComplete="off"
            autoCapitalize="sentences"
            spellCheck={!toFrench}
            placeholder={toFrench ? "In French" : "In English"}
            maxLength={400}
            value={text}
            readOnly={!!shown || judging}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => toFrench && setText((v) => typeAccents(v))}
          />
          {!shown ? (
            <Button type="submit" variant="primary" block disabled={!text.trim() || judging}>
              {judging ? "Checking…" : error ? "Try again" : "Check"}
            </Button>
          ) : null}
          {error && !judging ? (
            <p className={s.judgeError} role="alert">
              {error}
            </p>
          ) : null}
        </form>
        {shown && t ? (
          <div className={s.verdict} role="status">
            <ul className={s.wordResults}>
              {t.words.map((w) => (
                <li key={w.lemma} className={w.grade >= 2 ? s.right : s.wrong}>
                  <span aria-hidden="true">{VERDICT(w.grade)}</span> <span lang="fr">{w.lemma}</span>
                  <span className="visually-hidden">{w.grade >= 3 ? " right" : w.grade === 2 ? " nearly" : " missed"}</span>
                </li>
              ))}
            </ul>
            {t.corrected && t.fixes.length > 0 ? (
              <p className={s.note} lang="fr">
                {t.corrected}
              </p>
            ) : null}
            {t.explanation ? <p className={s.note}>{t.explanation}</p> : null}
            <p className={s.gloss}>
              A good translation: <span lang={toFrench ? "fr" : "en"}>{card.reference}</span>
            </p>
            <Button ref={next} variant="ink" block onClick={onContinue}>
              Continue
            </Button>
            <AskAboutLink />
          </div>
        ) : null}
      </section>
      {!shown && !judging ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I can't translate this
        </Button>
      ) : null}
    </>
  );
}

/** Rung 3 by ear: the sentence is heard, not read, until the answer is in. */
function ListeningView({
  card,
  shown,
  judging,
  error,
  autoBlocked,
  onAnswer,
  onContinue,
}: ViewProps<Extract<Card, { type: "listening" }>> & { judging: boolean; error: string | null; autoBlocked: boolean }) {
  const [text, setText] = useState("");
  const sound = useSound();
  // No voice (not configured, or it failed): read the sentence instead, so the card still works.
  const noAudio = sound.silent.has(`${card.wordId}/example`);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !judging) onAnswer({ text });
  };
  return (
    <>
      <section className={s.card} aria-label="Listening card" aria-busy={judging || undefined}>
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{posLabel(card.pos, card.gender)}</span>
          <span className={s.monoSmall}>Rung 3 · Listening</span>
        </div>
        <p className={s.ask} style={{ marginTop: 24 }}>
          Listen. What does it mean?
        </p>
        <ListenButton wordId={`${card.wordId}/example`} label="Play the sentence" blocked={autoBlocked} big />
        {shown || noAudio ? (
          <blockquote className={s.sentence} lang="fr">
            « {highlight(card.prompt, card.form)} »
          </blockquote>
        ) : (
          <p className={s.gloss}>The sentence uses a word you're learning. Play it as often as you like.</p>
        )}
        {noAudio && !shown ? <p className={s.gloss}>No audio for this one right now: read it instead.</p> : null}
        <hr className={s.rule} />
        <form className={s.recallForm} onSubmit={submit}>
          <label htmlFor="heard" className="visually-hidden">
            What it means, in English
          </label>
          <input
            id="heard"
            className={s.meaningInput}
            lang="en"
            autoComplete="off"
            enterKeyHint="go"
            placeholder="What it means, in English"
            maxLength={300}
            value={text}
            readOnly={!!shown || judging}
            onChange={(e) => setText(e.target.value)}
          />
          {!shown ? (
            <Button type="submit" variant="primary" block disabled={!text.trim() || judging}>
              {judging ? "Checking…" : error ? "Try again" : "Check"}
            </Button>
          ) : null}
          {error && !judging ? (
            <p className={s.judgeError} role="alert">
              {error}
            </p>
          ) : null}
        </form>
        {shown ? <JudgedVerdict shown={shown} card={card} onContinue={onContinue} /> : null}
      </section>
      {!shown && !judging ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I didn't catch it
        </Button>
      ) : null}
    </>
  );
}

/** Rung 3, the other way round: the learner's own sentence with the word missing. */
function FillView({ card, shown, onAnswer, onContinue }: ViewProps<Extract<Card, { type: "fill" }>>) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onAnswer({ text });
  };
  return (
    <>
      <section className={s.card} aria-label="Fill-the-gap card">
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{posLabel(card.pos, card.gender)}</span>
          <span className={s.monoSmall}>Rung 3 · Fill the gap</span>
        </div>
        <blockquote className={s.sentence} lang="fr">
          « {card.before}
          <span className={s.gap}>{shown ? card.answer : "___"}</span>
          {card.after} »
        </blockquote>
        {card.source === "example" ? <p className={s.monoSmall}>An example sentence</p> : null}
        <p className={s.gloss}>The missing word means: {card.translation}</p>
        <hr className={s.rule} />
        <form className={s.recallForm} onSubmit={submit}>
          <label htmlFor="gap" className="visually-hidden">
            The missing word
          </label>
          <input
            id="gap"
            className={s.recallInput}
            lang="fr"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder="The missing word, as it fits"
            value={text}
            readOnly={!!shown}
            onChange={(e) => setText(e.target.value)}
          />
          {!shown ? (
            <Button type="submit" variant="primary" block disabled={!text.trim()}>
              Check
            </Button>
          ) : null}
        </form>
        {shown ? <ListenButton wordId={card.wordId} label={`Hear ${card.lemma}`} /> : null}
        {shown ? <Verdict shown={shown} note={card.usageNote ?? null} onContinue={onContinue} /> : null}
      </section>
      {!shown ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I don't know this one
        </Button>
      ) : null}
    </>
  );
}

/** After a mix-up: the two words side by side, then two gaps that only the meaning decides. */
function ContrastView({ card, shown, onAnswer, onContinue }: ViewProps<Extract<Card, { type: "contrast" }>>) {
  const [picks, setPicks] = useState<number[]>([]);
  const pick = (choice: number) => {
    if (shown || picks.length >= card.items.length) return;
    const next = [...picks, choice];
    setPicks(next);
    if (next.length === card.items.length) onAnswer({ choice: contrastChoice(next[0] ?? 0, next[1] ?? 0) });
  };
  return (
    <section className={s.card} aria-label="Contrast card">
      <div className={s.cardHead}>
        <span className={s.monoSmall}>Rung {card.rung} · Contrast</span>
        <span className={s.monoSmall}>You mixed these up</span>
      </div>
      <div className={s.pair}>
        <div>
          <p className={s.pairWord} lang="fr">
            {card.lemma}
          </p>
          <p className={s.gloss}>{card.translation}</p>
          <ListenButton wordId={card.wordId} />
        </div>
        <div>
          <p className={s.pairWord} lang="fr">
            {card.other.lemma}
          </p>
          <p className={s.gloss}>{card.other.translation}</p>
        </div>
      </div>
      <p className={s.note}>{card.difference}</p>
      <hr className={s.rule} />
      {card.items.map((item, i) => {
        if (i > picks.length) return null;
        const chosen = picks[i];
        const [before, after] = item.fr.split("___");
        return (
          <div key={i} className={s.gapItem}>
            <p className={s.gapSentence} lang="fr">
              {before}
              <span className={s.gap}>{chosen === undefined ? "___" : item.choices[item.answerIndex]}</span>
              {after}
            </p>
            {chosen !== undefined ? <p className={s.gloss}>{item.en}</p> : null}
            <div className={s.gapChoices}>
              {item.choices.map((c, k) => (
                <button
                  key={c}
                  type="button"
                  lang="fr"
                  className={`${s.choice} ${chosen === undefined ? "" : k === item.answerIndex ? s.choiceRight : k === chosen ? s.choiceWrong : s.choiceIdle}`}
                  disabled={chosen !== undefined || !!shown}
                  onClick={() => pick(k)}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {shown ? <Verdict shown={shown} note={null} onContinue={onContinue} /> : null}
    </section>
  );
}

/** A spoken sentence that was simply right: say so, show the word in use, move on when ready. */
function ProductionRight({ shown, onContinue }: { shown: Shown; onContinue: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const example = shown.judged?.example;
  return (
    <section className={s.speak} aria-label="Production card">
      <div className={s.verdict} role="status">
        <p className={s.right}>
          <CheckIcon />
          <span>Right.</span>
        </p>
        <p className={s.speakTranscript} lang="fr">
          « {shown.given} »
        </p>
        {example ? (
          <p className={s.speakMeaning}>
            Another way: <span lang="fr">{example.fr}</span>
          </p>
        ) : null}
        <Button ref={ref} variant="primary" block onClick={onContinue}>
          Continue
        </Button>
      </div>
    </section>
  );
}

/** Marks the word where it sits in the sentence. */
function highlight(sentence: string, form: string | null) {
  if (!form) return sentence;
  const fold = (t: string) => stripAccents(t.toLowerCase());
  const at = fold(sentence).indexOf(fold(form));
  if (at === -1 || fold(sentence).length !== sentence.length) return sentence;
  return (
    <>
      {sentence.slice(0, at)}
      <mark className={s.mark}>{sentence.slice(at, at + form.length)}</mark>
      {sentence.slice(at + form.length)}
    </>
  );
}

function JudgedVerdict({
  shown,
  card,
  onContinue,
}: {
  shown: Shown;
  card: Extract<Card, { type: "comprehension" | "listening" }>;
  onContinue: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const close = shown.judged?.close ?? false;
  const explanation = shown.judged?.explanation ?? null;
  return (
    <div className={s.verdict} role="status">
      <p className={shown.correct ? s.right : s.wrong}>
        {shown.correct ? <CheckIcon /> : <CrossIcon />}
        {shown.correct && !close ? (
          <span>
            Right. Here it means <strong>{shown.expected}</strong>.
          </span>
        ) : shown.correct ? (
          <span>
            Nearly. Here it means <strong>{shown.expected}</strong>.
          </span>
        ) : (
          <span>
            Not quite. Here it means <strong>{shown.expected}</strong>.
          </span>
        )}
      </p>
      {explanation ? <p className={s.note}>{explanation}</p> : null}
      {card.usageNote && !explanation ? <p className={s.note}>{card.usageNote}</p> : null}
      <Button ref={ref} variant="ink" block onClick={onContinue}>
        Continue
      </Button>
    </div>
  );
}

type ComprehensionProps = ViewProps<Extract<Card, { type: "comprehension" }>> & { judging: boolean; error: string | null };

function ComprehensionView({ card, shown, judging, error, onAnswer, onContinue }: ComprehensionProps) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !judging) onAnswer({ text });
  };
  const shownForm = card.form ?? card.lemma;
  return (
    <>
      <section className={s.card} aria-label="Comprehension card" aria-busy={judging || undefined}>
        <div className={s.cardHead}>
          <span className={s.monoSmall}>{posLabel(card.pos, card.gender)}</span>
          <span className={s.monoSmall}>Rung 3 · In context</span>
        </div>
        <blockquote className={s.sentence} lang="fr">
          « {highlight(card.prompt, card.form)} »
        </blockquote>
        {card.source === "example" ? <p className={s.monoSmall}>An example sentence</p> : null}
        <hr className={s.rule} />
        <p className={s.ask}>
          What does <strong lang="fr">{shownForm}</strong> mean here?
        </p>
        <ListenButton wordId={card.wordId} label={`Hear ${card.lemma}`} />
        <form className={s.recallForm} onSubmit={submit}>
          <label htmlFor="meaning" className="visually-hidden">
            The meaning, in English
          </label>
          <input
            id="meaning"
            className={s.meaningInput}
            lang="en"
            autoFocus
            autoComplete="off"
            enterKeyHint="go"
            placeholder="In English"
            maxLength={200}
            value={text}
            readOnly={!!shown || judging}
            onChange={(e) => setText(e.target.value)}
          />
          {!shown ? (
            <Button type="submit" variant="primary" block disabled={!text.trim() || judging}>
              {judging ? "Checking…" : error ? "Try again" : "Check"}
            </Button>
          ) : null}
          {error && !judging ? (
            <p className={s.judgeError} role="alert">
              {error}
            </p>
          ) : null}
        </form>
        {shown ? <JudgedVerdict shown={shown} card={card} onContinue={onContinue} /> : null}
      </section>
      {!shown && !judging ? (
        <Button variant="quiet" className={s.dontKnow} onClick={() => onAnswer({ dontKnow: true })}>
          I don't know this one
        </Button>
      ) : null}
    </>
  );
}

const CheckIcon = () => (
  <svg width="16" height="16" viewBox="0 0 13 13" fill="none" aria-hidden="true">
    <path d="M2.5 6.8 5.2 9.5l5.3-6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CrossIcon = () => (
  <svg width="16" height="16" viewBox="0 0 13 13" fill="none" aria-hidden="true">
    <path d="M3.5 3.5l6 6M9.5 3.5l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
