import { describe, expect, it } from "vitest";
import { typeAccents } from "./journal.ts";

describe("typeAccents", () => {
  it("turns a vowel and a mark into the accented letter", () => {
    expect(typeAccents("caf'e")).toBe("caf'e"); // no vowel before the mark
    expect(typeAccents("cafe'")).toBe("café");
    expect(typeAccents("tre`s")).toBe("très");
    expect(typeAccents("a` la fe^te")).toBe("à la fête"); // the mark goes right after its vowel
    expect(typeAccents("ou` est-il, i^le")).toBe("où est-il, île");
    expect(typeAccents("E'te'")).toBe("Été");
  });

  it("leaves French elision and ordinary punctuation alone", () => {
    expect(typeAccents("l'eau, qu'il, j'ai, c'est, d'accord")).toBe("l'eau, qu'il, j'ai, c'est, d'accord");
    expect(typeAccents('il a dit "le" avec, et')).toBe('il a dit "le" avec, et');
  });
});
