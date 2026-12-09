// M5: the grammar curriculum. Stages taught only with the learner's own verbs,
// advanced by correct sentences, honest when the pool is short.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Card } from "../src/shared/cards.ts";
import type { AnswerResult, CurriculumView, SessionView } from "../src/shared/types.ts";
import { fakeAi, newLearner, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Inflection = Extract<Card, { type: "inflection" }>;

const verb = (lemma: string, translation: string) => ({ kind: "word", lemma, pos: "verb", gender: null, translation, gloss: null, usageNote: null, distractors: ["a", "b", "c"] });
const VERBS = { parler: verb("parler", "to speak"), chercher: verb("chercher", "to look for"), partir: verb("partir", "to leave") };

/** The model describes each sentence as whatever the test says it is. */
function model(seen: { tense: string; mistake?: string | null }) {
  return fakeAi(VERBS, {}, {}, {
    grade: (user) => {
      const { lemma } = JSON.parse(user) as { lemma: string; task: string };
      const subject = /with "([^"]+)"/.exec(JSON.parse(user).task)?.[1]?.split(" or ")[0] ?? "je";
      return { usesWord: true, subject, tense: seen.tense, meaningInSentence: lemma, sense: "correct", mixedUpWith: null, mistake: seen.mistake ?? null, explanation: null, corrected: null, example: null };
    },
    generate: (user) => {
      const { verbs } = JSON.parse(user) as { verbs: string[] };
      return { examples: verbs.map((v) => ({ lemma: v, fr: `Je ${v} souvent.`, form: v })) };
    },
  });
}

async function learner(seen: { tense: string; mistake?: string | null }, words: string[], rung = 3) {
  const me = await newLearner(model(seen));
  for (const w of words) await me.call("/dumps", { body: { text: w } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  await env.DB.prepare("UPDATE user_words SET rung = ?, reps = 2, interval_days = 6 WHERE user_id = ?").bind(rung, user.id).run();
  return { me, userId: user.id };
}

const drill = async (me: Client) => (await json<{ session: SessionView }>(await me.call("/sessions/grammar/start", { body: {} }))).session;
/** A sentence with the card's subject and the markers of its tense, as a learner might write it. */
function sentenceFor(c: Card): string {
  const k = c as Inflection;
  const pron = { je: "je", tu: "tu", "il/elle": "il", nous: "nous", vous: "vous", "ils/elles": "ils" }[k.person];
  if (k.tense === "futur_proche") return `${pron} vais ${k.lemma} demain`;
  if (k.tense === "passe_compose") return `${pron} ai ${k.lemma.replace(/er$/, "é")} hier`;
  return `${pron} ${k.lemma} souvent`;
}

const answer = (me: Client, s: SessionView, c: Card) =>
  me.call(`/sessions/${s.id}/answer`, { body: { wordId: c.wordId, text: sentenceFor(c), mode: "typed" } }).then((r) => json<AnswerResult>(r));

describe("the Grammar tab", () => {
  it("starts at stage 1 and says plainly when the pool can't teach it yet", async () => {
    const { me } = await learner({ tense: "présent" }, ["parler"], 1);
    const view = await json<CurriculumView>(await me.call("/curriculum"));
    expect(view).toMatchObject({ stage: 1, total: 7, current: { title: "Present tense, regular verbs", done: 0, needed: 15 }, drillable: false });
    expect(view.shortage?.message).toContain("Stage 1 needs 15 verbs you know to rung 3");
    expect(view.shortage?.message).toContain("1 more still climbing");
    expect(view.stages.map((s) => s.state)).toEqual(["current", "locked", "locked", "locked", "locked", "locked", "locked"]);
    expect((await me.call("/sessions/grammar/start", { body: {} })).status).toBe(409);
  });

  it("builds examples from the learner's own verbs, saying where each came from", async () => {
    const { me } = await learner({ tense: "présent" }, ["parler", "chercher"]);
    const view = await json<CurriculumView>(await me.call("/curriculum"));
    expect(view.drillable).toBe(true);
    expect(view.examples.map((e) => [e.lemma, e.origin]).sort()).toEqual([["chercher", "dump"], ["parler", "dump"]]);
  });
});

describe("grammar drills", () => {
  it("ask for the stage's tense with suitable verbs only, and leave schedules alone", async () => {
    const { me, userId } = await learner({ tense: "présent" }, ["parler", "chercher", "partir"]);
    const s = await drill(me);
    expect(s.slot).toBe("grammar");
    // Stage 1 is regular verbs in the present: partir is irregular, so it's left out.
    expect(s.cards.map((c) => (c as Inflection).lemma).sort()).toEqual(["chercher", "parler"]);
    expect(s.cards.every((c) => (c as Inflection).tense === "present")).toBe(true);
    const result = await answer(me, s, s.cards[0]!);
    expect(result).toMatchObject({ correct: true, practice: true });
    expect(await env.DB.prepare("SELECT stage, credits FROM curriculum_state WHERE user_id = ?").bind(userId).first()).toMatchObject({ stage: 1 });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM user_words WHERE user_id = ? AND interval_days != 6").bind(userId).first()).toEqual({ n: 0 });
  });

  it("take a credit away for a grammar mistake, never below zero", async () => {
    const { me, userId } = await learner({ tense: "passé composé" }, ["parler", "chercher"]);
    await env.DB.prepare("INSERT INTO curriculum_state (user_id, stage, credits, stage_started_at, updated_at) VALUES (?, 1, '{\"parler\":2}', 0, 0)").bind(userId).run();
    const s = await drill(me);
    for (const c of s.cards) await answer(me, s, c);
    const row = await env.DB.prepare("SELECT credits FROM curriculum_state WHERE user_id = ?").bind(userId).first<{ credits: string }>();
    expect(JSON.parse(row!.credits)).toEqual({ parler: 1, chercher: 0 });
  });

  it("open the next stage when the gate is met", async () => {
    const { me, userId } = await learner({ tense: "futur proche" }, ["parler", "chercher"]);
    await env.DB.prepare("INSERT INTO curriculum_state (user_id, stage, credits, stage_started_at, updated_at) VALUES (?, 3, '{\"all\":9}', 0, 0)").bind(userId).run();
    const s = await drill(me);
    expect((s.cards[0] as Inflection).tense).toBe("futur_proche");
    const result = await answer(me, s, s.cards[0]!);
    expect(result).toMatchObject({ correct: true, stageUp: true });
    const view = await json<CurriculumView>(await me.call("/curriculum"));
    expect(view).toMatchObject({ stage: 4, current: { title: "Passé composé with avoir", done: 0, needed: 15 } });
    expect(view.stages.slice(0, 4).map((x) => x.state)).toEqual(["done", "done", "done", "current"]);
  });
});
