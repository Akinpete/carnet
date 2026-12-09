// The answer blocks (shared/ask.ts), drawn as plain text: no HTML from the
// model ever reaches the page. Their buttons call the server, which checks
// each request again.
import { useEffect, useState, type FormEvent, type PointerEvent, type ReactNode } from "react";
import type { AskBlock, AskCheck, AskContrast, AskExamples, AskQuiz, AskQuizCheck, AskTable, AskWords } from "../../shared/ask.ts";
import { Button } from "../components/Button.tsx";
import { MicIcon } from "../components/icons.tsx";
import { useToast } from "../components/Toast.tsx";
import { ApiError } from "../lib/api.ts";
import { useAddToPool, useQuizCheck } from "../lib/ask.ts";
import { typeAccents } from "../lib/journal.ts";
import { useSpeech } from "../lib/speech.ts";
import s from "./Ask.module.css";

/** *Italics* only: the one bit of formatting prose may carry. */
export function Prose({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n{2,}/)
        .filter((p) => p.trim())
        .map((para, i) => (
          <p key={i} className={s.prose}>
            {para.split("\n").map((line, j) => (
              <span key={j}>
                {j > 0 ? <br /> : null}
                {inline(line)}
              </span>
            ))}
          </p>
        ))}
    </>
  );
}

function inline(line: string): ReactNode[] {
  return line.split(/(\*[^*\n]+\*)/g).map((part, i) =>
    /^\*[^*]+\*$/.test(part) ? (
      <em key={i} lang="fr">
        {part.slice(1, -1)}
      </em>
    ) : (
      part
    ),
  );
}

export type BlockProps = {
  chatId: string;
  /** Lemmas already in the pool, lower case. */
  inPool: ReadonlySet<string>;
  /** Sends a message in the chat (quiz rounds). Null while a reply is being written. */
  onSend: ((text: string) => void) | null;
};

export function Block({ block, ...props }: { block: AskBlock } & BlockProps) {
  switch (block.type) {
    case "table":
      return <TableBlock block={block} {...props} />;
    case "words":
      return <WordsBlock block={block} {...props} />;
    case "examples":
      return <ExamplesBlock block={block} />;
    case "contrast":
      return <ContrastBlock block={block} {...props} />;
    case "check":
      return <CheckBlock block={block} />;
    case "quiz":
      return <QuizBlock block={block} {...props} />;
  }
}

/** "+ Pool" for one word: the server looks it up and adds it, or says it's there. */
function usePoolButton(chatId: string, inPool: ReadonlySet<string>) {
  const add = useAddToPool(chatId);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const has = (fr: string) => inPool.has(fr.toLowerCase()) || added.has(fr.toLowerCase());
  const addOne = async (fr: string) => {
    if (has(fr) || busy) return;
    setBusy(fr);
    try {
      const r = await add.mutateAsync(fr);
      setAdded((a) => new Set([...a, fr.toLowerCase(), r.lemma.toLowerCase()]));
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't add that just now.");
    } finally {
      setBusy(null);
    }
  };
  const button = (fr: string, label = "+ Pool") => (
    <button type="button" className={s.poolButton} disabled={has(fr) || !!busy} onClick={() => void addOne(fr)} aria-label={has(fr) ? `${fr} is in your pool` : `Add ${fr} to your pool`}>
      {has(fr) ? "In your pool" : busy === fr ? "Adding…" : label}
    </button>
  );
  return { has, addOne, button, busy };
}

function TableBlock({ block, chatId, inPool }: { block: AskTable } & BlockProps) {
  const pool = usePoolButton(chatId, inPool);
  const cols = Math.max(...block.rows.map((r) => r.length), block.columns?.length ?? 0);
  return (
    <div className={s.block}>
      <div className={s.blockHead}>
        <span className={s.mono}>{block.title}</span>
        {block.lemma ? pool.button(block.lemma, "+ Add as a card") : null}
      </div>
      <div className={s.tableScroll}>
        <table className={s.table} style={{ minWidth: cols > 2 ? cols * 130 : undefined }}>
          {block.columns ? (
            <thead>
              <tr>
                {block.columns.map((c, i) => (
                  <th key={i} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i}>
                {Array.from({ length: cols }, (_, j) => (
                  <td key={j} lang="fr">
                    {row[j] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function WordsBlock({ block, chatId, inPool }: { block: AskWords } & BlockProps) {
  const pool = usePoolButton(chatId, inPool);
  const missing = block.items.filter((i) => !pool.has(i.fr));
  const addAll = async () => {
    for (const i of missing) await pool.addOne(i.fr);
  };
  return (
    <div className={s.block}>
      <p className={`${s.mono} ${s.blockPad}`}>{block.title}</p>
      <ul className={s.wordList}>
        {block.items.map((item) => (
          <li key={item.fr} className={s.wordRow}>
            <span className={s.wordText}>
              <em className={s.wordFr} lang="fr">
                {item.fr}
              </em>{" "}
              <span className={s.muted}>{item.note ?? item.en}</span>
              {item.note ? <span className={s.wordEn}>{item.en}</span> : null}
            </span>
            {pool.button(item.fr)}
          </li>
        ))}
      </ul>
      {missing.length > 1 ? (
        <button type="button" className={s.addAll} disabled={!!pool.busy} onClick={() => void addAll()}>
          Add all {missing.length} to my pool
        </button>
      ) : null}
    </div>
  );
}

function ExamplesBlock({ block }: { block: AskExamples }) {
  return (
    <div className={`${s.block} ${s.blockPad}`}>
      <p className={s.mono}>Examples</p>
      <ul className={s.examples}>
        {block.items.map((e, i) => (
          <li key={i}>
            <span className={s.exampleFr} lang="fr">
              « {e.fr} »
            </span>
            <span className={s.muted}>{e.en}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ContrastBlock({ block, chatId, inPool }: { block: AskContrast } & BlockProps) {
  const pool = usePoolButton(chatId, inPool);
  return (
    <div className={s.contrast}>
      {block.items.map((item) => (
        <div key={item.fr} className={`${s.block} ${s.blockPad}`}>
          <p className={s.contrastFr} lang="fr">
            {item.fr}
          </p>
          <p className={s.muted}>{item.en}</p>
          <p className={s.contrastWhen}>{item.when}</p>
          {pool.button(item.fr)}
        </div>
      ))}
    </div>
  );
}

function CheckBlock({ block }: { block: AskCheck }) {
  const [chosen, setChosen] = useState<number | null>(null);
  const answered = chosen !== null;
  return (
    <div className={`${s.block} ${s.blockPad}`}>
      <p className={s.mono}>Quick check</p>
      <p className={s.checkQuestion} lang="fr">
        {block.question}
      </p>
      <div className={s.checkChoices}>
        {block.choices.map((c, i) => (
          <button
            key={c}
            type="button"
            lang="fr"
            className={`${s.choice} ${answered ? (i === block.answerIndex ? s.choiceRight : i === chosen ? s.choiceMissed : s.choiceIdle) : ""}`}
            disabled={answered}
            onClick={() => setChosen(i)}
          >
            {c}
          </button>
        ))}
      </div>
      {answered ? (
        <p className={chosen === block.answerIndex ? s.right : s.amber} role="status">
          {chosen === block.answerIndex ? "Right." : `It's « ${block.choices[block.answerIndex]} ».`} {block.why}
        </p>
      ) : null}
    </div>
  );
}

const TAP_MS = 350;
type Outcome = { given: string; check: AskQuizCheck; edited: boolean };

/** "Say this out loud": one sentence at a time, spoken or typed, checked like a card. Feedback only. */
function QuizBlock({ block, onSend }: { block: AskQuiz } & BlockProps) {
  const [index, setIndex] = useState(0);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const item = block.items[index];
  const finished = index >= block.items.length;

  if (finished) {
    const hard = block.items.filter((_, i) => {
      const o = outcomes[i];
      return !o || o.check.verdict !== "right" || o.edited;
    });
    const right = outcomes.filter((o) => o.check.verdict === "right").length;
    return (
      <div className={s.quiz}>
        <p className={s.quizLabel}>Round done</p>
        <p className={s.quizSentence}>
          {right} of {block.items.length} right{hard.length === 0 ? ", without a stumble." : "."}
        </p>
        {onSend ? (
          <Button
            variant="ink"
            onClick={() =>
              onSend(
                hard.length
                  ? `Another round, please. These were hard: ${hard.map((h) => `"${h.en}"`).join(", ")}.`
                  : "Another round, a little harder.",
              )
            }
          >
            {hard.length ? "Another round, on the hard ones" : "Another round, harder"}
          </Button>
        ) : null}
        <p className={s.quizNote}>Practice only: nothing here changes your schedule.</p>
      </div>
    );
  }

  return (
    <div className={s.quiz}>
      <p className={s.quizLabel}>
        {block.title} · {index + 1} of {block.items.length}
      </p>
      <p className={s.quizSentence}>"{item!.en}"</p>
      <QuizAnswer
        key={index}
        english={item!.en}
        model={item!.fr}
        onDone={(o) => setOutcomes((all) => [...all.slice(0, index), o])}
        onNext={() => setIndex((i) => i + 1)}
        last={index === block.items.length - 1}
      />
    </div>
  );
}

function QuizAnswer({ english, model, onDone, onNext, last }: { english: string; model: string; onDone: (o: Outcome) => void; onNext: () => void; last: boolean }) {
  const speech = useSpeech("fr");
  const check = useQuizCheck();
  const [typing, setTyping] = useState(speech.path === "none");
  const [draft, setDraft] = useState("");
  const [result, setResult] = useState<Outcome | null>(null);
  const [pressedAt, setPressedAt] = useState(0);
  const listening = speech.state === "listening";
  const heard = speech.state === "done";
  const text = draft;
  // The transcript lands in the field, to fix before checking.
  useEffect(() => {
    if (speech.state === "done") setDraft(speech.text);
  }, [speech.state, speech.text]);

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (listening) return speech.stop();
    setPressedAt(Date.now());
    setDraft("");
    speech.start();
  };
  const up = () => {
    if (listening && Date.now() - pressedAt >= TAP_MS) speech.stop();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const answer = typeAccents(text).trim();
    if (!answer || check.isPending) return;
    try {
      const r = await check.mutateAsync({ english, model, answer });
      const o = { given: answer, check: r, edited: heard && answer !== speech.text.trim() };
      setResult(o);
      onDone(o);
    } catch {
      // The error shows below; the answer stays, to send again.
    }
  };

  if (result) {
    const v = result.check.verdict;
    return (
      <div className={s.quizResult} role="status">
        <p className={s.quizGiven} lang="fr">
          « {result.given} »
        </p>
        <p className={v === "right" ? s.right : s.amber}>
          {v === "right" ? "Right." : v === "close" ? "Nearly." : "Not quite."}
          {result.check.corrected ? (
            <>
              {" "}
              <span lang="fr">« {result.check.corrected} »</span>
            </>
          ) : null}
        </p>
        {result.check.explanation ? <p className={s.quizNote}>{result.check.explanation}</p> : null}
        {v === "right" && model ? (
          <p className={s.quizNote}>
            Another way: <span lang="fr">« {model} »</span>
          </p>
        ) : null}
        <Button variant="ink" onClick={onNext} autoFocus>
          {last ? "Finish the round" : "Next"}
        </Button>
      </div>
    );
  }

  return (
    <form className={s.quizForm} onSubmit={submit}>
      {!typing ? (
        <div className={s.quizMicRow}>
          <button
            type="button"
            className={`${s.holdButton} ${listening ? s.holdLive : ""}`}
            onPointerDown={down}
            onPointerUp={up}
            onPointerLeave={up}
            onContextMenu={(e) => e.preventDefault()}
            disabled={speech.state === "transcribing" || check.isPending}
          >
            <MicIcon />
            {listening ? "Listening… let go to stop" : speech.state === "transcribing" ? "Transcribing…" : "Hold to answer"}
          </button>
          <button type="button" className={s.linkButton} onClick={() => setTyping(true)}>
            or type it
          </button>
        </div>
      ) : null}
      {listening && speech.interim ? (
        <p className={s.quizNote} lang="fr">
          {speech.interim}
        </p>
      ) : null}
      {speech.error ? <p className={s.amber}>{speech.error}</p> : null}
      {typing || heard ? (
        <>
          <input
            className={s.quizInput}
            lang="fr"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={typing}
            value={text}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Your French"
            aria-label="Your French"
          />
          <Button type="submit" variant="primary" disabled={!text.trim() || check.isPending}>
            {check.isPending ? "Checking…" : check.isError ? "Try again" : "Check"}
          </Button>
        </>
      ) : null}
      {check.error ? <p className={s.amber}>{check.error instanceof ApiError ? check.error.message : "Couldn't check that just now."}</p> : null}
    </form>
  );
}
