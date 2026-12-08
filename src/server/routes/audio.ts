// A word's pronunciation (BACKEND.md: GET /audio/:wordId). Made once, by the
// first learner who plays it, stored, and served from storage to everyone
// after: audio is never regenerated (hard rule 9). No voice configured means
// no audio, never an error page (hard rule 10).
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { words } from "../../db/schema.sqlite.ts";
import { AiError } from "../ai.ts";
import type { AppEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";

/** A clip never changes for a word, so the phone can keep it (FRONTEND.md: 30 days). */
const CACHE = "private, max-age=2592000, immutable";

const mp3 = (body: BodyInit, contentType: string | null) =>
  new Response(body, { headers: { "content-type": contentType ?? "audio/mpeg", "cache-control": CACHE } });

/** Makes a clip, stores it under `key`, returns it. AiError becomes a 503; nothing is stored. */
async function speakAndStore(ctx: AppEnv["Variables"]["ctx"], id: string, text: string, key: string) {
  if (!ctx.tts) throw new AppError(404, "audio_unavailable", "Audio isn't set up on this server.");
  try {
    const clip = await ctx.tts.speak(text);
    await ctx.storage.put(key, clip.bytes, { contentType: clip.mediaType });
    return clip;
  } catch (err) {
    if (!(err instanceof AiError)) throw err;
    console.error("speech failed", id, err.message);
    throw new AppError(503, "audio_failed", "Couldn't make the audio just now.");
  }
}

export const audioRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  // The word's shared example sentence, for listening cards. Never the learner's own sentences:
  // those stay out of the voice service. The key is fixed, so it's made once for everyone.
  .get("/:wordId/example", async (c) => {
    const { ctx } = c.var;
    const word = await ctx.db
      .select({ id: words.id, example: words.example })
      .from(words)
      .where(eq(words.id, c.req.param("wordId")))
      .get();
    if (!word?.example) throw new AppError(404, "example_not_found", "That word has no example sentence yet.");
    if (!ctx.tts) throw new AppError(404, "audio_unavailable", "Audio isn't set up on this server.");
    const key = `audio/${ctx.tts.voice}/${word.id}-example.mp3`;
    const stored = await ctx.storage.get(key);
    if (stored) return mp3(stored.body, stored.contentType);
    const clip = await speakAndStore(ctx, word.id, word.example.fr, key);
    return mp3(new Uint8Array(clip.bytes), clip.mediaType);
  })
  .get("/:wordId", async (c) => {
  const { ctx } = c.var;
  const word = await ctx.db
    .select({ id: words.id, lemma: words.lemma, audioKey: words.audioKey })
    .from(words)
    .where(eq(words.id, c.req.param("wordId")))
    .get();
  if (!word) throw new AppError(404, "word_not_found", "There's no such word.");

  if (word.audioKey) {
    const stored = await ctx.storage.get(word.audioKey);
    if (stored) return mp3(stored.body, stored.contentType);
    // Recorded but gone from storage: the one case where it's made again.
    console.error("audio missing from storage", word.id, word.audioKey);
  }

  if (!ctx.tts) throw new AppError(404, "audio_unavailable", "Audio isn't set up on this server.");
  let clip: Awaited<ReturnType<NonNullable<typeof ctx.tts>["speak"]>>;
  try {
    clip = await ctx.tts.speak(word.lemma);
  } catch (err) {
    if (!(err instanceof AiError)) throw err;
    console.error("speech failed", word.id, err.message);
    throw new AppError(503, "audio_failed", "Couldn't make the audio just now.");
  }
  // The voice is in the key, so a change of voice never mixes clips.
  const key = word.audioKey ?? `audio/${ctx.tts.voice}/${word.id}.mp3`;
  await ctx.storage.put(key, clip.bytes, { contentType: clip.mediaType });
  if (!word.audioKey) {
    await ctx.db.update(words).set({ audioKey: key }).where(and(eq(words.id, word.id), isNull(words.audioKey)));
  }
  return mp3(new Uint8Array(clip.bytes), clip.mediaType);
});
