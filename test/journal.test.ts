// M4: the journal. Attempt, hint and reveal; inline corrections; and the
// words a line shows the learner lacks go into the pool, first in line.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { JournalDay, JournalIndex, JournalLine, SessionView } from "../src/shared/types.ts";
import { fakeAi, newLearner, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

const SE_SOUVENIR = {
  kind: "word", lemma: "se souvenir", pos: "verb", gender: null, translation: "to remember",
  gloss: null, usageNote: null, distractors: ["to come back", "to suffer", "to arrive"],
};
const ESSAYER = { ...SE_SOUVENIR, lemma: "essayer", translation: "to try" };

function journalAi() {
  return fakeAi({ "se souvenir": SE_SOUVENIR, essayer: ESSAYER }, {}, {}, {
    grade: (user) => {
      const { attempt } = JSON.parse(user) as { attempt: string };
      if (attempt === "J'ai essayer de commander.") {
        return {
          french: "J'ai essayé de commander.",
          fixes: [{ wrong: "essayer", right: "essayé" }],
          explanation: "After ai, the verb is a participle.",
          learn: [{ lemma: "essayer", pos: "verb" }], // a form slip: must not be added
        };
      }
      if (attempt === "Le patron a rappelé mon nom.") {
        return {
          french: "Le patron s'est souvenu de mon nom.",
          fixes: [{ wrong: "a rappelé", right: "s'est souvenu de" }],
          explanation: "To remember is se souvenir de.",
          learn: [{ lemma: "se souvenir", pos: "verb" }],
        };
      }
      return { french: attempt, fixes: [], explanation: null, learn: [] };
    },
    generate: (user, system) => {
      const { english } = JSON.parse(user) as { english: string };
      if (system.includes("hint")) return { hint: `souvenir (remember) · passé composé, for: ${english}` };
      return { french: "Le patron s'est souvenu de mon nom.", learn: [{ lemma: "se souvenir", pos: "verb" }] };
    },
  });
}

const add = async (me: Client, date: string, body: Record<string, unknown>) => {
  const res = await me.call(`/journal/${date}/lines`, { body });
  return { status: res.status, line: (await json<{ line: JournalLine }>(res)).line };
};

describe("the journal", () => {
  it("keeps a right attempt as written, and corrects a wrong one in place, explaining the main fix", async () => {
    const me = await newLearner(journalAi());
    const right = await add(me, "2026-12-08", { english: "I found that café again.", mode: "attempt", attempt: "J'ai retrouvé ce café." });
    expect(right.status).toBe(201);
    expect(right.line).toMatchObject({ position: 0, french: "J'ai retrouvé ce café.", correction: { fixes: [], explanation: null, added: [] } });

    const wrong = await add(me, "2026-12-08", { english: "I tried to order.", mode: "attempt", attempt: "J'ai essayer de commander." });
    expect(wrong.line).toMatchObject({
      position: 1,
      french: "J'ai essayé de commander.",
      correction: { fixes: [{ wrong: "essayer", right: "essayé" }], explanation: "After ai, the verb is a participle.", added: [] },
    });
  });

  it("puts a word the learner lacked into their pool, from the journal, first among new words", async () => {
    const me = await newLearner(journalAi());
    const { line } = await add(me, "2026-12-08", { english: "The owner remembered my name.", mode: "attempt", attempt: "Le patron a rappelé mon nom." });
    expect(line.correction?.added).toMatchObject([{ lemma: "se souvenir", isNew: true }]);
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    expect(await env.DB.prepare("SELECT origin FROM user_words WHERE user_id = ?").bind(user.id).first()).toEqual({ origin: "journal" });
    const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    expect(session.cards.map((c) => c.wordId)).toContain(line.correction?.added[0]?.wordId);
  });

  it("gives a hint first, then corrects the attempt sent as an edit", async () => {
    const me = await newLearner(journalAi());
    const { line } = await add(me, "2026-12-08", { english: "The owner remembered my name.", mode: "hint" });
    expect(line).toMatchObject({ mode: "hint", french: null, hint: "souvenir (remember) · passé composé, for: The owner remembered my name." });
    const res = await me.call(`/journal/lines/${line.id}`, { method: "PATCH", body: { attempt: "Le patron a rappelé mon nom." } });
    const { line: corrected } = await json<{ line: JournalLine }>(res);
    expect(corrected).toMatchObject({ mode: "hint", french: "Le patron s'est souvenu de mon nom.", hint: line.hint });
  });

  it("reveals a translation, and lists the days written with their lines and fixes", async () => {
    const me = await newLearner(journalAi());
    const { line } = await add(me, "2026-12-07", { english: "The owner remembered my name.", mode: "reveal" });
    expect(line).toMatchObject({ mode: "reveal", attempt: null, french: "Le patron s'est souvenu de mon nom." });
    await add(me, "2026-12-08", { english: "I tried to order.", mode: "attempt", attempt: "J'ai essayer de commander." });
    const index = await json<JournalIndex>(await me.call("/journal"));
    expect(index.days).toEqual([
      { date: "2026-12-08", lines: 1, fixes: 1 },
      { date: "2026-12-07", lines: 1, fixes: 0 },
    ]);
    expect((await json<JournalDay>(await me.call("/journal/2026-12-07"))).lines).toHaveLength(1);
  });

  it("undoes a word it added, until the learner has reviewed it", async () => {
    const me = await newLearner(journalAi());
    const { line } = await add(me, "2026-12-08", { english: "The owner remembered my name.", mode: "attempt", attempt: "Le patron a rappelé mon nom." });
    const wordId = line.correction?.added[0]?.wordId;
    const res = await me.call(`/journal/lines/${line.id}/words/${wordId}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await json<{ line: JournalLine }>(res)).line.correction?.added).toEqual([]);
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    expect(await env.DB.prepare("SELECT count(*) AS n FROM user_words WHERE user_id = ?").bind(user.id).first()).toEqual({ n: 0 });
  });

  it("keeps other learners out of each other's days", async () => {
    const me = await newLearner(journalAi());
    await add(me, "2026-12-08", { english: "Private line.", mode: "attempt", attempt: "Une ligne privée." });
    const other = await newLearner(journalAi());
    expect((await json<JournalDay>(await other.call("/journal/2026-12-08"))).lines).toEqual([]);
    expect((await other.call("/journal/not-a-date")).status).toBe(400);
  });
});
