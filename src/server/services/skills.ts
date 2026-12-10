// Skills (M7): sessions that practise one skill on demand, and the read-out
// of where each skill stands. Level is never set; it's counted from answers.
import { and, eq, gte, lte } from "drizzle-orm";
import { reviews, sessionsGenerated, userWords, words } from "../../db/schema.sqlite.ts";
import type { Card } from "../../shared/cards.ts";
import { legacySkillOf, minutesFor, SKILLS, skillOf, type Skill } from "../../shared/skills.ts";
import type { SkillLine, SkillsView } from "../../shared/types.ts";
import type { Ctx, Db } from "../ctx.ts";
import {
  buildCards,
  chooseConstraints,
  ensureExamples,
  selectPracticeWords,
  selectSessionWords,
  type RungThreeTurn,
  type SelectedWord,
} from "./sessions.ts";
import type { Tense } from "../../shared/cards.ts";

export const MAX_SKILL_CARDS = 10;

/** The rungs whose usual card can test each skill. A filter never promotes: a rung 1 word gets no speaking card. */
export const SKILL_RUNGS: Record<Skill, { minRung: number; maxRung: number }> = {
  reading: { minRung: 1, maxRung: 3 },
  listening: { minRung: 3, maxRung: 3 },
  writing: { minRung: 2, maxRung: 5 },
  speaking: { minRung: 4, maxRung: 5 },
};

const TURN: Partial<Record<Skill, RungThreeTurn>> = { reading: "comprehension", listening: "listening", writing: "fill" };

/** How the card would be answered in a session of this skill. */
const modeFor = (skill: Skill) => (skill === "speaking" ? "spoken" : "typed");

export const fitsSkill = (card: Card, skill: Skill) =>
  card.type !== "translation" && card.type !== "contrast" && skillOf(card, modeFor(skill)) === skill;

/**
 * A skill session: words that are due first, and those count like any
 * session; then, if there's room, words that aren't due, marked practice so
 * their schedule doesn't move. Only cards that test the skill at the word's
 * own rung; short is fine, padding isn't.
 */
export async function skillCards(
  ctx: Ctx,
  userId: string,
  today: string,
  skill: Skill,
  tenses: readonly Tense[],
  /** Words in a scheduled session still open today: never taken from it. */
  busy: ReadonlySet<string>,
): Promise<Card[]> {
  const range = SKILL_RUNGS[skill];
  const inRange = (w: SelectedWord) => w.rung >= range.minRung && w.rung <= range.maxRung && !busy.has(w.wordId);
  const turn = TURN[skill];

  const build = async (selected: SelectedWord[]) => {
    const ready = await ensureExamples(ctx, selected, turn);
    const constraints = await chooseConstraints(ctx.db, userId, ready, Math.random, tenses);
    return buildCards(ready, Math.random, constraints, new Map(), turn).filter((c) => fitsSkill(c, skill));
  };

  const due = (await build((await selectSessionWords(ctx.db, userId, today)).filter(inRange))).slice(0, MAX_SKILL_CARDS);
  const room = MAX_SKILL_CARDS - due.length;
  if (room <= 0) return due;
  const taken = new Set(due.map((c) => c.wordId));
  const spare = (await selectPracticeWords(ctx.db, userId, today, Math.random, { ...range, limit: room * 2 })).filter(
    (w) => !taken.has(w.wordId) && !busy.has(w.wordId),
  );
  const extra = (await build(spare)).slice(0, room).map((c): Card => ({ ...c, practice: true }));
  return [...due, ...extra];
}

/** Roughly how many cards a skill session would hold now: words in its rung range, due or not, capped. */
async function eligibleCount(db: Db, userId: string, skill: Skill): Promise<number> {
  const range = SKILL_RUNGS[skill];
  const rows = await db
    .select({ id: userWords.wordId })
    .from(userWords)
    .where(and(eq(userWords.userId, userId), gte(userWords.rung, range.minRung), lte(userWords.rung, range.maxRung)))
    .limit(MAX_SKILL_CARDS);
  return rows.length;
}

const ERROR_NAMES: Record<string, string> = {
  forgot: "Forgotten words",
  confused_pair: "Mixed-up pairs",
  false_cognate: "False friends",
  wrong_form: "Wrong forms",
  wrong_tense: "The wrong tense",
  unusable: "Sentences that didn't work",
};

const VERDICT_NAMES: Record<string, string> = {
  forgot: "FORGOT",
  confused_pair: "MIXED UP",
  false_cognate: "FALSE FRIEND",
  wrong_form: "WRONG FORM",
  wrong_tense: "WRONG TENSE",
  unusable: "MISSED",
};

const DENOMINATORS: Record<Skill, string> = {
  reading: "your whole pool",
  listening: "of what you can read",
  writing: "rung 2 and up, typed",
  speaking: "rung 4 and up, spoken",
};

type Row = {
  wordId: string;
  rung: number;
  grade: number;
  errorKind: string | null;
  answerMode: "spoken" | "typed" | "skipped" | null;
  answerText: string | null;
  latencyMs: number | null;
  skill: Skill | null;
  sessionId: string | null;
  createdAt: number;
};

const plural = (n: number, one: string, many: string) => `${n === 1 ? "One" : spell(n)} ${n === 1 ? one : many}`;
const spell = (n: number) =>
  n <= 12 ? (["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"][n] ?? String(n)) : String(n);

const median = (xs: number[]) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)]! : 0;
};

/** Words the learner can read but has never passed by ear: what listening practice is for. */
export async function listeningGap(ctx: Ctx, userId: string) {
  const { pool, passedIn } = await history(ctx, userId);
  const readable = new Set(passedIn("reading", pool.map((w) => w.wordId)));
  const heard = new Set(passedIn("listening", readable));
  return { gap: pool.filter((w) => readable.has(w.wordId) && !heard.has(w.wordId)), readable: pool.filter((w) => readable.has(w.wordId)) };
}

/**
 * The read-out: per skill, words passed out of the words the skill can test,
 * weakest first, each with a reason drawn from the same answers. No CEFR
 * letter until there's history to calibrate one against.
 */
/** Every answer with its skill (found for older ones), the pool, and the latest answer per word per skill. */
export async function history(ctx: Ctx, userId: string) {
  const [rows, pool, sessions] = await Promise.all([
    ctx.db
      .select({
        wordId: reviews.wordId,
        rung: reviews.rung,
        grade: reviews.grade,
        errorKind: reviews.errorKind,
        answerMode: reviews.answerMode,
        answerText: reviews.answerText,
        latencyMs: reviews.latencyMs,
        skill: reviews.skill,
        cardType: reviews.cardType,
        sessionId: reviews.sessionId,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .where(eq(reviews.userId, userId))
      .orderBy(reviews.createdAt)
      .all(),
    ctx.db
      .select({
        wordId: userWords.wordId,
        rung: userWords.rung,
        lemma: words.lemma,
        pos: words.pos,
        translation: words.translation,
        dueOn: userWords.dueOn,
        reps: userWords.reps,
        lapses: userWords.lapses,
      })
      .from(userWords)
      .innerJoin(words, eq(words.id, userWords.wordId))
      .where(eq(userWords.userId, userId))
      .all(),
    ctx.db.select({ id: sessionsGenerated.id, cards: sessionsGenerated.cards }).from(sessionsGenerated).where(eq(sessionsGenerated.userId, userId)).all(),
  ]);

  // Older answers have no skill recorded: find their card in the session, else go by the rung.
  const cardIn = new Map(sessions.map((s) => [s.id, new Map(s.cards.map((c) => [c.wordId, c]))]));
  const answers: Row[] = rows.map((r) => {
    if (r.cardType) return { ...r, createdAt: +r.createdAt };
    const card = r.sessionId ? (cardIn.get(r.sessionId)?.get(r.wordId) ?? null) : null;
    // A translation card's other words were reviewed through it too.
    const asked = card ?? (r.sessionId ? [...(cardIn.get(r.sessionId)?.values() ?? [])].find((c) => c.type === "translation" && c.words.some((w) => w.wordId === r.wordId)) ?? null : null);
    return { ...r, skill: legacySkillOf(r.rung, r.answerMode, asked), createdAt: +r.createdAt };
  });

  const last = new Map<Skill, Map<string, Row>>(SKILLS.map((s) => [s, new Map()]));
  for (const a of answers) if (a.skill) last.get(a.skill)!.set(a.wordId, a);
  const passedIn = (skill: Skill, ids: Iterable<string>) => [...ids].filter((id) => (last.get(skill)!.get(id)?.grade ?? -1) >= 2);

  return { answers, pool, last, passedIn };
}

export async function readOut(ctx: Ctx, userId: string): Promise<SkillsView> {
  const { answers, pool, last, passedIn } = await history(ctx, userId);
  const lemma = new Map(pool.map((w) => [w.wordId, w.lemma]));
  const all = pool.map((w) => w.wordId);
  const readable = new Set(passedIn("reading", all));
  const ofSets: Record<Skill, string[]> = {
    reading: all,
    listening: [...readable],
    writing: pool.filter((w) => w.rung >= 2).map((w) => w.wordId),
    speaking: pool.filter((w) => w.rung >= 4).map((w) => w.wordId),
  };

  const bySkill = (skill: Skill) => answers.filter((a) => a.skill === skill);
  const spoken = bySkill("speaking").filter((a) => a.latencyMs !== null);
  const slowAt = spoken.length >= 5 ? median(spoken.map((a) => a.latencyMs!)) * 1.5 : Infinity;
  const isSlow = (a: Row) => a.skill === "speaking" && a.grade >= 2 && (a.latencyMs ?? 0) > slowAt;

  const counts = await Promise.all(SKILLS.map((skill) => eligibleCount(ctx.db, userId, skill)));
  const resolved: SkillLine[] = SKILLS.map((skill, i) => {
    const of = ofSets[skill];
    const passed = new Set(passedIn(skill, of));
    const holding = of.filter((id) => !passed.has(id));
    const recent = bySkill(skill).slice(-10);
    const misses = recent.filter((a) => a.grade < 2 && a.errorKind);
    const tally = new Map<string, number>();
    for (const m of misses) tally.set(m.errorKind!, (tally.get(m.errorKind!) ?? 0) + 1);
    const top = [...tally].sort((a, b) => b[1] - a[1])[0];

    let reason: string;
    if (of.length === 0) {
      reason =
        skill === "speaking"
          ? "No word has reached rung 4 yet. Speaking starts there."
          : skill === "listening"
            ? "Nothing to measure yet. Listening counts the words you can already read."
            : skill === "writing"
              ? "No word has reached rung 2 yet. Writing starts there."
              : "Your pool is empty. Add some words on Capture.";
    } else if (skill === "speaking") {
      const never = holding.filter((id) => !last.get("speaking")!.has(id)).length;
      reason = never > 0 ? `${plural(never, "of them has", "of them have")} never been produced out loud at all.` : top ? `${ERROR_NAMES[top[0]]}, in ${top[1]} of your last ${recent.length} spoken answers.` : "Every one of them has been said aloud at least once.";
    } else if (skill === "listening") {
      reason = holding.length > 0 ? `The other ${holding.length} you can read, but have never heard without the text.` : "Every word you can read, you have also heard.";
    } else if (skill === "writing") {
      reason = top ? `${ERROR_NAMES[top[0]]}, in ${top[1]} of your last ${recent.length} written answers.` : holding.length > 0 ? `${plural(holding.length, "word has", "words have")} not been written correctly yet.` : "Everything at rung 2 and up, you have written correctly.";
    } else {
      reason = holding.length > 0 ? `${plural(holding.length, "word", "words")} in your pool you haven't recognised yet.` : "Everything you've captured, you can read.";
    }

    const patterns: SkillLine["patterns"] = [];
    if (skill === "speaking" && recent.length > 0 && Number.isFinite(slowAt)) {
      const slow = recent.filter(isSlow).length;
      if (slow > 0) patterns.push({ label: "Slow, not wrong", count: slow, of: recent.length });
    }
    if (top) patterns.push({ label: ERROR_NAMES[top[0]] ?? top[0], count: top[1], of: recent.length });

    return {
      skill,
      passed: passed.size,
      of: of.length,
      denominator: DENOMINATORS[skill],
      reason,
      holding: holding.slice(0, 3).map((id) => lemma.get(id) ?? "").filter(Boolean),
      holdingMore: Math.max(0, holding.length - 3),
      patterns,
      lastThree: bySkill(skill)
        .filter((a) => a.answerText)
        .slice(-3)
        .reverse()
        .map((a) => ({
          text: a.answerText!,
          verdict: a.grade >= 2 ? (isSlow(a) ? "SLOW" : "PASSED") : (VERDICT_NAMES[a.errorKind ?? ""] ?? "MISSED"),
        })),
      cards: counts[i] ?? 0,
      minutes: minutesFor(counts[i] ?? 0),
    };
  });
  // Weakest first; a skill with nothing to measure goes last.
  const ratio = (l: SkillLine) => (l.of === 0 ? 2 : l.passed / l.of);
  resolved.sort((a, b) => ratio(a) - ratio(b));
  // "Your strongest" only when one clearly is: measured, passing something, ahead of the next.
  const measured = resolved.filter((l) => l.of > 0);
  const strongest = measured.at(-1);
  const runnerUp = measured.at(-2);
  if (strongest && runnerUp && strongest.passed > 0 && ratio(strongest) > ratio(runnerUp)) strongest.reason = `Your strongest. ${strongest.reason}`;

  return { answers: answers.filter((a) => a.skill).length, skills: resolved };
}

/** Today's scheduled sessions still open: their words aren't taken by a skill session. */
export async function busyWords(db: Db, userId: string, today: string, answered: (sessionId: string) => Promise<Set<string>>) {
  const open = await db
    .select({ id: sessionsGenerated.id, slot: sessionsGenerated.slot, cards: sessionsGenerated.cards, completedAt: sessionsGenerated.completedAt })
    .from(sessionsGenerated)
    .where(and(eq(sessionsGenerated.userId, userId), eq(sessionsGenerated.forDate, today)))
    .all();
  const busy = new Set<string>();
  for (const s of open) {
    if (s.completedAt !== null || !["morning", "midday", "evening"].includes(s.slot)) continue;
    const done = await answered(s.id);
    for (const c of s.cards) if (!done.has(c.wordId)) busy.add(c.wordId);
  }
  return busy;
}

