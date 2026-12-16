import { describe, expect, it } from "vitest";
import { indexOfWords } from "./words.ts";

describe("indexOfWords", () => {
  it("finds whole words only", () => {
    expect(indexOfWords("Je me suis couché en retard.", "tard")).toBe(-1);
    expect(indexOfWords("Je me suis couché tard.", "tard")).toBe(18);
    expect(indexOfWords("le chat et le chien", "le", 1)).toBe(11);
  });
  it("treats apostrophes and punctuation as boundaries", () => {
    expect(indexOfWords("J'ai bu l'eau.", "eau")).toBe(10);
    expect(indexOfWords("Aujourd'hui, je pars.", "Aujourd'hui")).toBe(0);
    expect(indexOfWords("Il a dit « oui ».", "« oui »")).toBe(9);
  });
  it("ignores case and never finds nothing", () => {
    expect(indexOfWords("Les trains ont été annulés.", "ONT ÉTÉ")).toBe(11);
    expect(indexOfWords("abc", "")).toBe(-1);
  });
});
