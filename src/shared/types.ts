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
  slot: SessionSlot | "practice" | "grammar";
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

/** One fix inside a journal attempt: the wrong words, struck through, and what replaces them. */
export type JournalFix = { wrong: string; right: string };

export type JournalCorrection = {
  fixes: JournalFix[];
  /** The mechanism behind the main fix, for the rule under the line. */
  explanation: string | null;
  /** Words this line put in the pool (or pulled forward), for the note and the undo. */
  added: { wordId: string; lemma: string; isNew: boolean }[];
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
