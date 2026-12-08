// M3: rung 3's other card: the learner's own sentence with the word missing.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { gradeLocally, type Card } from "../src/shared/cards.ts";
import { splitAtForm } from "../src/server/services/sessions.ts";
import type { AnswerResult, DumpDetail, DumpView, SessionView } from "../src/shared/types.ts";
import { extracted, fakeAi, newLearner, PATRON, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Fill = Extract<Card, { type: "fill" }>;

const TEXT = "Le patron m'a retrouvé une table près de la fenêtre.";

/** A learner whose words from TEXT are at rung 3, with an odd review count: the gap's turn. */
async function gapTurn() {
  const me = await newLearner(
    fakeAi({ patron: PATRON, retrouver: RETROUVER }, { [TEXT]: extracted({ form: "patron", lemma: "le patron", pos: "noun" }, { form: "retrouvé", lemma: "retrouver", pos: "verb" }) }),
  );
  const { dump } = await json<{ dump: DumpView }>(await me.call("/dumps", { body: { text: TEXT } }));
  const { dump: found } = await json<{ dump: DumpDetail }>(await me.call(`/dumps/${dump.id}`));
  await me.call(`/dumps/${dump.id}/commit`, { body: { wordIds: found.candidates.map((c) => c.wordId) } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  await env.DB.prepare("UPDATE user_words SET rung = 3, reps = 3, interval_days = 15 WHERE user_id = ?").bind(user.id).run();
  const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
  const card = session.cards.find((c) => c.type === "fill" && c.lemma === "retrouver") as Fill;
  return { me, session, card };
}

describe("fill the gap", () => {
  it("takes the gap's turn on an odd review count, cutting the sentence where the word was", async () => {
    const { card } = await gapTurn();
    expect(card).toMatchObject({
      type: "fill",
      rung: 3,
      before: "Le patron m'a ",
      after: " une table près de la fenêtre.",
      answer: "retrouvé",
      prompt: "Le patron m'a ___ une table près de la fenêtre.",
      translation: "to find again · to meet up with",
    });
  });

  it("passes the exact form, passes the dictionary form while holding the rung, fails the rest", async () => {
    const { me, session, card } = await gapTurn();
    const exact = await json<AnswerResult>(await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "Retrouvé" } }));
    expect(exact).toMatchObject({ correct: true, next: { rung: 4 } });

    const other = await gapTurn();
    const lemma = await json<AnswerResult>(await other.me.call(`/sessions/${other.session.id}/answer`, { body: { wordId: other.card.wordId, text: "retrouver" } }));
    expect(lemma).toMatchObject({ correct: true, formSlip: true, expected: "retrouvé", next: { rung: 3 } });
  });

  it("grades on the device the same way", () => {
    const card = { type: "fill", answer: "retrouvé", lemma: "retrouver" } as Fill;
    expect(gradeLocally(card, { text: "retrouve" })).toMatchObject({ correct: true, accentSlip: true });
    expect(gradeLocally(card, { text: "retrouver" })).toMatchObject({ correct: true, formSlip: true });
    expect(gradeLocally(card, { text: "rencontré" })).toMatchObject({ correct: false });
    const pronominal = { type: "fill", answer: "rendu compte", lemma: "se rendre compte" } as Fill;
    expect(gradeLocally(pronominal, { text: "se rendre compte" })).toMatchObject({ correct: true, formSlip: true });
  });

  it("cuts only where the word really is", () => {
    expect(splitAtForm("Actuellement, les trains reviennent.", "actuellement")).toEqual({ before: "", after: ", les trains reviennent.", answer: "Actuellement" });
    expect(splitAtForm("Il pleut.", "grève")).toBeNull();
  });
});
