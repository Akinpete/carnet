import { describe, expect, it } from "vitest";
import { isChunkError, reloadOnce } from "./staleBuild.ts";

describe("isChunkError", () => {
  it("knows each browser's way of saying a chunk failed", () => {
    for (const message of [
      "Failed to fetch dynamically imported module: https://carnet.example/assets/Journal-abc.js", // Chrome
      "error loading dynamically imported module: https://carnet.example/assets/Journal-abc.js", // Firefox
      "Importing a module script failed.", // Safari
      "'text/html' is not a valid JavaScript MIME type.", // Safari, when index.html came back
      "Unable to preload CSS for /assets/Journal-abc.css", // Vite
    ]) {
      expect(isChunkError(new TypeError(message))).toBe(true);
    }
  });

  it("leaves other errors to the error screen", () => {
    expect(isChunkError(new TypeError("Cannot read properties of undefined (reading 'lines')"))).toBe(false);
    expect(isChunkError(null)).toBe(false);
    expect(isChunkError({ status: 404 })).toBe(false);
  });
});

describe("reloadOnce", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };

  it("reloads the first time and never again in the same tab", () => {
    const s = store();
    let reloads = 0;
    expect(reloadOnce(s, () => reloads++)).toBe(true);
    expect(reloadOnce(s, () => reloads++)).toBe(false);
    expect(reloads).toBe(1);
  });

  it("does nothing without session storage", () => {
    let reloads = 0;
    expect(reloadOnce(null, () => reloads++)).toBe(false);
    expect(reloads).toBe(0);
  });
});
