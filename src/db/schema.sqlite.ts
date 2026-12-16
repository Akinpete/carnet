// The SQLite / D1 target. Table shapes follow BACKEND.md. `curriculum_state`
// arrives with M5.
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { SKILLS } from "../shared/skills.ts";
import type { Card } from "../shared/cards.ts";
import type { AskBlock, AskContext } from "../shared/ask.ts";
import type { JournalCorrection } from "../shared/types.ts";
import { bool, json, timestampMs } from "./columns.ts";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  createdAt: timestampMs("created_at").notNull(),
});

export const DUMP_KINDS = ["image", "audio", "url", "text"] as const;
export const DUMP_STATUSES = ["pending", "extracting", "awaiting_review", "committed", "failed"] as const;

export const dumps = sqliteTable(
  "dumps",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: DUMP_KINDS }).notNull(),
    sourceRef: text("source_ref"), // storage key, or the url
    rawText: text("raw_text"), // what was typed; extracted French from M2 on
    status: text("status", { enum: DUMP_STATUSES }).notNull(),
    error: text("error"), // shown to the learner when status is `failed`
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("dumps_user_status").on(t.userId, t.status, t.createdAt)],
);

export const POS = ["noun", "verb", "adj", "adv", "pron", "other"] as const;

// What extraction found in a dump, waiting for the learner to keep or drop it.
// Committing copies the kept ones into `user_words`; the rows stay, because
// they hold the sentence each word was met in (rung 3 needs it).
export const dumpCandidates = sqliteTable(
  "dump_candidates",
  {
    dumpId: text("dump_id")
      .notNull()
      .references(() => dumps.id),
    wordId: text("word_id")
      .notNull()
      .references(() => words.id),
    /** As it appeared in the source, for highlighting ("retrouvé"). */
    form: text("form"),
    /** The sentence it was met in, or null when it wasn't found. */
    sentence: text("sentence"),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.dumpId, t.wordId] })],
);

// Global. One row per French lemma, shared by every user. Writes are
// idempotent on (lemma, pos).
export const words = sqliteTable(
  "words",
  {
    id: text("id").primaryKey(),
    /** Dictionary form; nouns carry their article ("la grève", "l'hôtel"). */
    lemma: text("lemma").notNull(),
    pos: text("pos", { enum: POS }).notNull(),
    gender: text("gender", { enum: ["m", "f"] }),
    translation: text("translation").notNull(),
    gloss: text("gloss"),
    usageNote: text("usage_note"), // the trap, when there is one
    /** Three plausible wrong meanings for recognition cards (M1 decision). */
    distractors: json<string[]>("distractors"),
    /** A short example sentence, for rung 3 when the learner has no sentence of their own (M2). */
    example: json<{ fr: string; form: string | null }>("example"),
    audioKey: text("audio_key"), // storage key, null until synthesised
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("words_lemma_pos").on(t.lemma, t.pos)],
);

// Per learner.
export const userWords = sqliteTable(
  "user_words",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    wordId: text("word_id")
      .notNull()
      .references(() => words.id),
    rung: integer("rung").notNull().default(1), // 1..5
    ease: real("ease").notNull().default(2.5),
    intervalDays: integer("interval_days").notNull().default(0),
    dueOn: text("due_on").notNull(), // YYYY-MM-DD in the user's timezone
    reps: integer("reps").notNull().default(0),
    lapses: integer("lapses").notNull().default(0),
    isLeech: bool("is_leech").notNull().default(false),
    origin: text("origin", { enum: ["dump", "journal", "ask"] }).notNull(),
    sourceDumpId: text("source_dump_id").references(() => dumps.id),
    /** Words added from a chat (M6): which one, for "came out of this chat" and the gate. */
    sourceChatId: text("source_chat_id"),
    /** The similar word the learner confused this one with; its next card contrasts the two (M3). */
    contrastWith: text("contrast_with"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.wordId] }), index("uw_due").on(t.userId, t.dueOn, t.isLeech)],
);

export const CARD_TYPES = ["recognition", "recall", "fill", "listening", "comprehension", "production", "inflection", "contrast", "translation"] as const;

// Append-only. Never updated, never deleted (except by account deletion).
export const reviews = sqliteTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    wordId: text("word_id").notNull(),
    sessionId: text("session_id"),
    rung: integer("rung").notNull(), // rung asked at
    grade: integer("grade").notNull(), // 0..4
    errorKind: text("error_kind"), // see BACKEND.md, Grading (from M3)
    answerText: text("answer_text"),
    contested: bool("contested").notNull().default(false),
    edited: bool("edited").notNull().default(false), // spoken transcript changed before submit (M3)
    /** How a speaking card was answered: the M3 gate and the skip rate read this. Null before M3. */
    answerMode: text("answer_mode", { enum: ["spoken", "typed", "skipped"] }),
    /** Rung 5: the tense and person asked for ("passe_compose|nous"); the next card picks the least-practised. */
    askedFor: text("asked_for"),
    /** What the learner was told, for the M3 spot-check and calibration: model-graded answers only. */
    diagnosis: json<{ explanation: string | null; corrected: string | null; mixedUpWith: string | null; meaning: string | null }>(
      "diagnosis",
    ),
    latencyMs: integer("latency_ms"),
    /** The card answered (M7). Null before M7: the read-out finds it from the session's cards instead. */
    cardType: text("card_type", { enum: CARD_TYPES }),
    /** The skill the answer counts for (M7), from the whole card and the answer mode; null for none. */
    skill: text("skill", { enum: SKILLS }),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [
    index("reviews_user_word").on(t.userId, t.wordId, t.createdAt),
    uniqueIndex("reviews_session_word").on(t.sessionId, t.wordId),
  ],
);

export const SLOTS = ["morning", "midday", "evening"] as const;
/**
 * The three daily sessions, plus practice and grammar drills (cards that never
 * touch the schedule) and skill sessions (M7: due words count, the rest are practice).
 */
export const SESSION_SLOTS = [...SLOTS, "practice", "grammar", "skill"] as const;

/** The three daily sessions; everything else (practice, grammar, skill) is on demand. */
export const isScheduled = (slot: string): slot is (typeof SLOTS)[number] => (SLOTS as readonly string[]).includes(slot);

export const sessionsGenerated = sqliteTable(
  "sessions_generated",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    slot: text("slot", { enum: SESSION_SLOTS }).notNull(),
    forDate: text("for_date").notNull(), // YYYY-MM-DD
    cards: json<Card[]>("cards").notNull(),
    /** Skill sessions (M7): which skill. */
    skill: text("skill", { enum: SKILLS }),
    startedAt: timestampMs("started_at"),
    completedAt: timestampMs("completed_at"),
  },
  // One row per scheduled slot a day. Skill sessions keep every row (Ask rebuilds a card's context from it).
  (t) => [uniqueIndex("sess_slot").on(t.userId, t.forDate, t.slot).where(sql`slot in ('morning', 'midday', 'evening')`)],
);

export const JOURNAL_MODES = ["attempt", "hint", "reveal"] as const;

// The journal (M4): one row per line pair. Personal: never sent to a shared
// cache, never training data (BACKEND.md, Data handling).
export const journalEntries = sqliteTable(
  "journal_entries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    entryDate: text("entry_date").notNull(), // YYYY-MM-DD, in the learner's time zone
    position: integer("position").notNull(), // line order within the day
    english: text("english").notNull(),
    /** The French Carnet stands behind: the learner's attempt corrected, or a translation. */
    french: text("french"),
    mode: text("mode", { enum: JOURNAL_MODES }).notNull(),
    /** What the learner wrote, in attempt and hint mode. */
    attempt: text("attempt"),
    /** Hint mode: the nudge given before the attempt. */
    hint: text("hint"),
    correction: json<JournalCorrection>("correction"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("je_user_date").on(t.userId, t.entryDate, t.position)],
);

// Grammar progress (M5). One row per learner. `credits` holds the gate's
// per-unit tally (a verb, a tense, or "all"); BACKEND.md's single
// gate_progress number can't express "15 different verbs" or "each of four".
export const curriculumState = sqliteTable("curriculum_state", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  stage: integer("stage").notNull().default(1),
  credits: json<Record<string, number>>("credits").notNull(),
  stageStartedAt: timestampMs("stage_started_at").notNull(),
  updatedAt: timestampMs("updated_at").notNull(),
});

// Ask (M6): a chat, from a card or free, and its messages.
export const ASK_ORIGINS = ["missed", "passed", "free", "journal"] as const;

export const askChats = sqliteTable(
  "ask_chats",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    title: text("title"),
    origin: text("origin", { enum: ASK_ORIGINS }).notNull(),
    /** The card a chat came from: one chat per answered card, reopened on a second tap. */
    sessionId: text("session_id"),
    wordId: text("word_id"),
    /** What the model is shown about the card, assembled by the server and frozen. */
    context: json<AskContext>("context"),
    /** A chat about a journal page: that day (YYYY-MM-DD). The page is read fresh for every message. */
    journalDate: text("journal_date"),
    /** The day it started, in the learner's time zone: chats are listed by day. */
    day: text("day").notNull(),
    preview: text("preview"),
    messageCount: integer("message_count").notNull().default(0),
    createdAt: timestampMs("created_at").notNull(),
    updatedAt: timestampMs("updated_at").notNull(),
  },
  (t) => [index("ask_user_updated").on(t.userId, t.updatedAt), index("ask_user_card").on(t.userId, t.sessionId, t.wordId), index("ask_user_journal").on(t.userId, t.journalDate)],
);

export const ASK_ROLES = ["learner", "carnet"] as const;

export const askMessages = sqliteTable(
  "ask_messages",
  {
    /** The learner's messages take the client's id, so a resent message is recognised. */
    id: text("id").primaryKey(),
    chatId: text("chat_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role", { enum: ASK_ROLES }).notNull(),
    text: text("text").notNull(),
    blocks: json<AskBlock[]>("blocks"),
    chips: json<string[]>("chips"),
    /** A reply answers one message. */
    replyTo: text("reply_to"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("askm_chat").on(t.chatId, t.createdAt), index("askm_user").on(t.userId, t.createdAt)],
);

// Listening clips (M7): openly licensed recordings of real speakers, found for
// a word and shared by everyone, like `words`. The audio is fetched once, on
// first play, and kept (`audio_key`); never fetched again.
export const CLIP_SOURCES = ["tatoeba", "common_voice"] as const;

export const clips = sqliteTable(
  "clips",
  {
    id: text("id").primaryKey(),
    wordId: text("word_id").notNull(),
    source: text("source", { enum: CLIP_SOURCES }).notNull(),
    sentenceId: text("sentence_id").notNull(),
    text: text("text").notNull(),
    /** The word as it is said in the sentence ("retrouvé" for retrouver): what the dictation is marked on. */
    form: text("form").notNull(),
    audioId: text("audio_id").notNull(),
    /** The recording's own licence, as the source states it ("CC BY 2.0 FR"). */
    licence: text("licence").notNull(),
    author: text("author").notNull(),
    attributionUrl: text("attribution_url"),
    downloadUrl: text("download_url").notNull(),
    audioKey: text("audio_key"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("clips_word_audio").on(t.wordId, t.audioId), index("clips_word").on(t.wordId)],
);
