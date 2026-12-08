// M3: a word's audio is made once, by whoever plays it first, then served
// from storage to everyone (hard rule 9). No voice, no audio, no crash.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { DumpView } from "../src/shared/types.ts";
import { FENETRE, fakeAi, fakeTts, GREVE, newLearner, OCCUPE, request } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

// Words are shared by everyone, so each test uses its own: a stored clip would carry over.
async function wordId(me: Awaited<ReturnType<typeof newLearner>>, text = "grève", lemma = "la grève") {
  const { dump } = await json<{ dump: DumpView }>(await me.call("/dumps", { body: { text } }));
  await me.call(`/dumps/${dump.id}`);
  const row = await env.DB.prepare("SELECT id FROM words WHERE lemma = ?").bind(lemma).first<{ id: string }>();
  if (!row) throw new Error("no word");
  return row.id;
}

describe("GET /audio/:wordId", () => {
  it("makes the clip once, stores it, and serves the stored one to the next learner", async () => {
    const tts = fakeTts();
    const first = await newLearner(fakeAi({ grève: GREVE }), "UTC", undefined, tts);
    const id = await wordId(first);

    const res = await first.call(`/audio/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(await res.text()).toBe("mp3:la grève");
    const row = await env.DB.prepare("SELECT audio_key FROM words WHERE id = ?").bind(id).first<{ audio_key: string }>();
    expect(row?.audio_key).toBe(`audio/test_voice/${id}.mp3`);

    const second = await newLearner(null, "UTC", undefined, tts);
    expect(await (await second.call(`/audio/${id}`)).text()).toBe("mp3:la grève");
    expect(tts.said).toEqual(["la grève"]); // one clip, ever
  });

  it("serves a stored clip even when no voice is configured, and otherwise says there's no audio", async () => {
    const me = await newLearner(fakeAi({ fenêtre: FENETRE }), "UTC", undefined, null);
    const id = await wordId(me, "fenêtre", "la fenêtre");
    const none = await me.call(`/audio/${id}`);
    expect(none.status).toBe(404);
    expect(await none.json()).toMatchObject({ error: { code: "audio_unavailable" } });

    await newLearner(null, "UTC", undefined, fakeTts()).then((other) => other.call(`/audio/${id}`));
    expect((await me.call(`/audio/${id}`)).status).toBe(200);
  });

  it("records nothing when the voice fails, so the next play tries again", async () => {
    const me = await newLearner(fakeAi({ occupé: OCCUPE }), "UTC", undefined, fakeTts(true));
    const id = await wordId(me, "occupé", "occupé");
    expect((await me.call(`/audio/${id}`)).status).toBe(503);
    expect(await env.DB.prepare("SELECT audio_key FROM words WHERE id = ?").bind(id).first()).toEqual({ audio_key: null });
  });

  it("is for signed-in learners only", async () => {
    expect((await request("/audio/wrd_anything", {}, null, undefined, fakeTts())).status).toBe(401);
  });
});
