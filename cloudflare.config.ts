import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "carnet",
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint,
    // Assets first. Page navigations that match no file get index.html (the SPA);
    // any other request that matches no file (/api/*, or a JS chunk an old tab
    // asks for after a deploy) reaches the Worker, which answers 404 off /api.
    // No runWorkerFirst list: a list turns off the navigation check, and then a
    // missing chunk came back as index.html ("not a valid JavaScript MIME type").
    assets: {
      notFoundHandling: "single-page-application",
    },
    env: {
      DB: bindings.d1({ name: "carnet", id: "71d31d68-1292-43cd-9cf4-2452e44be56f" }),
      SESSIONS: bindings.kv(),
      // Private uploads (screenshots). Served only through the Worker, after an auth check.
      UPLOADS: bindings.r2({ name: "carnet-uploads" }),
      // scrypt N. 4096 (~7 ms CPU) fits the Workers free plan's 10 ms limit.
      // On Workers Paid, raise it to 16384: users are re-hashed on next login.
      PASSWORD_HASH_COST: bindings.text("4096"),
      // "closed" stops new accounts (owner, 2026-12-16); "open" lets them in again. Tests run open.
      SIGNUP: bindings.text("closed"),
      // Emails that can still sign up while it's closed: a secret, so addresses stay out of the repo.
      SIGNUP_ALLOWLIST: bindings.secret(),

      // Models, through an OpenAI-compatible gateway. Secrets are set with
      // `cf secret put` (production) or .dev.vars (local); when they're
      // missing, lookups degrade with a clear message instead of crashing.
      AI_GATEWAY_URL: bindings.secret(),
      AI_API_KEY: bindings.secret(),
      AI_GATEWAY_ID: bindings.text("carnet"),
      MODEL_CHAT: bindings.text("@cf/mistralai/mistral-small-3.1-24b-instruct"),
      MODEL_TRANSCRIBE: bindings.text("@cf/openai/whisper-large-v3-turbo"),
      // The voice (M3): Mistral's Voxtral through the gateway's Mistral route. Manon, chosen by ear.
      MISTRAL_API_KEY: bindings.secret(),
      TTS_URL: bindings.text("https://gateway.ai.cloudflare.com/v1/9ebc4fa7833606b683719ffe4716936b/carnet/mistral/v1/audio/speech"),
      MODEL_TTS: bindings.text("voxtral-mini-tts-3-0"),
      TTS_VOICE: bindings.text("voice_3137"),
      // The journal (M4): Mistral Medium, through the same gateway route. Better French where it matters most.
      JOURNAL_URL: bindings.text("https://gateway.ai.cloudflare.com/v1/9ebc4fa7833606b683719ffe4716936b/carnet/mistral/v1"),
      MODEL_JOURNAL: bindings.text("mistral-medium-latest"),
    },
  },
});
