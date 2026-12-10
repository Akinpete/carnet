// Listening practice (M7): real speakers saying short sentences with words the
// learner reads on sight but has never passed by ear. Dictation first, then the
// words. Clips are shared by everyone, like `words`, and found once per word.
import { inArray } from "drizzle-orm";
import { clips } from "../../db/schema.sqlite.ts";
import type { Ctx, FoundClip } from "../ctx.ts";
import { newId } from "../ids.ts";

/** At most this many words go to the clip source per request (Workers allow 50 outbound fetches). */
export const MAX_SEARCHES = 3;
export const MAX_CLIPS = 8;
const NONE_TTL = 30 * 24 * 3600;
const noneKey = (wordId: string) => `noclips:${wordId}`;

/** Lowercase, no accents, straight apostrophes: for finding a word, never for marking accents. */
export const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/’/g, "'");

/** Words of a sentence, keeping hyphens inside them; elided l', j', qu' are words of their own. */
export const tokens = (s: string) => (s.match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []).filter(Boolean);

const ARTICLE = /^(le|la|les|l'|un|une|se|s')\s*/i;

/** The lemma without its article or reflexive pronoun ("la grève" → "grève", "se lever" → "lever"). */
export const bare = (lemma: string) => lemma.replace(/’/g, "'").replace(ARTICLE, "").trim();

function stemOf(lemma: string, pos: string) {
  const b = fold(bare(lemma));
  if (pos === "verb" && /(er|ir|re)$/.test(b)) return b.slice(0, -2);
  return b.replace(/(e|es|s|x)$/, "");
}

/** What to ask the source for: verbs by their stem, so a conjugated form matches too. */
export const searchTerm = (lemma: string, pos: string) => {
  const b = bare(lemma);
  if (b.includes(" ")) return b;
  return pos === "verb" && /(er|ir|re)$/.test(fold(b)) && b.length > 4 ? `${b.slice(0, -2)}*` : b;
};

/** The word as said in the sentence, or null if it isn't there in a form we can tell. */
export function formIn(text: string, lemma: string, pos: string): string | null {
  const b = fold(bare(lemma));
  const words = tokens(text);
  const exact = words.find((w) => fold(w) === b);
  if (exact) return exact;
  const stem = stemOf(lemma, pos);
  if (stem.length < 3) return null;
  return words.find((w) => fold(w).startsWith(stem) && fold(w).length - stem.length <= 5) ?? null;
}

export type ClipRow = typeof clips.$inferSelect;
type Wanted = { wordId: string; lemma: string; pos: string };

/** Clips for these words: the stored ones, plus a search for up to MAX_SEARCHES words that have none yet. */
export async function clipsFor(ctx: Ctx, wanted: Wanted[]): Promise<Map<string, ClipRow[]>> {
  const byWord = new Map<string, ClipRow[]>();
  if (wanted.length === 0) return byWord;
  const stored = await ctx.db
    .select()
    .from(clips)
    .where(inArray(clips.wordId, wanted.map((w) => w.wordId)))
    .all();
  for (const c of stored) byWord.set(c.wordId, [...(byWord.get(c.wordId) ?? []), c]);

  const missing: Wanted[] = [];
  for (const w of wanted) {
    if (missing.length >= MAX_SEARCHES) break;
    if (byWord.has(w.wordId)) continue;
    if (await ctx.kv.get(noneKey(w.wordId))) continue;
    missing.push(w);
  }
  // One after another: the source refuses bursts.
  const found: { w: Wanted; list: FoundClip[] | null }[] = [];
  for (const w of missing) {
    try {
      found.push({ w, list: await ctx.clips.search(searchTerm(w.lemma, w.pos)) });
    } catch (err) {
      // The source being down isn't "no clips": don't remember it.
      console.error("clip search failed", w.lemma, err);
      found.push({ w, list: null });
    }
  }
  const rows: ClipRow[] = [];
  for (const { w, list } of found) {
    if (list === null) continue;
    const usable = list.flatMap((f) => {
      const form = formIn(f.text, w.lemma, w.pos);
      return form ? [{ ...f, form }] : [];
    });
    if (usable.length === 0) {
      await ctx.kv.put(noneKey(w.wordId), "1", { ttlSeconds: NONE_TTL });
      continue;
    }
    const made = usable.map((f) => ({
      id: newId("clp"),
      wordId: w.wordId,
      source: ctx.clips.name,
      sentenceId: f.sentenceId,
      text: f.text,
      form: f.form,
      audioId: f.audioId,
      licence: f.licence,
      author: f.author,
      attributionUrl: f.attributionUrl,
      downloadUrl: f.downloadUrl,
      audioKey: null,
      createdAt: Date.now(),
    }));
    rows.push(...made);
    byWord.set(w.wordId, made);
  }
  if (rows.length > 0) await ctx.db.insert(clips).values(rows).onConflictDoNothing();
  return byWord;
}

export type Dictation = {
  /** The sentence, word by word, and whether each was in what the learner wrote. */
  words: { word: string; heard: boolean }[];
  /** The word the clip was picked for was written down (accents aside). */
  heard: boolean;
  /** Written, but with an accent missing or wrong. */
  accent: boolean;
};

/** Marks a dictation: word by word, accents forgiven for "heard" but pointed out. */
export function markDictation(sentence: string, typed: string, form: string): Dictation {
  const left = tokens(typed).map(fold);
  const words = tokens(sentence).map((word) => {
    const i = left.indexOf(fold(word));
    if (i >= 0) left.splice(i, 1);
    return { word, heard: i >= 0 };
  });
  const heard = tokens(typed).some((t) => fold(t) === fold(form));
  const accent = heard && !tokens(typed).some((t) => t.toLowerCase() === form.toLowerCase());
  return { words, heard, accent };
}
