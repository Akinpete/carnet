import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { reviews, sessionsGenerated, userWords, users } from "../../db/schema.sqlite.ts";
import { MAX_RUNG, type Card } from "../../shared/cards.ts";
import { unlockedTenses } from "../../shared/curriculum.ts";
import type { PassageAnswer, PassageView } from "../../shared/types.ts";
import { AiError } from "../ai.ts";
import type { Ctx } from "../ctx.ts";
import type { AppEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";
import { addDays, todayIn } from "../lib/dates.ts";
import { requireAuth } from "../middleware/auth.ts";
import { idempotency } from "../middleware/idempotency.ts";
import { curriculumOf } from "../services/curriculum.ts";
import { passageWords, writePassage, type StoredPassage } from "../services/passage.ts";
import { schedule, type Rung } from "../services/scheduler.ts";
import { busyWords, readOut } from "../services/skills.ts";
import { validate } from "../validate.ts";
import { formatById, bandState } from "../../shared/formats.ts";
import type { ListeningAnswer, ListeningView } from "../../shared/types.ts";
import { clips } from "../../db/schema.sqlite.ts";
import { clipsFor, markDictation, MAX_CLIPS, tokens } from "../services/listening.ts";
import { listeningGap } from "../services/skills.ts";

const revealKey = (sessionId: string, wordId: string) => `reveal:${sessionId}:${wordId}`;
/** The audio never changes for a clip, so the phone can keep it (30 days). */
const CLIP_CACHE = "private, max-age=2592000, immutable";
import type { WritingTask } from "../../shared/types.ts";
import { capTenses, checkDraft, makeTask, taskWords } from "../services/writing.ts";

const TASK_TTL = 2 * 24 * 3600;
const taskKey = (userId: string, id: string) => `wtask:${userId}:${id}`;

const PASSAGE_TTL = 2 * 24 * 3600;
const passageKey = (sessionId: string) => `passage:${sessionId}`;

async function userToday(ctx: Ctx, userId: string): Promise<string> {
  const user = await ctx.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).get();
  return todayIn(user?.timezone ?? "UTC");
}

async function answeredIds(ctx: Ctx, sessionId: string) {
  const rows = await ctx.db.select({ wordId: reviews.wordId }).from(reviews).where(eq(reviews.sessionId, sessionId)).all();
  return new Set(rows.map((r) => r.wordId));
}

const publicView = (sessionId: string, p: StoredPassage): PassageView => {
  const { answers: _a, counts: _c, ...rest } = p;
  return { ...rest, sessionId };
};

/** Writes one answer from a skill session and, when it counts, moves the word's schedule (rung 3 cards only). */
async function recordRung3(
  ctx: Ctx,
  userId: string,
  sessionId: string,
  card: Card,
  grade: 0 | 1 | 3,
  review: { cardType: "comprehension" | "listening"; skill: "reading" | "listening"; answerText: string | null; latencyMs: number | null },
) {
  const state = await ctx.db.select().from(userWords).where(and(eq(userWords.userId, userId), eq(userWords.wordId, card.wordId))).get();
  if (!state) throw new AppError(404, "word_not_found", "That word isn't in your pool any more.");
  const today = await userToday(ctx, userId);
  // Counts only for a word whose own card this is (rung 3) and that is due; otherwise practice.
  const counts = card.practice !== true && state.rung === 3 && state.dueOn <= today;
  const next = schedule(
    { rung: state.rung as Rung, ease: state.ease, intervalDays: state.intervalDays, reps: state.reps, lapses: state.lapses, isLeech: state.isLeech },
    grade,
    MAX_RUNG,
  );
  const dueOn = addDays(today, next.intervalDays);
  await ctx.tx([
    ctx.db.insert(reviews).values({
      id: newId("rev"),
      userId,
      wordId: card.wordId,
      sessionId,
      rung: 3,
      grade,
      errorKind: grade >= 2 ? null : "forgot",
      ...review,
      createdAt: Date.now(),
    }),
    ...(counts ? [ctx.db.update(userWords).set({ ...next, dueOn }).where(and(eq(userWords.userId, userId), eq(userWords.wordId, card.wordId)))] : []),
  ]);
  return {
    practice: !counts,
    next: counts ? { rung: next.rung, intervalDays: next.intervalDays, dueOn } : { rung: state.rung, intervalDays: state.intervalDays, dueOn: state.dueOn },
  };
}

async function skillSession(ctx: Ctx, userId: string, id: string, skill: "reading" | "listening") {
  const session = await ctx.db
    .select()
    .from(sessionsGenerated)
    .where(and(eq(sessionsGenerated.id, id), eq(sessionsGenerated.userId, userId)))
    .get();
  if (!session || session.skill !== skill) throw new AppError(404, "session_not_found", `There's no such ${skill === "reading" ? "passage" : "listening practice"}.`);
  return session;
}

/** The skills read-out and reading practice (M7). */
export const skillRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .use(idempotency)
  .get("/", async (c) => {
    const { ctx, user } = c.var;
    return c.json(await readOut(ctx, user.id), 200);
  })
  // A passage from the learner's pool. Kept as a reading skill session so Ask can open on its questions.
  .post("/reading", async (c) => {
    const { ctx, user } = c.var;
    const today = await userToday(ctx, user.id);
    const busy = await busyWords(ctx.db, user.id, today, (id) => answeredIds(ctx, id));
    const chosen = await passageWords(ctx.db, user.id, today, busy);
    const stage = (await curriculumOf(ctx.db, user.id)).stage;
    let passage: StoredPassage;
    try {
      passage = await writePassage(ctx, chosen, unlockedTenses(stage));
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      console.error("passage failed", user.id, err);
      throw new AppError(503, "reading_failed", "Couldn't write a passage just now. Try again.");
    }
    const id = newId("ses");
    const cards: Card[] = passage.questions.map((q) => {
      const mark = passage.marks.find((m) => m.wordId === q.wordId);
      const word = chosen.find((w) => w.wordId === q.wordId)!;
      return {
        wordId: q.wordId,
        pos: "",
        gender: null,
        rung: 3,
        type: "comprehension",
        prompt: passage.text,
        form: mark?.form ?? null,
        lemma: word.lemma,
        source: "example",
        ...(q.counts ? {} : { practice: true as const }),
      };
    });
    await ctx.db.insert(sessionsGenerated).values({ id, userId: user.id, slot: "skill", skill: "reading", forDate: today, cards, startedAt: Date.now() });
    await ctx.kv.put(passageKey(id), JSON.stringify(passage), { ttlSeconds: PASSAGE_TTL });
    return c.json(publicView(id, passage), 200);
  })
  .post(
    "/reading/:id/answer",
    validate("json", z.object({ wordId: z.string().min(1).max(64), choice: z.number().int().min(0).max(2), latencyMs: z.number().int().min(0).max(3_600_000).optional() })),
    async (c) => {
      const { ctx, user } = c.var;
      const { wordId, choice, latencyMs } = c.req.valid("json");
      const session = await skillSession(ctx, user.id, c.req.param("id"), "reading");
      const stored = await ctx.kv.get(passageKey(session.id));
      if (!stored) throw new AppError(404, "passage_expired", "This passage has expired. Start another.");
      const passage = JSON.parse(stored) as StoredPassage;
      const question = passage.questions.find((q) => q.wordId === wordId);
      const card = session.cards.find((k) => k.wordId === wordId);
      if (!question || !card) throw new AppError(404, "card_not_found", "That question isn't in this passage.");
      if ((await answeredIds(ctx, session.id)).has(wordId)) throw new AppError(409, "already_answered", "That question has already been answered.");
      const answerIndex = passage.answers[wordId] ?? 0;
      const correct = choice === answerIndex;
      const done = await recordRung3(ctx, user.id, session.id, card, correct ? 3 : 0, {
        cardType: "comprehension",
        skill: "reading",
        answerText: question.choices[choice] ?? null,
        latencyMs: latencyMs ?? null,
      });
      const view: PassageAnswer = { correct, answerIndex, ...done };
      return c.json(view, 200);
    },
  )
  // A writing task (M7): the kind of text from the catalogue, the prompt from the learner's words.
  .post("/writing/task", validate("json", z.object({ formatId: z.string().min(1).max(40) })), async (c) => {
    const { ctx, user } = c.var;
    const format = formatById(c.req.valid("json").formatId);
    if (!format) throw new AppError(404, "format_not_found", "There's no such kind of text.");
    const stage = (await curriculumOf(ctx.db, user.id)).stage;
    if (bandState(format.band, stage) === "locked") throw new AppError(409, "format_locked", "That kind of text opens at a later grammar stage.");
    const { asked, locked } = capTenses(format, unlockedTenses(stage));
    let made: Awaited<ReturnType<typeof makeTask>>;
    try {
      made = await makeTask(ctx, format, asked, await taskWords(ctx.db, user.id));
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      console.error("writing task failed", user.id, err);
      throw new AppError(503, "writing_failed", "Couldn't write a task just now. Try again.");
    }
    const task: WritingTask = { id: newId("wrt"), formatId: format.id, ...made, tenses: asked, lockedTenses: locked };
    await ctx.kv.put(taskKey(user.id, task.id), JSON.stringify(task), { ttlSeconds: TASK_TTL });
    return c.json(task, 200);
  })
  .post("/writing/:id/check", validate("json", z.object({ text: z.string().trim().min(1).max(4000) })), async (c) => {
    const { ctx, user } = c.var;
    const stored = await ctx.kv.get(taskKey(user.id, c.req.param("id")));
    if (!stored) throw new AppError(404, "task_not_found", "This task has expired. Start another.");
    const task = JSON.parse(stored) as WritingTask;
    const format = formatById(task.formatId);
    if (!format) throw new AppError(404, "format_not_found", "There's no such kind of text.");
    try {
      return c.json(await checkDraft(ctx, format, task, c.req.valid("json").text), 200);
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      console.error("writing check failed", user.id, err);
      throw new AppError(503, "writing_failed", "Couldn't check that just now. Try again.");
    }
  })
  // Listening (M7): a real speaker per word, words read on sight but never passed by ear first.
  .post("/listening", async (c) => {
    const { ctx, user } = c.var;
    const today = await userToday(ctx, user.id);
    const busy = await busyWords(ctx.db, user.id, today, (id) => answeredIds(ctx, id));
    const { gap, readable } = await listeningGap(ctx, user.id);
    const order = <T extends { dueOn: string; lapses: number }>(list: T[]) =>
      [...list].sort((a, b) => Number(b.dueOn <= today) - Number(a.dueOn <= today) || b.lapses - a.lapses);
    const never = order(gap.filter((w) => !busy.has(w.wordId)));
    // Nothing unheard: any word already read, so practice never runs dry once there's history.
    const fallback = never.length > 0 ? [] : order(readable.filter((w) => !busy.has(w.wordId)));
    const candidates = [...never.map((w) => ({ ...w, reason: "never_heard" as const })), ...fallback.map((w) => ({ ...w, reason: "yours" as const }))].slice(0, MAX_CLIPS * 2);
    if (candidates.length === 0) throw new AppError(409, "nothing_for_skill", "Listening practice starts once you've passed some words by reading them.");
    const found = await clipsFor(ctx, candidates);
    const picked = candidates
      .flatMap((w) => {
        const list = found.get(w.wordId);
        return list && list.length > 0 ? [{ w, clip: list[Math.floor(Math.random() * list.length)]! }] : [];
      })
      .slice(0, MAX_CLIPS);
    if (picked.length === 0) throw new AppError(409, "no_clips", "No recordings found for your words yet. Try again later, or practise with cards.");

    const id = newId("ses");
    const cards: Card[] = picked.map(({ w, clip }) => ({
      wordId: w.wordId,
      pos: w.pos,
      gender: null,
      rung: 3,
      type: "listening",
      prompt: clip.text,
      form: clip.form,
      lemma: w.lemma,
      clipId: clip.id,
      source: "example",
      ...(w.rung === 3 && w.dueOn <= today ? {} : { practice: true as const }),
    }));
    await ctx.db.insert(sessionsGenerated).values({ id, userId: user.id, slot: "skill", skill: "listening", forDate: today, cards, startedAt: Date.now() });
    const view: ListeningView = {
      sessionId: id,
      clips: picked.map(({ w, clip }) => ({
        wordId: w.wordId,
        clipId: clip.id,
        lemma: w.lemma,
        reason: w.reason,
        words: tokens(clip.text).length,
        source: clip.source,
        licence: clip.licence,
        author: clip.author,
        attributionUrl: clip.attributionUrl,
      })),
    };
    return c.json(view, 200);
  })
  // The recording: fetched from its source once, on first play, then served from storage.
  .get("/clips/:id/audio", async (c) => {
    const { ctx } = c.var;
    const clip = await ctx.db.select().from(clips).where(eq(clips.id, c.req.param("id"))).get();
    if (!clip) throw new AppError(404, "clip_not_found", "There's no such recording.");
    const key = `clips/${clip.id}`;
    if (clip.audioKey) {
      const stored = await ctx.storage.get(clip.audioKey);
      if (stored) return new Response(stored.body, { headers: { "content-type": stored.contentType ?? "audio/mpeg", "cache-control": CLIP_CACHE } });
    }
    let audio: { bytes: ArrayBuffer; contentType: string };
    try {
      audio = await ctx.clips.audio(clip.downloadUrl);
    } catch (err) {
      console.error("clip audio failed", clip.id, err);
      throw new AppError(503, "audio_failed", "Couldn't fetch the recording just now.");
    }
    await ctx.storage.put(key, audio.bytes, { contentType: audio.contentType });
    await ctx.db.update(clips).set({ audioKey: key }).where(eq(clips.id, clip.id));
    return new Response(audio.bytes, { headers: { "content-type": audio.contentType, "cache-control": CLIP_CACHE } });
  })
  // "Reveal one word": the next word of the sentence, in order. Revealing the word itself caps the grade.
  .post("/listening/:id/reveal", validate("json", z.object({ wordId: z.string().min(1).max(64) })), async (c) => {
    const { ctx, user } = c.var;
    const session = await skillSession(ctx, user.id, c.req.param("id"), "listening");
    const card = session.cards.find((k) => k.wordId === c.req.valid("json").wordId);
    if (!card || card.type !== "listening") throw new AppError(404, "card_not_found", "That recording isn't in this practice.");
    if ((await answeredIds(ctx, session.id)).has(card.wordId)) throw new AppError(409, "already_answered", "That one has already been answered.");
    const words = tokens(card.prompt);
    const shown = Number((await ctx.kv.get(revealKey(session.id, card.wordId))) ?? "0");
    if (shown >= words.length) throw new AppError(409, "all_revealed", "Every word is already showing.");
    await ctx.kv.put(revealKey(session.id, card.wordId), String(shown + 1), { ttlSeconds: 2 * 24 * 3600 });
    return c.json({ revealed: words.slice(0, shown + 1), of: words.length }, 200);
  })
  .post(
    "/listening/:id/answer",
    validate("json", z.object({ wordId: z.string().min(1).max(64), text: z.string().max(600), latencyMs: z.number().int().min(0).max(3_600_000).optional() })),
    async (c) => {
      const { ctx, user } = c.var;
      const { wordId, text, latencyMs } = c.req.valid("json");
      const session = await skillSession(ctx, user.id, c.req.param("id"), "listening");
      const card = session.cards.find((k) => k.wordId === wordId);
      if (!card || card.type !== "listening" || !card.form) throw new AppError(404, "card_not_found", "That recording isn't in this practice.");
      if ((await answeredIds(ctx, session.id)).has(wordId)) throw new AppError(409, "already_answered", "That one has already been answered.");
      const marked = markDictation(card.prompt, text, card.form);
      const shown = Number((await ctx.kv.get(revealKey(session.id, wordId))) ?? "0");
      const revealed = tokens(card.prompt)
        .slice(0, shown)
        .some((w) => w.toLowerCase() === card.form!.toLowerCase());
      // Heard it: pass. Heard it only once it was shown: kept where it is. Missed it: again.
      const grade = !marked.heard ? 0 : revealed ? 1 : 3;
      const done = await recordRung3(ctx, user.id, session.id, card, grade, {
        cardType: "listening",
        skill: "listening",
        answerText: text.trim() || null,
        latencyMs: latencyMs ?? null,
      });
      const view: ListeningAnswer = { sentence: card.prompt, form: card.form, ...marked, revealed, ...done };
      return c.json(view, 200);
    },
  );
