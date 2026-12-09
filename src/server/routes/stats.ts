// The M3 gate, measured (MILESTONES.md, M3 gate; FRONTEND.md, metrics): the
// run of sessions with every speaking card answered aloud, how speaking cards
// were answered by time of day, and the latest diagnoses to spot-check.
import { and, desc, eq, gt, gte, isNotNull, lt } from "drizzle-orm";
import { Hono } from "hono";
import { askChats, journalEntries, reviews, sessionsGenerated, userWords, users, words } from "../../db/schema.sqlite.ts";
import { isSpeaking } from "../../shared/cards.ts";
import type { AskStats, JournalStats, SpeakingStats } from "../../shared/types.ts";
import type { Db } from "../ctx.ts";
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

export const JOURNAL_ENTRIES = 10;
export const JOURNAL_WORDS = 5;

export const ASK_CARDS = 10;
export const ASK_WORDS = 5;
const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;

/** Words reviewed in one of the daily sessions (practice and drills don't count). */
async function seenInSessions(db: Db, userId: string): Promise<Set<string>> {
  const real = new Set(
    (await db.select({ id: sessionsGenerated.id, slot: sessionsGenerated.slot }).from(sessionsGenerated).where(eq(sessionsGenerated.userId, userId)).all())
      .filter((x) => x.slot !== "practice" && x.slot !== "grammar")
      .map((x) => x.id),
  );
  const reviewed = await db.select({ wordId: reviews.wordId, sessionId: reviews.sessionId }).from(reviews).where(eq(reviews.userId, userId)).all();
  return new Set(reviewed.filter((r) => r.sessionId && real.has(r.sessionId)).map((r) => r.wordId));
}

export const statsRoutes = new Hono<AppEnv>().use(requireAuth)
  // The M6 gate: cards asked about in the last two weeks, and words added from chats since seen in a session.
  .get("/ask", async (c) => {
    const { ctx, user } = c.var;
    const asked = await ctx.db
      .select({ id: askChats.id })
      .from(askChats)
      .where(and(eq(askChats.userId, user.id), isNotNull(askChats.wordId), gt(askChats.messageCount, 0), gte(askChats.createdAt, Date.now() - TWO_WEEKS_MS)))
      .all();
    const fromAsk = await ctx.db
      .select({ wordId: userWords.wordId, lemma: words.lemma })
      .from(userWords)
      .innerJoin(words, eq(words.id, userWords.wordId))
      .where(and(eq(userWords.userId, user.id), eq(userWords.origin, "ask")))
      .orderBy(desc(userWords.createdAt))
      .all();
    const seen = await seenInSessions(ctx.db, user.id);
    const view: AskStats = {
      cards: { count: asked.length, needed: ASK_CARDS },
      words: {
        seen: fromAsk.filter((w) => seen.has(w.wordId)).length,
        needed: ASK_WORDS,
        list: fromAsk.map((w) => ({ lemma: w.lemma, seen: seen.has(w.wordId) })),
      },
    };
    return c.json(view, 200);
  })
  // The M4 gate: days written in attempt mode, and journal words since seen in a real session.
  .get("/journal", async (c) => {
    const { ctx, user } = c.var;
    const lines = await ctx.db
      .select({ date: journalEntries.entryDate, mode: journalEntries.mode, attempt: journalEntries.attempt })
      .from(journalEntries)
      .where(eq(journalEntries.userId, user.id))
      .all();
    // An entry counts when the learner wrote French themselves that day (attempt, or hint then attempt).
    const days = new Map<string, number>();
    for (const l of lines) if (l.attempt) days.set(l.date, (days.get(l.date) ?? 0) + 1);

    const fromJournal = await ctx.db
      .select({ wordId: userWords.wordId, lemma: words.lemma, createdAt: userWords.createdAt })
      .from(userWords)
      .innerJoin(words, eq(words.id, userWords.wordId))
      .where(and(eq(userWords.userId, user.id), eq(userWords.origin, "journal")))
      .orderBy(desc(userWords.createdAt))
      .all();
    // Seen in a session: reviewed in one of the daily sessions (practice doesn't count).
    const realSessions = new Set(
      (
        await ctx.db
          .select({ id: sessionsGenerated.id, slot: sessionsGenerated.slot })
          .from(sessionsGenerated)
          .where(eq(sessionsGenerated.userId, user.id))
          .all()
      )
        .filter((x) => x.slot !== "practice" && x.slot !== "grammar")
        .map((x) => x.id),
    );
    const reviewed = await ctx.db
      .select({ wordId: reviews.wordId, sessionId: reviews.sessionId })
      .from(reviews)
      .where(eq(reviews.userId, user.id))
      .all();
    const seen = new Set(reviewed.filter((r) => r.sessionId && realSessions.has(r.sessionId)).map((r) => r.wordId));

    const view: JournalStats = {
      entries: { count: days.size, needed: JOURNAL_ENTRIES, days: [...days].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([date, lines]) => ({ date, lines })) },
      words: {
        seen: fromJournal.filter((w) => seen.has(w.wordId)).length,
        needed: JOURNAL_WORDS,
        list: fromJournal.map((w) => ({ lemma: w.lemma, seen: seen.has(w.wordId) })),
      },
    };
    return c.json(view, 200);
  })
  .get("/speaking", async (c) => {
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
    if (s.slot === "practice" || s.slot === "grammar") continue;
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

