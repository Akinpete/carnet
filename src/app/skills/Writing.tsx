// Writing practice (M7), after Writing.dc.html: a prompt for one kind of text
// with your own words, a live word counter, and a check against that kind's
// criteria with the one mistake most worth fixing. A draft, not a card: it
// moves no schedule.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { TENSE_NAMES } from "../../shared/cards.ts";
import { countWords, formatById } from "../../shared/formats.ts";
import type { WritingCheck, WritingTask } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { ApiError } from "../lib/api.ts";
import { useCheckDraft, useStartTask } from "../lib/skills.ts";
import p from "../session/Player.module.css";
import s from "./Writing.module.css";

export default function Writing() {
  const navigate = useNavigate();
  const { formatId = "" } = useParams();
  const format = formatById(formatId);
  const start = useStartTask();
  const check = useCheckDraft();
  const [task, setTask] = useState<WritingTask | null>(null);
  const [draft, setDraft] = useState("");
  const [result, setResult] = useState<WritingCheck | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current || !format) return;
    started.current = true;
    start.mutate(format.id, { onSuccess: setTask });
  }, [format, start]);

  const back = () => navigate("/review/writing");

  if (!format) {
    return (
      <div className={p.player}>
        <div className={p.centre}>
          <p className={p.doneTitle}>There's no such kind of text.</p>
          <Button variant="secondary" onClick={back}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (start.isError) {
    return (
      <div className={p.player}>
        <div className={p.centre}>
          <p className={p.doneTitle}>{start.error instanceof ApiError ? start.error.message : "Couldn't write a task just now."}</p>
          <Button variant="secondary" onClick={back}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  const words = countWords(draft);
  const left = format.minWords - words;
  const fix = result?.fix ?? null;

  const submit = () => {
    if (!task || !draft.trim() || check.isPending) return;
    check.mutate({ taskId: task.id, text: draft }, { onSuccess: setResult });
  };

  return (
    <div className={p.player}>
      <div className={p.top}>
        <div className={p.topRow}>
          <button type="button" className={p.close} onClick={back}>
            Close
          </button>
          <span className={p.mono} lang="fr">
            {format.name}
          </span>
        </div>
      </div>

      <main className={s.main}>
        <p className={p.monoSmall}>
          Writing · <button type="button" className={s.change} onClick={back}>Kind of text · change</button>
        </p>
        {task ? (
          <>
            <p className={s.prompt} lang="fr">
              {task.prompt}
            </p>
            <div className={s.tags}>
              {task.tenses.map((t) => (
                <span key={t} className={s.tag}>
                  {TENSE_NAMES[t]}
                </span>
              ))}
              {task.lockedTenses.map((t) => (
                <span key={t} className={s.tagLocked} title="Not asked for: your grammar stage hasn't reached it">
                  {TENSE_NAMES[t]} · later
                </span>
              ))}
              <span className={s.tag}>{format.minWords} mots minimum</span>
              <span className={s.tag} lang="fr">
                À {task.addressee.replace(/^(votre|ton|ta) /i, "")}
              </span>
            </div>
            {task.use.length > 0 ? (
              <p className={s.use}>
                Try to use{" "}
                {task.use.map((u, i) => (
                  <span key={u}>
                    {i > 0 ? (i === task.use.length - 1 ? " and " : ", ") : ""}
                    <em lang="fr">{u}</em>
                  </span>
                ))}
                .
              </p>
            ) : null}
          </>
        ) : (
          <p className={p.mono} aria-busy="true">
            Writing a prompt from your words…
          </p>
        )}

        <label className={s.fieldLabel} htmlFor="draft">
          Your text
        </label>
        <textarea
          id="draft"
          className={s.field}
          lang="fr"
          rows={8}
          value={draft}
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value);
            setResult(null);
          }}
        />
        <p className={left > 0 ? s.counter : s.counterDone} aria-live="polite">
          {words} / {format.minWords} mots minimum{left > 0 ? ` · encore ${left}` : ""}
          {words > format.maxWords ? ` · ${words - format.maxWords} over ${format.maxWords}` : ""}
        </p>

        {fix ? (
          <section className={s.fix} aria-label="One to fix">
            <p className={p.monoSmall}>One to fix</p>
            <p className={s.fixLine} lang="fr">
              <s className={s.wrong}>{fix.wrong}</s> → <span className={s.right}>{fix.right}</span>
            </p>
            <p className={s.fixWhy}>{fix.explanation}</p>
          </section>
        ) : null}

        {result ? (
          <ul className={s.criteria} aria-label="Against the format">
            {result.criteria.map((c) => (
              <li key={c.id} className={c.met ? s.met : s.unmet}>
                <span aria-hidden="true">{c.met ? "✓" : "○"}</span>
                <span>
                  <span className={s.visuallyHidden}>{c.met ? "Done: " : "Not yet: "}</span>
                  {c.met ? c.label : (c.note ?? c.label)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {check.isError ? (
          <p className={s.error} role="alert">
            {check.error instanceof ApiError ? check.error.message : "Couldn't check that just now."}
          </p>
        ) : null}
      </main>

      <div className={s.actions}>
        <Button variant="ink" block disabled={!task || !draft.trim() || check.isPending} onClick={submit}>
          {check.isPending ? "Checking…" : result ? "Check again" : "Check"}
        </Button>
      </div>
    </div>
  );
}
