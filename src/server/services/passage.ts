// Reading practice (M7): a short passage written from the learner's own pool,
// leaning on words due today and leeches, with a few new words seeded by the
// coverage rule. Reading it changes nothing; only its questions are reviews,
// and each one names a word.
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { userWords, words } from "../../db/schema.sqlite.ts";
import { TENSE_NAMES, type Tense } from "../../shared/cards.ts";
import type { Passage } from "../../shared/types.ts";
import type { Ctx, Db } from "../ctx.ts";
import { AppError } from "../errors.ts";

/** Words long, and the share that may be new: 95% known (the assisted-reading threshold). */
export const PASSAGE_WORDS = 60;
export const COVERAGE = 0.95;
export const newWordsFor = (length: number) => Math.max(1, Math.round(length * (1 - COVERAGE)));

const MAX_POOL_WORDS = 7;
const MAX_QUESTIONS = 3;

export type PassageWord = { wordId: string; lemma: string; translation: string; rung: number; due: boolean; isLeech: boolean };

/** Due words and leeches first, then the weakest of the rest. */
export async function passageWords(db: Db, userId: string, today: string, busy: ReadonlySet<string>): Promise<PassageWord[]> {
  const rows = await db
    .select({
      wordId: userWords.wordId,
      lemma: words.lemma,
      translation: words.translation,
      rung: userWords.rung,
      dueOn: userWords.dueOn,
      isLeech: userWords.isLeech,
      reps: userWords.reps,
      lapses: userWords.lapses,
    })
    .from(userWords)
    .innerJoin(words, eq(words.id, userWords.wordId))
    .where(eq(userWords.userId, userId))
    .orderBy(desc(userWords.isLeech), asc(userWords.dueOn), desc(userWords.lapses))
    .limit(60)
    .all();
  return rows
    .filter((r) => !busy.has(r.wordId))
    .map((r) => ({ wordId: r.wordId, lemma: r.lemma, translation: r.translation, rung: r.rung, isLeech: r.isLeech, due: r.dueOn <= today && (r.reps > 0 || r.lapses > 0) }))
    .slice(0, MAX_POOL_WORDS);
}

/**
 * Which words get a question. Rung 3 is where comprehension is the word's own
 * card, so a due rung 3 word's answer counts; any other word's is practice.
 */
export function questionWords(chosen: PassageWord[]): { word: PassageWord; counts: boolean }[] {
  const counted = chosen.filter((w) => w.rung === 3 && w.due);
  const rest = chosen.filter((w) => !counted.includes(w));
  return [...counted.map((word) => ({ word, counts: true })), ...rest.map((word) => ({ word, counts: false }))].slice(0, MAX_QUESTIONS);
}

export const PASSAGE_SYSTEM = `You write short reading passages in French for an English-speaking learner, using the words they are learning. Reply with JSON only:

{"title": ..., "passage": ..., "used": [{"lemma": ..., "form": ...}], "newWords": [{"lemma": ..., "form": ..., "en": ...}], "questions": [{"lemma": ..., "question": ..., "choices": [..., ..., ...], "answer": 0}]}

"passage": one short everyday scene, about LENGTH words, plain and concrete, in French at a beginner's level. Use EVERY word in "pool" at least once. Use only the tenses listed in "tenses"; nothing else.
"used": each pool word, with "form" exactly as it is written in the passage.
"newWords": exactly NEW words that are NOT in the pool, useful and everyday, each written once in the passage; "lemma" in dictionary form (nouns with le/la/l'), "form" as written, "en" its meaning in English, short.
"questions": one per lemma in "ask", in that order. "question": a short question in simple French about the passage that can only be answered by understanding that word. "choices": three short answers in French. Exactly one is true according to the passage; the other two must be clearly FALSE according to the passage (not just less complete, and not also true). Check each wrong choice against the passage before writing it. "answer": the index of the true one (vary it).
"title": three to five French words.
No names of real people. No exclamation marks.`;

const reply = z.object({
  title: z.string().min(1).max(80),
  passage: z.string().min(40).max(900),
  used: z.array(z.object({ lemma: z.string(), form: z.string().min(1).max(60) })).max(16),
  newWords: z.array(z.object({ lemma: z.string().min(1).max(60), form: z.string().min(1).max(60), en: z.string().min(1).max(80) })).max(8),
  questions: z
    .array(
      z.object({
        lemma: z.string(),
        question: z.string().min(5).max(200),
        choices: z.array(z.string().min(1).max(120)).length(3),
        answer: z.number().int().min(0).max(2),
      }),
    )
    // A spare question is dropped below, not a reason to fail the passage.
    .max(MAX_QUESTIONS * 2),
});

const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[’]/g, "'");
const appears = (passage: string, form: string) => fold(passage).includes(fold(form.trim()));

export type StoredPassage = Passage & { answers: Record<string, number>; counts: Record<string, boolean> };

/** Writes the passage. Questions that don't name a chosen word, or whose word isn't in the text, are dropped. */
export async function writePassage(ctx: Ctx, chosen: PassageWord[], tenses: readonly Tense[]): Promise<StoredPassage> {
  if (!ctx.ai) throw new AppError(503, "reading_unavailable", "Passages need the model, which isn't set up on this server yet.");
  if (chosen.length < 3) throw new AppError(409, "pool_too_short", "Add a few more words first. A passage needs at least three of yours.");
  const ask = questionWords(chosen);
  const target = newWordsFor(PASSAGE_WORDS);
  const v = await ctx.ai.chat({
    route: "generate",
    system: PASSAGE_SYSTEM.replace("LENGTH", String(PASSAGE_WORDS)).replace("NEW", String(target)),
    user: JSON.stringify({
      pool: chosen.map((w) => `${w.lemma}: ${w.translation}`),
      ask: ask.map((q) => q.word.lemma),
      tenses: ["présent", ...tenses.filter((t) => t !== "present").map((t) => TENSE_NAMES[t])],
    }),
    schema: reply,
    maxTokens: 900,
    timeoutMs: 20_000,
    // A fresh passage every round: never the gateway's cached one.
    noCache: true,
  });

  const byLemma = new Map(chosen.map((w) => [fold(w.lemma), w]));
  const marks: Passage["marks"] = [];
  for (const u of v.used) {
    const w = byLemma.get(fold(u.lemma));
    if (w && appears(v.passage, u.form)) marks.push({ form: u.form.trim(), lemma: w.lemma, en: w.translation, kind: "yours", wordId: w.wordId, due: w.due });
  }
  const pool = new Set(chosen.map((w) => fold(w.lemma)));
  const fresh = v.newWords.filter((n) => !pool.has(fold(n.lemma)) && appears(v.passage, n.form)).slice(0, target + 1);
  for (const n of fresh) marks.push({ form: n.form.trim(), lemma: n.lemma.trim(), en: n.en.trim(), kind: "new", wordId: null, due: false });

  const answers: Record<string, number> = {};
  const counts: Record<string, boolean> = {};
  const questions: Passage["questions"] = [];
  for (const q of v.questions) {
    const target = ask.find((a) => fold(a.word.lemma) === fold(q.lemma));
    if (!target || answers[target.word.wordId] !== undefined) continue;
    if (!marks.some((m) => m.wordId === target.word.wordId)) continue; // a question about a word the text doesn't use
    if (new Set(q.choices.map(fold)).size < 3) continue;
    answers[target.word.wordId] = q.answer;
    counts[target.word.wordId] = target.counts;
    questions.push({ wordId: target.word.wordId, lemma: target.word.lemma, question: q.question.trim(), choices: q.choices.map((c) => c.trim()), counts: target.counts });
  }
  if (questions.length === 0) throw new AppError(503, "reading_failed", "Couldn't write a passage just now. Try again.");

  return {
    title: v.title.trim(),
    text: v.passage.trim(),
    marks,
    yours: marks.filter((m) => m.kind === "yours").length,
    dueHere: marks.filter((m) => m.kind === "yours" && m.due).length,
    questions,
    answers,
    counts,
  };
}

/** The words a passage's questions name, as they stand now. */
export async function questionStates(db: Db, userId: string, ids: string[]) {
  return db.select().from(userWords).where(and(eq(userWords.userId, userId), inArray(userWords.wordId, ids))).all();
}
