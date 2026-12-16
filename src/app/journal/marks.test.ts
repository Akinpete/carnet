import { describe, expect, it } from "vitest";
import { addOpened, askAbout, fixesOf, fixKey, loadOpened, markSegments, OPENED_MAX } from "./marks.ts";

const right = (f: { right: string }) => f.right;
const wrong = (f: { wrong: string }) => f.wrong;

describe("markSegments", () => {
  it("marks each fix's words in order, keeping the text around them", () => {
    const fixes = [
      { wrong: "Aujourdhui", right: "Aujourd'hui" },
      { wrong: "je réveille", right: "je me suis réveillé" },
    ];
    const { segments, unplaced } = markSegments("Aujourd'hui, je me suis réveillé fatigué.", fixes, right);
    expect(segments).toEqual([
      { text: "Aujourd'hui", fix: 0 },
      { text: ", ", fix: null },
      { text: "je me suis réveillé", fix: 1 },
      { text: " fatigué.", fix: null },
    ]);
    expect(unplaced).toEqual([]);
    expect(segments.map((s) => s.text).join("")).toBe("Aujourd'hui, je me suis réveillé fatigué.");
  });

  it("ignores case and keeps the text's own capitals", () => {
    const { segments } = markSegments("Les trains ont été annulés.", [{ wrong: "sont annulé", right: "ONT ÉTÉ ANNULÉS" }], right);
    expect(segments[1]).toEqual({ text: "ont été annulés", fix: 0 });
  });

  it("leaves a fix it can't find unplaced, and an empty right (a deletion) too", () => {
    const { segments, unplaced } = markSegments("Je suis allé.", [{ wrong: "le", right: "" }, { wrong: "x", right: "pas là" }, { wrong: "allé", right: "allé" }], right);
    expect(unplaced).toEqual([0, 1]);
    expect(segments).toEqual([
      { text: "Je suis ", fix: null },
      { text: "allé", fix: 2 },
      { text: ".", fix: null },
    ]);
  });

  it("never overlaps: a repeated word is found after the previous fix", () => {
    const { segments } = markSegments("le chat et le chien", [{ wrong: "a", right: "le" }, { wrong: "b", right: "le" }], right);
    expect(segments.filter((s) => s.fix !== null).map((s) => s.text)).toEqual(["le", "le"]);
    expect(segments.map((s) => s.text).join("")).toBe("le chat et le chien");
  });

  it("marks the wrong words in what was written", () => {
    const { segments } = markSegments("Aujourdhui, je réveille fatigué.", [{ wrong: "Aujourdhui", right: "Aujourd'hui" }, { wrong: "je réveille", right: "je me suis réveillé" }], wrong);
    expect(segments.filter((s) => s.fix !== null).map((s) => s.text)).toEqual(["Aujourdhui", "je réveille"]);
  });
});

describe("opened fixes", () => {
  it("keys a fix by line, place and words", () => {
    expect(fixKey("jrn_1", 0, { wrong: "je réveille", right: "x" })).toBe("jrn_1:0:je réveille");
  });

  it("adds once, newest last, and forgets the oldest past the cap", () => {
    expect(addOpened(["a"], "a")).toEqual(["a"]);
    const full = Array.from({ length: OPENED_MAX }, (_, i) => `k${i}`);
    const next = addOpened(full, "new");
    expect(next).toHaveLength(OPENED_MAX);
    expect(next[0]).toBe("k1");
    expect(next.at(-1)).toBe("new");
  });

  it("reads back nothing from a broken or missing store", () => {
    expect(loadOpened(null)).toEqual([]);
    expect(loadOpened({ getItem: () => "{not json" })).toEqual([]);
    expect(loadOpened({ getItem: () => JSON.stringify(["a", 3, "b"]) })).toEqual(["a", "b"]);
  });
});

describe("fixesOf", () => {
  it("puts what was left out after the fixes, marked on the French it added", () => {
    const c = { fixes: [{ wrong: "a", right: "b" }], explanation: null, added: [], left: { english: "I was tired.", french: "J'étais fatigué." } };
    const all = fixesOf(c);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ right: "J'étais fatigué.", leftOut: "I was tired." });
    const { segments, unplaced } = markSegments("x b y. J'étais fatigué.", all, (f) => f.right);
    expect(unplaced).toEqual([]);
    expect(segments.at(-1)).toEqual({ text: "J'étais fatigué.", fix: 1 });
    expect(askAbout(all[1]!)).toBe('How would I say "I was tired." in French?');
  });

  it("is just the fixes on lines without a left-out part, old ones included", () => {
    expect(fixesOf({ fixes: [], explanation: null, added: [] })).toEqual([]);
    expect(fixesOf(null)).toEqual([]);
  });
});
