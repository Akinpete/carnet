// Ask, by day (canvas AskDays.dc.html): "Ask anything in French", today's
// and yesterday's chats, older days folded.
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import type { AskChatSummary } from "../../shared/ask.ts";
import { ApiError } from "../lib/api.ts";
import { useAskIndex, useStartChat } from "../lib/ask.ts";
import { frenchDayLabel, frenchLongDay } from "../lib/dates.ts";
import { useMe } from "../lib/session.ts";
import s from "./Ask.module.css";

const time = (ms: number) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dayBefore = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};
const dayLabel = (iso: string) => frenchDayLabel(new Date(`${iso}T12:00:00Z`), "UTC");

export default function AskList() {
  const navigate = useNavigate();
  const me = useMe().data;
  const index = useAskIndex();
  const start = useStartChat();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const ask = () => start.mutate(null, { onSuccess: ({ id }) => navigate(`/ask/${id}`) });

  const data = index.data;
  const days = new Map<string, AskChatSummary[]>();
  for (const c of data?.chats ?? []) days.set(c.day, [...(days.get(c.day) ?? []), c]);
  const today = data?.today ?? "";
  const yesterday = today ? dayBefore(today) : "";

  return (
    <div className={s.list}>
      <header className={s.listHead}>
        <h1 className={s.listTitle}>Ask</h1>
        <span className={s.mono}>{frenchDayLabel(new Date(), me?.timezone)}</span>
      </header>

      <button type="button" className={s.askAnything} onClick={ask} disabled={start.isPending}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        {start.isPending ? "Opening…" : "Ask anything in French"}
      </button>
      {start.error ? <p className={s.amber}>{start.error instanceof ApiError ? start.error.message : "Couldn't start a chat."}</p> : null}

      {index.isPending ? null : index.isError ? (
        <p className={s.hint}>Couldn't load your questions. Check your connection.</p>
      ) : days.size === 0 ? (
        <p className={s.hint}>
          Nothing asked yet. After any card, right or wrong, « Ask AI » opens a chat about it. Or ask anything above.
        </p>
      ) : (
        [...days.entries()].map(([day, chats]) => {
          const recent = day === today || day === yesterday;
          const label = day === today ? "Today" : day === yesterday ? "Yesterday" : dayLabel(day);
          const shown = recent || open.has(day);
          return (
            <section key={day} className={s.day}>
              {recent ? (
                <div className={s.dayHead}>
                  <h2 className={s.monoInk}>{label}</h2>
                  <span className={s.mono}>
                    {chats.length} {chats.length === 1 ? "chat" : "chats"}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  className={s.dayFold}
                  aria-expanded={shown}
                  onClick={() => setOpen((o) => (o.has(day) ? new Set([...o].filter((d) => d !== day)) : new Set([...o, day])))}
                >
                  <span>{label}</span>
                  <span className={s.faint}>
                    {chats.length} <span aria-hidden="true">{shown ? "▾" : "›"}</span>
                  </span>
                </button>
              )}
              {shown ? (
                <ul className={s.chatList}>
                  {chats.map((c) => (
                    <li key={c.id}>
                      <Link to={`/ask/${c.id}`} className={s.chatRow}>
                        <span className={s.chatTop}>
                          <span className={s.chatTitle}>{c.title}</span>
                          <span className={s.mono}>{time(c.updatedAt)}</span>
                        </span>
                        {c.preview ? <span className={s.chatPreview}>{c.preview.replace(/\*/g, "")}</span> : null}
                        {c.origin !== "free" ? (
                          <span className={s.originTag}>
                            {c.origin === "journal" && c.journalDate
                              ? `From your journal · ${frenchLongDay(c.journalDate)}`
                              : c.origin === "missed"
                                ? "From a missed card"
                                : "From a card you got right"}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })
      )}
    </div>
  );
}
