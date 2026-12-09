// M5's add-on drills, one card at a time. Graded here on the device, except
// transforms, which the model judges. Nothing is stored: they're practice.
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { stripAccents } from "../../shared/cards.ts";
import type { DrillCard, DrillKind, TransformCheck } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { api, ApiError, unwrap } from "../lib/api.ts";
import { typeAccents } from "../lib/journal.ts";
import s from "./Drill.module.css";

export const DRILLS: Record<DrillKind, { title: string; line: string }> = {
  gender: { title: "Gender and agreement", line: "Un or une, then make adjectives agree." },
  transform: { title: "Transform a sentence", line: "Your own sentences: negative, a question, tu ↔ vous." },
  mistakes: { title: "Spot the mistake", line: "Your past mistakes: find the word that was wrong." },
  collocations: { title: "Which verb goes with it", line: "Prendre une décision, faire attention…" },
};

const fold = (t: string) => stripAccents(t.toLowerCase()).replace(/[’]/g, "'").replace(/[.,!?;:«»"]/g, "").trim();

type Outcome = { right: boolean; detail?: string };

export default function Drill() {
  const navigate = useNavigate();
  const kind = useParams().kind as DrillKind;
  const drill = useQuery({
    queryKey: ["drill", kind],
    queryFn: async () => (await unwrap(api.curriculum.drills[":kind"].$get({ param: { kind } }))).cards,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const [index, setIndex] = useState(0);
  const [right, setRight] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const cards = drill.data ?? [];
  const card = cards[index];
  const done = cards.length > 0 && index >= cards.length;
  const meta = DRILLS[kind] ?? { title: "Drill", line: "" };

  const settle = (o: Outcome) => {
    setOutcome(o);
    if (o.right) setRight((n) => n + 1);
  };
  const next = () => {
    setOutcome(null);
    setIndex((i) => i + 1);
  };

  return (
    <div className={s.drill}>
      <div className={s.top}>
        <button type="button" className={s.close} onClick={() => navigate("/grammar")}>
          Close
        </button>
        <span className={s.mono}>
          {meta.title}
          {cards.length > 0 && !done ? ` · ${index + 1} of ${cards.length}` : ""}
        </span>
      </div>
      <main className={s.stage}>
        {drill.isPending ? (
          <p className={s.line} aria-busy="true">
            Building it from your own words…
          </p>
        ) : drill.error ? (
          <div className={s.card}>
            <p className={s.title}>Not yet.</p>
            <p className={s.line}>{drill.error instanceof ApiError ? drill.error.message : "Couldn't build that drill."}</p>
            <Button block onClick={() => navigate("/grammar")}>
              Back to Grammar
            </Button>
          </div>
        ) : done ? (
          <div className={s.card}>
            <p className={s.mono}>Drill done</p>
            <p className={s.title}>
              {right} of {cards.length} right.
            </p>
            <p className={s.line}>Practice only: nothing here changes your schedule or your stage.</p>
            <Button variant="ink" block onClick={() => navigate("/grammar")}>
              Back to Grammar
            </Button>
          </div>
        ) : card ? (
          <div className={s.card}>
            <CardView key={index} card={card} outcome={outcome} onSettle={settle} />
            {outcome ? (
              <>
                <p className={outcome.right ? s.right : s.wrong} role="status">
                  {outcome.right ? "Right." : "Not quite."} {outcome.detail}
                </p>
                <Button variant="ink" block onClick={next} autoFocus>
                  Continue
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </main>
    </div>
  );
}

function CardView({ card, outcome, onSettle }: { card: DrillCard; outcome: Outcome | null; onSettle: (o: Outcome) => void }) {
  switch (card.kind) {
    case "gender":
      return (
        <>
          <p className={s.ask}>Un or une?</p>
          <p className={s.word} lang="fr">
            ___ {card.noun}
          </p>
          <p className={s.line}>{card.translation}</p>
          <div className={s.choices}>
            {(["un", "une"] as const).map((a) => (
              <button
                key={a}
                type="button"
                className={`${s.choice} ${outcome ? (a === card.answer ? s.choiceRight : s.choiceIdle) : ""}`}
                disabled={!!outcome}
                onClick={() => onSettle({ right: a === card.answer, detail: `It's « ${card.answer} ${card.noun} ».` })}
                lang="fr"
              >
                {a}
              </button>
            ))}
          </div>
        </>
      );
    case "agree":
      return <TypeIn ask={`Make « ${card.lemma} » agree.`} before={card.before} after={card.after} answer={card.answer} en={card.en} outcome={outcome} onSettle={onSettle} />;
    case "collocation":
      return (
        <>
          <p className={s.ask}>Which verb goes here?</p>
          <p className={s.sentence} lang="fr">
            {card.before}
            <span className={s.gap}>{outcome ? card.choices[card.answerIndex] : "___"}</span>
            {card.after}
          </p>
          {outcome ? <p className={s.line}>{card.en}</p> : null}
          <div className={s.choices}>
            {card.choices.map((c, i) => (
              <button
                key={c}
                type="button"
                lang="fr"
                className={`${s.choice} ${outcome ? (i === card.answerIndex ? s.choiceRight : s.choiceIdle) : ""}`}
                disabled={!!outcome}
                onClick={() => onSettle({ right: i === card.answerIndex, detail: `With « ${card.lemma} » it's ${card.choices[card.answerIndex]}.` })}
              >
                {c}
              </button>
            ))}
          </div>
        </>
      );
    case "mistake":
      return <SpotMistake card={card} outcome={outcome} onSettle={onSettle} />;
    case "transform":
      return <Transform card={card} outcome={outcome} onSettle={onSettle} />;
  }
}

function TypeIn(props: { ask: string; before: string; after: string; answer: string; en: string; outcome: Outcome | null; onSettle: (o: Outcome) => void }) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const given = typeAccents(text).trim();
    if (!given) return;
    const exact = given.toLowerCase() === props.answer.toLowerCase();
    const slip = !exact && fold(given) === fold(props.answer);
    props.onSettle({ right: exact || slip, detail: exact ? "" : `It's « ${props.answer} ».${slip ? " Watch the accents." : ""}` });
  };
  return (
    <>
      <p className={s.ask}>{props.ask}</p>
      <p className={s.sentence} lang="fr">
        {props.before}
        <span className={s.gap}>{props.outcome ? props.answer : "___"}</span>
        {props.after}
      </p>
      {props.outcome ? <p className={s.line}>{props.en}</p> : null}
      {!props.outcome ? (
        <form className={s.form} onSubmit={submit}>
          <input className={s.input} lang="fr" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder="The agreed form" aria-label="The agreed form" />
          <Button type="submit" variant="primary" block disabled={!text.trim()}>
            Check
          </Button>
        </form>
      ) : null}
    </>
  );
}

function SpotMistake({ card, outcome, onSettle }: { card: Extract<DrillCard, { kind: "mistake" }>; outcome: Outcome | null; onSettle: (o: Outcome) => void }) {
  const [tapped, setTapped] = useState<number | null>(null);
  const wrongWords = new Set(card.wrong.flatMap((w) => w.split(/\s+/)).map(fold));
  const tokens = card.sentence.split(/\s+/);
  const isWrong = (t: string) => wrongWords.has(fold(t));
  return (
    <>
      <p className={s.ask}>Something here was wrong. Which word?</p>
      <p className={s.mono}>Your own sentence, from before</p>
      <div className={s.tokens} lang="fr">
        {tokens.map((t, i) => (
          <button
            key={i}
            type="button"
            className={`${s.token} ${outcome ? (isWrong(t) ? s.tokenWrong : i === tapped ? s.tokenMissed : "") : ""}`}
            disabled={!!outcome}
            onClick={() => {
              setTapped(i);
              onSettle({ right: isWrong(t), detail: `It should be: « ${card.corrected} »` });
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {outcome && card.explanation ? <p className={s.why}>{card.explanation}</p> : null}
    </>
  );
}

const CHANGE: Record<Extract<DrillCard, { kind: "transform" }>["change"], string> = {
  negative: "Make it negative.",
  question: "Turn it into a yes/no question.",
  vous: "Say it to « vous » instead of « tu ».",
  tu: "Say it to « tu » instead of « vous ».",
};

function Transform({ card, outcome, onSettle }: { card: Extract<DrillCard, { kind: "transform" }>; outcome: Outcome | null; onSettle: (o: Outcome) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<TransformCheck | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const answer = typeAccents(text).trim();
    if (!answer || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await unwrap(api.curriculum.transform.$post({ json: { sentence: card.sentence, change: card.change, answer } }));
      setCheck(result);
      onSettle({ right: result.verdict !== "wrong", detail: result.verdict === "right" ? "" : `A way to say it: « ${result.suggestion} »` });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't check that just now. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className={s.ask}>{CHANGE[card.change]}</p>
      <p className={s.sentence} lang="fr">
        « {card.sentence} »
      </p>
      <p className={s.mono}>{card.source === "journal" ? "From your journal" : "A sentence you collected"}</p>
      {!outcome ? (
        <form className={s.form} onSubmit={submit}>
          <textarea className={s.input} lang="fr" rows={2} autoFocus autoComplete="off" spellCheck={false} value={text} readOnly={busy} onChange={(e) => setText(e.target.value)} placeholder="The new sentence" aria-label="The new sentence" />
          <Button type="submit" variant="primary" block disabled={!text.trim() || busy}>
            {busy ? "Checking…" : error ? "Try again" : "Check"}
          </Button>
          {error ? <p className={s.wrong}>{error}</p> : null}
        </form>
      ) : check?.explanation ? (
        <p className={s.why}>{check.explanation}</p>
      ) : null}
    </>
  );
}
