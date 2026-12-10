// Writing — kinds of text (M7), after WritingTasks.dc.html: the formats the
// exams mark, grouped by grammar stage. The stage, never a level letter,
// decides which are open.
import { useNavigate } from "react-router";
import { TENSE_NAMES, type Tense } from "../../shared/cards.ts";
import { BAND_STAGES, bandState, FORMATS, type FormatBand } from "../../shared/formats.ts";
import { unlockedTenses } from "../../shared/curriculum.ts";
import { useCurriculum } from "../lib/curriculum.ts";
import p from "../session/Player.module.css";
import s from "./Writing.module.css";

const BANDS: FormatBand[] = ["A1", "A2", "B1"];
const STATE_NAMES = { behind: "Behind you", current: "Where you are", locked: "Not yet" } as const;

export default function WritingTasks() {
  const navigate = useNavigate();
  const curriculum = useCurriculum();
  // Wait for the stage rather than show stage 1's formats for a moment.
  if (curriculum.isPending) return <div className={p.player} aria-busy="true" />;
  const stage = curriculum.data?.stage ?? 1;
  const unlocked = unlockedTenses(stage);

  return (
    <div className={p.player}>
      <div className={p.top}>
        <div className={p.topRow}>
          <button type="button" className={p.close} onClick={() => navigate("/review?view=skills")}>
            Close
          </button>
          <span className={p.mono}>Stage {stage} of 7</span>
        </div>
      </div>
      <main className={s.main}>
        <h1 className={s.title}>Writing — kinds of text</h1>
        <p className={s.lead}>
          The exams mark the <em>kind</em> of text separately from the topic, so the format is the thing to practise. Which formats you get is
          set by your grammar stage, and a tense you have not reached yet is shown but not asked for.
        </p>
        {BANDS.map((band) => {
          const state = bandState(band, stage);
          const formats = FORMATS.filter((f) => f.band === band);
          return (
            <section key={band} className={state === "locked" ? s.bandLocked : s.band} aria-label={BAND_STAGES[band]}>
              <p className={p.monoSmall}>
                {BAND_STAGES[band]} · {STATE_NAMES[state]}
              </p>
              <ul className={s.formats}>
                {formats.map((f) => (
                  <li key={f.id}>
                    <button type="button" className={s.format} disabled={state === "locked"} onClick={() => navigate(`/review/writing/${f.id}`)}>
                      <span className={s.formatHead}>
                        <span className={s.formatName} lang="fr">
                          {f.name}
                        </span>
                        <span className={p.monoSmall}>{f.minWords} mots min</span>
                      </span>
                      {state !== "behind" ? <span className={s.formatLine}>{f.describe}</span> : null}
                      {state === "current" ? (
                        <span className={s.tags}>
                          {f.tenses.map((t) => (
                            <span key={t} className={t === "present" || unlocked.includes(t) ? s.tag : s.tagLocked}>
                              {TENSE_NAMES[t]}
                              {t === "present" || unlocked.includes(t) ? "" : ` · stage ${stageOf(t)}`}
                            </span>
                          ))}
                          {f.tags.map((t) => (
                            <span key={t} className={s.tag}>
                              {t}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        <p className={s.note}>Carnet writes the prompt and sets the format from where you are. The vocabulary in it is always yours.</p>
      </main>
    </div>
  );
}

/** The first stage that unlocks a tense. */
function stageOf(t: Tense): number {
  for (let i = 1; i <= 7; i++) if (unlockedTenses(i).includes(t)) return i;
  return 7;
}
