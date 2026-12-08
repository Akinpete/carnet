// M3: rung 3 by ear. The sentence is the word's shared example (never the
// learner's own sentence), spoken once for everyone and graded on meaning.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Card } from "../src/shared/cards.ts";
import type { AnswerResult, DumpDetail, DumpView, SessionView } from "../src/shared/types.ts";
import { extracted, fakeAi, fakeTts, newLearner, PATRON, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Listening = Extract<Card, { type: "listening" }>;

const MINE = "Le patron m'a retrouvé une table près de la fenêtre.";
const EXAMPLE = "On s'est retrouvés devant la gare à midi.";

async function listeningTurn() {
  const tts = fakeTts();
  const ai = fakeAi(
    { patron: PATRON, retrouver: RETROUVER },
    { [MINE]: extracted({ form: "patron", lemma: "le patron", pos: "noun" }, { form: "retrouvé", lemma: "retrouver", pos: "verb" }) },
    {},
    {
      generate: (user) => ({
        examples: user.split("\n").map((line) => ({ lemma: line.split(" (")[0], fr: line.startsWith("retrouver") ? EXAMPLE : "Le patron est sympa.", form: line.startsWith("retrouver") ? "retrouvés" : "patron" })),
      }),
      grade: (user) => {
        const { answer } = JSON.parse(user) as { answer: string };
        return answer === "we met up at the station at noon"
          ? { verdict: "right", errorKind: null, mixedUpWith: null, meaning: "met up", explanation: null }
          : { verdict: "wrong", errorKind: "forgot", mixedUpWith: null, meaning: "met up", explanation: "Retrouvés here is meeting up." };
      },
    },
  );
  const me = await newLearner(ai, "UTC", undefined, tts);
  const { dump } = await json<{ dump: DumpView }>(await me.call("/dumps", { body: { text: MINE } }));
  const { dump: found } = await json<{ dump: DumpDetail }>(await me.call(`/dumps/${dump.id}`));
  await me.call(`/dumps/${dump.id}/commit`, { body: { wordIds: found.candidates.map((c) => c.wordId) } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  // reps 4: 4 % 3 = 1, listening's turn.
  await env.DB.prepare("UPDATE user_words SET rung = 3, reps = 4, interval_days = 15 WHERE user_id = ?").bind(user.id).run();
  const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
  const card = session.cards.find((c) => c.type === "listening" && c.lemma === "retrouver") as Listening;
  return { me, tts, ai, session, card };
}

describe("listening cards", () => {
  it("use the word's shared example, made for the purpose, even when the learner has a sentence of their own", async () => {
    const { card, ai } = await listeningTurn();
    expect(card).toMatchObject({ type: "listening", rung: 3, prompt: EXAMPLE, form: "retrouvés", lemma: "retrouver" });
    expect(ai.routes).toContain("generate");
  });

  it("speak the example once for everyone, and never the learner's own sentence", async () => {
    const { me, tts, card } = await listeningTurn();
    const first = await me.call(`/audio/${card.wordId}/example`);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe(`mp3:${EXAMPLE}`);
    await me.call(`/audio/${card.wordId}/example`);
    expect(tts.said.filter((t) => t === EXAMPLE)).toHaveLength(1);
    expect(tts.said.join(" ")).not.toContain("Le patron m'a");
  });

  it("grade what the learner understood, by meaning", async () => {
    const { me, session, card } = await listeningTurn();
    const right = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "we met up at the station at noon" } }),
    );
    expect(right).toMatchObject({ correct: true, next: { rung: 4 } });
  });

  it("say there's no example when a word has none", async () => {
    const { me } = await listeningTurn();
    expect((await me.call("/audio/wrd_unknown/example")).status).toBe(404);
  });
});
