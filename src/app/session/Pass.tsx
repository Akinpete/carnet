// A right answer on a model-graded card (canvas "Correct — pass state"):
// what you said, one thing worth knowing, where the word goes next, and the
// next card in three seconds unless you touch anything. Ask AI is beside it.
import { useEffect, useRef, useState } from "react";
import { TENSE_NAMES, type Card } from "../../shared/cards.ts";
import type { AnswerResult } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { AskIcon } from "../components/icons.tsx";
import s from "./Player.module.css";

const ADVANCE_MS = 3000;

type Props = {
  card: Extract<Card, { type: "comprehension" | "listening" | "production" | "inflection" }>;
  answer: string;
  result: AnswerResult;
  progress: string;
  onNext: () => void;
  onAsk: () => void;
  asking: boolean;
  /** False after coming back from Ask: the learner is reading, so no countdown. */
  countdown: boolean;
};

export function Pass({ card, answer, result, progress, onNext, onAsk, asking, countdown }: Props) {
  const next = useRef<HTMLButtonElement>(null);
  const [left, setLeft] = useState(Math.round(ADVANCE_MS / 1000));
  const [running, setRunning] = useState(countdown);
  const spoken = card.type === "production" || card.type === "inflection";

  useEffect(() => next.current?.focus(), []);

  // Any touch or key stops the countdown: never move on while you're reading.
  useEffect(() => {
    if (!running) return;
    const stop = () => setRunning(false);
    window.addEventListener("pointerdown", stop, { capture: true });
    window.addEventListener("keydown", stop, { capture: true });
    const tick = setInterval(() => setLeft((n) => n - 1), 1000);
    const go = setTimeout(onNext, ADVANCE_MS);
    return () => {
      window.removeEventListener("pointerdown", stop, { capture: true });
      window.removeEventListener("keydown", stop, { capture: true });
      clearInterval(tick);
      clearTimeout(go);
    };
  }, [running, onNext]);

  const j = result.judged;
  const verdict =
    card.type === "inflection"
      ? `Right, in the ${TENSE_NAMES[card.tense]} with « ${card.person.replace("/", " » or « ")} ». That is how the word is used.`
      : card.type === "production"
        ? "Natural, and that is how the word is used."
        : `Right. Here « ${card.form ?? card.lemma} » means ${result.expected}.`;
  const days = result.next.intervalDays;
  const when = result.practice
    ? "Practice: your schedule didn't move."
    : days <= 1
      ? "Back tomorrow."
      : `Back in ${days} days${result.next.rung === 5 && card.rung === 4 ? ", under a tense constraint" : ""}.`;

  return (
    <div className={s.pass} role="dialog" aria-labelledby="pass-title">
      <div className={s.passTop}>
        <span id="pass-title" className={s.passLabel}>
          <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
            <path d="M2.5 6.8 5.2 9.5l5.3-6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Correct
        </span>
        <span className={s.mono}>{progress}</span>
      </div>

      <div className={s.passBody}>
        <div className={s.passCard}>
          <p className={s.monoSmall}>{spoken ? "You said" : "You answered"}</p>
          <p className={s.passSaid} lang={spoken ? "fr" : "en"}>
            « {answer} »
          </p>
          <p className={s.passLine}>{verdict}</p>
          {spoken && j?.example ? (
            <p className={s.passAnother}>
              Another way: <span lang="fr">« {j.example.fr} »</span>
            </p>
          ) : null}
        </div>

        {j?.oneThing ? (
          <div className={s.passCard}>
            <p className={s.monoSmall}>One thing</p>
            <p className={s.passLine}>{j.oneThing}</p>
          </div>
        ) : null}

        <p className={s.passNext}>
          <span aria-hidden="true">→</span> {when}{" "}
          {result.next.rung !== card.rung ? (
            <span className={s.passRung}>
              Rung {card.rung} → {result.next.rung}
            </span>
          ) : null}
        </p>
      </div>

      <div className={s.passFoot}>
        {running ? (
          <div className={s.countdown} aria-hidden="true">
            <span className={s.countdownTrack}>
              <span className={s.countdownBar} style={{ animationDuration: `${ADVANCE_MS}ms` }} />
            </span>
            <span className={s.mono}>Next card in {Math.max(left, 1)}s</span>
          </div>
        ) : null}
        <div className={s.passButtons}>
          <button type="button" className={s.askButton} onClick={onAsk} disabled={asking}>
            <AskIcon />
            {asking ? "Opening…" : "Ask AI"}
          </button>
          <Button ref={next} variant="ink" block onClick={onNext}>
            Next card
          </Button>
        </div>
      </div>
    </div>
  );
}
