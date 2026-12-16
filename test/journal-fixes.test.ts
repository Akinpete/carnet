// Journal corrections, canvas Journal · B (2026-12-16): each fix carries its
// own kind and why, and Ask from the journal sees the whole page, read fresh
// for every message.
import { describe, expect, it } from "vitest";
import { MARKER } from "../src/server/services/ask.ts";
import { applyFixes, correctedLine, inReadingOrder } from "../src/server/services/journal.ts";
import type { AskChat, AskIndex } from "../src/shared/ask.ts";
import type { JournalLine } from "../src/shared/types.ts";
import type { StreamRequest } from "../src/server/ai.ts";
import { fakeAi, newLearner, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
const DATE = "2026-12-08";
const REPLY = `Because *se réveiller* is reflexive.\n${MARKER}\n{"title": "se réveiller", "blocks": [], "chips": []}`;

function model(seen: StreamRequest[] = []) {
  return fakeAi({}, {}, {}, {
    grade: (user) => {
      const { attempt } = JSON.parse(user) as { attempt: string };
      if (attempt === "Aujourdhui, je réveille fatigué.") {
        return {
          french: "Aujourd'hui, je me suis réveillé fatigué.",
          fixes: [
            { wrong: "Aujourdhui", right: "Aujourd'hui", kind: "spelling", why: "Aujourd'hui keeps its apostrophe." },
            { wrong: "je réveille", right: "je me suis réveillé", kind: "tense", why: "Se réveiller takes être in the past." },
            { wrong: "fatigué", right: "fatigué", kind: "mood", why: "" }, // no change: dropped
          ],
          explanation: "Se réveiller takes être in the past.",
          learn: [],
        };
      }
      if (attempt === "Je me suis couché tard.") {
        return {
          french: "Je me suis couché tard.",
          fixes: [],
          explanation: null,
          left: { english: "I remember still being awake at 2am.", french: "Je me souviens d'être encore réveillé à deux heures." },
          learn: [],
        };
      }
      if (attempt === "J'ai faim. Je mange.") {
        // The model wrongly lists as left out something the learner did write: ignored.
        return { french: "J'ai faim. Je mange.", fixes: [], explanation: null, left: { english: "I eat.", french: "Je mange." }, learn: [] };
      }
      if (attempt === "Les trains sont annulé.") {
        return {
          french: "Les trains ont été annulés.",
          fixes: [{ wrong: "sont annulé", right: "ont été annulés", kind: "not-a-kind" }],
          explanation: "A cancellation that happened takes the passé composé.",
          learn: [],
        };
      }
      return { french: attempt, fixes: [], explanation: null, learn: [] };
    },
  }, (req) => {
    seen.push(req);
    return REPLY;
  });
}

const add = async (me: Client, english: string, attempt: string) =>
  (await json<{ line: JournalLine }>(await me.call(`/journal/${DATE}/lines`, { body: { english, mode: "attempt", attempt } }))).line;

const page = (system: string) =>
  (JSON.parse(system.slice(system.lastIndexOf("<learner>") + 9, system.lastIndexOf("</learner>"))) as {
    journalPage: { date: string; lines: { english: string; wrote: string; corrected: string | null; fixes: { wrong: string; right: string; kind: string | null; why: string | null }[] }[] } | null;
  }).journalPage;

describe("journal fixes", () => {
  it("stores each fix with its kind and why, and never loses a fix to a bad kind or a missing why", async () => {
    const me = await newLearner(model());
    const line = await add(me, "Today I woke up tired.", "Aujourdhui, je réveille fatigué.");
    expect(line.correction?.fixes).toEqual([
      { wrong: "Aujourdhui", right: "Aujourd'hui", kind: "spelling", why: "Aujourd'hui keeps its apostrophe." },
      { wrong: "je réveille", right: "je me suis réveillé", kind: "tense", why: "Se réveiller takes être in the past." },
    ]);
    const other = await add(me, "The trains were cancelled.", "Les trains sont annulé.");
    expect(other.correction?.fixes).toEqual([{ wrong: "sont annulé", right: "ont été annulés", kind: null, why: null }]);
    expect(other.correction?.explanation).toBe("A cancellation that happened takes the passé composé.");
  });
});

describe("left out", () => {
  it("ends the corrected line with the French for what wasn't translated, and keeps it apart", async () => {
    const me = await newLearner(model());
    const line = await add(me, "I slept late. I remember still being awake at 2am.", "Je me suis couché tard.");
    expect(line.french).toBe("Je me suis couché tard. Je me souviens d'être encore réveillé à deux heures.");
    expect(line.correction).toMatchObject({
      fixes: [],
      left: { english: "I remember still being awake at 2am.", french: "Je me souviens d'être encore réveillé à deux heures." },
    });
    const index = await json<{ days: { date: string; fixes: number }[] }>(await me.call("/journal"));
    expect(index.days).toMatchObject([{ date: DATE, fixes: 1 }]);
  });

  it("ignores a 'left out' the attempt already says", async () => {
    const me = await newLearner(model());
    const line = await add(me, "I'm hungry. I eat.", "J'ai faim. Je mange.");
    expect(line.french).toBe("J'ai faim. Je mange.");
    expect(line.correction?.left).toBeNull();
  });
});

describe("ask from the journal", () => {
  it("needs a line on the page first", async () => {
    const me = await newLearner(model());
    const res = await me.call("/ask/chats", { body: { journalDate: DATE } });
    expect(res.status).toBe(409);
    expect(await json<{ error: { code: string } }>(res)).toMatchObject({ error: { code: "nothing_written" } });
  });

  it("opens one chat per page, reopened on a second tap, that says what it sees", async () => {
    const me = await newLearner(model());
    await add(me, "Today I woke up tired.", "Aujourdhui, je réveille fatigué.");
    const first = await me.call("/ask/chats", { body: { journalDate: DATE } });
    expect(first.status).toBe(201);
    const { id } = await json<{ id: string }>(first);
    const again = await me.call("/ask/chats", { body: { journalDate: DATE } });
    expect(again.status).toBe(200);
    expect(await json<{ id: string }>(again)).toEqual({ id });

    const chat = await json<AskChat>(await me.call(`/ask/chats/${id}`));
    expect(chat).toMatchObject({ origin: "journal", journalDate: DATE, title: "Your journal page", context: null, journal: { lines: 1, fixes: 2 } });
    expect(chat.starters).toEqual(["Go through my fixes", "Quiz me on my mistakes", "What should I practise?"]);
  });

  it("sends the whole page with each message, lines written after the chat began included", async () => {
    const seen: StreamRequest[] = [];
    const me = await newLearner(model(seen));
    await add(me, "Today I woke up tired.", "Aujourdhui, je réveille fatigué.");
    const { id } = await json<{ id: string }>(await me.call("/ask/chats", { body: { journalDate: DATE } }));
    await (await me.call(`/ask/chats/${id}/messages`, { body: { id: crypto.randomUUID(), text: "Why « je me suis réveillé »?" } })).text();

    const first = page(seen[0]!.system);
    expect(first?.date).toBe(DATE);
    expect(first?.lines).toMatchObject([
      {
        english: "Today I woke up tired.",
        wrote: "Aujourdhui, je réveille fatigué.",
        corrected: "Aujourd'hui, je me suis réveillé fatigué.",
        fixes: [{ wrong: "Aujourdhui", kind: "spelling" }, { wrong: "je réveille", right: "je me suis réveillé", why: "Se réveiller takes être in the past." }],
      },
    ]);

    await add(me, "I drank a coffee.", "J'ai bu un café.");
    await (await me.call(`/ask/chats/${id}/messages`, { body: { id: crypto.randomUUID(), text: "And the coffee line?" } })).text();
    const second = page(seen[1]!.system);
    expect(second?.lines.map((l) => l.english)).toEqual(["Today I woke up tired.", "I drank a coffee."]);
    expect(second?.lines[1]).toMatchObject({ wrote: "J'ai bu un café.", corrected: null, fixes: [] });

    const index = await json<AskIndex>(await me.call("/ask/chats"));
    expect(index.chats).toMatchObject([{ id, origin: "journal", journalDate: DATE }]);
  });

  it("keeps another learner's page out of reach", async () => {
    const owner = await newLearner(model());
    await add(owner, "Today I woke up tired.", "Aujourdhui, je réveille fatigué.");
    const other = await newLearner(model());
    const res = await other.call("/ask/chats", { body: { journalDate: DATE } });
    expect(res.status).toBe(409);
  });
});

describe("the corrected line is built from the fixes", () => {
  it("applies each fix to what was written, in order, whatever the model's own sentence said", () => {
    const fixes = [
      { wrong: "Aujourdhui", right: "Aujourd'hui" },
      { wrong: "je réveille", right: "je me suis réveillé" },
    ];
    expect(applyFixes("Aujourdhui, je réveille fatigué.", fixes)).toBe("Aujourd'hui, je me suis réveillé fatigué.");
    expect(applyFixes("Je me suis couché en retard.", [{ wrong: "en retard", right: "tard" }])).toBe("Je me suis couché tard.");
  });

  it("closes the gap a deleted word leaves", () => {
    expect(applyFixes("Je suis le allé.", [{ wrong: "le", right: "" }])).toBe("Je suis allé.");
  });

  it("numbers fixes in reading order even when the model lists them out of order", () => {
    const sorted = inReadingOrder("Aujourdhui, je réveille fatigué.", [
      { wrong: "je réveille", right: "je me suis réveillé" },
      { wrong: "Aujourdhui", right: "Aujourd'hui" },
    ]);
    expect(sorted.map((f) => f.wrong)).toEqual(["Aujourdhui", "je réveille"]);
  });
});

describe("which corrected sentence the line shows", () => {
  const attempt = "Hier, je ne fais rien.";
  it("the model's, when its fixes are all in it", () => {
    expect(correctedLine(attempt, "Hier, je n'ai rien fait.", [{ wrong: "ne fais rien", right: "n'ai rien fait" }])).toBe("Hier, je n'ai rien fait.");
  });
  it("the fixes applied, when the model forgot to apply them", () => {
    expect(correctedLine("Je me suis couché en retard.", "Je me suis couché en retard.", [{ wrong: "en retard", right: "tard" }])).toBe("Je me suis couché tard.");
  });
  it("the model's, over a fix too narrow to apply cleanly: right French before tidy marks", () => {
    expect(correctedLine(attempt, "Hier, je n'ai rien fait.", [{ wrong: "je ne fais", right: "je n'ai fait" }])).toBe("Hier, je n'ai rien fait.");
  });
  it("their words exactly, with nothing to fix", () => {
    expect(correctedLine("J'ai faim.", "J'ai très faim.", [])).toBe("J'ai faim.");
  });
});
