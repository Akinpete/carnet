// The Grammar tab (canvas Curriculum.dc.html): the current stage, taught with
// the learner's own verbs, its gate, the stages ahead, and an honest note when
// the pool can't support a stage yet.
import { AskLink } from "../components/AskLink.tsx";
import { useNavigate } from "react-router";
import type { CurriculumView } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { useCurriculum } from "../lib/curriculum.ts";
import { DRILLS } from "./Drill.tsx";
import s from "./Grammar.module.css";

const shortDate = (ms: number) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(ms);

/** The example sentence with the verb's form marked. */
function Marked({ fr, form }: { fr: string; form: string }) {
  const at = fr.toLowerCase().indexOf(form.toLowerCase());
  if (at === -1) return <>{fr}</>;
  return (
    <>
      {fr.slice(0, at)}
      <strong>{fr.slice(at, at + form.length)}</strong>
      {fr.slice(at + form.length)}
    </>
  );
}

export default function Grammar() {
  const curriculum = useCurriculum();
  const t = curriculum.data;
  return (
    <div className={s.screen}>
      <header className={s.header}>
        <h1 className={s.title}>Grammar</h1>
        {t ? (
          <span className={s.label}>
            Stage {t.stage} of {t.total}
          </span>
        ) : null}
        <AskLink />
      </header>
      {curriculum.isPending ? null : !t ? (
        <div className={s.note}>Couldn't load your grammar progress. Check your connection and try again.</div>
      ) : (
        <Body t={t} />
      )}
    </div>
  );
}

function Body({ t }: { t: CurriculumView }) {
  const navigate = useNavigate();
  const shortage = t.shortage ?? t.nextShortage;
  const pct = t.current.needed === 0 ? 0 : (t.current.done / t.current.needed) * 100;
  return (
    <>
      <section className={s.current} aria-labelledby="current">
        <p className={s.currentLabel}>{t.current.finished ? "All stages passed" : "Current"}</p>
        <h2 id="current" className={s.currentTitle}>
          {t.current.title}
        </h2>
        <p className={s.currentText}>{t.current.explanation}</p>
        <div className={s.gateRow}>
          <span>Gate · {t.current.gateLabel}</span>
          <span className={s.gateCount}>
            {t.current.done} / {t.current.needed}
          </span>
        </div>
        <div className={s.gateBar} role="progressbar" aria-valuemin={0} aria-valuemax={t.current.needed} aria-valuenow={t.current.done} aria-label="Gate progress">
          <span style={{ width: `${pct}%` }} />
        </div>
      </section>

      {t.drillable ? (
        <Button variant="primary" block onClick={() => navigate("/review/session?slot=grammar")}>
          Practise this stage
        </Button>
      ) : null}

      {t.examples.length > 0 ? (
        <section className={s.section} aria-labelledby="examples">
          <h2 id="examples" className={s.label}>
            Built from your own words
          </h2>
          <ul className={s.examples}>
            {t.examples.map((e) => (
              <li key={e.lemma} className={s.example}>
                <p className={s.exampleFr} lang="fr">
                  <Marked fr={e.fr} form={e.form} />
                </p>
                <p className={s.exampleMeta}>
                  <span lang="fr">{e.lemma}</span> · {e.origin === "journal" ? "from your journal" : e.origin === "ask" ? "from a chat" : "collected"} {shortDate(e.collectedAt)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* The honest bit: never textbook verbs in place of the learner's own. */}
      {shortage ? <p className={s.shortage}>{shortage.message}</p> : null}

      <section className={s.section} aria-labelledby="more">
        <h2 id="more" className={s.label}>
          More drills · your own words, no effect on your schedule
        </h2>
        <ul className={s.drills}>
          {t.drills.map((d) => (
            <li key={d.kind}>
              <button type="button" className={s.drillRow} disabled={!d.available} onClick={() => navigate(`/grammar/drill/${d.kind}`)}>
                <span>
                  <span className={s.drillTitle}>{DRILLS[d.kind].title}</span>
                  <span className={s.drillLine}>{d.available ? DRILLS[d.kind].line : d.note}</span>
                </span>
                <span className={s.drillMeta}>{d.available ? d.note : "Not yet"}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className={s.section} aria-labelledby="stages">
        <h2 id="stages" className={s.label}>
          The sequence
        </h2>
        <ol className={s.stages}>
          {t.stages.map((st) => (
            <li key={st.id} className={`${s.stage} ${st.state === "current" ? s.stageCurrent : st.state === "done" ? s.stageDone : ""}`}>
              <span>
                {st.id} · {st.title}
              </span>
              <span className={s.stageState}>{st.state === "done" ? "Passed" : st.state === "current" ? "Now" : "Locked"}</span>
            </li>
          ))}
        </ol>
        <p className={s.small}>Stages open only when you produce them, never with time.</p>
      </section>
    </>
  );
}
