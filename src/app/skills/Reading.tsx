// Reading practice (M7), after the canvas's Reading — generated passage: a
// short text written from your pool, your words marked (tap for the meaning),
// a few new ones to add, and a question per named word. Reading it changes
// nothing; the questions are the reviews.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { PassageAnswer, PassageView } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { ApiError } from "../lib/api.ts";
import { useStartChat } from "../lib/ask.ts";
import { useAddDump } from "../lib/pool.ts";
import { useAnswerPassage, useStartPassage } from "../lib/skills.ts";
import p from "../session/Player.module.css";
import s from "./Reading.module.css";

const Thread = lazy(() => import("../ask/Thread.tsx").then((m) => ({ default: m.Thread })));

type Mark = PassageView["marks"][number];

const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/’/g, "'");

/** The text cut into plain runs and marked words: the first place each form appears. */
function segments(text: string, marks: Mark[]): (string | Mark)[] {
  const folded = fold(text);
  // Folding must keep positions, or a cut lands in the wrong place.
  if (folded.length !== text.length) return [text];
  const spans: { at: number; end: number; mark: Mark }[] = [];
  for (const m of marks) {
    const at = folded.indexOf(fold(m.form));
    if (at === -1 || spans.some((x) => at < x.end && at + m.form.length > x.at)) continue;
    spans.push({ at, end: at + m.form.length, mark: m });
  }
  spans.sort((a, b) => a.at - b.at);
  const out: (string | Mark)[] = [];
  let i = 0;
  for (const x of spans) {
    if (x.at > i) out.push(text.slice(i, x.at));
    out.push({ ...x.mark, form: text.slice(x.at, x.end) });
    i = x.end;
  }
  if (i < text.length) out.push(text.slice(i));
  return out;
}

export default function Reading() {
  const navigate = useNavigate();
  const start = useStartPassage();
  const answer = useAnswerPassage();
  const startChat = useStartChat();
  const addDump = useAddDump();
  const [passage, setPassage] = useState<PassageView | null>(null);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [result, setResult] = useState<PassageAnswer | null>(null);
  const [gloss, setGloss] = useState<Mark | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [right, setRight] = useState(0);
  const shownAt = useRef(Date.now());
  const started = useRef(false);

  const begin = () => {
    setPassage(null);
    setIndex(0);
    setPicked(null);
    setResult(null);
    setGloss(null);
    setDone(false);
    setRight(0);
    start.mutate(undefined, {
      onSuccess: (v) => {
        setPassage(v);
        shownAt.current = Date.now();
      },
    });
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parts = useMemo(() => (passage ? segments(passage.text, passage.marks) : []), [passage]);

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
    const message = start.error instanceof ApiError ? start.error.message : "Couldn't write a passage just now.";
    return (
      <div className={p.player}>
        <div className={p.centre}>
          <p className={p.doneTitle}>{message}</p>
          <Button variant="ink" block onClick={() => navigate("/review/session?slot=skill&skill=reading")}>
            Practise reading with cards instead
          </Button>
          <Button variant="secondary" block onClick={() => navigate("/review?view=skills")}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (!passage) {
    return (
      <div className={p.player} aria-busy="true">
        <div className={p.centre}>
          <p className={p.mono}>Writing a passage from your words…</p>
        </div>
      </div>
    );
  }

  const question = passage.questions[index];
  const newWords = passage.marks.filter((m) => m.kind === "new");
  const total = passage.questions.length;

  const check = () => {
    if (!question || picked === null || answer.isPending) return;
    answer.mutate(
      { sessionId: passage.sessionId, wordId: question.wordId, choice: picked, latencyMs: Date.now() - shownAt.current },
      {
        onSuccess: (r) => {
          setResult(r);
          if (r.correct) setRight((n) => n + 1);
        },
      },
    );
  };

  const next = () => {
    if (index + 1 >= total) return setDone(true);
    setIndex(index + 1);
    setPicked(null);
    setResult(null);
    shownAt.current = Date.now();
  };

  const ask = () => {
    if (!question) return;
    startChat.mutate({ sessionId: passage.sessionId, wordId: question.wordId }, { onSuccess: (c) => setAsking(c.id) });
  };

  const addAll = () =>
    addDump.mutate(newWords.map((m) => m.lemma).join("\n"), { onSuccess: (d) => navigate(`/inbox/${d.id}`) });

  const progress = done ? total : index + (result ? 1 : 0);

  return (
    <div className={p.player}>
      <div className={p.top}>
        <div className={p.topRow}>
          <button type="button" className={p.close} onClick={() => navigate("/review?view=skills")}>
            Close
          </button>
          <span className={p.mono}>
            Reading · {Math.min(index + 1, total)} of {total}
          </span>
        </div>
        <div className={p.progress} role="progressbar" aria-label="Questions answered" aria-valuemin={0} aria-valuemax={total} aria-valuenow={progress}>
          <span style={{ width: `${(progress / Math.max(total, 1)) * 100}%` }} />
        </div>
      </div>

      <main className={s.main}>
        <p className={p.monoSmall}>Written from your own pool</p>
        <h1 className={s.title} lang="fr">
          {passage.title}
        </h1>
        <p className={s.passage} lang="fr">
          {parts.map((x, i) =>
            typeof x === "string" ? (
              <span key={i}>{x}</span>
            ) : (
              <button
                key={i}
                type="button"
                className={x.kind === "new" ? s.markNew : s.markYours}
                aria-expanded={gloss?.form === x.form}
                onClick={() => setGloss(gloss?.form === x.form ? null : x)}
              >
                {x.form}
              </button>
            ),
          )}
        </p>
        {gloss ? (
          <p className={s.gloss} aria-live="polite">
            <span lang="fr">{gloss.lemma}</span> — {gloss.en}
            {gloss.kind === "new" ? <span className={s.glossTag}> · new to you</span> : null}
          </p>
        ) : null}
        <p className={s.yours}>
          {yoursLine(passage)}
        </p>

        {done ? (
          <section className={s.end} aria-label="Done">
            <p className={p.mono}>Passage done</p>
            <p className={s.endTitle}>
              {right} of {total} right.
            </p>
            <p className={s.note}>Due words moved on as in any session. The others were practice: their schedule didn't move.</p>
          </section>
        ) : question ? (
          <section className={s.question} aria-label="Question">
            <p className={s.questionText} lang="fr">
              {question.question}
            </p>
            <div className={p.choices} role="group" aria-label="Answers">
              {question.choices.map((c, i) => (
                <button
                  key={i}
                  type="button"
                  lang="fr"
                  disabled={result !== null}
                  aria-pressed={picked === i}
                  className={[
                    p.choice,
                    result ? (i === result.answerIndex ? p.choiceRight : i === picked ? p.choiceWrong : p.choiceIdle) : picked === i ? s.picked : "",
                  ].join(" ")}
                  onClick={() => setPicked(i)}
                >
                  {c}
                </button>
              ))}
            </div>
            {result ? (
              <p className={s.note} aria-live="polite">
                {result.correct ? "Right." : "Not this time."}{" "}
                {result.practice ? "Practice: its schedule didn't move." : `Back in ${result.next.intervalDays} ${result.next.intervalDays === 1 ? "day" : "days"}.`}
              </p>
            ) : null}
          </section>
        ) : null}

        {(done || result) && newWords.length > 0 ? (
          <section className={s.newWords} aria-label="New words">
            <div className={s.newHead}>
              <p className={p.monoSmall}>
                {newWords.length} {newWords.length === 1 ? "word here is" : "words here are"} new to you
              </p>
              <button type="button" className={s.addAll} disabled={addDump.isPending} onClick={addAll}>
                Add all
              </button>
            </div>
            <ul className={s.chips}>
              {newWords.map((m) => (
                <li key={m.lemma} lang="fr">
                  {m.lemma}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>

      <div className={s.actions}>
        {done ? (
          <>
            <Button variant="secondary" onClick={() => navigate("/review?view=skills")}>
              Back to Review
            </Button>
            <Button variant="ink" block onClick={begin}>
              Another passage
            </Button>
          </>
        ) : result ? (
          <>
            <Button variant="secondary" onClick={ask} disabled={startChat.isPending}>
              Ask AI
            </Button>
            <Button variant="ink" block onClick={next}>
              {index + 1 >= total ? "Finish" : "Next question"}
            </Button>
          </>
        ) : (
          <Button variant="ink" block disabled={picked === null || answer.isPending} onClick={check}>
            {answer.isPending ? "Checking…" : "Check"}
          </Button>
        )}
      </div>
      {answer.isError ? <Toastless>{answer.error instanceof ApiError ? answer.error.message : "Couldn't send that answer."}</Toastless> : null}
    </div>
  );
}

function yoursLine(v: PassageView): string {
  const yours = `${v.yours === 1 ? "One word here is" : `${spell(v.yours)} words here are`} yours`;
  if (v.dueHere === 0) return `${yours}. The questions below go over them as practice.`;
  return `${yours} — ${v.dueHere === 1 ? "one is" : `${v.dueHere} are`} due today, and the questions below review them.`;
}

const spell = (n: number) => (["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][n] ?? String(n));

function Toastless({ children }: { children: ReactNode }) {
  return (
    <p className={s.error} role="alert">
      {children}
    </p>
  );
}
