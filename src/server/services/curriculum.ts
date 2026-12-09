// The grammar curriculum (M5): progress through a fixed sequence of stages,
// taught only with verbs from the learner's own pool. Answers at the current
// stage move its gate; nothing moves it with time.
import { and, eq, gte } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";
import { curriculumState, userWords, words } from "../../db/schema.sqlite.ts";
import type { InflectionCard, Tense } from "../../shared/cards.ts";
import {
  creditUnit,
  gateProgress,
  LAST_STAGE,
  stageById,
  suits,
  type Credits,
  type Stage,
} from "../../shared/curriculum.ts";
import type { Ctx, Db } from "../ctx.ts";
import type { ErrorKind } from "./grade.ts";
import { chooseConstraints } from "./sessions.ts";

export type CurriculumRow = typeof curriculumState.$inferSelect;

/** The learner's progress; stage 1 with nothing credited until they first answer. */
export async function curriculumOf(db: Db, userId: string): Promise<CurriculumRow> {
  const row = await db.select().from(curriculumState).where(eq(curriculumState.userId, userId)).get();
  return row ?? { userId, stage: 1, credits: {}, stageStartedAt: Date.now(), updatedAt: Date.now() };
}

export type PoolVerb = { wordId: string; lemma: string; rung: number; origin: "dump" | "journal" | "ask"; createdAt: number; pos: string; gender: "m" | "f" | null; translation: string; usageNote: string | null };

/** The learner's verbs; with `minRung`, only those they've learned that far (PRD: rung 3 or above). */
export async function poolVerbs(db: Db, userId: string, minRung = 1): Promise<PoolVerb[]> {
  return db
    .select({
      wordId: userWords.wordId,
      lemma: words.lemma,
      rung: userWords.rung,
      origin: userWords.origin,
      createdAt: userWords.createdAt,
      pos: words.pos,
      gender: words.gender,
      translation: words.translation,
      usageNote: words.usageNote,
    })
    .from(userWords)
    .innerJoin(words, eq(words.id, userWords.wordId))
    .where(and(eq(userWords.userId, userId), eq(words.pos, "verb"), gte(userWords.rung, minRung)))
    .all();
}

/** Verbs a stage can be taught with: from the pool, suited to the stage, at rung 3 or above. */
export async function stageVerbs(db: Db, userId: string, stage: Stage): Promise<PoolVerb[]> {
  return (await poolVerbs(db, userId, 3)).filter((v) => suits(stage.verbs, v.lemma));
}

/** How many suitable verbs a stage needs before it can be taught honestly. */
export function verbsNeeded(stage: Stage): number {
  if (stage.gate.kind === "distinct") return stage.gate.n;
  if (stage.gate.kind === "each" && stage.gate.by === "verb") return stage.gate.units.length;
  return 3;
}

export type Shortage = { stage: number; have: number; climbing: number; needed: number; message: string };

/**
 * The honest bit (MILESTONES M5): when the pool can't support a stage, say so
 * and ask for the material, never substitute textbook verbs.
 */
export async function shortageFor(db: Db, userId: string, stage: Stage): Promise<Shortage | null> {
  const all = (await poolVerbs(db, userId)).filter((v) => suits(stage.verbs, v.lemma));
  const ready = all.filter((v) => v.rung >= 3);
  const needed = verbsNeeded(stage);
  if (ready.length >= needed) return null;
  const climbing = all.length - ready.length;
  const have = `You have ${ready.length} ready${climbing > 0 ? `, and ${climbing} more still climbing to rung 3 in your sessions` : ""}.`;
  return {
    stage: stage.id,
    have: ready.length,
    climbing,
    needed,
    message: `Stage ${stage.id} needs ${needed} ${stage.verbs === "big4" ? "of these verbs" : "verbs"} you know to rung 3: ${stage.needs}. ${have} Dump some French with them and it opens up.`,
  };
}

const GRAMMAR_ERRORS: ReadonlySet<ErrorKind> = new Set(["wrong_form", "wrong_tense"]);
export const isGrammarError = (kind: ErrorKind | null | undefined) => !!kind && GRAMMAR_ERRORS.has(kind);

export type Credit = { lemma: string; tense: Tense; grade: number; errorKind: ErrorKind | null };

/**
 * An answer's effect on the current stage's gate, as a write for the answer's
 * transaction (or null when it isn't about the current stage). A right
 * sentence credits its unit; a grammar mistake takes one away. Meeting the
 * gate opens the next stage.
 */
export function creditWrite(ctx: Ctx, row: CurriculumRow, credit: Credit): { write: BatchItem<"sqlite">; advanced: boolean } | null {
  const stage = stageById(row.stage);
  if (!stage.tenses.includes(credit.tense) || !suits(stage.verbs, credit.lemma)) return null;
  const unit = creditUnit(stage, credit.lemma, credit.tense);
  const credits: Credits = { ...row.credits };
  if (credit.grade >= 2) credits[unit] = (credits[unit] ?? 0) + 1;
  else if (isGrammarError(credit.errorKind)) credits[unit] = Math.max(0, (credits[unit] ?? 0) - 1);
  else return null;

  const now = Date.now();
  const met = gateProgress(stage, credits).met && row.stage < LAST_STAGE;
  const next = met
    ? { stage: row.stage + 1, credits: {}, stageStartedAt: now, updatedAt: now }
    : { stage: row.stage, credits, stageStartedAt: row.stageStartedAt, updatedAt: now };
  const write = ctx.db
    .insert(curriculumState)
    .values({ userId: row.userId, ...next })
    .onConflictDoUpdate({ target: curriculumState.userId, set: next });
  return { write, advanced: met };
}

// ---------- Examples built from the learner's own words ----------

export const EXAMPLES_SYSTEM = `You write example sentences that teach one grammar point to an English-speaking beginner, using only verbs they already know. You get the grammar point and a list of French verbs. Reply with JSON only:

{"examples": [{"lemma": ..., "fr": ..., "form": ...}]}

One example per verb, in the order given: "fr" is one short, everyday French sentence (5 to 10 words) that uses the verb in exactly that grammar point; "form" is the verb's conjugated form exactly as it appears in "fr" (for compound tenses, the whole verb group, e.g. "ai retrouvé", "sont partis", "vais manger"); "lemma" as given. Vary the subjects (je, tu, il, elle, nous, vous, ils).`;

const examplesReply = z.object({
  examples: z.array(z.object({ lemma: z.string(), fr: z.string().min(4).max(200), form: z.string().min(1).max(60) })).max(6),
});

export type StageExample = { fr: string; form: string; lemma: string; origin: "dump" | "journal" | "ask"; collectedAt: number };

/** Up to three examples of the stage, each with a different verb from the learner's pool. */
export async function examplesFor(ctx: Ctx, stage: Stage, verbs: readonly PoolVerb[]): Promise<StageExample[]> {
  const ai = ctx.journalAi ?? ctx.ai;
  const chosen = [...verbs].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
  if (!ai || chosen.length === 0) return [];
  try {
    const reply = await ai.chat({
      route: "generate",
      system: EXAMPLES_SYSTEM,
      user: JSON.stringify({ point: stage.title, verbs: chosen.map((v) => v.lemma) }),
      schema: examplesReply,
      maxTokens: 400,
      timeoutMs: 10_000,
      // Lemmas and a stage name, nothing personal: the same request can be served from the cache.
      cacheTtlSeconds: 7 * 24 * 60 * 60,
    });
    return reply.examples.flatMap((e) => {
      const v = chosen.find((c) => c.lemma === e.lemma);
      if (!v || !e.fr.toLowerCase().includes(e.form.toLowerCase())) return [];
      return [{ fr: e.fr, form: e.form, lemma: v.lemma, origin: v.origin, collectedAt: v.createdAt }];
    });
  } catch {
    return [];
  }
}

/** Cards in one grammar drill: one per verb, so a drill can't be longer than the verbs it can use. */
export const DRILL_CARDS = 8;

/**
 * A grammar drill: inflection cards fixed to the stage's tense(s), one per
 * suitable verb from the pool (rung 3 or above), persons rotated by what each
 * verb has practised least. Empty when the pool can't support the stage.
 */
export async function drillCards(ctx: Ctx, userId: string, stage: Stage, random: () => number = Math.random): Promise<InflectionCard[]> {
  const verbs = [...(await stageVerbs(ctx.db, userId, stage))];
  for (let i = verbs.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [verbs[i], verbs[j]] = [verbs[j]!, verbs[i]!];
  }
  const chosen = verbs.slice(0, DRILL_CARDS);
  const constraints = await chooseConstraints(ctx.db, userId, chosen, random, stage.tenses, true);
  return chosen.map((v) => {
    const c = constraints.get(v.wordId) ?? { tense: stage.tenses[0]!, person: "je" as const };
    return {
      wordId: v.wordId,
      rung: 5,
      type: "inflection",
      prompt: v.lemma,
      lemma: v.lemma,
      translation: v.translation,
      pos: v.pos,
      gender: v.gender,
      usageNote: v.usageNote,
      tense: c.tense,
      person: c.person,
    };
  });
}
