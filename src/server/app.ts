// Platform-agnostic. Routes are chained so `hc<Api>` infers the client types.
import { skillRoutes } from "./routes/skills.ts";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./env.ts";
import { notFound, onError } from "./middleware/onError.ts";
import { askRoutes, askStream } from "./routes/ask.ts";
import { audioRoutes } from "./routes/audio.ts";
import { auth } from "./routes/auth.ts";
import { curriculumRoutes } from "./routes/curriculum.ts";
import { dumpRoutes } from "./routes/dumps.ts";
import { journalRoutes } from "./routes/journal.ts";
import { me } from "./routes/me.ts";
import { sessionRoutes } from "./routes/sessions.ts";
import { statsRoutes } from "./routes/stats.ts";
import { transcribeRoutes } from "./routes/transcribe.ts";

const api = new Hono<AppEnv>()
  .route("/auth", auth)
  .route("/me", me)
  .route("/dumps", dumpRoutes)
  .route("/sessions", sessionRoutes)
  .route("/transcribe", transcribeRoutes)
  .route("/audio", audioRoutes)
  .route("/stats", statsRoutes)
  .route("/journal", journalRoutes)
  .route("/curriculum", curriculumRoutes)
  .route("/ask", askStream)
  .route("/ask", askRoutes)
  .route("/skills", skillRoutes);

export const app = new Hono<AppEnv>()
  .use(requestId())
  .use(secureHeaders())
  .use(async (c, next) => {
    c.set("ctx", c.env.ctx);
    await next();
  })
  .route("/api", api);

app.onError(onError);
app.notFound(notFound);

export type Api = typeof api;
