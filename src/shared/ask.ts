// Ask (M6): a tutor chat, from a card or free. The model writes prose and may
// add blocks from this fixed set; the app draws each one and makes its
// buttons work. Nothing else it writes is ever drawn or run.
import type { Card } from "./cards.ts";

export type AskTable = {
  type: "table";
  title: string;
  /** Column headings, or null for a plain grid (a conjugation). */
  columns: string[] | null;
  rows: string[][];
  /** The French word the table is about, for "+ Add as a card". */
  lemma: string | null;
};
export type AskWordItem = { fr: string; en: string; note: string | null };
export type AskWords = { type: "words"; title: string; items: AskWordItem[] };
export type AskExamples = { type: "examples"; items: { fr: string; en: string }[] };
export type AskContrast = { type: "contrast"; items: { fr: string; en: string; when: string }[] };
/** A quick check: multiple choice, or a gap to fill with choices. */
export type AskCheck = { type: "check"; question: string; choices: string[]; answerIndex: number; why: string | null };
/** "Say this out loud": English sentences to say in French, graded like a card, feedback only. */
export type AskQuiz = { type: "quiz"; title: string; items: { en: string; fr: string }[] };

export type AskBlock = AskTable | AskWords | AskExamples | AskContrast | AskCheck | AskQuiz;

export type AskOrigin = "missed" | "passed" | "free" | "journal";

/** What the AI can see about the card a chat came from. Built by the server from the learner's own records. */
export type AskContext = {
  wordId: string;
  lemma: string;
  translation: string;
  pos: string;
  gender: "m" | "f" | null;
  cardType: Card["type"];
  rung: number;
  /** What the card asked, in words. */
  task: string;
  answer: string | null;
  correct: boolean;
  errorKind: string | null;
  explanation: string | null;
  corrected: string | null;
  /** Where a mistake was sent: grammar mistakes go to the curriculum, not the word's schedule. */
  routed: "grammar" | "vocabulary" | null;
  stage: number;
};

export type AskMessage = {
  id: string;
  role: "learner" | "carnet";
  text: string;
  blocks: AskBlock[];
  chips: string[];
  createdAt: number;
};

export type AskChatSummary = {
  id: string;
  title: string;
  origin: AskOrigin;
  /** The card's word, for the origin tag. */
  lemma: string | null;
  /** A chat about a journal page: that day. */
  journalDate: string | null;
  preview: string | null;
  count: number;
  day: string;
  createdAt: number;
  updatedAt: number;
};

/** GET /ask/chats */
export type AskIndex = { today: string; chats: AskChatSummary[] };

/** GET /ask/chats/:id */
export type AskChat = Omit<AskChatSummary, "count"> & {
  context: AskContext | null;
  messages: AskMessage[];
  /** Starters before the first reply; after it, the last reply's chips. */
  starters: string[];
  /** Came out of this chat: words added to the pool from it. */
  added: { wordId: string; lemma: string }[];
  /** Lemmas (lower case) from this chat's blocks already in the pool. */
  inPool: string[];
  /** Every pool word the next message sends to the model, so the chat can say exactly what it sees. */
  poolSent: { lemma: string; translation: string }[];
  /** A journal chat: the page as the AI sees it now (it's read fresh for every message). */
  journal: { lines: number; fixes: number } | null;
};

/** One line of the streamed reply to POST /ask/chats/:id/messages (newline-delimited JSON). */
export type AskEvent =
  | { t: "text"; d: string }
  | { t: "done"; message: AskMessage; title: string }
  | { t: "error"; code: string; message: string };

/** POST /ask/quiz: one quiz answer, checked like a card. */
export type AskQuizCheck = { verdict: "right" | "close" | "wrong"; corrected: string | null; explanation: string | null };

/** Messages a learner can send a day (owner, 2026-12-09). */
export const ASK_DAILY = 100;
