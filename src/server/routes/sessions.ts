import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isScheduled, reviews, SESSION_SLOTS, sessionsGenerated, SLOTS, userWords, users, words } from "../../db/schema.sqlite.ts";
import { constraintKey, gradeLocally, isLocal, isSpeaking, MAX_RUNG, type Card, type LocalAnswer } from "../../shared/cards.ts";
import type { AnswerResult, SessionSlot, SessionView, TodayView } from "../../shared/types.ts";
import type { Ctx } from "../ctx.ts";
import type { AppEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";
import { addDays, todayIn } from "../lib/dates.ts";
import { requireAuth } from "../middleware/auth.ts";
import { idempotency } from "../middleware/idempotency.ts";
import type { BatchItem } from "drizzle-orm/batch";
import { AiError } from "../ai.ts";
import { gradeTranslation, type TranslationJudgement } from "../services/translation.ts";
import { creditWrite, curriculumOf, drillCards, isGrammarError, shortageFor } from "../services/curriculum.ts";
import { stageById, unlockedTenses } from "../../shared/curriculum.ts";
import { gradeComprehension, gradeProduction, type Judgement } from "../services/grade.ts";
import { schedule, type Grade, type Rung } from "../services/scheduler.ts";
import {
  buildCards,
  chooseConstraints,
  countPracticeWords,
  ensureContrasts,
  withTranslation,
  ensureExamples,
  selectPracticeWords,
  selectSessionWords,
} from "../services/sessions.ts";
import { validate } from "../validate.ts";
import { busyWords, skillCards } from "../services/skills.ts";
import { isSkill, skillOf, type Skill } from "../../shared/skills.ts";

type Slot = (typeof SESSION_SLOTS)[number];
type SessionRow = typeof sessionsGenerated.$inferSelect;

const isSlot = (s: string): s is Slot => (SESSION_SLOTS as readonly string[]).includes(s);

async function userToday(ctx: Ctx, userId: string): Promise<string> {
  const user = await ctx.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).get();
  return todayIn(user?.timezone ?? "UTC");
}

function findSession(ctx: Ctx, userId: string, forDate: string, slot: Slot) {
  return ctx.db
    .select()
    .from(sessionsGenerated)
    .where(and(eq(sessionsGenerated.userId, userId), eq(sessionsGenerated.forDate, forDate), eq(sessionsGenerated.slot, slot)))
    .get();
}

/** Today's real sessions (not practice), in slot order, with how far each got. */
async function todaysSessions(ctx: Ctx, userId: string, forDate: string) {
  const rows = await ctx.db
    .select()
    .from(sessionsGenerated)
    .where(and(eq(sessionsGenerated.userId, userId), eq(sessionsGenerated.forDate, forDate)))
    .all();
  const real = rows
    .filter((r): r is SessionRow & { slot: SessionSlot } => isScheduled(r.slot))
    .sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  return Promise.all(
    real.map(async (r) => {
      const answered = (await answeredIn(ctx, r.id, r.cards)).length;
      return { row: r, answered, done: r.completedAt !== null || answered >= r.cards.length };
    }),
  );
}

/** One entry per answered card. A translation card writes a review per word; only its own word counts here. */
async function answeredIn(ctx: Ctx, sessionId: string, cards?: readonly Card[]) {
  const rows = await ctx.db
    .select({ wordId: reviews.wordId, grade: reviews.grade })
    .from(reviews)
    .where(eq(reviews.sessionId, sessionId));
  const own = cards ? new Set(cards.map((k) => k.wordId)) : null;
  return rows.filter((r) => !own || own.has(r.wordId)).map((r) => ({ wordId: r.wordId, correct: r.grade >= 2 }));
}

type AnswerBody = { wordId: string; text?: string; dontKnow?: true; latencyMs?: number };

/**
 * A translation card answers for each of its words: one grading call, then a
 * review and a schedule update per word, all or nothing. Practice grades but
 * leaves the schedule alone, as for every card.
 */
async function answerTranslation(
  ctx: Ctx,
  userId: string,
  session: typeof sessionsGenerated.$inferSelect,
  card: Extract<Card, { type: "translation" }>,
  body: AnswerBody,
): Promise<AnswerResult> {
  const ids = card.words.map((w) => w.wordId);
  const done = await ctx.db
    .select({ id: reviews.id })
    .from(reviews)
    .where(and(eq(reviews.sessionId, session.id), inArray(reviews.wordId, ids)))
    .get();
  if (done) throw new AppError(409, "already_answered", "That card has already been answered.");

  const given = body.text?.trim() ?? "";
  let judged: TranslationJudgement;
  if (!given || body.dontKnow) {
    judged = { results: card.words.map((w) => ({ wordId: w.wordId, lemma: w.lemma, grade: 0, errorKind: "forgot" })), explanation: null, corrected: null, fixes: [] };
  } else {
    try {
      judged = await gradeTranslation(ctx, card, given);
    } catch (err) {
      console.error("translation grading failed", session.id, err);
      throw new AppError(503, "grading_failed", "Couldn't check that answer just now. Try again.");
    }
  }

  const practice = session.slot === "practice" || session.slot === "grammar" || card.practice === true;
  const today = await userToday(ctx, userId);
  const states = await ctx.db
    .select()
    .from(userWords)
    .where(and(eq(userWords.userId, userId), inArray(userWords.wordId, ids)))
    .all();
  const writes: BatchItem<"sqlite">[] = [];
  let first: AnswerResult["next"] | null = null;
  for (const r of judged.results) {
    const state = states.find((x) => x.wordId === r.wordId);
    if (!state) continue;
    const next = schedule(
      { rung: state.rung as Rung, ease: state.ease, intervalDays: state.intervalDays, reps: state.reps, lapses: state.lapses, isLeech: state.isLeech },
      r.grade,
      MAX_RUNG,
    );
    const dueOn = addDays(today, next.intervalDays);
    const keep = practice || isGrammarError(r.errorKind);
    first ??= keep ? { rung: state.rung, intervalDays: state.intervalDays, dueOn: state.dueOn } : { rung: next.rung, intervalDays: next.intervalDays, dueOn };
    writes.push(
      ctx.db.insert(reviews).values({
        id: newId("rev"),
        userId,
        wordId: r.wordId,
        sessionId: session.id,
        rung: 3,
        grade: r.grade,
        errorKind: r.errorKind,
        cardType: "translation",
        skill: skillOf(card, null),
        answerText: given || null,
        latencyMs: body.latencyMs ?? null,
        diagnosis: given ? { explanation: judged.explanation, corrected: judged.corrected, mixedUpWith: null, meaning: null } : null,
        createdAt: Date.now(),
      }),
    );
    if (keep && !practice && state.dueOn <= today) {
      // A grammar mistake: the word's schedule stands, but it isn't asked again today.
      writes.push(ctx.db.update(userWords).set({ dueOn: addDays(today, 1) }).where(and(eq(userWords.userId, userId), eq(userWords.wordId, r.wordId))));
    }
    if (!keep) {
      writes.push(
        ctx.db
          .update(userWords)
          .set({ ...next, dueOn })
          .where(and(eq(userWords.userId, userId), eq(userWords.wordId, r.wordId))),
      );
    }
  }
  if (writes.length === 0) throw new AppError(404, "word_not_found", "Those words aren't in your pool any more.");
  await ctx.tx(writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);

  const correct = judged.results.every((r) => r.grade >= 2);
  return {
    correct,
    expected: card.reference,
    accentSlip: false,
    next: first ?? { rung: 3, intervalDays: 1, dueOn: today },
    ...(practice ? { practice: true as const } : {}),
    translation: {
      words: judged.results.map((r) => ({ lemma: r.lemma, grade: r.grade, errorKind: r.errorKind })),
      explanation: judged.explanation,
      corrected: judged.corrected,
      fixes: judged.fixes,
    },
  };
}

const NOTHING_FOR: Record<Skill, string> = {
  reading: "Nothing to read yet. Add some words on Capture.",
  listening: "Listening starts at rung 3. Keep reviewing and words will get there.",
  writing: "Writing starts at rung 2. Keep reviewing and words will get there.",
  speaking: "Speaking starts at rung 4. Keep reviewing and words will get there.",
};

async function viewOf(ctx: Ctx, session: SessionRow): Promise<SessionView> {
  return {
    id: session.id,
    slot: session.slot,
    ...(session.skill ? { skill: session.skill } : {}),
    forDate: session.forDate,
    cards: session.cards,
    answered: await answeredIn(ctx, session.id, session.cards),
    completed: session.completedAt !== null,
  };
}

async function ownedSession(ctx: Ctx, userId: string, id: string) {
  const session = await ctx.db
    .select()
    .from(sessionsGenerated)
    .where(and(eq(sessionsGenerated.id, id), eq(sessionsGenerated.userId, userId)))
    .get();
  if (!session) throw new AppError(404, "session_not_found", "There's no such session.");
  return session;
}

const answerBody = z
  .object({
    wordId: z.string().min(1).max(64),
    choice: z.number().int().min(0).max(9).optional(),
    text: z.string().max(400).optional(),
    dontKnow: z.literal(true).optional(),
    /** Speaking cards: "Skip — I can't say this yet". */
    skipped: z.literal(true).optional(),
    /** Speaking cards: how the text was produced. */
    mode: z.enum(["spoken", "typed"]).optional(),
    /** Spoken answers: the transcript was changed by hand before sending. */
    edited: z.boolean().optional(),
    latencyMs: z.number().int().min(0).max(3_600_000).optional(),
  })
  .refine((b) => [b.choice !== undefined, b.text !== undefined, b.dontKnow, b.skipped].filter(Boolean).length === 1, {
    error: "Send exactly one of choice, text, dontKnow or skipped.",
  });

export const sessionRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .use(idempotency)
  .get("/today", async (c) => {
    const { ctx, user } = c.var;
    const today = await userToday(ctx, user.id);
    const sessions = await todaysSessions(ctx, user.id, today);
    const done = sessions.filter((x) => x.done).length;
    const reviewedToday = sessions.reduce((n, x) => n + x.answered, 0);
    const practice = await countPracticeWords(ctx.db, user.id, today);
    const base = { forDate: today, done, reviewedToday, practice };

    const open = sessions.find((x) => !x.done);
    let view: TodayView;
    if (open) {
      view = { ...base, slot: open.row.slot, total: open.row.cards.length, answered: open.answered, state: "in_progress" };
    } else {
      // The next slot opens only with words that are really due: new ones, or ones the cap left out.
      const slot = SLOTS[sessions.length] ?? null;
      const total = slot ? (await selectSessionWords(ctx.db, user.id, today)).length : 0;
      const state = total > 0 ? "ready" : sessions.length > 0 ? "completed" : "nothing_due";
      view = { ...base, slot, total, answered: 0, state };
    }
    return c.json(view, 200);
  })
  .post("/:slot/start", async (c) => {
    const { ctx, user } = c.var;
    const slot = c.req.param("slot");
    if (!isSlot(slot) || slot === "skill") throw new AppError(400, "invalid_slot", "There's no such session.");
    const today = await userToday(ctx, user.id);
    let session: SessionRow | undefined;

    const curriculum = await curriculumOf(ctx.db, user.id);
    const tenses = unlockedTenses(curriculum.stage);

    if (slot === "grammar") {
      // A drill of the current grammar stage, with the learner's own verbs. Fresh every time, like practice.
      const stage = stageById(curriculum.stage);
      const cards = await drillCards(ctx, user.id, stage);
      if (cards.length === 0) {
        const short = await shortageFor(ctx.db, user.id, stage);
        throw new AppError(409, "pool_too_short", short?.message ?? "Your pool doesn't have verbs for this stage yet.");
      }
      const id = newId("ses");
      await ctx.tx([
        ctx.db
          .delete(sessionsGenerated)
          .where(and(eq(sessionsGenerated.userId, user.id), eq(sessionsGenerated.forDate, today), eq(sessionsGenerated.slot, "grammar"))),
        ctx.db.insert(sessionsGenerated).values({ id, userId: user.id, slot, forDate: today, cards, startedAt: Date.now() }),
      ]);
      session = await findSession(ctx, user.id, today, slot);
    } else if (slot === "practice") {
      // Each practice round is fresh: the day's practice row is replaced, its reviews stay (append-only).
      const practiceWords = await ensureExamples(ctx, await selectPracticeWords(ctx.db, user.id, today));
      const [practiceConstraints, practiceContrasts] = await Promise.all([
        chooseConstraints(ctx.db, user.id, practiceWords, Math.random, tenses),
        ensureContrasts(ctx, practiceWords),
      ]);
      const cards = await withTranslation(ctx, practiceWords, buildCards(practiceWords, Math.random, practiceConstraints, practiceContrasts));
      if (cards.length === 0) {
        throw new AppError(409, "nothing_to_practise", "Nothing to practise yet. Words you've reviewed come back here until they're due.");
      }
      const id = newId("ses");
      await ctx.tx([
        ctx.db
          .delete(sessionsGenerated)
          .where(and(eq(sessionsGenerated.userId, user.id), eq(sessionsGenerated.forDate, today), eq(sessionsGenerated.slot, "practice"))),
        ctx.db.insert(sessionsGenerated).values({ id, userId: user.id, slot, forDate: today, cards, startedAt: Date.now() }),
      ]);
      session = await findSession(ctx, user.id, today, slot);
    } else {
      // Idempotent per slot per day: a started session is reopened, never regenerated.
      session = await findSession(ctx, user.id, today, slot);
      if (!session) {
        const sessions = await todaysSessions(ctx, user.id, today);
        if (SLOTS.indexOf(slot) !== sessions.length || sessions.some((x) => !x.done)) {
          throw new AppError(409, "session_out_of_order", "Finish the session you've started first.");
        }
        const due = await ensureExamples(ctx, await selectSessionWords(ctx.db, user.id, today));
        const [constraints, contrasts] = await Promise.all([
          chooseConstraints(ctx.db, user.id, due, Math.random, tenses),
          ensureContrasts(ctx, due),
        ]);
        const cards = await withTranslation(ctx, due, buildCards(due, Math.random, constraints, contrasts));
        if (cards.length === 0) {
          throw new AppError(409, "nothing_due", "Nothing is due right now. Add some words, or practise the ones you have.");
        }
        await ctx.db
          .insert(sessionsGenerated)
          .values({ id: newId("ses"), userId: user.id, slot, forDate: today, cards, startedAt: Date.now() })
          .onConflictDoNothing();
        session = await findSession(ctx, user.id, today, slot);
      }
    }
    if (!session) throw new AppError(500, "internal", "The session wasn't saved.");
    return c.json({ session: await viewOf(ctx, session) }, 200);
  })
  // A skill session (M7): fresh every time, every row kept.
  .post("/skill/:skill/start", async (c) => {
    const { ctx, user } = c.var;
    const skill = c.req.param("skill");
    if (!isSkill(skill)) throw new AppError(400, "invalid_skill", "There's no such skill.");
    const today = await userToday(ctx, user.id);
    const curriculum = await curriculumOf(ctx.db, user.id);
    const busy = await busyWords(ctx.db, user.id, today, async (id) => new Set((await answeredIn(ctx, id)).map((a) => a.wordId)));
    const cards = await skillCards(ctx, user.id, today, skill, unlockedTenses(curriculum.stage), busy);
    if (cards.length === 0) {
      throw new AppError(409, "nothing_for_skill", NOTHING_FOR[skill]);
    }
    const id = newId("ses");
    await ctx.db.insert(sessionsGenerated).values({ id, userId: user.id, slot: "skill", skill, forDate: today, cards, startedAt: Date.now() });
    const session = await ownedSession(ctx, user.id, id);
    return c.json({ session: await viewOf(ctx, session) }, 200);
  })
  .post("/:id/answer", validate("json", answerBody), async (c) => {
    const { ctx, user } = c.var;
    const body = c.req.valid("json");
    const session = await ownedSession(ctx, user.id, c.req.param("id"));
    if (session.completedAt !== null) throw new AppError(409, "session_completed", "This session is already finished.");
    const card = session.cards.find((k) => k.wordId === body.wordId);
    if (!card) throw new AppError(404, "card_not_found", "That card isn't in this session.");

    const already = await ctx.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.sessionId, session.id), eq(reviews.wordId, body.wordId)))
      .get();
    if (already) throw new AppError(409, "already_answered", "That card has already been answered.");

    if (card.type === "translation") {
      return c.json(await answerTranslation(ctx, user.id, session, card, body), 200);
    }

    const state = await ctx.db
      .select()
      .from(userWords)
      .where(and(eq(userWords.userId, user.id), eq(userWords.wordId, body.wordId)))
      .get();
    if (!state) throw new AppError(404, "word_not_found", "That word isn't in your pool any more.");

    const answer: LocalAnswer =
      body.choice !== undefined ? { choice: body.choice } : body.text !== undefined ? { text: body.text } : { dontKnow: true };
    let grade: Grade;
    let correct: boolean;
    let expected: string;
    let accentSlip = false;
    let formSlip = false;
    let judged: Judgement | null = null;

    if (isLocal(card)) {
      // Rungs 1–2 are graded here, with no model call. Right = 3, wrong = 0.
      const result = gradeLocally(card, answer);
      // A contrast card follows a mistake the word was already demoted for: a pass
      // holds the rung, a miss is a lapse, never a second drop.
      grade =
        card.type === "contrast"
          ? result.correct
            ? 2
            : 1
          : result.formSlip
            ? 2 // the right word in the wrong form: a pass that holds the rung
            : result.correct
              ? 3
              : 0;
      ({ correct, expected, accentSlip } = result);
      formSlip = result.formSlip ?? false;
    } else if (body.skipped) {
      // Skipped, not forgotten (on a train, say): a lapse that holds the rung, back tomorrow.
      judged = { grade: 1, correct: false, close: false, errorKind: null, meaning: isSpeaking(card) ? card.translation : "", explanation: null };
      ({ grade, correct } = judged);
      expected = judged.meaning;
    } else {
      // Rungs 3–4: the model judges. If it can't, nothing is recorded and the card can be tried again.
      const word = await ctx.db.select({ translation: words.translation }).from(words).where(eq(words.id, card.wordId)).get();
      const translation = word?.translation ?? "";
      const given = "text" in answer ? answer.text.trim() : "";
      if (!given) {
        judged = { grade: 0, correct: false, close: false, errorKind: "forgot", meaning: translation, explanation: null };
      } else {
        if (!ctx.ai) throw new AppError(503, "grading_unavailable", "Checking answers isn't set up on this server yet.");
        const ai = { ...ctx, ai: ctx.ai };
        try {
          judged =
            card.type === "production" || card.type === "inflection"
              ? await gradeProduction(ai, card, given)
              : await gradeComprehension(ai, card, translation, given);
        } catch (err) {
          if (!(err instanceof AiError)) throw err;
          console.error("grading failed", session.id, card.wordId, err);
          throw new AppError(503, "grading_failed", "Couldn't check that answer just now. Try again.");
        }
      }
      ({ grade, correct } = judged);
      expected = judged.meaning;
    }

    const next = schedule(
      {
        rung: state.rung as Rung,
        ease: state.ease,
        intervalDays: state.intervalDays,
        reps: state.reps,
        lapses: state.lapses,
        isLeech: state.isLeech,
      },
      grade,
      MAX_RUNG,
    );
    const today = await userToday(ctx, user.id);
    const dueOn = addDays(today, next.intervalDays);
    // Practice and grammar drills are graded and logged, but the word's schedule stays exactly where it was.
    // So does a grammar mistake anywhere: it's the grammar's problem, not the word's (BACKEND.md, Grading).
    const practice = session.slot === "practice" || session.slot === "grammar" || card.practice === true;
    const keepSchedule = practice || isGrammarError(judged?.errorKind);
    // A rung 5 answer at the learner's grammar stage moves its gate.
    const curriculum =
      card.type === "inflection" && !body.skipped
        ? creditWrite(ctx, await curriculumOf(ctx.db, user.id), { lemma: card.lemma, tense: card.tense, grade, errorKind: judged?.errorKind ?? null })
        : null;
    const mode = isSpeaking(card) ? (body.skipped ? "skipped" : (body.mode ?? "typed")) : null;
    const answerText =
      "text" in answer ? answer.text : "choice" in answer && card.type === "recognition" ? (card.choices[answer.choice] ?? null) : null;

    await ctx.tx([
      ctx.db.insert(reviews).values({
        id: newId("rev"),
        userId: user.id,
        wordId: body.wordId,
        sessionId: session.id,
        rung: card.rung,
        grade,
        errorKind: judged?.errorKind ?? null,
        answerText,
        edited: body.mode === "spoken" && body.edited === true,
        answerMode: mode,
        cardType: card.type,
        skill: skillOf(card, mode),
        askedFor: card.type === "inflection" ? constraintKey(card.tense, card.person) : null,
        diagnosis:
          judged && !body.skipped && !body.dontKnow
            ? {
                explanation: judged.explanation,
                corrected: judged.corrected ?? null,
                mixedUpWith: judged.mixedUpWith ?? null,
                meaning: judged.meaning || null,
              }
            : null,
        latencyMs: body.latencyMs ?? null,
        createdAt: Date.now(),
      }),
      ...(curriculum ? [curriculum.write] : []),
      // A grammar mistake in a real session: nothing about the word changes, but it isn't asked again today.
      ...(!practice && keepSchedule && state.dueOn <= today
        ? [ctx.db.update(userWords).set({ dueOn: addDays(today, 1) }).where(and(eq(userWords.userId, user.id), eq(userWords.wordId, body.wordId)))]
        : []),
      ...(keepSchedule
        ? []
        : [
            ctx.db
              .update(userWords)
              .set({
                ...next,
                dueOn,
                // Remember a confused pair for a contrast card next time; a passed contrast clears it.
                ...(judged?.errorKind === "confused_pair" && judged.mixedUpWith
                  ? { contrastWith: judged.mixedUpWith }
                  : card.type === "contrast" && correct
                    ? { contrastWith: null }
                    : {}),
              })
              .where(and(eq(userWords.userId, user.id), eq(userWords.wordId, body.wordId))),
          ]),
    ]);

    const view: AnswerResult = {
      correct,
      expected,
      accentSlip,
      ...(formSlip ? { formSlip: true } : {}),
      next: keepSchedule
        ? { rung: state.rung, intervalDays: state.intervalDays, dueOn: !practice && state.dueOn <= today ? addDays(today, 1) : state.dueOn }
        : { rung: next.rung, intervalDays: next.intervalDays, dueOn },
      ...(curriculum?.advanced ? { stageUp: true as const } : {}),
      ...(practice ? { practice: true as const } : {}),
      ...(judged
        ? {
            judged: {
              close: judged.close,
              errorKind: judged.errorKind,
              explanation: judged.explanation,
              corrected: judged.corrected ?? null,
              example: judged.example ?? null,
              oneThing: judged.oneThing ?? null,
            },
          }
        : {}),
    };
    return c.json(view, 200);
  })
  // "This was unfair": the one write a review allows after the fact. It marks the
  // grade for calibration (BACKEND.md, The tuning problem); it doesn't change it.
  .post("/:id/contest", validate("json", z.object({ wordId: z.string().min(1).max(64) })), async (c) => {
    const { ctx, user } = c.var;
    const session = await ownedSession(ctx, user.id, c.req.param("id"));
    const { wordId } = c.req.valid("json");
    const review = await ctx.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.sessionId, session.id), eq(reviews.wordId, wordId), eq(reviews.userId, user.id)))
      .get();
    if (!review) throw new AppError(404, "review_not_found", "That card hasn't been answered in this session.");
    await ctx.db.update(reviews).set({ contested: true }).where(eq(reviews.id, review.id));
    return c.json({ contested: true }, 200);
  })
  .post("/:id/complete", async (c) => {
    const { ctx, user } = c.var;
    const session = await ownedSession(ctx, user.id, c.req.param("id"));
    if (session.completedAt === null) {
      await ctx.db.update(sessionsGenerated).set({ completedAt: Date.now() }).where(eq(sessionsGenerated.id, session.id));
    }
    const answered = await answeredIn(ctx, session.id, session.cards);
    return c.json({ total: session.cards.length, answered: answered.length, correct: answered.filter((a) => a.correct).length }, 200);
  });
