// Translation cards (M4): a sentence built from two or three pool words,
// translated FR → EN (reading) or EN → FR (writing). EN → FR is corrected
// like a journal line; each word is then graded on its own.
import { z } from "zod";
import { stripAccents, type TranslationCard } from "../../shared/cards.ts";
import type { JournalFix } from "../../shared/types.ts";
import type { Ctx } from "../ctx.ts";
import type { ErrorKind } from "./grade.ts";
import { correctLine } from "./journal.ts";
import type { Grade } from "./scheduler.ts";

export const TRANSLATION_SYSTEM = `You write one practice sentence for an English-speaking beginner learning French. You get two or three French words they're learning, each with its meaning. Reply with JSON only:

{"fr": ..., "en": ..., "forms": [...]}

"fr": one natural, everyday French sentence of 8 to 16 words that uses every one of the words in the meaning given, at a beginner's level, the kind of thing someone would really say. Present, passé composé or futur proche.
"en": its natural English translation.
"forms": for each word, in the order given, exactly how it appears in "fr" (conjugated, plural or with its article as written), so it can be highlighted.`;

export const TRANSLATION_GRADE_SYSTEM = `You check an English-speaking beginner's English translation of a French sentence. You get JSON: the French sentence ("french"), a correct English translation ("reference"), the words being practised ("targets": each with its lemma, its meaning, and its form in the sentence), and the learner's English ("answer"). Reply with JSON only:

{"targets": [{"lemma": ..., "verdict": ...}], "explanation": ...}

"targets": one per target word, same order: "right" if their English shows they understood that word's meaning here: a synonym, a looser phrasing, or a different tense or form is fine (only the meaning counts). "close" if the meaning is roughly there but off. "wrong" if they missed it, mistranslated it, or took it for an English look-alike with a different meaning (actuellement as "actually", la librairie as "library"): a false friend is always wrong. Judge each word only; ignore mistakes elsewhere in the sentence.
"explanation": null if every target is right. Otherwise one or two short sentences to the learner, second person, plain, no exclamation marks, about the word they missed most: what it means here and what misled them.`;

const generated = z.object({
  fr: z.string().trim().min(10).max(300),
  en: z.string().trim().min(5).max(300),
  forms: z.array(z.string().trim().min(1).max(80)),
});

const graded = z.object({
  targets: z.array(z.object({ lemma: z.string(), verdict: z.enum(["right", "close", "wrong"]) })),
  explanation: z.string().max(600).nullish(),
});

export type TranslationWord = { wordId: string; lemma: string; translation: string };

const fold = (t: string) => stripAccents(t.toLowerCase()).replace(/[’]/g, "'");

/** A word's stem, to find it in a sentence whatever its form ("retrouvé", "grèves"). */
const stem = (lemma: string) => {
  const core = fold(lemma).replace(/^(le |la |les |l'|un |une |se |s')/, "");
  const first = core.split(" ").sort((a, b) => b.length - a.length)[0] ?? core;
  return first.slice(0, Math.max(3, first.length - 3));
};

/** The form of a word as written in the sentence: from the model's list if one matches its stem, else found in the sentence. */
export function formOf(lemma: string, forms: readonly string[], sentence: string): string | null {
  const st = stem(lemma);
  const listed = forms.find((f) => fold(f).includes(st));
  if (listed) return listed;
  // A word of the sentence starting with the stem.
  const hit = sentence.split(/[\s,.;:!?«»"()]+/).find((t) => fold(t.replace(/^[a-z]+'/i, "")).startsWith(st));
  return hit ?? null;
}

/** One generated sentence for these words, or null (then they keep their usual cards). */
export async function makeTranslation(
  ctx: Ctx,
  words: readonly TranslationWord[],
  direction: TranslationCard["direction"],
): Promise<Omit<TranslationCard, "pos" | "gender" | "usageNote"> | null> {
  const ai = ctx.journalAi ?? ctx.ai;
  if (!ai || words.length < 2) return null;
  let reply: z.infer<typeof generated>;
  try {
    reply = await ai.chat({
      route: "generate",
      system: TRANSLATION_SYSTEM,
      user: JSON.stringify({ words: words.map((w) => ({ lemma: w.lemma, meaning: w.translation })) }),
      schema: generated,
      maxTokens: 300,
      timeoutMs: 10_000,
    });
  } catch {
    return null;
  }
  // Every word must really be in the sentence, or the card can't be graded. Forms are matched to
  // words by stem, never by position: the model lists them in sentence order (seen 2026-12-09).
  const french = fold(reply.fr);
  const forms = words.map((w) => formOf(w.lemma, reply.forms, reply.fr));
  if (forms.some((f) => !f || !french.includes(fold(f)))) return null;
  const first = words[0]!;
  return {
    wordId: first.wordId,
    rung: 3,
    type: "translation",
    direction,
    prompt: direction === "fr-en" ? reply.fr : reply.en,
    reference: direction === "fr-en" ? reply.en : reply.fr,
    french: reply.fr,
    words: words.map((w, i) => ({ ...w, form: forms[i]! })),
  };
}

export type WordResult = { wordId: string; lemma: string; grade: Grade; errorKind: ErrorKind | null };

export type TranslationJudgement = {
  results: WordResult[];
  explanation: string | null;
  /** EN → FR: their French with only its mistakes fixed, and where. */
  corrected: string | null;
  fixes: JournalFix[];
};

const VERDICT_GRADE = { right: 3, close: 2, wrong: 0 } as const;


/**
 * EN → FR, per word, from the journal correction: missing from their French
 * is forgot (0); there but inside a fixed part is a form slip that holds the
 * rung (1); there and untouched passes (3).
 */
export function wordResultsFromCorrection(card: TranslationCard, attempt: string, fixes: readonly JournalFix[]): WordResult[] {
  const written = fold(attempt);
  return card.words.map((w) => {
    const s = stem(w.lemma);
    if (!written.includes(s)) return { wordId: w.wordId, lemma: w.lemma, grade: 0, errorKind: "forgot" };
    const slipped = fixes.some((f) => fold(f.wrong).includes(s) || fold(f.right).includes(s));
    return { wordId: w.wordId, lemma: w.lemma, grade: slipped ? 1 : 3, errorKind: slipped ? "wrong_form" : null };
  });
}

/** One call either way. Throws AiError; the caller records nothing then. */
export async function gradeTranslation(ctx: Ctx, card: TranslationCard, answer: string): Promise<TranslationJudgement> {
  if (card.direction === "en-fr") {
    const c = await correctLine(ctx, card.prompt, answer);
    return { results: wordResultsFromCorrection(card, answer, c.fixes), explanation: c.explanation, corrected: c.french, fixes: c.fixes };
  }
  const ai = ctx.journalAi ?? ctx.ai;
  if (!ai) throw new Error("No model configured");
  const reply = await ai.chat({
    route: "grade",
    system: TRANSLATION_GRADE_SYSTEM,
    user: JSON.stringify({
      french: card.french,
      reference: card.reference,
      targets: card.words.map((w) => ({ lemma: w.lemma, meaning: w.translation, form: w.form })),
      answer,
    }),
    schema: graded,
    maxTokens: 300,
    timeoutMs: 12_000,
  });
  const results = card.words.map((w, i): WordResult => {
    const verdict = reply.targets.find((t) => fold(t.lemma) === fold(w.lemma))?.verdict ?? reply.targets[i]?.verdict ?? "wrong";
    return { wordId: w.wordId, lemma: w.lemma, grade: VERDICT_GRADE[verdict], errorKind: verdict === "wrong" ? "forgot" : null };
  });
  return { results, explanation: reply.explanation?.trim() || null, corrected: null, fixes: [] };
}
