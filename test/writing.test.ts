// M7: writing tasks. The kind of text comes from the catalogue and the grammar
// stage; the tenses it may ask for are capped at the stage; length is counted
// in code; the draft is never a review.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { WritingCheck, WritingTask } from "../src/shared/types.ts";
import { countWords, bandState } from "../src/shared/formats.ts";
import { fakeAi, newLearner, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

function model(seen: { task?: string; check?: string } = {}) {
  return fakeAi({ retrouver: RETROUVER }, {}, {}, {
    generate: (user, system) => {
      if (!system.includes("writing task")) throw new Error("unexpected");
      seen.task = user;
      return { prompt: "Racontez votre dernier voyage en train à votre amie Léa.", addressee: "votre amie Léa", use: ["retrouver", "licorne"] };
    },
    grade: (user, system) => {
      if (!system.includes("DELF examiner")) throw new Error("unexpected");
      seen.check = user;
      return {
        criteria: [
          { id: "events", met: true, note: null },
          { id: "past", met: true, note: null },
          { id: "opinion", met: false, note: "You haven't said what you thought of it." },
        ],
        fix: { wrong: "sont arrivée", right: "sont arrivées", explanation: "With être, the participle agrees with the subject." },
      };
    },
  });
}

async function atStage(stage: number, seen: { task?: string; check?: string } = {}) {
  const me = await newLearner(model(seen));
  await me.call("/dumps", { body: { text: "retrouver" } });
  await env.DB.prepare("UPDATE user_words SET rung = 3").run();
  if (stage > 1) {
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    await env.DB.prepare("INSERT INTO curriculum_state (user_id, stage, credits, stage_started_at, updated_at) VALUES (?, ?, '{}', 0, 0)")
      .bind(user.id, stage)
      .run();
  }
  return me;
}

describe("writing tasks", () => {
  it("caps the tenses at the grammar stage and shows the rest greyed", async () => {
    const seen: { task?: string } = {};
    const me = await atStage(4, seen);
    const res = await me.call("/skills/writing/task", { body: { formatId: "raconter" } });
    expect(res.status).toBe(200);
    const task = await json<WritingTask>(res);
    expect(task).toMatchObject({ formatId: "raconter", tenses: ["passe_compose"], lockedTenses: ["imparfait"], addressee: "votre amie Léa" });
    expect(task.use).toEqual(["retrouver"]); // a word not in the pool is dropped
    expect(JSON.parse(seen.task!).tenses).toEqual(["passé composé"]);
  });

  it("keeps later formats locked and earlier ones open", async () => {
    const me = await atStage(4);
    expect((await me.call("/skills/writing/task", { body: { formatId: "forum" } })).status).toBe(409);
    expect((await me.call("/skills/writing/task", { body: { formatId: "carte-postale" } })).status).toBe(200);
    expect((await me.call("/skills/writing/task", { body: { formatId: "sonnet" } })).status).toBe(404);
  });

  it("checks a draft against the format, counting length itself, and writes no review", async () => {
    const seen: { check?: string } = {};
    const me = await atStage(4, seen);
    const task = await json<WritingTask>(await me.call("/skills/writing/task", { body: { formatId: "raconter" } }));
    const draft = "Ce matin, il y a eu une grève. Beaucoup de personnes sont arrivée en retard au travail.";
    const res = await me.call(`/skills/writing/${task.id}/check`, { body: { text: draft } });
    expect(res.status).toBe(200);
    const check = await json<WritingCheck>(res);
    expect(check.words).toBe(countWords(draft));
    expect(check.criteria.map((c) => [c.id, c.met])).toEqual([
      ["events", true],
      ["past", true],
      ["opinion", false],
      ["length", false],
    ]);
    expect(check.criteria.at(-1)?.note).toBe(`Under 60 words: ${60 - check.words} more.`);
    expect(check.fix).toMatchObject({ wrong: "sont arrivée", right: "sont arrivées" });
    // The draft goes to the model as data, inside its own tag.
    expect(seen.check).toContain(`<draft>\n${draft}\n</draft>`);
    const reviews = await env.DB.prepare("SELECT count(*) AS n FROM reviews").first<{ n: number }>();
    expect(reviews?.n).toBe(0);
  });

  it("refuses someone else's task", async () => {
    const me = await atStage(4);
    const task = await json<WritingTask>(await me.call("/skills/writing/task", { body: { formatId: "raconter" } }));
    const other = await newLearner(model());
    expect((await other.call(`/skills/writing/${task.id}/check`, { body: { text: "Bonjour." } })).status).toBe(404);
  });
});

describe("the catalogue", () => {
  it("counts words the way the exams do", () => {
    expect(countWords("J'ai retrouvé l'ami de Léa.")).toBe(7);
    expect(countWords("  ")).toBe(0);
  });

  it("places bands by stage", () => {
    expect([1, 3, 4, 5, 6].map((s) => bandState("A2", s))).toEqual(["locked", "locked", "current", "current", "behind"]);
  });
});
