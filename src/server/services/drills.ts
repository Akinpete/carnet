// M5's add-on drills: gender and agreement, sentence transforms, spot the
// mistake, collocations. Built from the learner's own nouns, adjectives,
// sentences and past mistakes. Variety practice: they move neither schedules
// nor gates, and they're graded on the device except transforms (more than
// one right answer, so the model judges those).
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { dumpCandidates, dumps, journalEntries, reviews, userWords, words } from "../../db/schema.sqlite.ts";
import { stripAccents } from "../../shared/cards.ts";
import type { DrillCard, DrillKind, DrillStatus } from "../../shared/types.ts";
import type { Ctx, Db } from "../ctx.ts";

export const DRILL_SIZE = 8;

export const AGREE_SYSTEM = `You write agreement practice for an English-speaking beginner learning French. You get French adjectives they know. Reply with JSON only:

{"items": [{"lemma": ..., "fr": ..., "answer": ..., "en": ...}]}

One item per adjective, in the order given. "fr": one short everyday French sentence (5 to 10 words) with ONE gap written ___ where the adjective goes, agreeing with a feminine and/or plural noun so the form differs from the masculine singular whenever the adjective has a different form. "answer": the adjective exactly as it fills the gap (agreed). "en": the sentence in English. "lemma": as given.`;
export const COLLOCATION_SYSTEM = `You write collocation practice for an English-speaking beginner learning French: which verb goes with a noun. You get French nouns they know. Reply with JSON only:

{"items": [{"lemma": ..., "fr": ..., "verb": ..., "wrong": [...], "en": ...}]}

For each noun that has a common, fixed verb partner in French (prendre une décision, faire attention, poser une question, avoir besoin), one item, in the order given; skip nouns with no strong partner. "fr": a short everyday sentence in the PRESENT tense with ONE gap written ___ where the verb goes, using the noun with that verb. "verb": the verb exactly as it fills the gap, a single present-tense word ("prends", "fait", "pose"). "wrong": three other common verbs in exactly the same person and tense (one word each), that an English speaker might wrongly pick (often a word-for-word translation: "fais une décision"), and that are clearly NOT idiomatic with this noun. "en": the sentence in English. "lemma": as given.`;
export const TRANSFORM_SYSTEM = `You check a beginner's transformation of a French sentence. You get JSON: the original sentence ("sentence"), what they were asked to do ("change": "negative" = make it negative with ne … pas; "question" = make it a yes/no question, any correct form counts: intonation, est-ce que or inversion; "vous" or "tu" = address the person the other way, changing the verbs and pronouns to match), and their answer ("answer"). Reply with JSON only:

{"verdict": ..., "suggestion": ..., "explanation": ...}

"verdict": "right" if the answer is a correct French sentence that makes exactly that change and keeps the meaning (small spelling slips are fine); "close" if the change is there but with one mistake; "wrong" if the change wasn't made or the sentence is broken. "suggestion": a correct version, as close to their answer as possible (their answer itself if it's right). "explanation": null if right; otherwise one or two short sentences, second person, plain, no exclamation marks, about the main problem.`;

const fold = (t: string) => stripAccents(t.toLowerCase()).replace(/[’]/g, "'");
const shuffle = <T>(items: T[], random: () => number = Math.random): T[] => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

// ---------- Sources from the learner's own material ----------

async function poolOf(db: Db, userId: string, pos: "noun" | "adj") {
  return db
    .select({ wordId: userWords.wordId, lemma: words.lemma, gender: words.gender, translation: words.translation })
    .from(userWords)
    .innerJoin(words, eq(words.id, userWords.wordId))
    .where(and(eq(userWords.userId, userId), eq(words.pos, pos)))
    .all();
}

/** The noun without its article, and its article: "la grève" → grève, une. Null without a gender. */
export function nounAndArticle(lemma: string, gender: "m" | "f" | null): { noun: string; answer: "un" | "une" } | null {
  if (!gender) return null;
  const noun = lemma.trim().replace(/^(le |la |les |l'|un |une )/i, "");
  if (!noun) return null;
  return { noun, answer: gender === "f" ? "une" : "un" };
}

/** French sentences the learner met or wrote: short enough to transform. */
async function ownSentences(db: Db, userId: string): Promise<{ sentence: string; source: "dump" | "journal" }[]> {
  const met = await db
    .select({ sentence: dumpCandidates.sentence })
    .from(dumpCandidates)
    .innerJoin(dumps, eq(dumps.id, dumpCandidates.dumpId))
    .where(and(eq(dumps.userId, userId), isNotNull(dumpCandidates.sentence)))
    .all();
  const written = await db
    .select({ sentence: journalEntries.french })
    .from(journalEntries)
    .where(and(eq(journalEntries.userId, userId), isNotNull(journalEntries.french)))
    .all();
  const seen = new Set<string>();
  const out: { sentence: string; source: "dump" | "journal" }[] = [];
  for (const [rows, source] of [[met, "dump"], [written, "journal"]] as const) {
    for (const r of rows) {
      const s = (r.sentence ?? "").replace(/^…|…$/g, "").trim();
      const n = s.split(/\s+/).length;
      if (n < 3 || n > 14 || /[?]/.test(s) || seen.has(s)) continue;
      seen.add(s);
      out.push({ sentence: s, source });
    }
  }
  return out;
}

/** Words of `answer` that the correction changed: what "spot the mistake" asks the learner to find. */
export function changedWords(answer: string, corrected: string): string[] {
  const tokens = (t: string) => t.split(/\s+/).map((w) => fold(w.replace(/[.,!?;:«»"]/g, ""))).filter(Boolean);
  const right = tokens(corrected);
  const pool = new Map<string, number>();
  for (const w of right) pool.set(w, (pool.get(w) ?? 0) + 1);
  const out: string[] = [];
  for (const raw of answer.split(/\s+/)) {
    const w = fold(raw.replace(/[.,!?;:«»"]/g, ""));
    if (!w) continue;
    const n = pool.get(w) ?? 0;
    if (n > 0) pool.set(w, n - 1);
    else out.push(raw.replace(/[.,!?;:«»"]/g, ""));
  }
  return out;
}

/** The learner's own past mistakes: journal fixes, and corrected speaking-card sentences. */
async function ownMistakes(db: Db, userId: string): Promise<Extract<DrillCard, { kind: "mistake" }>[]> {
  const journal = await db
    .select({ attempt: journalEntries.attempt, french: journalEntries.french, correction: journalEntries.correction })
    .from(journalEntries)
    .where(and(eq(journalEntries.userId, userId), isNotNull(journalEntries.attempt)))
    .orderBy(desc(journalEntries.createdAt))
    .limit(40)
    .all();
  const spoken = await db
    .select({ answer: reviews.answerText, diagnosis: reviews.diagnosis, errorKind: reviews.errorKind })
    .from(reviews)
    .where(and(eq(reviews.userId, userId), isNotNull(reviews.diagnosis), inArray(reviews.rung, [4, 5])))
    .orderBy(desc(reviews.createdAt))
    .limit(40)
    .all();
  const out: Extract<DrillCard, { kind: "mistake" }>[] = [];
  for (const j of journal) {
    const fixes = j.correction?.fixes ?? [];
    if (!j.attempt || !j.french || fixes.length === 0) continue;
    out.push({ kind: "mistake", sentence: j.attempt, wrong: fixes.map((f) => f.wrong), corrected: j.french, explanation: j.correction?.explanation ?? null });
  }
  for (const r of spoken) {
    // A missed tense or person isn't a mistake in the sentence: it was correct French, just not what was asked.
    if (r.errorKind === "wrong_tense") continue;
    const corrected = r.diagnosis?.corrected;
    if (!r.answer || !corrected || fold(corrected) === fold(r.answer)) continue;
    const wrong = changedWords(r.answer, corrected);
    if (wrong.length === 0 || wrong.length > 3) continue;
    out.push({ kind: "mistake", sentence: r.answer, wrong, corrected, explanation: r.diagnosis?.explanation ?? null });
  }
  return out;
}

// ---------- Availability, for the Grammar tab ----------

export async function drillStatus(db: Db, userId: string): Promise<DrillStatus[]> {
  const [nouns, adjectives, sentences, mistakes] = await Promise.all([
    poolOf(db, userId, "noun"),
    poolOf(db, userId, "adj"),
    ownSentences(db, userId),
    ownMistakes(db, userId),
  ]);
  const gendered = nouns.filter((n) => nounAndArticle(n.lemma, n.gender)).length;
  return [
    {
      kind: "gender",
      available: gendered >= 3,
      note: gendered >= 3 ? `${gendered} nouns, ${adjectives.length} adjectives` : `Needs 3 nouns in your pool; you have ${gendered}.`,
    },
    {
      kind: "transform",
      available: sentences.length >= 2,
      note: sentences.length >= 2 ? `${sentences.length} of your sentences` : "Needs sentences of your own: dump some French text, or write in the journal.",
    },
    {
      kind: "mistakes",
      available: mistakes.length >= 1,
      note: mistakes.length >= 1 ? `${mistakes.length} of your past mistakes` : "Fills up from your journal corrections and speaking cards.",
    },
    {
      kind: "collocations",
      available: nouns.length >= 3,
      note: nouns.length >= 3 ? `From your ${nouns.length} nouns` : `Needs 3 nouns in your pool; you have ${nouns.length}.`,
    },
  ];
}

// ---------- Building a drill ----------

const agreeReply = z.object({ items: z.array(z.object({ lemma: z.string(), fr: z.string(), answer: z.string().trim().min(1).max(40), en: z.string() })) });
const collocationReply = z.object({
  items: z.array(z.object({ lemma: z.string(), fr: z.string(), verb: z.string().trim().min(1).max(30), wrong: z.array(z.string().trim().min(1).max(30)), en: z.string() })),
});

const split = (fr: string) => {
  const parts = fr.split("___");
  return parts.length === 2 ? { before: parts[0]!, after: parts[1]! } : null;
};

export class DrillUnavailable extends Error {}

export async function buildDrill(ctx: Ctx, userId: string, kind: DrillKind, random: () => number = Math.random): Promise<DrillCard[]> {
  const ai = ctx.journalAi ?? ctx.ai;
  if (kind === "gender") {
    const nouns = shuffle(await poolOf(ctx.db, userId, "noun"), random).flatMap((n) => {
      const g = nounAndArticle(n.lemma, n.gender);
      return g ? [{ kind: "gender" as const, ...g, lemma: n.lemma, translation: n.translation }] : [];
    });
    if (nouns.length < 3) throw new DrillUnavailable();
    const adjectives = shuffle(await poolOf(ctx.db, userId, "adj"), random).slice(0, 3);
    let agree: DrillCard[] = [];
    if (adjectives.length > 0 && ai) {
      try {
        const reply = await ai.chat({
          route: "generate",
          system: AGREE_SYSTEM,
          user: JSON.stringify({ adjectives: adjectives.map((a) => a.lemma) }),
          schema: agreeReply,
          maxTokens: 500,
          timeoutMs: 10_000,
          cacheTtlSeconds: 24 * 60 * 60,
        });
        agree = reply.items.flatMap((i) => {
          const gap = split(i.fr);
          return gap ? [{ kind: "agree" as const, lemma: i.lemma, ...gap, answer: i.answer, en: i.en }] : [];
        });
      } catch {
        agree = []; // gender cards alone still make a drill
      }
    }
    return [...nouns.slice(0, DRILL_SIZE - agree.length), ...agree];
  }

  if (kind === "transform") {
    const sentences = shuffle(await ownSentences(ctx.db, userId), random).slice(0, 6);
    if (sentences.length < 2) throw new DrillUnavailable();
    return sentences.map((s, i): DrillCard => {
      const f = fold(s.sentence);
      const change = /\btu\b/.test(f) ? "vous" : /\bvous\b/.test(f) ? "tu" : /\bne\b|\bn'/.test(f) ? "question" : i % 2 === 0 ? "negative" : "question";
      return { kind: "transform", sentence: s.sentence, change, source: s.source };
    });
  }

  if (kind === "mistakes") {
    const mistakes = shuffle(await ownMistakes(ctx.db, userId), random).slice(0, DRILL_SIZE);
    if (mistakes.length === 0) throw new DrillUnavailable();
    return mistakes;
  }

  // Collocations.
  const nouns = shuffle(await poolOf(ctx.db, userId, "noun"), random).slice(0, 8);
  if (nouns.length < 3 || !ai) throw new DrillUnavailable();
  const reply = await ai.chat({
    route: "generate",
    system: COLLOCATION_SYSTEM,
    user: JSON.stringify({ nouns: nouns.map((n) => n.lemma) }),
    schema: collocationReply,
    maxTokens: 900,
    timeoutMs: 12_000,
    cacheTtlSeconds: 24 * 60 * 60,
  });
  const cards = reply.items.flatMap((i) => {
    const gap = split(i.fr);
    const wrong = [...new Set(i.wrong.filter((w) => fold(w) !== fold(i.verb)))].slice(0, 3);
    if (!gap || wrong.length < 2) return [];
    const choices = shuffle([i.verb, ...wrong], random);
    return [{ kind: "collocation" as const, lemma: i.lemma, ...gap, choices, answerIndex: choices.indexOf(i.verb), en: i.en }];
  });
  if (cards.length === 0) throw new DrillUnavailable();
  return cards;
}

export const transformReply = z.object({
  verdict: z.enum(["right", "close", "wrong"]),
  suggestion: z.string().trim().min(1).max(400),
  explanation: z.string().max(600).nullish(),
});
