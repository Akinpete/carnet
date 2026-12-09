// The M4 gate, measured: days written in attempt mode, and words from journal
// mistakes that have since come up in a daily session.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../lib/api.ts";
import { frenchLongDay } from "../lib/dates.ts";
import s from "./screens.module.css";

export default function JournalCheck() {
  const stats = useQuery({ queryKey: ["stats", "journal"], queryFn: () => unwrap(api.stats.journal.$get()) });
  const t = stats.data;
  return (
    <div className={s.screen}>
      <header className={s.header}>
        <div>
          <Link to="/settings" className={s.back}>
            ← Settings
          </Link>
          <h1 className={s.title}>Journal check</h1>
        </div>
      </header>
      {stats.isPending ? null : !t ? (
        <div className={s.empty}>
          <p className={s.emptyTitle}>Couldn't load the numbers.</p>
          <p>Check your connection and try again.</p>
        </div>
      ) : (
        <>
          <section className={s.sessionCard} aria-labelledby="entries">
            <p className={s.label}>M4 gate · entries written yourself</p>
            <h2 id="entries" className={s.sessionTitle}>
              {Math.min(t.entries.count, t.entries.needed)} of {t.entries.needed} entries
            </h2>
            <div className={s.meterBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.entries.needed} aria-valuenow={t.entries.count}>
              <span style={{ width: `${Math.min(100, (t.entries.count / t.entries.needed) * 100)}%` }} />
            </div>
            <p className={s.sessionLine}>A day counts when you wrote at least one line's French yourself: "I attempt it", or a hint and then your own attempt. "Show me" lines don't count.</p>
          </section>

          <section className={s.sessionCard} aria-labelledby="words">
            <p className={s.label}>M4 gate · journal words seen in a session</p>
            <h2 id="words" className={s.sessionTitle}>
              {Math.min(t.words.seen, t.words.needed)} of {t.words.needed} words
            </h2>
            <div className={s.meterBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.words.needed} aria-valuenow={t.words.seen}>
              <span style={{ width: `${Math.min(100, (t.words.seen / t.words.needed) * 100)}%` }} />
            </div>
            <p className={s.sessionLine}>Words your journal added to the pool, once they've come up in a daily session. Practice doesn't count.</p>
          </section>

          {t.entries.days.length > 0 ? (
            <section className={s.section} aria-labelledby="days">
              <h2 id="days" className={s.label}>
                Days counted
              </h2>
              <div className={s.rows}>
                {t.entries.days.map((d) => (
                  <Link key={d.date} to={`/journal/${d.date}`} className={s.row} style={{ textDecoration: "none", color: "inherit" }}>
                    <span>{frenchLongDay(d.date)}</span>
                    <span>
                      {d.lines} {d.lines === 1 ? "line" : "lines"} written
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          <section className={s.section} aria-labelledby="list">
            <h2 id="list" className={s.label}>
              Words from your journal
            </h2>
            {t.words.list.length === 0 ? (
              <div className={s.empty}>
                <p className={s.emptyTitle}>None yet.</p>
                <p>When a journal line shows a word you didn't know, it lands here and in your pool.</p>
              </div>
            ) : (
              <div className={s.rows}>
                {t.words.list.map((w) => (
                  <div key={w.lemma} className={s.row}>
                    <span lang="fr">{w.lemma}</span>
                    <span>{w.seen ? "Seen in a session" : "Waiting for a session"}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
