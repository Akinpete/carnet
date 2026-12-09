// Every model call goes through the gateway: an OpenAI-compatible endpoint
// (Cloudflare AI Gateway when hosted, anything compatible when self-hosted).
// Model identity is configuration, never code. Plain fetch, so it's portable.
import { Buffer } from "node:buffer";
import type { ZodType } from "zod";

/** Named routes: the gateway keys caching, limits and cost attribution off them. */
export type AiRoute = "extract" | "enrich" | "generate" | "grade" | "diagnose" | "speak" | "transcribe" | "ask";

export type ChatRequest<T> = {
  route: AiRoute;
  system: string;
  user: string;
  schema: ZodType<T>;
  /** Ask the gateway to cache identical requests (enrichment is deterministic per word). */
  cacheTtlSeconds?: number;
  timeoutMs?: number;
  /** An image sent with the user text (screenshots). Base64, without the data: prefix. */
  image?: { mediaType: string; base64: string };
  /** Cap on the reply's length. Set it: Workers AI otherwise stops at 256 tokens. */
  maxTokens?: number;
  /** Personal text (the journal): never served from, or stored in, the gateway's cache. */
  noCache?: boolean;
};

/** A conversation, streamed back as text. Personal (Ask): never cached. */
export type StreamRequest = {
  route: AiRoute;
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  maxTokens: number;
  timeoutMs?: number;
  temperature?: number;
};

export type TranscribeRequest = {
  route: "transcribe";
  audio: Uint8Array;
  mediaType: string;
  /** Expected language. Forcing French helps with a learner's accent. */
  language?: string;
  timeoutMs?: number;
};

export interface Ai {
  /** Returns the model's JSON reply, validated against `schema`. Throws `AiError`. */
  chat<T>(request: ChatRequest<T>): Promise<T>;
  /** The reply as it's written, piece by piece. Throws `AiError` (before or during). */
  stream(request: StreamRequest): AsyncIterable<string>;
  /** Speech to text. Throws `AiError`; `null` from the factory when no model is set. */
  transcribe(request: TranscribeRequest): Promise<{ text: string }>;
}

export class AiError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export type GatewayConfig = {
  /** Base URL of an OpenAI-compatible API, without `/chat/completions`. */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Extra headers on every call, e.g. `cf-aig-gateway-id` for Cloudflare's AI Gateway. */
  headers?: Record<string, string>;
  /**
   * Speech to text. Workers AI's own shape (POST JSON with base64 audio to
   * `url`, the model is in the path) or OpenAI's (`/audio/transcriptions`,
   * multipart), for self-hosting.
   */
  transcribe?: { style: "workers-ai"; url: string } | { style: "openai"; model: string };
  fetch?: typeof fetch;
};

/** Pulls the first JSON object out of a reply, tolerating ```json fences. */
function parseJson(content: string): unknown {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const text = (fenced?.[1] ?? content).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) throw new AiError("The model didn't return JSON.", true);
  return JSON.parse(text.slice(start, end + 1));
}

type Delta = { choices?: { delta?: { content?: string | { type?: string; text?: string }[] | null } }[] };

/** OpenAI-style server-sent events: one `data: {json}` per line, `data: [DONE]` at the end. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = body.getReader();
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        throw new AiError(`The model's stream broke off (${String(err)}).`, true);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        let parsed: Delta;
        try {
          parsed = JSON.parse(data) as Delta;
        } catch {
          continue;
        }
        const c = parsed.choices?.[0]?.delta?.content;
        const text = Array.isArray(c) ? c.filter((p) => p.type === "text").map((p) => p.text ?? "").join("") : c;
        if (text) yield text;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function createGatewayAi(config: GatewayConfig): Ai {
  const doFetch = config.fetch ?? fetch;
  const base = config.baseUrl.replace(/\/$/, "");
  const auth = { authorization: `Bearer ${config.apiKey}`, ...config.headers };

  async function send(url: string, init: RequestInit, route: AiRoute, timeoutMs: number): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(url, {
        ...init,
        headers: { ...auth, "cf-aig-metadata": JSON.stringify({ route }), ...(init.headers as Record<string, string>) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AiError(`The model didn't answer in time (${String(err)}).`, true);
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new AiError(`The model gateway returned ${res.status}: ${detail}`, res.status >= 500 || res.status === 429);
    }
    return res;
  }

  async function transcribeOnce({ route, audio, mediaType, language, timeoutMs = 15_000 }: TranscribeRequest): Promise<{ text: string }> {
    const t = config.transcribe;
    if (!t) throw new AiError("No transcription model is configured.", false);
    let text: string | undefined;
    if (t.style === "workers-ai") {
      const body = JSON.stringify({ audio: Buffer.from(audio).toString("base64"), ...(language ? { language } : {}) });
      const res = await send(t.url, { method: "POST", headers: { "content-type": "application/json" }, body }, route, timeoutMs);
      text = ((await res.json()) as { result?: { text?: string } }).result?.text;
    } else {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(audio)], { type: mediaType }), "clip");
      form.append("model", t.model);
      if (language) form.append("language", language);
      const res = await send(`${base}/audio/transcriptions`, { method: "POST", body: form }, route, timeoutMs);
      text = ((await res.json()) as { text?: string }).text;
    }
    if (typeof text !== "string") throw new AiError("The transcription came back empty.", true);
    return { text };
  }

  return {
    async transcribe(request) {
      // One retry on a server fault: Workers AI's speech machines fail now and then
      // (seen 2026-11-25: "libcublas.so.12 is not found"), and the next is usually fine.
      try {
        return await transcribeOnce(request);
      } catch (err) {
        if (err instanceof AiError && err.retryable) return transcribeOnce(request);
        throw err;
      }
    },


    async *stream({ route, system, messages, maxTokens, timeoutMs = 60_000, temperature = 0.4 }) {
      const body = JSON.stringify({
        model: config.model,
        messages: [{ role: "system", content: system }, ...messages],
        stream: true,
        temperature,
        max_tokens: maxTokens,
      });
      const headers = { "content-type": "application/json", "cf-aig-skip-cache": "true" };
      const res = await send(`${base}/chat/completions`, { method: "POST", headers, body }, route, timeoutMs);
      if (!res.body) throw new AiError("The model returned no stream.", true);
      yield* readSse(res.body);
    },

    async chat({ route, system, user, image, schema, cacheTtlSeconds, timeoutMs = 25_000, maxTokens = 1024, noCache }) {
      const body = JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: image
              ? [
                  { type: "text", text: user },
                  { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } },
                ]
              : user,
          },
        ],
        response_format: { type: "json_object" },
        temperature: 0.2,
        max_tokens: maxTokens,
      });
      const headers: Record<string, string> = {
        "content-type": "application/json",
        // Cloudflare AI Gateway caching; other providers ignore it.
        ...(cacheTtlSeconds && !noCache ? { "cf-aig-cache-ttl": String(cacheTtlSeconds) } : {}),
        ...(noCache ? { "cf-aig-skip-cache": "true" } : {}),
      };
      const res = await send(`${base}/chat/completions`, { method: "POST", headers, body }, route, timeoutMs);
      type Chunk = { type?: string; text?: string };
      const reply = (await res.json()) as { choices?: { message?: { content?: string | Chunk[] } }[] };
      const raw = reply.choices?.[0]?.message?.content;
      // Some providers (Mistral) may send content as chunks; only the text ones are the answer.
      const content = Array.isArray(raw) ? raw.filter((c) => c.type === "text").map((c) => c.text ?? "").join("") : raw;
      if (!content) throw new AiError("The model returned an empty reply.", true);
      const parsed = schema.safeParse(parseJson(content));
      if (!parsed.success) throw new AiError(`The model's reply didn't match the expected shape: ${parsed.error.message}`, true);
      return parsed.data;
    },
  };
}

/** Text to speech. One clip per word, made once (hard rule 9), so this is called rarely. */
export interface Tts {
  /** Which voice: part of the storage key, so a change of voice never serves the old clips. */
  readonly voice: string;
  speak(text: string): Promise<{ bytes: Uint8Array; mediaType: string }>;
}

export type MistralTtsConfig = {
  /** Mistral's `/v1/audio/speech`, through the AI Gateway's provider route when hosted. */
  url: string;
  apiKey: string;
  model: string;
  voice: string;
  /** Extra headers, e.g. `cf-aig-authorization` for an authenticated gateway. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
};

/** Mistral's speech API (Voxtral): JSON in, base64 MP3 back in `audio_data`. */
export function createMistralTts(config: MistralTtsConfig): Tts {
  const doFetch = config.fetch ?? fetch;
  return {
    voice: config.voice,
    async speak(text) {
      let res: Response;
      try {
        res = await doFetch(config.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
            "cf-aig-metadata": JSON.stringify({ route: "speak" }),
            ...config.headers,
          },
          body: JSON.stringify({ model: config.model, input: text, voice_id: config.voice, response_format: "mp3" }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        throw new AiError(`The voice didn't answer in time (${String(err)}).`, true);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new AiError(`The voice returned ${res.status}: ${detail}`, res.status >= 500 || res.status === 429);
      }
      const body = (await res.json()) as { audio_data?: string };
      if (!body.audio_data) throw new AiError("The voice returned no audio.", true);
      return { bytes: new Uint8Array(Buffer.from(body.audio_data, "base64")), mediaType: "audio/mpeg" };
    },
  };
}
