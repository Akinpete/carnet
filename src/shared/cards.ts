// Card shapes and local grading, shared by the server (authoritative) and the
// app (instant feedback). Rungs 1–2 are closed-form: no model call. Rung 3
// and up are judged by the model, on the server only.

type CardBase = {
  wordId: string;
  pos: string;
  gender: "m" | "f" | null;
  /** The trap worth knowing, shown only after answering. Absent on cards stored before it existed. */
  usageNote?: string | null;
  /** Skill sessions (M7): a word that wasn't due, so its answer is graded but never moves the schedule. */
  practice?: true;
};

/** Rung 1: here is the French — what does it mean? */
export type RecognitionCard = CardBase & {
  rung: 1;
  type: "recognition";
  prompt: string; // the French, e.g. "la grève"
  choices: string[];
  answerIndex: number;
};

/** Rung 2: here is the English — produce the French. */
export type RecallCard = CardBase & {
  rung: 2;
  type: "recall";
  prompt: string; // the English
  gloss: string | null;
  answer: string; // the French lemma
};

/** Rung 3, the other way round: the sentence with the word missing — type it, in its form. */
export type FillCard = CardBase & {
  rung: 3;
  type: "fill";
  prompt: string; // the sentence with "___" for the word
  /** The sentence around the gap. */
  before: string;
  after: string;
  /** The word as the sentence needs it ("retrouvé"). */
  answer: string;
  lemma: string;
  /** The hint: what the missing word means. */
  translation: string;
  source: "dump" | "example";
};

/** Rung 3 by ear: a sentence with the word, heard and not shown — what does it mean? */
export type ListeningCard = CardBase & {
  rung: 3;
  type: "listening";
  /** The sentence (the word's shared example), revealed only after answering. */
  prompt: string;
  form: string | null;
  lemma: string;
  /** M7 listening practice: a recording of a real speaker instead of the generated voice. */
  clipId?: string;
};

/** Rung 3: here is the word in a sentence you met it in — what does it mean here? */
export type ComprehensionCard = CardBase & {
  rung: 3;
  type: "comprehension";
  prompt: string; // the French sentence
  /** The word as it appears in the sentence, to highlight. */
  form: string | null;
  lemma: string;
  /** Where the sentence came from: the learner's own dump, or a generated example. */
  source: "dump" | "example";
};

/** Rung 4: say (or type) a sentence of your own using the word. */
export type ProductionCard = CardBase & {
  rung: 4;
  type: "production";
  prompt: string; // the lemma
  lemma: string;
  translation: string;
};

/**
 * Rung 5's constraints: a tense (only those the learner's grammar stage has
 * unlocked, see shared/curriculum.ts) times every person, so answers don't
 * default to "je".
 */
export const TENSES = ["present", "passe_compose", "futur_proche", "imparfait", "futur_simple", "conditionnel"] as const;
export const PERSONS = ["je", "tu", "il/elle", "nous", "vous", "ils/elles"] as const;
export type Tense = (typeof TENSES)[number];
export type Person = (typeof PERSONS)[number];

export const TENSE_NAMES: Record<Tense, string> = {
  present: "présent",
  passe_compose: "passé composé",
  futur_proche: "futur proche",
  imparfait: "imparfait",
  futur_simple: "futur simple",
  conditionnel: "conditionnel",
};

/** Rung 5: a sentence of your own, in a given tense and person. */
export type InflectionCard = CardBase & {
  rung: 5;
  type: "inflection";
  prompt: string; // the lemma
  lemma: string;
  translation: string;
  tense: Tense;
  person: Person;
};

/** After a confused-pair error: the two words side by side, then two gaps to tell them apart. */
export type ContrastCard = CardBase & {
  /** The word's current rung; the card replaces its usual one for a session. */
  rung: 1 | 2 | 3 | 4 | 5;
  type: "contrast";
  prompt: string; // the lemma
  lemma: string;
  translation: string;
  other: { lemma: string; translation: string };
  /** When to use which, in one plain sentence. */
  difference: string;
  /** Two gaps: one the learner's word fills, one the other word fills. Choices are the two forms, shuffled. */
  items: { fr: string; en: string; choices: [string, string]; answerIndex: 0 | 1 }[];
};

/**
 * Translation (M4): a sentence built from two or three pool words, translated
 * one way or the other. Stands in for those words' cards; each word is graded
 * on its own.
 */
export type TranslationCard = CardBase & {
  rung: 3;
  type: "translation";
  direction: "fr-en" | "en-fr";
  /** The sentence to translate, in the source language. */
  prompt: string;
  /** A good translation into the target language, shown after answering. */
  reference: string;
  /** The words practised: the card's wordId is the first. `form` is how each appears in the French. */
  words: { wordId: string; lemma: string; translation: string; form: string }[];
  /** The French sentence (the prompt for fr-en, the reference for en-fr). */
  french: string;
};

export type Card =
  | TranslationCard
  | RecognitionCard
  | RecallCard
  | ComprehensionCard
  | FillCard
  | ListeningCard
  | ProductionCard
  | InflectionCard
  | ContrastCard;

/** Cards answered by speaking (with "Type it instead" always beside it). */
export const isSpeaking = (card: Card): card is ProductionCard | InflectionCard =>
  card.type === "production" || card.type === "inflection";

/** How a constraint is stored on `reviews.constraint`. */
export const constraintKey = (tense: Tense, person: Person) => `${tense}|${person}`;

/** The cards the device can grade by itself. */
export type LocalCard = RecognitionCard | RecallCard | ContrastCard | FillCard;

export const isLocal = (card: Card): card is LocalCard =>
  card.type === "recognition" || card.type === "recall" || card.type === "contrast" || card.type === "fill";

/** A contrast card's two picks travel as one number: first + 2 × second. */
export const contrastChoice = (first: number, second: number) => first + 2 * second;

/** Highest rung with a card type built. All five exist since M3. */
export const MAX_RUNG = 5;

export type LocalAnswer = { choice: number } | { text: string } | { dontKnow: true };

export type LocalResult = {
  correct: boolean;
  /** The right answer, for display. */
  expected: string;
  /** Right apart from accents: still correct, but show the spelling. */
  accentSlip: boolean;
  /** Fill the gap: the right word, but not in the form the sentence needs. Passes, holds the rung. */
  formSlip?: boolean;
};

const ARTICLE = /^(le|la|les|l'|un|une|des)\s*/;

/** Lower case, straight apostrophes, single spaces, no leading article. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(ARTICLE, "")
    .trim();
}

export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").normalize("NFC");
}

export function gradeLocally(card: LocalCard, answer: LocalAnswer): LocalResult {
  if (card.type === "fill") {
    if (!("text" in answer)) return { correct: false, expected: card.answer, accentSlip: false };
    const given = normalise(answer.text);
    const target = normalise(card.answer);
    if (!given) return { correct: false, expected: card.answer, accentSlip: false };
    if (given === target) return { correct: true, expected: card.answer, accentSlip: false };
    if (stripAccents(given) === stripAccents(target)) return { correct: true, expected: card.answer, accentSlip: true };
    // The dictionary form ("retrouver" for "retrouvé"): the word is there, the form isn't.
    const lemma = normalise(card.lemma).replace(/^(se |s')/, "");
    const bare = given.replace(/^(se |s')/, "");
    if (bare === lemma || stripAccents(bare) === stripAccents(lemma)) return { correct: true, expected: card.answer, accentSlip: false, formSlip: true };
    return { correct: false, expected: card.answer, accentSlip: false };
  }
  if (card.type === "contrast") {
    const [a, b] = card.items;
    const expected = card.items.map((i) => i.choices[i.answerIndex]).join(" · ");
    const correct = !!a && !!b && "choice" in answer && answer.choice === contrastChoice(a.answerIndex, b.answerIndex);
    return { correct, expected, accentSlip: false };
  }
  if (card.type === "recognition") {
    const expected = card.choices[card.answerIndex] ?? "";
    const correct = "choice" in answer && answer.choice === card.answerIndex;
    return { correct, expected, accentSlip: false };
  }
  if (!("text" in answer)) return { correct: false, expected: card.answer, accentSlip: false };
  const given = normalise(answer.text);
  const target = normalise(card.answer);
  if (given.length === 0) return { correct: false, expected: card.answer, accentSlip: false };
  if (given === target) return { correct: true, expected: card.answer, accentSlip: false };
  const slip = stripAccents(given) === stripAccents(target);
  return { correct: slip, expected: card.answer, accentSlip: slip };
}
