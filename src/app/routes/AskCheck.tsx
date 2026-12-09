// The M6 gate, measured: cards asked about in the last two weeks, and words
// added from chats that have since come up in a daily session.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap } from "../lib/api.ts";
import s from "./screens.module.css";

export default function AskCheck() {
  const stats = useQuery({ queryKey: ["stats", "ask"], queryFn: () => unwrap(api.stats.ask.$get()) });
  const t = stats.data;
  return (
    <div className={s.screen}>
      <header className={s.header}>
        <div>
          <Link to="/settings" className={s.back}>
            ← Settings
          </Link>
          <h1 className={s.title}>Ask check</h1>
        </div>
      </header>
      {stats.isPending ? null : !t ? (
        <div className={s.empty}>
          <p className={s.emptyTitle}>Couldn't load the numbers.</p>
          <p>Check your connection and try again.</p>
        </div>
      ) : (
        <>
          <section className={s.sessionCard} aria-labelledby="cards">
            <p className={s.label}>M6 gate · cards asked about, last 14 days</p>
            <h2 id="cards" className={s.sessionTitle}>
              {Math.min(t.cards.count, t.cards.needed)} of {t.cards.needed} cards
            </h2>
            <div className={s.meterBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.cards.needed} aria-valuenow={t.cards.count}>
              <span style={{ width: `${Math.min(100, (t.cards.count / t.cards.needed) * 100)}%` }} />
            </div>
            <p className={s.sessionLine}>A card counts once you've asked at least one question about it with « Ask AI », right or wrong. Free questions don't count here.</p>
          </section>

          <section className={s.sessionCard} aria-labelledby="words">
            <p className={s.label}>M6 gate · words from chats seen in a session</p>
            <h2 id="words" className={s.sessionTitle}>
              {Math.min(t.words.seen, t.words.needed)} of {t.words.needed} words
            </h2>
            <div className={s.meterBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.words.needed} aria-valuenow={t.words.seen}>
              <span style={{ width: `${Math.min(100, (t.words.seen / t.words.needed) * 100)}%` }} />
            </div>
            <p className={s.sessionLine}>Words you added with « + Pool » in a chat, once they've come up in a daily session. Practice doesn't count.</p>
          </section>

          <section className={s.section} aria-labelledby="list">
            <h2 id="list" className={s.label}>
              Words from your chats
            </h2>
            {t.words.list.length === 0 ? (
              <div className={s.empty}>
                <p className={s.emptyTitle}>None yet.</p>
                <p>Tap « + Pool » on a word in a chat and it lands here and in your sessions.</p>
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
