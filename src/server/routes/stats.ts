// The M3 gate, measured (MILESTONES.md, M3 gate; FRONTEND.md, metrics): the
// run of sessions with every speaking card answered aloud, how speaking cards
// were answered by time of day, and the latest diagnoses to spot-check.
import { and, desc, eq, isNotNull, lt } from "drizzle-orm";
import { Hono } from "hono";
import { reviews, sessionsGenerated, users, words } from "../../db/schema.sqlite.ts";
import { isSpeaking } from "../../shared/cards.ts";
import type { SpeakingStats } from "../../shared/types.ts";
import type { AppEnv } from "../env.ts";
import { requireAuth } from "../middleware/auth.ts";

export const GATE_SESSIONS = 20;
export const SPOT_CHECK = 50;

type Mode = "spoken" | "typed" | "skipped";
type Part = "morning" | "afternoon" | "evening";

function partOfDay(ms: number, timeZone: string): Part {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone }).format(ms));
  return hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

export const statsRoutes = new Hono<AppEnv>().use(requireAuth).get("/speaking", async (c) => {
  const { ctx, user } = c.var;
  const tz = (await ctx.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, user.id)).get())?.timezone ?? "UTC";

  const spoken = await ctx.db
    .select({ sessionId: reviews.sessionId, wordId: reviews.wordId, mode: reviews.answerMode, edited: reviews.edited, createdAt: reviews.createdAt })
    .from(reviews)
    .where(and(eq(reviews.userId, user.id), isNotNull(reviews.answerMode)))
    .all();

  // How speaking cards were answered, overall and by part of day.
  const empty = (): Record<Mode, number> => ({ spoken: 0, typed: 0, skipped: 0 });
  const total = empty();
  const byPart: Record<Part, Record<Mode, number>> = { morning: empty(), afternoon: empty(), evening: empty() };
  let edited = 0;
  for (const r of spoken) {
    const mode = r.mode as Mode;
    total[mode] += 1;
    byPart[partOfDay(r.createdAt, tz)][mode] += 1;
    if (mode === "spoken" && r.edited) edited += 1;
  }

  // The gate's run: newest first, sessions with speaking cards only; one typed, skipped
  // or unanswered speaking card ends it. Today's unfinished session doesn't count yet.
  const sessions = await ctx.db
    .select({ id: sessionsGenerated.id, slot: sessionsGenerated.slot, forDate: sessionsGenerated.forDate, cards: sessionsGenerated.cards, completedAt: sessionsGenerated.completedAt })
    .from(sessionsGenerated)
    .where(eq(sessionsGenerated.userId, user.id))
    .orderBy(desc(sessionsGenerated.forDate))
    .limit(90)
    .all();
  const order = ["evening", "midday", "morning"];
  sessions.sort((a, b) => (a.forDate === b.forDate ? order.indexOf(a.slot) - order.indexOf(b.slot) : a.forDate < b.forDate ? 1 : -1));
  let streak = 0;
  for (const s of sessions) {
    if (s.slot === "practice") continue;
    const speakingIds = s.cards.filter(isSpeaking).map((k) => k.wordId);
    if (speakingIds.length === 0) continue;
    const answers = spoken.filter((r) => r.sessionId === s.id && speakingIds.includes(r.wordId));
    const allAloud = answers.length === speakingIds.length && answers.every((r) => r.mode === "spoken");
    if (allAloud) {
      streak += 1;
      continue;
    }
    if (s.completedAt === null && answers.every((r) => r.mode === "spoken")) continue; // still going
    break;
  }

  // The latest diagnoses that weren't a clean pass: what the learner was told.
  const checked = await ctx.db
    .select({
      id: reviews.id,
      lemma: words.lemma,
      rung: reviews.rung,
      answer: reviews.answerText,
      grade: reviews.grade,
      errorKind: reviews.errorKind,
      diagnosis: reviews.diagnosis,
      contested: reviews.contested,
      createdAt: reviews.createdAt,
    })
    .from(reviews)
    .innerJoin(words, eq(words.id, reviews.wordId))
    .where(and(eq(reviews.userId, user.id), isNotNull(reviews.diagnosis), lt(reviews.grade, 3)))
    .orderBy(desc(reviews.createdAt))
    .limit(SPOT_CHECK)
    .all();

  const contested = (
    await ctx.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.userId, user.id), eq(reviews.contested, true)))
      .all()
  ).length;

  const view: SpeakingStats = {
    gate: { streak, needed: GATE_SESSIONS },
    total,
    byPart,
    editedShare: total.spoken > 0 ? edited / total.spoken : null,
    contested,
    diagnoses: checked.map((d) => ({ ...d, answer: d.answer ?? "", diagnosis: d.diagnosis ?? { explanation: null, corrected: null, mixedUpWith: null, meaning: null } })),
  };
  return c.json(view, 200);
});

