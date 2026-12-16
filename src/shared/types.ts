// Imported by both the app and the server. Keep it free of runtime code
// that depends on either platform.
import type { Card } from "./cards.ts";

/** The single error envelope every API error uses. `code` is stable. */
export type ErrorBody = {
  error: { code: string; message: string; field?: string };
};

export type Me = {
  id: string;
  email: string;
  timezone: string;
  createdAt: number;
};

export type DumpStatus = "pending" | "extracting" | "awaiting_review" | "committed" | "failed";

export type DumpView = {
  id: string;
  kind: "image" | "audio" | "url" | "text";
  text: string;
  status: DumpStatus;
  /** Why it failed, in words the learner can act on. */
  error: string | null;
  createdAt: number;
  /** The word this dump put in the pool, when it put in exactly one. */
  word: { lemma: string; pos: string; translation: string; rung: number; usageNote: string | null } | null;
  /** How many words this dump put in the pool. */
  kept: number;
  /** The page a link dump came from. */
  source: string | null;
  /** Committed, but the word was already in the pool. */
  alreadyInPool: boolean;
  /** What extraction found: all of it, and how much is new to this learner. Null for a typed word. */
  found: { total: number; fresh: number } | null;
};

/** A word extraction found, waiting to be kept or dropped. */
export type CandidateView = {
  wordId: string;
  lemma: string;
  pos: string;
  gender: "m" | "f" | null;
  translation: string;
  usageNote: string | null;
  /** As it appeared in the source, for highlighting. */
  form: string | null;
  /** The sentence it was met in. */
  sentence: string | null;
  /** Already in this learner's pool: shown, but not ticked. */
  known: boolean;
};

/** GET /dumps/:id */
export type DumpDetail = DumpView & { candidates: CandidateView[] };

export type SessionSlot = "morning" | "midday" | "evening";

/** GET /sessions/today */
export type TodayView = {
  forDate: string;
  /** The session the counts refer to: the open one, or the next one to start. Null once all three are used. */
  slot: SessionSlot | null;
  /** Cards that session holds (or would hold, if not started yet). */
  total: number;
  answered: number;
  /**
   * nothing_due: no session today and nothing to start. ready: one can start
   * (the first, or another one once new words are due). in_progress: one is
   * open. completed: today's are done and nothing else is due.
   */
  state: "nothing_due" | "ready" | "in_progress" | "completed";
  /** Sessions finished today. */
  done: number;
  /** Cards answered today, across today's sessions. */
  reviewedToday: number;
  /** Words not due yet that practice can use. */
  practice: number;
};

export type SessionView = {
  id: string;
  slot: SessionSlot | "practice" | "grammar" | "skill";
  /** Skill sessions (M7). */
  skill?: import("./skills.ts").Skill;
  forDate: string;
  cards: Card[];
  /** Cards already answered, so a reopened session resumes where it stopped. */
  answered: { wordId: string; correct: boolean }[];
  completed: boolean;
};

export type AnswerResult = {
  correct: boolean;
  /** The right answer: the word (recall), the meaning (recognition, comprehension). */
  expected: string;
  accentSlip: boolean;
  /** Fill the gap: the right word, not in the sentence's form. */
  formSlip?: boolean;
  next: { rung: number; intervalDays: number; dueOn: string };
  /** Practice: graded, but the word's schedule didn't move. */
  practice?: true;
  /** This answer met the grammar stage's gate: the next stage is open. */
  stageUp?: true;
  /** Translation cards: how each word did, and the correction for EN → FR. */
  translation?: {
    words: { lemma: string; grade: number; errorKind: string | null }[];
    explanation: string | null;
    corrected: string | null;
    fixes: { wrong: string; right: string }[];
  };
  /** Model-graded cards (rung 3 and up) only. */
  judged?: {
    /** Right idea, not quite there: passes, but the word stays on its rung. */
    close: boolean;
    errorKind: string | null;
    /** Why, when it wasn't right: the mechanism, in a sentence or two. */
    explanation: string | null;
    /** Rung 4: the learner's sentence with only the problem fixed. */
    corrected: string | null;
    /** Rung 4: the word used correctly, with its English. */
    example: { fr: string; en: string } | null;
    /** A clean pass: one thing worth knowing (the pass screen's "One thing"). */
    oneThing?: string | null;
  };
};

type ModeCounts = { spoken: number; typed: number; skipped: number };

/** GET /stats/speaking: the M3 gate, measured. */
export type SpeakingStats = {
  /** Consecutive sessions (newest first) with every speaking card answered aloud. */
  gate: { streak: number; needed: number };
  total: ModeCounts;
  /** Skips split by time of day: uniform avoidance and evening-only avoidance need different fixes. */
  byPart: { morning: ModeCounts; afternoon: ModeCounts; evening: ModeCounts };
  /** Share of spoken answers whose transcript was changed by hand. */
  editedShare: number | null;
  contested: number;
  /** The latest model-graded answers that weren't a clean pass, with what the learner was told. */
  diagnoses: {
    id: string;
    lemma: string;
    rung: number;
    answer: string;
    grade: number;
    errorKind: string | null;
    diagnosis: { explanation: string | null; corrected: string | null; mixedUpWith: string | null; meaning: string | null };
    contested: boolean;
    createdAt: number;
  }[];
};

/** What kind of mistake a journal fix is, for the tag on the fix sheet. */
export const FIX_KINDS = ["tense", "form", "agreement", "gender", "spelling", "word", "order", "missing"] as const;
export type FixKind = (typeof FIX_KINDS)[number];

/**
 * One fix inside a journal attempt: the wrong words and what replaces them.
 * `kind` and `why` came in after M7 (lines corrected before have neither).
 */
export type JournalFix = { wrong: string; right: string; kind?: FixKind | null; why?: string | null };

export type JournalCorrection = {
  fixes: JournalFix[];
  /** The mechanism behind the main fix, for the rule under the line. */
  explanation: string | null;
  /** Words this line put in the pool (or pulled forward), for the note and the undo. */
  added: { wordId: string; lemma: string; isNew: boolean }[];
  /**
   * A part of the English the attempt didn't translate at all, and its French,
   * which ends the corrected line (2026-12-16; older lines have none).
   */
  left?: { english: string; french: string } | null;
};

export type JournalLine = {
  id: string;
  position: number;
  english: string;
  french: string | null;
  mode: "attempt" | "hint" | "reveal";
  attempt: string | null;
  hint: string | null;
  correction: JournalCorrection | null;
};

/** GET /journal/:date */
export type JournalDay = { date: string; lines: JournalLine[] };

/** GET /journal: the days written, newest first. */
export type JournalIndex = { days: { date: string; lines: number; fixes: number }[] };

/** GET /stats/journal: the M4 gate, measured. */
export type JournalStats = {
  /** Days with at least one line the learner wrote in French themselves. */
  entries: { count: number; needed: number; days: { date: string; lines: number }[] };
  /** Words from journal mistakes, and whether each has come up in a daily session yet. */
  words: { seen: number; needed: number; list: { lemma: string; seen: boolean }[] };
};

/** GET /stats/ask: the M6 gate. */
export type AskStats = {
  /** Chats started from a card in the last two weeks, with at least one question asked. */
  cards: { count: number; needed: number };
  /** Words added from chats, and whether each has come up in a daily session yet. */
  words: { seen: number; needed: number; list: { lemma: string; seen: boolean }[] };
};

/** GET /curriculum: the Grammar tab. */
export type CurriculumView = {
  stage: number;
  total: number;
  current: {
    id: number;
    title: string;
    short: string;
    explanation: string;
    gateLabel: string;
    done: number;
    needed: number;
    /** The last stage's gate is met: the sequence is complete. */
    finished: boolean;
  };
  stages: { id: number; title: string; state: "done" | "current" | "locked" }[];
  /** Sentences built from the learner's own verbs, with where each verb came from. */
  examples: { fr: string; form: string; lemma: string; origin: "dump" | "journal" | "ask"; collectedAt: number }[];
  /** When the pool can't support the current stage, or the next one: what to collect. */
  shortage: { stage: number; have: number; climbing: number; needed: number; message: string } | null;
  nextShortage: { stage: number; have: number; climbing: number; needed: number; message: string } | null;
  /** At least one suitable verb: a drill can start. */
  drillable: boolean;
  /** The journal's nudge for this stage. */
  journalPrompt: string;
  /** The add-on drills, and whether the pool can support each yet. */
  drills: DrillStatus[];
};

export type DrillKind = "gender" | "transform" | "mistakes" | "collocations";

/** M5's add-on drills. Graded on the device, except transforms. */
export type DrillCard =
  | { kind: "gender"; noun: string; answer: "un" | "une"; lemma: string; translation: string }
  | { kind: "agree"; lemma: string; before: string; after: string; answer: string; en: string }
  | { kind: "transform"; sentence: string; change: "negative" | "question" | "vous" | "tu"; source: "dump" | "journal" }
  | { kind: "mistake"; sentence: string; wrong: string[]; corrected: string; explanation: string | null }
  | { kind: "collocation"; lemma: string; before: string; after: string; choices: string[]; answerIndex: number; en: string };

/** Whether a drill can start, and why not. */
export type DrillStatus = { kind: DrillKind; available: boolean; note: string };

export type TransformCheck = { verdict: "right" | "close" | "wrong"; suggestion: string; explanation: string | null };

/** GET /skills (M7): one line per skill, weakest first. */
export type SkillLine = {
  skill: import("./skills.ts").Skill;
  /** Words passed, of the words this skill can test. */
  passed: number;
  of: number;
  /** What "of" counts, in words: "rung 4 and up, spoken". */
  denominator: string;
  /** One reason, drawn from the same answers. */
  reason: string;
  /** Up to three words holding it back, and how many more. */
  holding: string[];
  holdingMore: number;
  /** Patterns in the last ten answers: "Slow, not wrong · 4 of 10". */
  patterns: { label: string; count: number; of: number }[];
  /** The latest three answers with text, newest first. */
  lastThree: { text: string; verdict: string }[];
  /** Cards a session of this skill could hold now, and about how long it takes. */
  cards: number;
  minutes: number;
};

export type SkillsView = {
  /** Answers the read-out is counted from. */
  answers: number;
  skills: SkillLine[];
};

/** A reading passage (M7), written from the learner's pool. */
export type Passage = {
  title: string;
  text: string;
  /** Words to mark in the text: the learner's own (tap for the meaning) and the new ones. */
  marks: { form: string; lemma: string; en: string; kind: "yours" | "new"; wordId: string | null; due: boolean }[];
  /** How many of the learner's words are in it, and how many of those were due today. */
  yours: number;
  dueHere: number;
  /** One question per named word. `counts`: a due rung 3 word, so the answer moves its schedule. */
  questions: { wordId: string; lemma: string; question: string; choices: string[]; counts: boolean }[];
};

/** POST /skills/reading */
export type PassageView = Passage & { sessionId: string };

/** POST /skills/reading/:id/answer */
export type PassageAnswer = { correct: boolean; answerIndex: number; practice: boolean; next: { rung: number; intervalDays: number; dueOn: string } };

/** POST /skills/writing/task (M7): a prompt for one kind of text, from the learner's words. */
export type WritingTask = {
  id: string;
  formatId: string;
  prompt: string;
  addressee: string;
  /** Tenses it may ask for (capped at the grammar stage), and the format's others, shown greyed. */
  tenses: import("./cards.ts").Tense[];
  lockedTenses: import("./cards.ts").Tense[];
  /** Pool words worth using. */
  use: string[];
};

/** POST /skills/writing/:id/check */
export type WritingCheck = {
  words: number;
  criteria: { id: string; label: string; met: boolean; note: string | null }[];
  /** The one mistake most worth fixing, or null. */
  fix: { wrong: string; right: string; explanation: string } | null;
};

/** POST /skills/listening (M7): recordings of real speakers, one per word. The sentence stays on the server until answered. */
export type ListeningView = {
  sessionId: string;
  clips: {
    wordId: string;
    clipId: string;
    /** The word it was picked for, shown before listening ("Picked because it contains…"). */
    lemma: string;
    /** Why: read on sight but never passed by ear, or (when there are none) just one of your words. */
    reason: "never_heard" | "yours";
    words: number;
    source: "tatoeba" | "common_voice";
    licence: string;
    author: string;
    attributionUrl: string | null;
  }[];
};

/** POST /skills/listening/:id/answer */
export type ListeningAnswer = {
  sentence: string;
  form: string;
  words: { word: string; heard: boolean }[];
  heard: boolean;
  accent: boolean;
  revealed: boolean;
  practice: boolean;
  next: { rung: number; intervalDays: number; dueOn: string };
};
