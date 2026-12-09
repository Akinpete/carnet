// The Grammar tab (M5; canvas Curriculum.dc.html): where the learner is in the
// sequence, examples from their own verbs, and an honest note when the pool
// can't support a stage yet.
import { Hono } from "hono";
import { gateProgress, LAST_STAGE, STAGES, stageById } from "../../shared/curriculum.ts";
import type { CurriculumView } from "../../shared/types.ts";
import type { AppEnv } from "../env.ts";
import { requireAuth } from "../middleware/auth.ts";
import { curriculumOf, examplesFor, shortageFor, stageVerbs } from "../services/curriculum.ts";

export const curriculumRoutes = new Hono<AppEnv>().use(requireAuth).get("/", async (c) => {
  const { ctx, user } = c.var;
  const row = await curriculumOf(ctx.db, user.id);
  const stage = stageById(row.stage);
  const progress = gateProgress(stage, row.credits);
  const verbs = await stageVerbs(ctx.db, user.id, stage);
  const [examples, shortage, nextShortage] = await Promise.all([
    examplesFor(ctx, stage, verbs),
    shortageFor(ctx.db, user.id, stage),
    row.stage < LAST_STAGE ? shortageFor(ctx.db, user.id, stageById(row.stage + 1)) : Promise.resolve(null),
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
  };
  return c.json(view, 200);
});
