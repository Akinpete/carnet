// The journal (M4): correct an attempt, reveal a translation, or give a hint,
// and put the words a line shows the learner doesn't know into their pool.
// Journal text is personal: every call skips the gateway cache, and it is
// never sent anywhere but the correction call (BACKEND.md, Data handling).
import { and, eq, gt, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";
import { POS, userWords, users, words } from "../../db/schema.sqlite.ts";
import { stripAccents } from "../../shared/cards.ts";
import { FIX_KINDS, type JournalCorrection, type JournalFix } from "../../shared/types.ts";
import { indexOfWords } from "../../shared/words.ts";
import type { Ctx } from "../ctx.ts";
import { addDays, todayIn } from "../lib/dates.ts";
import { enrichMany, itemKey, orNull, type Item } from "./enrich.ts";
import { NEW_WORD } from "./scheduler.ts";

export const CORRECT_SYSTEM = `You correct one line of an English-speaking beginner's French diary. You get JSON: the English line they meant ("english") and their French attempt ("attempt"). Reply with JSON only:

{"french": ..., "fixes": [{"wrong": ..., "right": ..., "kind": ..., "why": ...}], "explanation": ..., "left": ..., "learn": [{"lemma": ..., "pos": ...}]}

"french": their attempt with only its mistakes fixed (only what they wrote: never add the parts they left out). Keep their words and their sentence wherever they are correct French, even if you'd have said it differently. If nothing is wrong, it is exactly their attempt.
"fixes": each mistake, at most three, in the order they appear: "wrong" is the words copied exactly from the attempt (as short as possible: one to three words, but including every word that moves, e.g. "ne fais rien" → "n'ai rien fait"), "right" is what replaces them, copied exactly from your "french": replacing each "wrong" with its "right" in the attempt must give "french". A missing word is a fix of the word next to it. Empty when nothing is wrong. Never list a change of style or a synonym: only real mistakes. "kind" is one of tense (wrong tense or auxiliary), form (wrong conjugation or word form), agreement, gender, spelling (including accents and apostrophes), word (wrong word or meaning), order (word order), missing (a word left out). "why" is one short sentence to the learner, second person, plain, no exclamation marks: the mechanism behind this fix, in terms of this sentence.
"explanation": null when there are no fixes. Otherwise one or two short sentences to the learner, second person, plain, no exclamation marks, about the most important fix: the mechanism (why the right form is right, in terms of this sentence), not the name of a rule.
"left": null when the attempt covers all of the English. If a whole clause or sentence of the English is not in the attempt at all (they stopped early or skipped it), {"english": that part of the English, copied exactly, "french": a natural, simple French translation of just that part, fitting after their sentence}. A small word missing inside a sentence they did translate is a fix, not "left".
"learn": the words this line shows they don't know yet, at most two: a French word they replaced with English or left out, or a word they used with the wrong meaning. Not words that only had a form or spelling mistake. Each as "lemma" (dictionary form; nouns with their article) and "pos" (noun, verb, adj, adv, pron, other). Usually empty.
Judge meaning first: if the attempt says something different from the English, fix the words that change the meaning.
If a "focus" is given (the grammar point the learner is practising), check it with particular care, and prefer it for the explanation when it's one of the mistakes.`;

export const REVEAL_SYSTEM = `You translate one line of an English-speaking beginner's diary into French. You get JSON with the English line ("english"). Reply with JSON only:

{"french": ..., "learn": [{"lemma": ..., "pos": ...}]}

"french": a natural, everyday French translation, as simple as the meaning allows: the French a friend would say, not literary French. Use the passé composé for completed past events.
"learn": the one or two words in your translation a beginner is least likely to know and most likely to need again, as "lemma" (dictionary form; nouns with their article) and "pos" (noun, verb, adj, adv, pron, other). Skip words like le, de, être, avoir, faire, aller.`;

export const HINT_SYSTEM = `You give a beginner a hint before they translate one line of their English diary into French. You get JSON with the English line ("english"). Reply with JSON only:

{"hint": ...}

"hint": one short line, at most fifteen words: the one or two French words they'll most likely lack (with the English in brackets), and the tense to use if it matters. Never the whole sentence. Example: "retrouver (find again) · passé composé, with avoir".`;

const learnItem = z.object({ lemma: z.string().trim().min(2).max(80), pos: z.enum(POS) });
const learnList = z.array(z.unknown()).nullish();

export const correctReply = z.object({
  french: z.string().trim().min(1).max(600),
  fixes: z
    .array(
      z.object({
        wrong: z.string().trim().min(1).max(120),
        right: z.string().trim().max(160),
        // A kind outside the set, or a missing why, never costs the fix itself.
        kind: z.enum(FIX_KINDS).nullish().catch(null),
        why: orNull(z.string().max(300)).catch(null),
      }),
    )
    .max(6)
    .nullish(),
  explanation: orNull(z.string().max(600)),
  left: z
    .object({ english: z.string().trim().min(1).max(600), french: z.string().trim().min(1).max(600) })
    .nullish()
    .catch(null),
  learn: learnList,
});

export const revealReply = z.object({ french: z.string().trim().min(1).max(600), learn: learnList });
export const hintReply = z.object({ hint: z.string().trim().min(1).max(200) });

const fold = (t: string) => stripAccents(t.toLowerCase()).replace(/[’]/g, "'");
const core = (lemma: string) => fold(lemma).replace(/^(le |la |les |l'|un |une |se |s')/, "").trim();

/**
 * The words to add from a line: well-formed, at most two, and not ones the
 * learner already wrote (that was a form slip, not a gap in vocabulary: the
 * model sometimes lists them anyway).
 */
export function wordsToLearn(raw: readonly unknown[] | null | undefined, attempt: string | null): Item[] {
  const written = attempt ? fold(attempt) : "";
  const out: Item[] = [];
  for (const r of raw ?? []) {
    const p = learnItem.safeParse(r);
    if (!p.success) continue;
    const c = core(p.data.lemma);
    if (c.length < 3) continue;
    const stem = c.slice(0, Math.max(4, c.length - 3));
    if (written && written.includes(stem)) continue;
    if (out.some((o) => itemKey(o) === itemKey(p.data))) continue;
    out.push(p.data);
    if (out.length === 2) break;
  }
  return out;
}

/**
 * The corrected line, built from what was written: each fix's wrong words
 * replaced by its right ones, in reading order. Built here rather than taken
 * from the model's "french", which sometimes doesn't apply its own fixes; this
 * way the line always says exactly what the fixes say, and every mark lands.
 */
export function applyFixes(attempt: string, fixes: readonly JournalFix[]): string {
  let out = "";
  let cursor = 0;
  for (const f of fixes) {
    const at = indexOfWords(attempt, f.wrong, cursor);
    if (at === -1) continue;
    out += attempt.slice(cursor, at) + f.right;
    cursor = at + f.wrong.length;
  }
  return (out + attempt.slice(cursor)).replace(/ {2,}/g, " ").trim();
}

/**
 * Which sentence the line shows. No fixes: their words exactly. The model's
 * own sentence when every fix's right words are in it, in order (the marks
 * land). When it forgot to apply its fixes (it still reads as the attempt):
 * the fixes applied to the attempt. Otherwise its sentence anyway: correct
 * French matters more than tidy marks, and a fix it can't place is still
 * offered after the sentence.
 */
export function correctedLine(attempt: string, modelFrench: string, fixes: readonly JournalFix[]): string {
  if (fixes.length === 0) return attempt;
  let cursor = 0;
  const agrees = fixes.every((f) => {
    const at = f.right ? indexOfWords(modelFrench, f.right, cursor) : cursor;
    if (at === -1) return false;
    cursor = at + f.right.length;
    return true;
  });
  if (agrees) return modelFrench;
  const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
  return same(modelFrench, attempt) ? applyFixes(attempt, fixes) : modelFrench;
}

/** Fixes in the order their words appear in what was written, so they're numbered as they're read. */
export function inReadingOrder<T extends JournalFix>(attempt: string, fixes: readonly T[]): T[] {
  return [...fixes].sort((a, b) => indexOfWords(attempt, a.wrong) - indexOfWords(attempt, b.wrong));
}

/** Fixes whose wrong words really are in the attempt: those can be struck through in place. */
export function placeableFixes(attempt: string, fixes: readonly JournalFix[]): JournalFix[] {
  return fixes.filter((f) => f.wrong && f.wrong !== f.right && indexOfWords(attempt, f.wrong) !== -1);
}

function journalAi(ctx: Ctx) {
  const ai = ctx.journalAi ?? ctx.ai;
  if (!ai) throw new JournalUnavailable();
  return ai;
}

export class JournalUnavailable extends Error {}

export async function correctLine(ctx: Ctx, english: string, attempt: string, focus?: string) {
  const reply = await journalAi(ctx).chat({
    route: "grade",
    system: CORRECT_SYSTEM,
    user: JSON.stringify(focus ? { english, attempt, focus } : { english, attempt }),
    schema: correctReply,
    maxTokens: 900,
    timeoutMs: 15_000,
    noCache: true,
  });
  const fixes = inReadingOrder(attempt, placeableFixes(attempt, reply.fixes ?? [])).map((f) => ({
    wrong: f.wrong,
    right: f.right,
    kind: f.kind ?? null,
    why: f.why?.trim() || null,
  }));
  const corrected = correctedLine(attempt, reply.french, fixes);
  // What they left out ends the line, so the learner sees the whole meaning in French.
  const left = reply.left && !corrected.includes(reply.left.french) ? reply.left : null;
  return {
    french: left ? `${corrected} ${left.french}` : corrected,
    fixes,
    left,
    explanation: fixes.length === 0 ? null : reply.explanation?.trim() || null,
    learn: wordsToLearn(reply.learn, attempt),
  };
}

export async function revealLine(ctx: Ctx, english: string) {
  const reply = await journalAi(ctx).chat({
    route: "generate",
    system: REVEAL_SYSTEM,
    user: JSON.stringify({ english }),
    schema: revealReply,
    maxTokens: 400,
    timeoutMs: 15_000,
    noCache: true,
  });
  return { french: reply.french, learn: wordsToLearn(reply.learn, null) };
}

export async function hintFor(ctx: Ctx, english: string) {
  const reply = await journalAi(ctx).chat({
    route: "generate",
    system: HINT_SYSTEM,
    user: JSON.stringify({ english }),
    schema: hintReply,
    maxTokens: 120,
    timeoutMs: 10_000,
    noCache: true,
  });
  return reply.hint;
}

/**
 * Words the journal showed the learner lacks go into their pool, marked
 * `origin: journal` (sessions take those first among new words). A word
 * already there is pulled forward to tomorrow instead, if it was due later.
 * Returns the writes to run with the line, and what to show under it.
 */
export async function journalWords(
  ctx: Ctx,
  userId: string,
  items: readonly Item[],
): Promise<{ writes: BatchItem<"sqlite">[]; added: JournalCorrection["added"] }> {
  if (items.length === 0) return { writes: [], added: [] };
  const ids = await enrichMany(ctx, items);
  const wordIds = [...new Set(items.map((i) => ids.get(itemKey(i))).filter((id): id is string => !!id))];
  if (wordIds.length === 0) return { writes: [], added: [] };
  const user = await ctx.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).get();
  const today = todayIn(user?.timezone ?? "UTC");
  const tomorrow = addDays(today, 1);
  const owned = await ctx.db
    .select({ wordId: userWords.wordId })
    .from(userWords)
    .where(and(eq(userWords.userId, userId), inArray(userWords.wordId, wordIds)))
    .all();
  const have = new Set(owned.map((o) => o.wordId));
  const lemmas = await ctx.db.select({ id: words.id, lemma: words.lemma }).from(words).where(inArray(words.id, wordIds)).all();
  const writes: BatchItem<"sqlite">[] = wordIds.map((wordId) =>
    have.has(wordId)
      ? ctx.db
          .update(userWords)
          .set({ dueOn: tomorrow })
          .where(and(eq(userWords.userId, userId), eq(userWords.wordId, wordId), gt(userWords.dueOn, tomorrow)))
      : ctx.db
          .insert(userWords)
          .values({ ...NEW_WORD, userId, wordId, dueOn: today, origin: "journal", sourceDumpId: null, createdAt: Date.now() })
          .onConflictDoNothing({ target: [userWords.userId, userWords.wordId] }),
  );
  const added = wordIds.map((wordId) => ({ wordId, lemma: lemmas.find((l) => l.id === wordId)?.lemma ?? "", isNew: !have.has(wordId) }));
  return { writes, added };
}
