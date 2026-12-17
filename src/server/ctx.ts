// The portability seam. Business logic sees only these interfaces; which
// implementation is behind them is decided once, in the platform entry
// (src/worker/index.ts now, src/node/index.ts in M6). Nothing here may
// import a Cloudflare API.
import type { BatchItem } from "drizzle-orm/batch";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type * as schema from "../db/schema.sqlite.ts";
import type { Ai, Tts } from "./ai.ts";

/**
 * Database handle. SQLite (D1) only until the Postgres target lands in M6.
 * The result type is `any` because it differs per driver.
 */
export type Db = BaseSQLiteDatabase<"async", any, typeof schema>;

/**
 * Runs several writes all-or-nothing. Pass unexecuted Drizzle queries; the
 * results come back in the same order. D1 has no interactive transactions,
 * so this is `db.batch()` there and a real transaction on Postgres. Never
 * call `db.batch()` directly (BACKEND.md, rule 7).
 */
export type Tx = <T extends readonly [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]>(
  queries: T,
) => Promise<{ [K in keyof T]: Awaited<T[K]> }>;

/** Ephemeral key-value store: sessions, rate limits, idempotency keys. */
export interface Kv {
  get(key: string): Promise<string | null>;
  /** `ttlSeconds` must be at least 60 (the Workers KV minimum). */
  put(key: string, value: string, options?: { ttlSeconds?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Private object storage for uploads: R2 hosted, MinIO self-hosted (M6). */
export interface Storage {
  put(key: string, body: ArrayBuffer | Uint8Array, options: { contentType: string }): Promise<void>;
  get(key: string): Promise<{ body: ReadableStream; contentType: string | null } | null>;
  delete(key: string): Promise<void>;
}

/** A web page reduced to its article: the title and the opening text. */
export type Article = { title: string | null; text: string };

export type ReadResult =
  | { ok: true; article: Article }
  | { ok: false; reason: "not_a_page" | "unreachable" | "not_found" | "blocked" | "no_article" };

/** Reading pages for link dumps. HTMLRewriter on Workers; the Node target brings its own. */
export interface Web {
  readArticle(url: string): Promise<ReadResult>;
}

/** A recording found for a word: the sentence, and the audio with its own licence. */
export type FoundClip = {
  sentenceId: string;
  text: string;
  audioId: string;
  licence: string;
  author: string;
  attributionUrl: string | null;
  downloadUrl: string;
};

/** Openly licensed recordings of real speakers (M7). Plain fetch: the same on both platforms. */
export interface ClipSource {
  readonly name: "tatoeba" | "common_voice";
  /** Short sentences containing a form of `term`, with audio. */
  search(term: string): Promise<FoundClip[]>;
  /** The audio file itself. */
  audio(url: string): Promise<{ bytes: ArrayBuffer; contentType: string }>;
}

/** Runs work after the response has been sent. */
export type Defer = (task: () => Promise<unknown>) => void;

export type Ctx = {
  db: Db;
  tx: Tx;
  kv: Kv;
  storage: Storage;
  web: Web;
  /** `null` when no model is configured: features that need one degrade, never crash. */
  ai: Ai | null;
  /** The journal's model: stronger French, little volume. Falls back to `ai` when not configured. */
  journalAi: Ai | null;
  /** `null` when no voice is configured: cards just have no audio. */
  tts: Tts | null;
  /** Where listening clips come from (M7). */
  clips: ClipSource;
  defer: Defer;
  /** The caller's IP as the platform reports it, for per-IP rate limits. */
  clientIp: (req: Request) => string | null;
  config: Config;
};

/** Deployment settings, read once by the platform entry. */
export type Config = {
  /** scrypt N. Lower on the Workers free plan (10 ms CPU limit); see BACKEND.md, Auth. */
  passwordCost: number;
  /** Whether anyone can make an account (SIGNUP = "closed" turns it off; sign-in still works). */
  signupOpen: boolean;
  /** Emails that can make an account while signup is closed (lowercase). */
  signupAllowlist: ReadonlySet<string>;
};
