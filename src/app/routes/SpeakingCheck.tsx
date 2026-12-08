// The M3 gate, measured: the run of sessions answered aloud, how speaking
// cards were answered by time of day, and the latest diagnoses to spot-check.
// Spot-check marks stay on this device: it's a one-off count for the gate.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import type { SpeakingStats } from "../../shared/types.ts";
import { api, unwrap } from "../lib/api.ts";
import s from "./screens.module.css";

const KEY = "carnet.spotCheck";
type Marks = Record<string, "right" | "wrong">;

function loadMarks(): Marks {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Marks;
  } catch {
    return {};
  }
}

function saveMarks(marks: Marks) {
  try {
    localStorage.setItem(KEY, JSON.stringify(marks));
  } catch {
    // Private mode: the marks last for this visit only.
  }
}

const pct = (n: number, d: number) => (d === 0 ? "–" : `${Math.round((n / d) * 100)}%`);

const KINDS: Record<string, string> = {
  forgot: "Forgot",
  confused_pair: "Confused with another word",
  false_cognate: "False friend",
  wrong_form: "Wrong form",
  wrong_tense: "Missed the tense or person",
  unusable: "Not an answer",
};

export default function SpeakingCheck() {
  const stats = useQuery({ queryKey: ["stats", "speaking"], queryFn: () => unwrap(api.stats.speaking.$get()) });
  const [marks, setMarks] = useState<Marks>(loadMarks);
  const mark = (id: string, v: "right" | "wrong") => {
    const next = { ...marks, [id]: v };
    setMarks(next);
    saveMarks(next);
  };

  const t = stats.data;
  return (
    <div className={s.screen}>
      <header className={s.header}>
        <div>
          <Link to="/settings" className={s.back}>
            ← Settings
          </Link>
          <h1 className={s.title}>Speaking check</h1>
        </div>
      </header>
      {stats.isPending ? null : !t ? (
        <div className={s.empty}>
          <p className={s.emptyTitle}>Couldn't load the numbers.</p>
          <p>Check your connection and try again.</p>
        </div>
      ) : (
        <Body t={t} marks={marks} mark={mark} />
      )}
    </div>
  );
}

function Body({ t, marks, mark }: { t: SpeakingStats; marks: Marks; mark: (id: string, v: "right" | "wrong") => void }) {
  const answered = t.total.spoken + t.total.typed + t.total.skipped;
  const judged = t.diagnoses.filter((d) => marks[d.id]);
  const right = judged.filter((d) => marks[d.id] === "right").length;
  return (
    <>
      <section className={s.sessionCard} aria-labelledby="gate">
        <p className={s.label}>M3 gate · answered aloud</p>
        <h2 id="gate" className={s.sessionTitle}>
          {t.gate.streak} of {t.gate.needed} sessions
        </h2>
        <div className={s.meterBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.gate.needed} aria-valuenow={t.gate.streak}>
          <span style={{ width: `${Math.min(100, (t.gate.streak / t.gate.needed) * 100)}%` }} />
        </div>
        <p className={s.sessionLine}>
          In a row, newest first, with every speaking card said out loud. A typed or skipped speaking card starts the count again.
          Sessions without speaking cards don't count either way.
        </p>
      </section>

      <section className={s.section} aria-labelledby="modes">
        <h2 id="modes" className={s.label}>
          Speaking cards, {answered} answered
        </h2>
        <div className={s.rows}>
          {(["morning", "afternoon", "evening"] as const).map((part) => {
            const p = t.byPart[part];
            const n = p.spoken + p.typed + p.skipped;
            return (
              <div key={part} className={s.row}>
                <span>{part[0]!.toUpperCase() + part.slice(1)}</span>
                <span>
                  {n === 0 ? "none yet" : `${pct(p.spoken, n)} aloud · ${pct(p.typed, n)} typed · ${pct(p.skipped, n)} skipped`}
                </span>
              </div>
            );
          })}
          <div className={s.row}>
            <span>Transcripts fixed by hand</span>
            <span>{t.editedShare === null ? "–" : pct(t.editedShare, 1)}</span>
          </div>
          <div className={s.row}>
            <span>Flagged as unfair</span>
            <span>{t.contested}</span>
          </div>
        </div>
        <p className={s.note}>Skipping evenly all day suggests the grading is too harsh; skipping mostly at one time suggests the place, not the card.</p>
      </section>

      <section className={s.section} aria-labelledby="spot">
        <h2 id="spot" className={s.label}>
          Spot-check: {judged.length} of {t.diagnoses.length} marked · {pct(right, judged.length)} named the real mistake
        </h2>
        <p className={s.note}>
          For each, did Carnet name the real mistake? The gate needs about 80% over fifty. Only corrections made since this check
          existed are listed.
        </p>
        {t.diagnoses.length === 0 ? (
          <div className={s.empty}>
            <p className={s.emptyTitle}>No corrections yet.</p>
            <p>They appear here after rung 3 to 5 answers that weren't simply right.</p>
          </div>
        ) : (
          <ul className={s.inbox}>
            {t.diagnoses.map((d) => (
              <li key={d.id} className={s.checkRow}>
                <p className={s.label}>
                  {d.lemma} · rung {d.rung} · {d.errorKind ? (KINDS[d.errorKind] ?? d.errorKind) : "Passed with a note"}
                  {d.contested ? " · flagged" : ""}
                </p>
                <p className={s.inboxWord} lang="fr">
                  « {d.answer} »
                </p>
                {d.diagnosis.corrected ? (
                  <p className={s.inboxMeta} lang="fr">
                    → {d.diagnosis.corrected}
                  </p>
                ) : null}
                {d.diagnosis.explanation ? <p className={s.inboxMeta}>{d.diagnosis.explanation}</p> : null}
                <div className={s.checkButtons} role="group" aria-label="Was the diagnosis right?">
                  <button type="button" className={s.checkButton} aria-pressed={marks[d.id] === "right"} onClick={() => mark(d.id, "right")}>
                    Right diagnosis
                  </button>
                  <button type="button" className={s.checkButton} aria-pressed={marks[d.id] === "wrong"} onClick={() => mark(d.id, "wrong")}>
                    Wrong
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
