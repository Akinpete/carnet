// Cloudflare entry: builds Ctx from bindings. The only file that knows the
// platform. Static assets are served before this runs; /api/* and requests for files that
// don't exist reach it (the app answers 404 for anything off /api).
import { tatoebaClips } from "../server/services/tatoeba.ts";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema.sqlite.ts";
import { createGatewayAi, createMistralTts, type Ai, type Tts } from "../server/ai.ts";
import { app } from "../server/app.ts";
import type { Ctx, Kv, Storage, Tx } from "../server/ctx.ts";
import { parseCost } from "../server/lib/password.ts";
import { readArticle } from "./article.ts";

function kvFrom(ns: KVNamespace): Kv {
  return {
    get: (key) => ns.get(key),
    put: (key, value, options) =>
      ns.put(key, value, options?.ttlSeconds ? { expirationTtl: options.ttlSeconds } : undefined),
    delete: (key) => ns.delete(key),
  };
}

function storageFrom(bucket: R2Bucket): Storage {
  return {
    put: async (key, body, { contentType }) => {
      await bucket.put(key, body, { httpMetadata: { contentType } });
    },
    get: async (key) => {
      const object = await bucket.get(key);
      return object ? { body: object.body, contentType: object.httpMetadata?.contentType ?? null } : null;
    },
    delete: (key) => bucket.delete(key),
  };
}

/** Model calls degrade instead of crashing when the gateway isn't configured. */
function aiFrom(env: Env): Ai | null {
  if (!env.AI_GATEWAY_URL || !env.AI_API_KEY) return null;
  return createGatewayAi({
    baseUrl: env.AI_GATEWAY_URL,
    apiKey: env.AI_API_KEY,
    model: env.MODEL_CHAT,
    headers: env.AI_GATEWAY_ID ? { "cf-aig-gateway-id": env.AI_GATEWAY_ID } : {},
    // Workers AI has no OpenAI-style transcription route: its own `/run/<model>` sits beside `/v1`.
    transcribe: env.MODEL_TRANSCRIBE
      ? { style: "workers-ai", url: `${env.AI_GATEWAY_URL.replace(/\/v1\/?$/, "")}/run/${env.MODEL_TRANSCRIBE}` }
      : undefined,
  });
}

/** Mistral's voice, through the gateway's Mistral route (an authenticated gateway wants our token too). */
function ttsFrom(env: Env): Tts | null {
  if (!env.MISTRAL_API_KEY || !env.TTS_URL || !env.MODEL_TTS || !env.TTS_VOICE) return null;
  return createMistralTts({
    url: env.TTS_URL,
    apiKey: env.MISTRAL_API_KEY,
    model: env.MODEL_TTS,
    voice: env.TTS_VOICE,
    headers: env.AI_API_KEY ? { "cf-aig-authorization": `Bearer ${env.AI_API_KEY}` } : {},
  });
}

/** Mistral Medium through the gateway's Mistral route, for journal correction. Falls back to the main model. */
function journalAiFrom(env: Env, fallback: Ai | null): Ai | null {
  if (!env.MISTRAL_API_KEY || !env.JOURNAL_URL || !env.MODEL_JOURNAL) return fallback;
  return createGatewayAi({
    baseUrl: env.JOURNAL_URL,
    apiKey: env.MISTRAL_API_KEY,
    model: env.MODEL_JOURNAL,
    headers: env.AI_API_KEY ? { "cf-aig-authorization": `Bearer ${env.AI_API_KEY}` } : {},
  });
}

/** "a@x.com, b@y.com" (commas, spaces or new lines) → a set of lowercase emails. */
export function parseAllowlist(raw: string | undefined): ReadonlySet<string> {
  return new Set((raw ?? "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean));
}

export function cloudflareCtx(env: Env, ec: ExecutionContext): Ctx {
  const db = drizzle(env.DB, { schema });
  // D1 has no interactive transactions; a batch is atomic.
  const tx = ((queries) => db.batch(queries as never)) as Tx;
  const ai = aiFrom(env);
  return {
    db,
    tx,
    kv: kvFrom(env.SESSIONS),
    storage: storageFrom(env.UPLOADS),
    web: { readArticle: (url) => readArticle(url) },
    ai,
    journalAi: journalAiFrom(env, ai),
    tts: ttsFrom(env),
    clips: tatoebaClips(),
    defer: (task) => ec.waitUntil(task().catch((err) => console.error("deferred task failed", err))),
    clientIp: (req) => req.headers.get("cf-connecting-ip"),
    config: {
      passwordCost: parseCost(env.PASSWORD_HASH_COST),
      signupOpen: env.SIGNUP !== "closed",
      signupAllowlist: parseAllowlist(env.SIGNUP_ALLOWLIST),
    },
  };
}

export default {
  fetch: (req, env, ec) => app.fetch(req, { ctx: cloudflareCtx(env, ec) }, ec),
} satisfies ExportedHandler<Env>;
