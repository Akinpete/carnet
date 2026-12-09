// The grammar sequence (PRD, Feature 4; MILESTONES M5). Fixed and ordered;
// the vocabulary each stage is taught with comes from the learner's pool.
// Gates are performance-based: a stage is passed by producing it, never by time.
import type { Tense } from "./cards.ts";

/** Which pool verbs a stage can be taught with. */
export type VerbSet = "regular" | "big4" | "any" | "avoir" | "etre";

/**
 * How a gate is met, from per-unit credits (a correct sentence adds one, a
 * grammar mistake at the stage takes one away, never below zero):
 * - count: `n` credits in total
 * - distinct: `n` different verbs with a credit
 * - each: every listed unit at `n` credits
 */
export type Gate =
  | { kind: "count"; n: number }
  | { kind: "distinct"; n: number }
  | { kind: "each"; units: readonly string[]; n: number; by: "verb" | "tense" };

export type Stage = {
  id: number;
  title: string;
  /** For labels: "PRACTISING · PASSÉ COMPOSÉ". */
  short: string;
  explanation: string;
  /** The tense(s) this stage's sentences are asked in. */
  tenses: readonly Tense[];
  verbs: VerbSet;
  gate: Gate;
  gateLabel: string;
  /** What to collect when the pool can't support the stage. */
  needs: string;
  /** The journal's nudge while this stage is current. */
  journalPrompt: string;
};

export const BIG4 = ["être", "avoir", "aller", "faire"] as const;

export const STAGES: readonly Stage[] = [
  {
    id: 1,
    title: "Present tense, regular verbs",
    short: "Present tense",
    explanation: "Regular verbs keep their stem and change the ending for each person: je parle, nous parlons, ils parlent.",
    tenses: ["present"],
    verbs: "regular",
    gate: { kind: "distinct", n: 15 },
    gateLabel: "15 different verbs right",
    needs: "regular verbs, the kind ending in -er like parler, chercher, regarder",
    journalPrompt: "What do you usually do on a weekday?",
  },
  {
    id: 2,
    title: "Present tense: être, avoir, aller, faire",
    short: "Être, avoir, aller, faire",
    explanation: "The four verbs French leans on most are irregular: je suis, j'ai, je vais, je fais. They're worth knowing cold.",
    tenses: ["present"],
    verbs: "big4",
    gate: { kind: "each", units: BIG4, n: 3, by: "verb" },
    gateLabel: "each of the four right 3 times",
    needs: "être, avoir, aller and faire themselves: any everyday French has them",
    journalPrompt: "Where are you, and what are you doing right now?",
  },
  {
    id: 3,
    title: "Near future: aller + infinitive",
    short: "Futur proche",
    explanation: "Say what's about to happen with a present form of aller and an infinitive: je vais partir, on va manger.",
    tenses: ["futur_proche"],
    verbs: "any",
    gate: { kind: "count", n: 10 },
    gateLabel: "10 sentences right",
    needs: "any verbs you can put after « je vais »",
    journalPrompt: "What are you going to do this weekend?",
  },
  {
    id: 4,
    title: "Passé composé with avoir",
    short: "Passé composé",
    explanation: "Most verbs take avoir to build the past. You conjugate the helper and leave the participle alone: j'ai retrouvé, ils ont annulé.",
    tenses: ["passe_compose"],
    verbs: "avoir",
    gate: { kind: "count", n: 15 },
    gateLabel: "15 sentences right",
    needs: "verbs that take avoir in the past: most action verbs, like trouver, finir, prendre",
    journalPrompt: "What did you do today?",
  },
  {
    id: 5,
    title: "Passé composé with être, and agreement",
    short: "Passé composé with être",
    explanation: "Verbs of coming and going, and every « se » verb, take être, and the participle agrees with the subject: elle est partie, nous nous sommes levés.",
    tenses: ["passe_compose"],
    verbs: "etre",
    gate: { kind: "count", n: 10 },
    gateLabel: "10 sentences right, agreement included",
    needs: "verbs of movement, aller, venir, partir and their kin, or « se » verbs",
    journalPrompt: "Where did you go today, and when did you get back?",
  },
  {
    id: 6,
    title: "Imperfect, and when not to use it",
    short: "Imparfait",
    explanation: "The imparfait sets the scene or says what used to happen (il pleuvait, j'habitais à Lagos); the passé composé tells what happened.",
    tenses: ["imparfait"],
    verbs: "any",
    gate: { kind: "count", n: 15 },
    gateLabel: "15 sentences right",
    needs: "any verbs; stories and descriptions of the past help most",
    journalPrompt: "What was your neighbourhood like when you were a child?",
  },
  {
    id: 7,
    title: "Simple future and conditional",
    short: "Futur simple, conditionnel",
    explanation: "The future adds endings to the infinitive (je partirai); the conditional uses the same stem with imparfait endings (je partirais).",
    tenses: ["futur_simple", "conditionnel"],
    verbs: "any",
    gate: { kind: "each", units: ["futur_simple", "conditionnel"], n: 10, by: "tense" },
    gateLabel: "10 sentences right in each",
    needs: "any verbs; plans and wishes help most",
    journalPrompt: "What would you do with a free month?",
  },
] as const;

export const LAST_STAGE = STAGES.length;

export const stageById = (id: number): Stage => STAGES[Math.min(Math.max(id, 1), LAST_STAGE) - 1]!;

/** Tenses unlocked once a learner is at `stage`: rung 5 cards only ask for these. */
export function unlockedTenses(stage: number): Tense[] {
  const out = new Set<Tense>();
  for (const s of STAGES) if (s.id <= stage) for (const t of s.tenses) out.add(t);
  // Stage 6 compares the imparfait with the passé composé; both stay available.
  return [...out];
}

// ---------- Which verbs suit which stage: plain rules, no model ----------

const strip = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");

/** Verbs that take être in the passé composé (and their re- forms). Pronominal verbs do too. */
const ETRE = ["aller", "venir", "revenir", "devenir", "partir", "repartir", "arriver", "entrer", "rentrer", "sortir", "monter", "descendre", "naitre", "mourir", "rester", "tomber", "retomber", "retourner", "passer", "parvenir", "intervenir"];

/** Common irregular verbs: not "regular" for stage 1. */
const IRREGULAR = [
  "etre", "avoir", "aller", "faire", "venir", "tenir", "partir", "sortir", "dormir", "mourir", "ouvrir", "offrir", "souffrir",
  "prendre", "apprendre", "comprendre", "mettre", "dire", "lire", "ecrire", "voir", "savoir", "pouvoir", "vouloir", "devoir",
  "falloir", "valoir", "boire", "croire", "connaitre", "naitre", "vivre", "suivre", "courir", "recevoir", "plaire", "rire",
  "conduire", "construire", "peindre", "craindre", "joindre", "battre", "servir", "sentir", "mentir", "fuir", "acquerir", "pleuvoir",
];

/** The verb without a reflexive pronoun, accent-folded: "se rendre compte" → "rendre compte". */
export const verbCore = (lemma: string) => strip(lemma.trim()).replace(/^(se |s')/, "");
const isPronominal = (lemma: string) => /^(se |s')/i.test(lemma.trim());
const head = (lemma: string) => verbCore(lemma).split(" ")[0] ?? "";

export function suits(set: VerbSet, lemma: string): boolean {
  const h = head(lemma);
  switch (set) {
    case "any":
      return true;
    case "big4":
      return BIG4.map(strip).includes(verbCore(lemma));
    case "etre":
      return isPronominal(lemma) || ETRE.includes(h);
    case "avoir":
      return !isPronominal(lemma) && !ETRE.includes(h);
    case "regular":
      return !IRREGULAR.includes(h) && !isPronominal(lemma) && (h.endsWith("er") || h.endsWith("ir") || h.endsWith("re"));
  }
}

// ---------- Gate progress ----------

export type Credits = Record<string, number>;

/** The unit a correct sentence is credited to, for a stage's gate. */
export function creditUnit(stage: Stage, lemma: string, tense: Tense): string {
  if (stage.gate.kind === "distinct") return verbCore(lemma);
  if (stage.gate.kind === "each") return stage.gate.by === "verb" ? verbCore(lemma) : tense;
  return "all";
}

export type GateProgress = { done: number; needed: number; met: boolean };

export function gateProgress(stage: Stage, credits: Credits): GateProgress {
  const g = stage.gate;
  if (g.kind === "count") {
    const done = credits.all ?? 0;
    return { done: Math.min(done, g.n), needed: g.n, met: done >= g.n };
  }
  if (g.kind === "distinct") {
    const done = Object.values(credits).filter((n) => n > 0).length;
    return { done: Math.min(done, g.n), needed: g.n, met: done >= g.n };
  }
  const units = g.units.map((u) => (g.by === "verb" ? strip(u) : u));
  const done = units.reduce((sum, u) => sum + Math.min(credits[u] ?? 0, g.n), 0);
  const needed = units.length * g.n;
  return { done, needed, met: done >= needed };
}
