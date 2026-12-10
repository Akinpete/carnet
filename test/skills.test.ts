// M7: skill sessions (due words first and counted, the rest practice) and the
// read-out, counted from answers with the denominator spelled out.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AnswerResult, SessionView, SkillsView } from "../src/shared/types.ts";
import { fakeAi, GREVE, newLearner, PATRON, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

const observe = {
  usesWord: true,
  meaningInSentence: "to find again",
  sense: "correct",
  mixedUpWith: null,
  mistake: null,
  explanation: null,
  corrected: null,
  example: null,
};

async function learner() {
  const ai = fakeAi({ retrouver: RETROUVER, "la grève": GREVE, "le patron": PATRON }, {}, {}, { grade: () => observe });
  const me = await newLearner(ai);
  for (const text of ["retrouver", "la grève", "le patron"]) await me.call("/dumps", { body: { text } });
  return me;
}

const lemmaRung = (lemma: string, rung: number, dueOn = "2000-01-01") =>
  env.DB.prepare(
    "UPDATE user_words SET rung = ?, reps = 3, interval_days = 15, due_on = ? WHERE word_id = (SELECT id FROM words WHERE lemma = ?)",
  )
    .bind(rung, dueOn, lemma)
    .run();

const startSkill = (me: Awaited<ReturnType<typeof learner>>, skill: string) => me.call(`/sessions/skill/${skill}/start`, { body: {} });

describe("skill sessions", () => {
  it("takes due words first and counts them, then words not due as practice", async () => {
    const me = await learner();
    await lemmaRung("retrouver", 4);
    await lemmaRung("le patron", 4, "2999-01-01");
    await lemmaRung("grève", 1);

    const res = await startSkill(me, "speaking");
    expect(res.status).toBe(200);
    const { session } = await json<{ session: SessionView }>(res);
    expect(session).toMatchObject({ slot: "skill", skill: "speaking" });
    // grève is at rung 1: a filter never promotes it to a speaking card.
    expect(session.cards.map((c) => [c.type, c.practice ?? false])).toEqual([
      ["production", false],
      ["production", true],
    ]);

    const [due, spare] = session.cards;
    const counted = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: due!.wordId, text: "J'ai retrouvé mes clés", mode: "spoken" } }),
    );
    expect(counted).toMatchObject({ correct: true, next: { rung: 5 } });
    expect(counted.practice).toBeUndefined();

    const practised = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: spare!.wordId, text: "Le patron est gentil", mode: "typed" } }),
    );
    expect(practised).toMatchObject({ correct: true, practice: true, next: { rung: 4, intervalDays: 15, dueOn: "2999-01-01" } });

    const rows = await env.DB.prepare("SELECT card_type, skill, answer_mode FROM reviews WHERE session_id = ? ORDER BY created_at")
      .bind(session.id)
      .all();
    expect(rows.results).toEqual([
      { card_type: "production", skill: "speaking", answer_mode: "spoken" },
      { card_type: "production", skill: "writing", answer_mode: "typed" }, // typed in a speaking session: it was writing
    ]);
  });

  it("keeps every skill session of the day, and says why when a skill has nothing", async () => {
    const me = await learner();
    await lemmaRung("grève", 1);
    const first = await startSkill(me, "reading");
    const second = await startSkill(me, "reading");
    expect([first.status, second.status]).toEqual([200, 200]);
    const a = (await json<{ session: SessionView }>(first)).session;
    const b = (await json<{ session: SessionView }>(second)).session;
    expect(a.id).not.toBe(b.id);
    expect(a.cards.every((c) => c.type === "recognition")).toBe(true);

    const none = await startSkill(me, "speaking");
    expect(none.status).toBe(409);
    expect(await json<{ error: { code: string; message: string } }>(none)).toMatchObject({
      error: { code: "nothing_for_skill", message: expect.stringContaining("rung 4") },
    });
    expect((await startSkill(me, "dancing")).status).toBe(400);
  });

  it("never takes words from a scheduled session that's still open", async () => {
    const me = await learner();
    await lemmaRung("retrouver", 4);
    await lemmaRung("le patron", 4);
    await me.call("/sessions/morning/start", { body: {} });
    const res = await startSkill(me, "speaking");
    // Both rung 4 words sit in the open morning session.
    expect(res.status).toBe(409);
  });

  it("still allows only one of each scheduled slot a day", async () => {
    const me = await learner();
    const one = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    const again = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    expect(again.session.id).toBe(one.session.id);
    expect((await me.call("/sessions/skill/start", { body: {} })).status).toBe(400); // only through /skill/:skill/start
  });
});

describe("the read-out", () => {
  it("counts passed words of what each skill can test, weakest first, with no letter", async () => {
    const me = await learner();
    await lemmaRung("retrouver", 4);
    await lemmaRung("le patron", 4);
    await lemmaRung("grève", 1);
    const { session } = await json<{ session: SessionView }>(await startSkill(me, "speaking"));
    const card = session.cards.find((c) => c.type === "production")!;
    await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "J'ai retrouvé mes clés", mode: "spoken" } });

    const view = await json<SkillsView>(await me.call("/skills"));
    expect(view.answers).toBe(1);
    const speaking = view.skills.find((s) => s.skill === "speaking")!;
    // retrouver passed and moved on to rung 5; le patron, at rung 4, has never been said aloud.
    expect(speaking).toMatchObject({ passed: 1, of: 2, denominator: "rung 4 and up, spoken", holdingMore: 0 });
    expect(speaking.reason).toBe("Your strongest. One of them has never been produced out loud at all.");
    expect(speaking.holding).toEqual(["le patron"]);
    expect(speaking.lastThree).toEqual([{ text: "J'ai retrouvé mes clés", verdict: "PASSED" }]);
    expect(view.skills.find((s) => s.skill === "listening")).toMatchObject({ passed: 0, of: 0 });
    // Weakest first, nothing-to-measure last.
    expect(view.skills.at(-1)?.of).toBe(0);
    expect(JSON.stringify(view)).not.toMatch(/\b[AB][12]\b/);
  });

  it("finds the skill of answers recorded before M7 from their session's cards", async () => {
    const me = await learner();
    await lemmaRung("grève", 1);
    const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    const card = session.cards.find((c) => c.type === "recognition" && c.prompt === "la grève")!;
    if (card.type !== "recognition") throw new Error("expected recognition");
    await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, choice: card.answerIndex } });
    // As an answer from before M7 looked.
    await env.DB.prepare("UPDATE reviews SET card_type = NULL, skill = NULL").run();
    const reading = (await json<SkillsView>(await me.call("/skills"))).skills.find((s) => s.skill === "reading")!;
    expect(reading).toMatchObject({ passed: 1, of: 3 });
  });
});

describe("skills, other kinds", () => {
  it("writes a recall card in a writing session for a rung 2 word", async () => {
    const me = await learner();
    await lemmaRung("le patron", 2);
    const { session } = await json<{ session: SessionView }>(await startSkill(me, "writing"));
    expect(session.cards.map((c) => c.type)).toContain("recall");
    expect(session.cards.every((c) => c.type !== "recognition")).toBe(true);
  });

  it("reports minutes for what a session could hold", async () => {
    const me = await learner();
    const view = await json<SkillsView>(await me.call("/skills"));
    const reading = view.skills.find((s) => s.skill === "reading")!;
    expect(reading.cards).toBe(3);
    expect(reading.minutes).toBe(2);
  });

  it("is an M7 thing only for signed-in learners", async () => {
    const ai = fakeAi({ "la grève": GREVE });
    void ai;
    const { request } = await import("./helpers.ts");
    expect((await request("/skills")).status).toBe(401);
  });
});

void RETROUVER;
