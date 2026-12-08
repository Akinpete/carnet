import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createGatewayAi } from "./ai.ts";

function capture() {
  const seen: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    seen.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  }) as unknown as typeof globalThis.fetch;
  return { seen, ai: createGatewayAi({ baseUrl: "https://gw.example/v1", apiKey: "k", model: "m", fetch }) };
}

describe("createGatewayAi", () => {
  it("keeps personal text out of the gateway cache when asked (the journal)", async () => {
    const { seen, ai } = capture();
    await ai.chat({ route: "grade", system: "s", user: "my diary", schema: z.object({ ok: z.boolean() }), cacheTtlSeconds: 60, noCache: true });
    expect(seen[0]?.headers["cf-aig-skip-cache"]).toBe("true");
    expect(seen[0]?.headers["cf-aig-cache-ttl"]).toBeUndefined();
  });

  it("caches when asked, and always caps the reply length", async () => {
    const { seen, ai } = capture();
    await ai.chat({ route: "enrich", system: "s", user: "grève", schema: z.object({ ok: z.boolean() }), cacheTtlSeconds: 60 });
    expect(seen[0]?.headers["cf-aig-cache-ttl"]).toBe("60");
    expect(seen[0]?.headers["cf-aig-skip-cache"]).toBeUndefined();
    expect(seen[0]?.body.max_tokens).toBe(1024);
  });

  it("reads replies sent as chunks, keeping only the text", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: [{ type: "thinking", thinking: "…" }, { type: "text", text: '{"ok":true}' }] } }] }))) as unknown as typeof globalThis.fetch;
    const ai = createGatewayAi({ baseUrl: "https://gw.example/v1", apiKey: "k", model: "m", fetch });
    expect(await ai.chat({ route: "grade", system: "s", user: "u", schema: z.object({ ok: z.boolean() }) })).toEqual({ ok: true });
  });
});
