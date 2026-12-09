// Open-form grading (BACKEND.md, Grading): the model judges meaning, then
// names the failure. Rung 3 asks what a word means in a sentence the learner
// met. Rung 4 asks for a sentence of their own; there the model only
// describes what it sees and the verdict is decided here, in code, because a
// small model asked to weigh everything at once was inconsistent (measured
// 2026-11-25: gender slips failed, false friends passed).
import { z } from "zod";
import { TENSE_NAMES, type ComprehensionCard, type InflectionCard, type Person, type ProductionCard, type Tense } from "../../shared/cards.ts";
import type { Ctx } from "../ctx.ts";
import { orNull } from "./enrich.ts";
import type { Grade } from "./scheduler.ts";

export const GRADE_SYSTEM = `You check whether an English-speaking beginner understood a French word in a sentence. You get JSON: the sentence, the word as it appears there ("form"), its dictionary form ("lemma"), its usual meaning ("meaning"), and the learner's answer in English. Reply with JSON only:

{"verdict": ..., "errorKind": ..., "mixedUpWith": ..., "meaning": ..., "explanation": ..., "oneThing": ...}

"verdict": "right" if the answer gives what the word means in THIS sentence: a synonym, a looser paraphrase, a translation of the whole phrase, a different tense or form, or a spelling mistake all count as right. "close" if it points the right way but is off: a real sense of the word that doesn't fit this sentence (retrouver as "to meet" where something is found), or a shade too weak or too strong. "wrong" if they didn't understand it, including answers too vague to show understanding ("a problem", "a thing").
"errorKind": null when right or close. When wrong, exactly one of: "false_cognate" (they trusted an English word that looks like the French one: actuellement → "actually", le patron → "the customer", sensible → "sensible"), "confused_pair" (they gave the meaning of a similar French word), "unusable" (not an answer at all: random letters, an empty reply), "forgot" (anything else, including "I don't know").
"mixedUpWith": when errorKind is "confused_pair", the similar French word they took it for (dictionary form, e.g. "rencontrer"); otherwise null.
"meaning": what the word means in this sentence, in a few English words, in the sentence's sense (not every dictionary sense).
"explanation": null when right. Otherwise one or two short sentences to the learner, second person, plain, no exclamation marks: say what in the sentence shows the meaning, or name the look-alike or similar word that misled them. Explain the mechanism, not a rule. Don't correct anything they didn't get wrong.
"oneThing": only when the verdict is "right": one short sentence, second person, worth knowing about this word as used here (a near-synonym it differs from, a trap later on, a register note), or null when nothing is worth saying. Null otherwise.
Judge meaning, never wording.`;

/** The closed set (BACKEND.md). Comprehension answers are English, so no grammar kinds here. */
export const ERROR_KINDS = ["forgot", "confused_pair", "false_cognate", "wrong_form", "wrong_tense", "unusable"] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

export const gradeReply = z.object({
  verdict: z.enum(["right", "close", "wrong"]),
  errorKind: orNull(z.enum(["forgot", "confused_pair", "false_cognate", "unusable"])),
  mixedUpWith: orNull(z.string().max(80)),
  meaning: orNull(z.string().max(200)),
  explanation: orNull(z.string().max(600)),
  oneThing: orNull(z.string().max(300)).optional(),
});

export type Judgement = {
  /** A clean pass: one thing worth knowing, for the pass screen (M6). */
  oneThing?: string | null;
  /** For a confused pair: the French word the learner took this one for. Its next card contrasts them. */
  mixedUpWith?: string | null;
  /** Rung 4: their sentence with only the problem fixed. */
  corrected?: string | null;
  /** Rung 4: the word used correctly, with its English. */
  example?: { fr: string; en: string } | null;
  grade: Grade;
  correct: boolean;
  /** The pass that holds the rung instead of climbing it. */
  close: boolean;
  errorKind: ErrorKind | null;
  meaning: string;
  explanation: string | null;
};

/** right climbs a rung, close passes and holds it, wrong drops back to recall. */
const GRADES = { right: 3, close: 2, wrong: 0 } as const satisfies Record<string, Grade>;

export function judgementFrom(reply: z.infer<typeof gradeReply>, fallbackMeaning: string): Judgement {
  const wrong = reply.verdict === "wrong";
  return {
    grade: GRADES[reply.verdict],
    correct: !wrong,
    close: reply.verdict === "close",
    errorKind: wrong ? (reply.errorKind ?? "forgot") : null,
    mixedUpWith: wrong && reply.errorKind === "confused_pair" ? reply.mixedUpWith?.trim() || null : null,
    meaning: reply.meaning?.trim() || fallbackMeaning,
    explanation: reply.verdict === "right" ? null : reply.explanation?.trim() || null,
    oneThing: reply.verdict === "right" ? reply.oneThing?.trim() || null : null,
  };
}

/** One model call. Throws `AiError`; the caller records nothing, so the card can be tried again. */
export async function gradeComprehension(
  ctx: Ctx & { ai: NonNullable<Ctx["ai"]> },
  card: Pick<ComprehensionCard, "prompt" | "form" | "lemma">,
  translation: string,
  answer: string,
): Promise<Judgement> {
  const reply = await ctx.ai.chat({
    route: "grade",
    system: GRADE_SYSTEM,
    user: JSON.stringify({ sentence: card.prompt, form: card.form ?? card.lemma, lemma: card.lemma, meaning: translation, answer }),
    schema: gradeReply,
    maxTokens: 380,
    timeoutMs: 12_000,
  });
  return judgementFrom(reply, translation);
}

export const PRODUCE_SYSTEM = `You look at a French sentence an English-speaking beginner said or typed to show they can use a word. You get JSON: the target word ("lemma"), its meaning, the task, and the learner's sentence ("answer"; it may come from speech recognition, so ignore punctuation and capitals). Describe what you see; don't grade. Reply with JSON only:

{"usesWord": ..., "subject": ..., "tense": ..., "meaningInSentence": ..., "sense": ..., "mixedUpWith": ..., "mistake": ..., "explanation": ..., "corrected": ..., "example": {"fr": ..., "en": ...}, "oneThing": ...}

"usesWord": true if the target word appears in any form (conjugated, plural, feminine, with or without its article).
"subject": the grammatical subject of the sentence's main verb, as one of "je", "tu", "il/elle" (il, elle, on, or a singular noun), "nous", "vous", "ils/elles" (ils, elles, or a plural noun), "none".
"tense": the tense of the sentence's main verb, as one of "présent", "passé composé" (avoir or être + past participle: "avons fait", "est allée"), "futur proche" (a present form of aller + an infinitive: "vont partir"), "futur simple" ("partiront"), "imparfait", "conditionnel" ("partiraient"), "autre". Look at the verb form only, not at the task.
"meaningInSentence": in a few English words, what the target word means the way the learner used it.
"sense": compare meaningInSentence with the word's real meaning:
  "correct" — the learner used it in a meaning it really has.
  "english_lookalike" — they used it to mean an English word that looks or sounds like it (la librairie for "library", sensible for "sensible", éventuellement for "eventually").
  "similar_french_word" — they used it as if it were a different French word with a related meaning (savoir for connaître).
  "nonsense" — the sentence doesn't mean anything.
"mixedUpWith": the English or French word they confused it with, or null.
"mistake": the single most important grammar mistake in the sentence, or null if there is none worth mentioning. One of: "gender" (un/une, le/la), "agreement" (an extra or missing -e/-s), "preposition", "elision" (que il → qu'il), "conjugation" (a verb form that doesn't exist or doesn't match its subject), "pronoun" (a missing or wrong reflexive pronoun: je rends compte → je me rends compte), "other". (Don't judge the tense or the subject against the task: just report them above.)
"explanation": null if sense is "correct" and mistake is null. Otherwise one or two short sentences to the learner, second person, plain, no exclamation marks: if sense isn't "correct", explain what the word really means and what misled them; else explain the mistake's mechanism, not the rule's name.
"corrected": null if sense is "correct" and mistake is null; otherwise their sentence with only that problem fixed.
"example": a short, natural French sentence using the word correctly in its usual sense, with its English. Always include it.
"oneThing": only when sense is "correct" and mistake is null: one short sentence, second person, worth knowing about how they used the word (a near-synonym it differs from, as retrouver differs from rencontrer; a trap later on), or null when nothing is worth saying. Null otherwise.`;

const MISTAKES = ["gender", "agreement", "preposition", "elision", "conjugation", "pronoun", "other"] as const;

/** Models sometimes invent a kind ("word_order"): anything unknown is "other", never a failed parse. */
const mistake = z.preprocess(
  (v) => (typeof v === "string" && v.trim() ? ((MISTAKES as readonly string[]).includes(v) ? v : "other") : null),
  z.enum(MISTAKES).nullable(),
);

export const produceReply = z.object({
  usesWord: z.boolean(),
  subject: orNull(z.string().max(20)),
  tense: orNull(z.string().max(30)),
  meaningInSentence: orNull(z.string().max(200)),
  sense: z.enum(["correct", "english_lookalike", "similar_french_word", "nonsense"]),
  mixedUpWith: orNull(z.string().max(80)),
  mistake,
  explanation: orNull(z.string().max(600)),
  corrected: orNull(z.string().max(400)),
  example: z.object({ fr: z.string().max(300), en: z.string().max(300) }).nullish(),
  oneThing: orNull(z.string().max(300)).optional(),
});

/** What the model saw, folded to the card's terms: "elle" and "on" are il/elle; "futur proche" is futur_proche. */
export function subjectOf(seen: string | null | undefined): Person | null {
  const v = (seen ?? "").toLowerCase().trim();
  if (["je", "j'", "tu", "nous", "vous"].includes(v)) return (v === "j'" ? "je" : v) as Person;
  if (["il", "elle", "on", "il/elle"].includes(v)) return "il/elle";
  if (["ils", "elles", "ils/elles"].includes(v)) return "ils/elles";
  return null;
}

export function tenseOf(seen: string | null | undefined): Tense | null {
  const v = (seen ?? "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").trim();
  const names: Record<string, Tense> = {
    present: "present",
    "passe compose": "passe_compose",
    "futur proche": "futur_proche",
    imparfait: "imparfait",
    "futur simple": "futur_simple",
    futur: "futur_simple",
    conditionnel: "conditionnel",
    "conditionnel present": "conditionnel",
  };
  return names[v] ?? null;
}

export type Asked = { tense: Tense; person: Person };

const words = (sentence: string) =>
  ` ${sentence.toLowerCase().replace(/[’']/g, "' ").replace(/[^\p{L}' -]/gu, " ").replace(/\s+/g, " ")} `;

const ALLER = /\b(vais|vas|va|allons|allez|vont)\b(?:\s+(?:me|te|se|nous|vous|le|la|les|l'|lui|leur|y|en|ne|pas))*\s+\p{L}+(?:er|ir|re|oir)\b/u;
const AUXILIARY = /(?:\b|')(ai|as|a|avons|avez|ont|suis|es|est|sommes|êtes|sont)\b/u;
/** A word ending as the tense requires: imparfait -ais/-ait/-ions/-iez/-aient; futur -rai/-ras/-ra/-rons/-rez/-ront; conditionnel -rais/-rait/-rions/-riez/-raient. */
const IMPARFAIT = /\p{L}{2,}(ais|ait|ions|iez|aient)\b/u;
const FUTUR = /\p{L}{2,}r(ai|as|a|ons|ez|ont)\b/u;
const CONDITIONNEL = /\p{L}{2,}r(ais|ait|ions|iez|aient)\b/u;
const PRONOUN: Partial<Record<Person, RegExp>> = { je: /(?:\bje\b|\bj'|\bm'|\bme\b)/u, tu: /\btu\b/u, nous: /\bnous\b/u, vous: /\bvous\b/u };

/**
 * A backstop on the model's description: tenses and persons with an
 * unmistakable marker must show it. A small model labelled "ils feront"
 * (futur simple) as futur proche (2026-12-08); the missing "vont" settles it.
 */
export function constraintMarkersMissing(sentence: string, asked: Asked): { tense: boolean; person: boolean } {
  const w = words(sentence);
  const tense =
    asked.tense === "futur_proche"
      ? !ALLER.test(w)
      : asked.tense === "passe_compose"
        ? !AUXILIARY.test(w)
        : asked.tense === "imparfait"
          ? !IMPARFAIT.test(w)
          : asked.tense === "futur_simple"
            ? !FUTUR.test(w)
            : asked.tense === "conditionnel"
              ? !CONDITIONNEL.test(w)
              : false;
  const pronoun = PRONOUN[asked.person];
  return { tense, person: pronoun ? !pronoun.test(w) : false };
}

/**
 * The spec's rules, applied to the model's observations: meaning first, then
 * form. Slips in gender, agreement, prepositions or elision pass with a note
 * (meaning over form); a broken verb holds the rung as a grammar failure that
 * doesn't punish the word's schedule; the wrong word or sense fails.
 */
export function decideProduction(r: z.infer<typeof produceReply>, meaning: string, asked?: Asked, sentence?: string): Judgement {
  const base = {
    meaning,
    explanation: r.explanation?.trim() || null,
    corrected: r.corrected?.trim() || null,
    example: r.example?.fr.trim() ? { fr: r.example.fr.trim(), en: r.example.en.trim() } : null,
  };
  const fail = (errorKind: ErrorKind): Judgement => ({ ...base, grade: 0, correct: false, close: false, errorKind });
  if (!r.usesWord) return fail("forgot");
  if (r.sense === "english_lookalike") return fail("false_cognate");
  if (r.sense === "similar_french_word") return { ...fail("confused_pair"), mixedUpWith: r.mixedUpWith?.trim() || null };
  if (r.sense === "nonsense") return fail("unusable");
  // Rung 5: the code, not the model, compares what was said with what was asked.
  if (asked) {
    const tense = tenseOf(r.tense);
    const person = subjectOf(r.subject);
    const markers = sentence ? constraintMarkersMissing(sentence, asked) : { tense: false, person: false };
    const tenseMissed = tense !== asked.tense || markers.tense;
    const personMissed = person !== asked.person || markers.person;
    if (tenseMissed || personMissed) {
      const askedTense = asked.tense === "futur_proche" ? "the futur proche (aller + an infinitive)" : `the ${TENSE_NAMES[asked.tense]}`;
      const askedPerson = `“${asked.person.replace("/", "” or “")}” as the subject`;
      const saw = [
        tenseMissed ? (r.tense && tense !== asked.tense ? `Your sentence is in the ${r.tense}.` : "Your sentence isn't in that tense.") : null,
        personMissed ? (r.subject && person !== asked.person ? `Its subject is “${r.subject}”.` : "Its subject is a different one.") : null,
      ].filter(Boolean);
      return {
        ...base,
        explanation: `This one asked for ${[tenseMissed ? askedTense : null, personMissed ? askedPerson : null].filter(Boolean).join(" and ")}. ${saw.join(" ")}`,
        grade: 1,
        correct: false,
        close: false,
        errorKind: "wrong_tense",
      };
    }
  }
  if (r.mistake === "conjugation" || r.mistake === "pronoun") {
    return { ...base, grade: 1, correct: false, close: false, errorKind: "wrong_form" };
  }
  if (r.mistake) return { ...base, grade: 2, correct: true, close: true, errorKind: null };
  return { ...base, explanation: null, corrected: null, grade: 3, correct: true, close: false, errorKind: null, oneThing: r.oneThing?.trim() || null };
}

const PERSON_WORDS: Record<Person, string> = {
  je: "je",
  tu: "tu",
  "il/elle": "il or elle",
  nous: "nous",
  vous: "vous",
  "ils/elles": "ils or elles",
};

export function taskFor(card: ProductionCard | InflectionCard): string {
  return card.type === "inflection"
    ? `Use this word in a sentence of your own, in the ${TENSE_NAMES[card.tense]}, with "${PERSON_WORDS[card.person]}" as the subject.`
    : "Use this word in a sentence of your own.";
}

export async function gradeProduction(
  ctx: Ctx & { ai: NonNullable<Ctx["ai"]> },
  card: ProductionCard | InflectionCard,
  answer: string,
): Promise<Judgement> {
  const reply = await ctx.ai.chat({
    route: "grade",
    system: PRODUCE_SYSTEM,
    user: JSON.stringify({ lemma: card.lemma, meaning: card.translation, task: taskFor(card), answer }),
    schema: produceReply,
    maxTokens: 550,
    timeoutMs: 12_000,
  });
  return decideProduction(reply, card.translation, card.type === "inflection" ? { tense: card.tense, person: card.person } : undefined, answer);
}
