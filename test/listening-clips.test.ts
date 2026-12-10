// M7: listening on real speakers. Words read on sight but never heard come
// first; clips are found once per word and shared; dictation is marked on the
// word the clip was picked for; the sentence stays hidden until answered.
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { ClipSource, FoundClip } from "../src/server/ctx.ts";
import { formIn, markDictation, searchTerm } from "../src/server/services/listening.ts";
import { isOpenLicence } from "../src/server/services/tatoeba.ts";
import type { ListeningAnswer, ListeningView } from "../src/shared/types.ts";
import { fakeAi, newLearner, RETROUVER, testClips } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
const quiet = testClips.current;
afterEach(() => {
  testClips.current = quiet;
});

const SENTENCE = "On se retrouve plus tard.";

function source(found: FoundClip[] = [clip()]) {
  const seen: string[] = [];
  const s: ClipSource = {
    name: "tatoeba",
    search: async (term) => {
      seen.push(term);
      return found;
    },
    audio: async () => ({ bytes: new TextEncoder().encode("mp3").buffer as ArrayBuffer, contentType: "audio/mpeg" }),
  };
  testClips.current = s;
  return seen;
}

function clip(text = SENTENCE): FoundClip {
  return { sentenceId: "1", text, audioId: "a1", licence: "CC BY 2.0 FR", author: "speaker", attributionUrl: null, downloadUrl: "https://api.tatoeba.org/v1/audio/a1/file" };
}

/** A learner whose word "retrouver" was read and passed, due today at rung 3. */
async function reader(passed = true) {
  const me = await newLearner(fakeAi({ retrouver: RETROUVER }));
  await me.call("/dumps", { body: { text: "retrouver" } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  const word = await env.DB.prepare("SELECT word_id AS id FROM user_words WHERE user_id = ?").bind(user.id).first<{ id: string }>();
  await env.DB.prepare("UPDATE user_words SET rung = 3, due_on = '2000-01-01' WHERE user_id = ?").bind(user.id).run();
  if (passed)
    await env.DB.prepare("INSERT INTO reviews (id, user_id, word_id, rung, grade, card_type, skill, created_at) VALUES (?, ?, ?, 3, 3, 'comprehension', 'reading', 1)")
      .bind(`rev_${crypto.randomUUID()}`, user.id, word!.id)
      .run();
  return { me, userId: user.id, wordId: word!.id };
}

describe("listening practice", () => {
  it("picks a recording for a word read but never heard, and hides the sentence", async () => {
    const seen = source();
    const { me, wordId } = await reader();
    const res = await me.call("/skills/listening", { method: "POST" });
    expect(res.status).toBe(200);
    const view = await json<ListeningView>(res);
    expect(view.clips).toHaveLength(1);
    expect(view.clips[0]).toMatchObject({ wordId, lemma: "retrouver", reason: "never_heard", licence: "CC BY 2.0 FR", words: 5 });
    expect(JSON.stringify(view)).not.toContain("plus tard");
    expect(seen).toEqual(["retrouv*"]);
    // Found once, shared after: a second practice doesn't search again.
    await me.call("/skills/listening", { method: "POST" });
    expect(seen).toHaveLength(1);
  });

  it("marks the dictation on the word, counts it when due, and writes a listening review", async () => {
    source();
    const { me, userId, wordId } = await reader();
    const view = await json<ListeningView>(await me.call("/skills/listening", { method: "POST" }));
    const res = await me.call(`/skills/listening/${view.sessionId}/answer`, { body: { wordId, text: "on se retrouve plus tôt" } });
    expect(res.status).toBe(200);
    const answer = await json<ListeningAnswer>(res);
    expect(answer).toMatchObject({ sentence: SENTENCE, form: "retrouve", heard: true, accent: false, revealed: false, practice: false });
    expect(answer.words.filter((w) => !w.heard).map((w) => w.word)).toEqual(["tard"]);
    const review = await env.DB.prepare("SELECT grade, card_type, skill FROM reviews WHERE user_id = ? AND skill = 'listening'").bind(userId).first();
    expect(review).toMatchObject({ grade: 3, card_type: "listening", skill: "listening" });
    expect((await me.call(`/skills/listening/${view.sessionId}/answer`, { body: { wordId, text: "x" } })).status).toBe(409);
  });

  it("keeps a word where it is when it was only heard once revealed", async () => {
    source();
    const { me, userId, wordId } = await reader();
    const view = await json<ListeningView>(await me.call("/skills/listening", { method: "POST" }));
    for (let i = 0; i < 3; i++) await me.call(`/skills/listening/${view.sessionId}/reveal`, { body: { wordId } });
    const answer = await json<ListeningAnswer>(await me.call(`/skills/listening/${view.sessionId}/answer`, { body: { wordId, text: "On se retrouve" } }));
    expect(answer.revealed).toBe(true);
    const review = await env.DB.prepare("SELECT grade FROM reviews WHERE user_id = ? AND skill = 'listening'").bind(userId).first();
    expect(review).toMatchObject({ grade: 1 });
  });

  it("serves the recording from storage after the first play", async () => {
    source();
    const { me } = await reader();
    const view = await json<ListeningView>(await me.call("/skills/listening", { method: "POST" }));
    const first = await me.call(`/skills/clips/${view.clips[0]!.clipId}/audio`);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("mp3");
    testClips.current = { ...testClips.current, audio: async () => Promise.reject(new Error("fetched twice")) };
    const again = await me.call(`/skills/clips/${view.clips[0]!.clipId}/audio`);
    expect(await again.text()).toBe("mp3");
  });

  it("says so when there's nothing read yet, or no recording", async () => {
    source([]);
    await env.DB.prepare("DELETE FROM clips").run(); // clips are shared: earlier tests stored some
    const none = await reader(false);
    expect(await json(await none.me.call("/skills/listening", { method: "POST" }))).toMatchObject({ error: { code: "nothing_for_skill" } });
    const some = await reader();
    expect(await json(await some.me.call("/skills/listening", { method: "POST" }))).toMatchObject({ error: { code: "no_clips" } });
  });
});

describe("clip helpers", () => {
  it("finds the word as said", () => {
    expect(formIn("Tom a retrouvé les clés.", "retrouver", "verb")).toBe("retrouvé");
    expect(formIn("Il y a une grève demain.", "la grève", "noun")).toBe("grève");
    expect(formIn("Il pleut.", "retrouver", "verb")).toBeNull();
    expect(searchTerm("la grève", "noun")).toBe("grève");
  });

  it("keeps only open licences", () => {
    expect(["CC BY 2.0 FR", "CC0 1.0", "CC BY-SA 4.0", "CC BY-NC 4.0", "CC BY-ND 4.0", ""].map(isOpenLicence)).toEqual([true, true, true, false, false, false]);
  });

  it("forgives accents for the word but says so", () => {
    expect(markDictation("Il est arrivé.", "il est arrive", "arrivé")).toMatchObject({ heard: true, accent: true });
  });
});
