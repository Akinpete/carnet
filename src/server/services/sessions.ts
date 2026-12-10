// Session selection and card building. Cards are built from templates
// (rungs 1–3); the model-generated, balanced session arrives with M3. Rung 3
// shows the sentence the learner met the word in, or, failing that, a short
// example generated once and kept on the shared word.
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";
import { dumpCandidates, reviews, userWords, words } from "../../db/schema.sqlite.ts";
import { constraintKey, MAX_RUNG, PERSONS, TENSES, type Card, type ContrastCard, type Person, type Tense } from "../../shared/cards.ts";
import type { Ctx, Db } from "../ctx.ts";
import { orNull } from "./enrich.ts";
import { makeTranslation } from "./translation.ts";

export const MAX_DUE = 15;
export const MAX_LEECHES = 3;
export const MAX_NEW = 5;

const columns = {
  wordId: userWords.wordId,
  rung: userWords.rung,
  reps: userWords.reps,
  dueOn: userWords.dueOn,
  isLeech: userWords.isLeech,
  lapses: userWords.lapses,
  lemma: words.lemma,
  pos: words.pos,
  gender: words.gender,
  translation: words.translation,
  gloss: words.gloss,
  usageNote: words.usageNote,
  distractors: words.distractors,
  example: words.example,
  sentence: dumpCandidates.sentence,
  form: dumpCandidates.form,
  contrastWith: userWords.contrastWith,
};

export type SelectedWord = Awaited<ReturnType<typeof selectSessionWords>>[number];

/**
 * In priority order (BACKEND.md, Session selection): leeches (always, max 3),
 * then the most overdue, then due today, then new words (max 5). Never pads
 * with words that aren't due: reviewing early weakens the schedule.
 */
export async function selectSessionWords(db: Db, userId: string, today: string) {
  const base = () =>
    db
      .select(columns)
      .from(userWords)
      .innerJoin(words, eq(words.id, userWords.wordId))
      // The sentence the learner met the word in, if it came from a dump with one.
      .leftJoin(dumpCandidates, and(eq(dumpCandidates.dumpId, userWords.sourceDumpId), eq(dumpCandidates.wordId, userWords.wordId)));
  const seen = or(gt(userWords.reps, 0), gt(userWords.lapses, 0));

  const leeches = await base()
    .where(and(eq(userWords.userId, userId), eq(userWords.isLeech, true)))
    .orderBy(asc(userWords.dueOn))
    .limit(MAX_LEECHES);

  const due = await base()
    .where(and(eq(userWords.userId, userId), lte(userWords.dueOn, today), eq(userWords.isLeech, false), seen))
    .orderBy(asc(userWords.dueOn), asc(userWords.createdAt))
    .limit(MAX_DUE - leeches.length);

  // Words the journal showed the learner lacks come first among new words (M4).
  const fresh = await base()
    .where(and(eq(userWords.userId, userId), eq(userWords.reps, 0), eq(userWords.lapses, 0), lte(userWords.dueOn, today)))
    .orderBy(desc(sql`${userWords.origin} = 'journal'`), asc(userWords.createdAt))
    .limit(MAX_NEW);

  return [...leeches, ...due, ...fresh];
}

export const MAX_PRACTICE = 10;

/**
 * Practice draws from words that aren't due, weakest first, so it never
 * steals a real session's cards (seeing a due word just before its review
 * would make that review easy and its grade worthless). A little shuffle
 * among the weakest keeps rounds from repeating.
 */
export async function selectPracticeWords(
  db: Db,
  userId: string,
  today: string,
  random: () => number = Math.random,
  /** Skill sessions: only words at these rungs, and how many. */
  only: { minRung: number; maxRung: number; limit: number } | null = null,
) {
  const limit = only?.limit ?? MAX_PRACTICE;
  const rows = await db
    .select(columns)
    .from(userWords)
    .innerJoin(words, eq(words.id, userWords.wordId))
    .leftJoin(dumpCandidates, and(eq(dumpCandidates.dumpId, userWords.sourceDumpId), eq(dumpCandidates.wordId, userWords.wordId)))
    .where(
      and(
        eq(userWords.userId, userId),
        gt(userWords.dueOn, today),
        ...(only ? [gte(userWords.rung, only.minRung), lte(userWords.rung, only.maxRung)] : []),
      ),
    )
    .orderBy(desc(userWords.isLeech), desc(userWords.lapses), asc(userWords.ease), asc(userWords.dueOn))
    .limit(limit * 2);
  return shuffle(rows, random).slice(0, limit);
}

export async function countPracticeWords(db: Db, userId: string, today: string): Promise<number> {
  const rows = await db
    .select({ id: userWords.wordId })
    .from(userWords)
    .where(and(eq(userWords.userId, userId), gt(userWords.dueOn, today)))
    .limit(MAX_PRACTICE);
  return rows.length;
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

export const EXAMPLE_SYSTEM = `You write example sentences for an English-speaking beginner learning French.
You get French dictionary entries, one per line as "lemma (pos): meaning". Reply with JSON only: {"examples": [{"lemma": ..., "fr": ..., "form": ...}]}, one per line, in the same order.
"lemma": as given.
"fr": one short, everyday French sentence (6 to 12 words) using the word in the meaning given, at a beginner's level. Present or passé composé. No names of real people.
"form": the word exactly as it appears in your sentence (conjugated, plural or feminine as written), so it can be highlighted.`;

const exampleReply = z.object({
  examples: z.array(z.object({ lemma: z.string(), fr: z.string().min(8).max(200), form: orNull(z.string().max(80)) })).max(20),
});

const EXAMPLE_BATCH = 3;

/**
 * Rung 3 needs a sentence. Words with neither a source sentence nor a stored
 * example get one, generated in small parallel batches and kept on the shared
 * word so nobody pays for it twice. Failure is fine: those words get a recall
 * card today instead.
 */
/**
 * Rung 3 rotates by review count: the gap (0), listening (1), the meaning (2).
 * Not random, so a session is predictable and each kind comes round.
 */
export type RungThreeTurn = "fill" | "listening" | "comprehension";
export const rungThreeTurn = (reps: number): RungThreeTurn => (["fill", "listening", "comprehension"] as const)[reps % 3]!;

export async function ensureExamples(ctx: Ctx, selected: SelectedWord[], turn?: RungThreeTurn): Promise<SelectedWord[]> {
  // Listening always uses the shared example, never the learner's own sentence (it goes to the voice service).
  const needs = selected.filter(
    (w) => !w.example && Math.min(w.rung, MAX_RUNG) === 3 && (!w.sentence || (turn ?? rungThreeTurn(w.reps)) === "listening"),
  );
  if (needs.length === 0 || !ctx.ai) return selected;
  const ai = ctx.ai;
  const batches: SelectedWord[][] = [];
  for (let i = 0; i < needs.length; i += EXAMPLE_BATCH) batches.push(needs.slice(i, i + EXAMPLE_BATCH));
  const results = await Promise.allSettled(
    batches.map((batch) =>
      ai.chat({
        route: "generate",
        system: EXAMPLE_SYSTEM,
        user: batch.map((w) => `${w.lemma} (${w.pos}): ${w.translation}`).join("\n"),
        schema: exampleReply,
        maxTokens: 90 * batch.length + 100,
        timeoutMs: 10_000,
      }),
    ),
  );
  const made = new Map<string, { fr: string; form: string | null }>();
  results.forEach((r, b) => {
    if (r.status !== "fulfilled") return;
    const batch = batches[b] ?? [];
    r.value.examples.forEach((e, i) => {
      const word = batch.find((w) => w.lemma === e.lemma.trim()) ?? (r.value.examples.length === batch.length ? batch[i] : undefined);
      if (word) made.set(word.wordId, { fr: e.fr.trim(), form: e.form?.trim() || null });
    });
  });
  if (made.size === 0) return selected;
  // Only where still empty: the first example written for a word is the one everyone sees.
  const writes: BatchItem<"sqlite">[] = [...made].map(([id, example]) =>
    ctx.db.update(words).set({ example }).where(and(eq(words.id, id), isNull(words.example))),
  );
  await ctx.tx(writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  const stored = await ctx.db
    .select({ id: words.id, example: words.example })
    .from(words)
    .where(inArray(words.id, [...made.keys()]))
    .all();
  const byId = new Map(stored.map((w) => [w.id, w.example]));
  return selected.map((w) => (byId.has(w.wordId) ? { ...w, example: byId.get(w.wordId) ?? null } : w));
}

export const CONTRAST_SYSTEM = `You write a short exercise that helps an English-speaking beginner stop confusing two French words. You get the word they're learning ("word", with its meaning) and the word they confused it with ("other"). Reply with JSON only:

{"other": {"lemma": ..., "translation": ...}, "difference": ..., "items": [{"fr": ..., "wordForm": ..., "otherForm": ..., "answer": ..., "en": ...}, {...}]}

"other": the confused word in dictionary form (verbs in the infinitive, nouns with their article) and its most common English meaning, short, in the same style as the word's meaning.
"difference": one plain sentence, second person, no exclamation marks, saying when to use each. Concrete, not a grammar rule.
"items": exactly two everyday French sentences, 6 to 12 words, each with ONE gap written as ___ where the learner chooses between the two words. In the first item the learner's word fits and the other doesn't; in the second, the other word fits and the learner's word doesn't. Each item:
  "fr": the sentence with ___ for the gap.
  "wordForm": the learner's word in the exact form the gap needs (conjugated or agreed), as it would be written in the gap.
  "otherForm": the other word in that same form.
  "answer": "word" or "other": which one fits.
  "en": the sentence in English, with the right word.
Both forms must fit the grammar of the gap; only the meaning decides. Don't put the word's article in the gap if the sentence already has it.
Check every form you write: after avoir, the past participle does not agree with the subject ("j'ai rencontré une amie", never "rencontrée"); pronominal verbs keep their pronoun ("me reposer").`;

const contrastReply = z.object({
  other: z.object({ lemma: z.string().min(1).max(80), translation: z.string().min(1).max(120) }),
  difference: z.string().min(10).max(400),
  items: z
    .array(
      z.object({
        fr: z.string().max(300).refine((t) => t.split("___").length === 2, "one gap"),
        wordForm: z.string().trim().min(1).max(60),
        otherForm: z.string().trim().min(1).max(60),
        answer: z.enum(["word", "other"]),
        en: z.string().max(300),
      }),
    )
    .length(2),
});

export type Contrast = Pick<ContrastCard, "other" | "difference" | "items">;

/**
 * Words with a pending confused pair get a contrast card instead of their
 * usual one: one small model call each, in parallel, only for those. If it
 * fails, the word simply gets its usual card and the contrast waits.
 */
export async function ensureContrasts(
  ctx: Ctx,
  selected: SelectedWord[],
  random: () => number = Math.random,
): Promise<Map<string, Contrast>> {
  const made = new Map<string, Contrast>();
  const needs = selected.filter((w) => w.contrastWith);
  if (needs.length === 0 || !ctx.ai) return made;
  const ai = ctx.ai;
  const results = await Promise.allSettled(
    needs.map((w) =>
      ai.chat({
        route: "generate",
        system: CONTRAST_SYSTEM,
        user: JSON.stringify({ word: { lemma: w.lemma, meaning: w.translation }, other: w.contrastWith }),
        schema: contrastReply,
        maxTokens: 600,
        timeoutMs: 10_000,
      }),
    ),
  );
  results.forEach((r, i) => {
    const w = needs[i];
    if (!w || r.status !== "fulfilled") return;
    const v = r.value;
    // The two gaps must go opposite ways and offer two different forms, or the card teaches nothing.
    if (v.items[0]?.answer === v.items[1]?.answer) return;
    if (v.items.some((it) => it.wordForm.toLowerCase() === it.otherForm.toLowerCase())) return;
    const items = v.items.map((it) => {
      const flip = random() < 0.5;
      const choices: [string, string] = flip ? [it.otherForm, it.wordForm] : [it.wordForm, it.otherForm];
      const right = it.answer === "word" ? it.wordForm : it.otherForm;
      return { fr: it.fr, en: it.en, choices, answerIndex: (choices[0] === right ? 0 : 1) as 0 | 1 };
    });
    made.set(w.wordId, { other: v.other, difference: v.difference.trim(), items });
  });
  return made;
}

/** Words per translation card, and how many such cards a session gets. */
export const TRANSLATION_WORDS = 3;

/**
 * One translation card per session (M4) when two or more words are at rung 3
 * or above: it takes their place, so it reviews them all in one sentence.
 * Words with a pending contrast keep their contrast card. Without a sentence,
 * nothing changes.
 */
export async function withTranslation(
  ctx: Ctx,
  selected: SelectedWord[],
  cards: Card[],
  random: () => number = Math.random,
): Promise<Card[]> {
  const contrasted = new Set(cards.filter((c) => c.type === "contrast").map((c) => c.wordId));
  const eligible = selected.filter((w) => Math.min(w.rung, MAX_RUNG) >= 3 && !contrasted.has(w.wordId)).slice(0, TRANSLATION_WORDS);
  if (eligible.length < 2) return cards;
  const direction = random() < 0.5 ? "fr-en" : "en-fr";
  const made = await makeTranslation(
    ctx,
    eligible.map((w) => ({ wordId: w.wordId, lemma: w.lemma, translation: w.translation })),
    direction,
  );
  if (!made) return cards;
  const first = eligible[0]!;
  const card: Card = { ...made, pos: first.pos, gender: first.gender, usageNote: null };
  const covered = new Set(eligible.map((w) => w.wordId));
  const at = cards.findIndex((c) => covered.has(c.wordId));
  const rest = cards.filter((c) => !covered.has(c.wordId));
  rest.splice(Math.max(0, Math.min(at, rest.length)), 0, card);
  return rest;
}

export type Constraint = { tense: Tense; person: Person };

const ALL_CONSTRAINTS: Constraint[] = TENSES.flatMap((tense) => PERSONS.map((person) => ({ tense, person })));

/**
 * Rung 5's tense × person for each rung-5 word: one of the combinations that
 * word has been asked least, so practice spreads over persons instead of
 * settling on "je". Ties are broken at random.
 */
export async function chooseConstraints(
  db: Db,
  userId: string,
  selected: readonly { wordId: string; rung: number }[],
  random: () => number = Math.random,
  /** Only these tenses: the ones the learner's grammar stage has unlocked. */
  tenses: readonly Tense[] = TENSES,
  /** Every word, not just rung 5 ones (grammar drills). */
  all = false,
): Promise<Map<string, Constraint>> {
  const ids = selected.filter((w) => all || w.rung >= 5).map((w) => w.wordId);
  const allowed = ALL_CONSTRAINTS.filter((c) => tenses.includes(c.tense));
  const chosen = new Map<string, Constraint>();
  if (ids.length === 0) return chosen;
  const history = await db
    .select({ wordId: reviews.wordId, askedFor: reviews.askedFor, n: count() })
    .from(reviews)
    .where(and(eq(reviews.userId, userId), inArray(reviews.wordId, ids), eq(reviews.rung, 5)))
    .groupBy(reviews.wordId, reviews.askedFor)
    .all();
  for (const id of ids) {
    const seen = new Map(history.filter((h) => h.wordId === id && h.askedFor).map((h) => [h.askedFor, h.n]));
    const tally = (allowed.length > 0 ? allowed : ALL_CONSTRAINTS).map((c) => ({ c, n: seen.get(constraintKey(c.tense, c.person)) ?? 0 }));
    const least = Math.min(...tally.map((t) => t.n));
    const options = tally.filter((t) => t.n === least);
    chosen.set(id, (options[Math.floor(random() * options.length)] ?? tally[0])!.c);
  }
  return chosen;
}

/** The sentence around the word, matched as written (case and accents aside), or null if it isn't there. */
export function splitAtForm(sentence: string, form: string): { before: string; after: string; answer: string } | null {
  const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  const at = fold(sentence).indexOf(fold(form.trim()));
  // Folding must not move characters, or the cut lands in the wrong place.
  if (at === -1 || fold(sentence).length !== sentence.length || !form.trim()) return null;
  const end = at + form.trim().length;
  return { before: sentence.slice(0, at), after: sentence.slice(end), answer: sentence.slice(at, end) };
}

/** One card per word, at the word's rung (capped at the highest card type built). */
export function buildCards(
  selected: SelectedWord[],
  random: () => number = Math.random,
  constraints: ReadonlyMap<string, Constraint> = new Map(),
  contrasts: ReadonlyMap<string, Contrast> = new Map(),
  /** Skill sessions: the rung 3 card to ask, instead of the rotation. */
  forceTurn?: RungThreeTurn,
): Card[] {
  const otherMeanings = (wordId: string) =>
    selected.filter((w) => w.wordId !== wordId).map((w) => w.translation);

  return selected.map((w): Card => {
    const base = { wordId: w.wordId, pos: w.pos, gender: w.gender, usageNote: w.usageNote };
    const rung = Math.min(w.rung, MAX_RUNG);
    const contrast = contrasts.get(w.wordId);
    if (contrast) {
      return { ...base, rung: Math.max(1, rung) as ContrastCard["rung"], type: "contrast", prompt: w.lemma, lemma: w.lemma, translation: w.translation, ...contrast };
    }
    // Rung 3 needs a sentence; without one, the word gets a recall card today.
    const sentence = w.sentence ? { fr: w.sentence, form: w.form, source: "dump" as const } : w.example ? { ...w.example, source: "example" as const } : null;
    if (rung >= 5) {
      const c = constraints.get(w.wordId) ?? ALL_CONSTRAINTS[Math.floor(random() * ALL_CONSTRAINTS.length)]!;
      return { ...base, rung: 5, type: "inflection", prompt: w.lemma, lemma: w.lemma, translation: w.translation, ...c };
    }
    if (rung >= 4) {
      return { ...base, rung: 4, type: "production", prompt: w.lemma, lemma: w.lemma, translation: w.translation };
    }
    // Rung 3 rotates by review count: the gap, listening, the meaning (rungThreeTurn).
    const turn = forceTurn ?? rungThreeTurn(w.reps);
    const gap = rung === 3 && turn === "fill" && sentence?.form ? splitAtForm(sentence.fr, sentence.form) : null;
    if (gap && sentence) {
      return {
        ...base,
        rung: 3,
        type: "fill",
        prompt: `${gap.before}___${gap.after}`,
        ...gap,
        lemma: w.lemma,
        translation: w.translation,
        source: sentence.source,
      };
    }
    if (rung === 3 && turn === "listening" && w.example) {
      return { ...base, rung: 3, type: "listening", prompt: w.example.fr, form: w.example.form, lemma: w.lemma };
    }
    if (rung >= 3 && sentence) {
      return { ...base, rung: 3, type: "comprehension", prompt: sentence.fr, form: sentence.form, lemma: w.lemma, source: sentence.source };
    }
    if (rung >= 2) {
      return { ...base, rung: 2, type: "recall", prompt: w.translation, gloss: w.gloss, answer: w.lemma };
    }
    // Stored distractors first; other words' meanings only if those are missing.
    const wrong = [...new Set([...(w.distractors ?? []), ...otherMeanings(w.wordId)])]
      .filter((d) => d.toLowerCase() !== w.translation.toLowerCase())
      .slice(0, 3);
    const choices = shuffle([w.translation, ...wrong], random);
    return { ...base, rung: 1, type: "recognition", prompt: w.lemma, choices, answerIndex: choices.indexOf(w.translation) };
  });
}
