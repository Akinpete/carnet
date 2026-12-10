import { AskLink } from "../components/AskLink.tsx";
import { useNavigate, useSearchParams } from "react-router";
import { lazy, Suspense } from "react";
import type { TodayView } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { useToday } from "../lib/review.ts";
import s from "./screens.module.css";

const Skills = lazy(() => import("../skills/Skills.tsx").then((m) => ({ default: m.Skills })));

const cards = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
const minutes = (n: number) => {
  const m = Math.max(1, Math.round((n * 20) / 60));
  return `About ${m} ${m === 1 ? "minute" : "minutes"}.`;
};

/**
 * The Review tab: up to three sessions a day, each opening only when words
 * are really due, and practice, which never touches the schedule.
 */
export default function Review() {
  const today = useToday();
  const t = today.data;
  const [params, setParams] = useSearchParams();
  // Today by default; Skills when nothing is waiting there (M7).
  const idle = t?.state === "nothing_due" || t?.state === "completed";
  const asked = params.get("view");
  const view = asked === "skills" || asked === "today" ? asked : idle ? "skills" : "today";
  const show = (v: "today" | "skills") => setParams(v === "today" ? { view: "today" } : { view: "skills" }, { replace: true });

  return (
    <div className={view === "skills" ? `${s.screen} ${s.wide}` : s.screen}>
      <header className={s.header}>
        <h1 className={s.wordmark}>Review</h1>
        <AskLink />
      </header>

      <div className={s.segmented} role="tablist" aria-label="Review">
        {(["today", "skills"] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? s.segmentOn : s.segment} onClick={() => show(v)}>
            {v === "today" ? "Today" : "Skills"}
          </button>
        ))}
      </div>

      {view === "skills" ? (
        <Suspense>
          <Skills />
        </Suspense>
      ) : today.isPending ? null : today.isError || !t ? (
        <div className={s.empty}>
          <p className={s.emptyTitle}>Couldn't load today's session.</p>
          <p>Check your connection and try again.</p>
        </div>
      ) : (
        <>
          <Session t={t} />
          {t.practice > 0 ? <Practice /> : null}
        </>
      )}
    </div>
  );
}

function Session({ t }: { t: TodayView }) {
  const navigate = useNavigate();
  const open = () => navigate(`/review/session?slot=${t.slot ?? "morning"}`);

  if (t.state === "in_progress") {
    return (
      <div className={s.sessionCard}>
        <p className={s.label}>{t.done > 0 ? "Another session" : "Today's session"}</p>
        <h2 className={s.sessionTitle}>
          {t.total - t.answered} of {t.total} cards left
        </h2>
        <p className={s.sessionLine}>Pick up where you stopped.</p>
        <Button variant="primary" block onClick={open}>
          Continue
        </Button>
      </div>
    );
  }

  if (t.state === "nothing_due") {
    return (
      <div className={s.empty}>
        <p className={s.emptyTitle}>Nothing due today.</p>
        <p>Add a word on Capture and it will be in today's session.</p>
      </div>
    );
  }

  if (t.state === "ready" && t.done === 0) {
    return (
      <div className={s.sessionCard}>
        <p className={s.label}>Today's session</p>
        <h2 className={s.sessionTitle}>{cards(t.total)}</h2>
        <p className={s.sessionLine}>{minutes(t.total)}</p>
        <Button variant="primary" block onClick={open}>
          Start
        </Button>
      </div>
    );
  }

  // At least one session is done today.
  return (
    <div className={s.sessionCard}>
      <p className={s.label}>Today</p>
      <h2 className={s.sessionTitle}>{t.state === "ready" ? "More is due." : "Done for today."}</h2>
      <p className={s.sessionLine}>
        {cards(t.reviewedToday)} reviewed so far.{" "}
        {t.state === "ready"
          ? `${cards(t.total)} ready for another session: words you've added since, or ones that didn't fit.`
          : t.slot
            ? "Words you add later today can go into another session."
            : "That's all three sessions for today. The rest come back when they're due."}
      </p>
      {t.state === "ready" ? (
        <Button variant="primary" block onClick={open}>
          Start another session
        </Button>
      ) : null}
    </div>
  );
}

function Practice() {
  const navigate = useNavigate();
  return (
    <div className={s.sessionCard}>
      <p className={s.label}>Practice</p>
      <h2 className={s.sessionTitle}>Go over words that aren't due.</h2>
      <p className={s.sessionLine}>
        Up to ten of your weakest words. It doesn't change when they come back, so it's safe whenever you like.
      </p>
      <Button block onClick={() => navigate("/review/session?slot=practice")}>
        Practise
      </Button>
    </div>
  );
}
