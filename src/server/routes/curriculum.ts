// The Grammar tab (M5; canvas Curriculum.dc.html): where the learner is in the
// sequence, examples from their own verbs, and an honest note when the pool
// can't support a stage yet.
import { Hono } from "hono";
import { gateProgress, LAST_STAGE, STAGES, stageById } from "../../shared/curriculum.ts";
import type { CurriculumView, DrillKind, TransformCheck } from "../../shared/types.ts";
import type { AppEnv } from "../env.ts";
import { requireAuth } from "../middleware/auth.ts";
import { z } from "zod";
import { AiError } from "../ai.ts";
import { AppError } from "../errors.ts";
import { rateLimitByUser } from "../middleware/rateLimit.ts";
import { curriculumOf, examplesFor, shortageFor, stageVerbs } from "../services/curriculum.ts";
import { buildDrill, DrillUnavailable, drillStatus, TRANSFORM_SYSTEM, transformReply } from "../services/drills.ts";
import { validate } from "../validate.ts";

const KINDS: readonly DrillKind[] = ["gender", "transform", "mistakes", "collocations"];

const transformBody = z.object({
  sentence: z.string().trim().min(1).max(400),
  change: z.enum(["negative", "question", "vous", "tu"]),
  answer: z.string().trim().min(1, { error: "Write the new sentence." }).max(400),
});

export const curriculumRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  // An add-on drill (M5): cards from the learner's own material. Nothing is stored.
  .get("/drills/:kind", rateLimitByUser("drills", 200, 24 * 60 * 60), async (c) => {
    const { ctx, user } = c.var;
    const kind = c.req.param("kind") as DrillKind;
    if (!KINDS.includes(kind)) throw new AppError(404, "drill_not_found", "There's no such drill.");
    try {
      return c.json({ kind, cards: await buildDrill(ctx, user.id, kind) }, 200);
    } catch (err) {
      if (err instanceof DrillUnavailable) {
        const note = (await drillStatus(ctx.db, user.id)).find((d) => d.kind === kind)?.note ?? "";
        throw new AppError(409, "drill_unavailable", note || "Your pool doesn't have material for this drill yet.");
      }
      if (err instanceof AiError) throw new AppError(503, "drill_failed", "Couldn't build that drill just now. Try again.");
      throw err;
    }
  })
  // Transforms have more than one right answer, so the model judges them. The learner's own sentences: no cache.
  .post("/transform", rateLimitByUser("transform", 300, 24 * 60 * 60), validate("json", transformBody), async (c) => {
    const { ctx } = c.var;
    const ai = ctx.journalAi ?? ctx.ai;
    if (!ai) throw new AppError(503, "drill_failed", "Checking isn't set up on this server yet.");
    try {
      const reply = await ai.chat({
        route: "grade",
        system: TRANSFORM_SYSTEM,
        user: JSON.stringify(c.req.valid("json")),
        schema: transformReply,
        maxTokens: 300,
        timeoutMs: 12_000,
        noCache: true,
      });
      return c.json({ verdict: reply.verdict, suggestion: reply.suggestion, explanation: reply.explanation?.trim() || null } satisfies TransformCheck, 200);
    } catch (err) {
      if (err instanceof AiError) throw new AppError(503, "drill_failed", "Couldn't check that just now. Try again.");
      throw err;
    }
  })
  .get("/", async (c) => {
  const { ctx, user } = c.var;
  const row = await curriculumOf(ctx.db, user.id);
  const stage = stageById(row.stage);
  const progress = gateProgress(stage, row.credits);
  const verbs = await stageVerbs(ctx.db, user.id, stage);
  const [examples, shortage, nextShortage, drills] = await Promise.all([
    examplesFor(ctx, stage, verbs),
    shortageFor(ctx.db, user.id, stage),
    row.stage < LAST_STAGE ? shortageFor(ctx.db, user.id, stageById(row.stage + 1)) : Promise.resolve(null),
    drillStatus(ctx.db, user.id),
  ]);
  const view: CurriculumView = {
    stage: row.stage,
    total: LAST_STAGE,
    current: {
      id: stage.id,
      title: stage.title,
      short: stage.short,
      explanation: stage.explanation,
      gateLabel: stage.gateLabel,
      done: progress.done,
      needed: progress.needed,
      finished: row.stage === LAST_STAGE && progress.met,
    },
    stages: STAGES.map((s) => ({ id: s.id, title: s.title, state: s.id < row.stage ? "done" : s.id === row.stage ? "current" : "locked" })),
    examples,
    shortage,
    nextShortage,
    drillable: verbs.length > 0,
    journalPrompt: stage.journalPrompt,
    drills,
  };
  return c.json(view, 200);
});
