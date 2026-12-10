// Review → Skills (M7), after the canvas's Skills (first release) and Skills
// — desktop: per skill, words passed of the words it can test, weakest first,
// with a reason, and the detail beside it on wide screens. No level letter:
// one appears only once there is history to calibrate it.
import { useState } from "react";
import { useNavigate } from "react-router";
import { SKILL_NAMES, type Skill } from "../../shared/skills.ts";
import type { SkillLine } from "../../shared/types.ts";
import { Button } from "../components/Button.tsx";
import { Sheet } from "../components/Sheet.tsx";
import { useSkills } from "../lib/skills.ts";
import s from "./Skills.module.css";

const verb = (skill: Skill) => SKILL_NAMES[skill].toLowerCase();

export function Skills() {
  const skills = useSkills();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<Skill | null>(null);
  const [picking, setPicking] = useState(false);

  if (skills.isPending) return <div aria-busy="true" />;
  if (skills.isError || !skills.data) {
    return (
      <div className={s.empty}>
        <p className={s.emptyTitle}>Couldn't load your skills.</p>
        <p>Check your connection and try again.</p>
      </div>
    );
  }

  const lines = skills.data.skills;
  const weakest = lines.find((l) => l.of > 0 && l.cards > 0) ?? lines.find((l) => l.cards > 0) ?? null;
  const selected = lines.find((l) => l.skill === chosen) ?? weakest ?? lines[0]!;
  // Reading opens a passage; the cards stay one tap away in Pick.
  // Reading opens a passage and writing a kind of text; the cards stay one tap away in Pick.
  const practise = (skill: Skill) =>
    navigate(skill === "reading" ? "/review/reading" : skill === "writing" ? "/review/writing" : skill === "listening" ? "/review/listening" : `/review/session?slot=skill&skill=${skill}`);
  const cards = (skill: Skill) => navigate(`/review/session?slot=skill&skill=${skill}`);

  return (
    <div className={s.layout}>
      <section className={s.list} aria-labelledby="skills-heading">
        <h2 id="skills-heading" className={s.mono}>
          Words passed, of those the skill can test · weakest first
          {skills.data.answers > 0 ? ` · ${skills.data.answers.toLocaleString("en")} answers` : ""}
        </h2>
        <ul className={s.rows}>
          {lines.map((l) => (
            <li key={l.skill}>
              <Row line={l} weakest={l === weakest && l.of > 0} selected={l === selected} onSelect={() => setChosen(l.skill)} />
            </li>
          ))}
        </ul>
        <p className={s.note}>
          A CEFR estimate appears once there is history to place one. A proportion needs no threshold, and it moves on answers you give,
          never on time spent in the app.
        </p>
        <div className={s.actions}>
          {selected.cards > 0 ? (
            <Button variant="ink" block onClick={() => practise(selected.skill)}>
              Practise {verb(selected.skill)} · {selected.minutes} min
            </Button>
          ) : (
            <p className={s.note}>{selected.reason}</p>
          )}
          <Button className={s.pick} onClick={() => setPicking(true)}>
            Pick
          </Button>
        </div>
      </section>

      <Detail line={selected} onPractise={() => practise(selected.skill)} />

      <Sheet open={picking} onClose={() => setPicking(false)} title="Practise a skill">
        <div className={s.pickList}>
          {lines.map((l) => (
            <Button
              key={l.skill}
              block
              disabled={l.cards === 0}
              onClick={() => {
                setPicking(false);
                practise(l.skill);
              }}
            >
              {l.skill === "reading" ? "Reading · a passage" : l.skill === "writing" ? "Writing · a kind of text" : l.skill === "listening" ? "Listening · real speakers" : SKILL_NAMES[l.skill]}
              {l.cards > 0 ? ` · ${l.minutes} min` : " · nothing yet"}
            </Button>
          ))}
          <Button
            block
            disabled={!lines.some((l) => l.skill === "reading" && l.cards > 0)}
            onClick={() => {
              setPicking(false);
              cards("reading");
            }}
          >
            Reading · cards
          </Button>
          <Button
            block
            disabled={!lines.some((l) => l.skill === "writing" && l.cards > 0)}
            onClick={() => {
              setPicking(false);
              cards("writing");
            }}
          >
            Writing · cards
          </Button>
          <Button
            block
            disabled={!lines.some((l) => l.skill === "listening" && l.cards > 0)}
            onClick={() => {
              setPicking(false);
              cards("listening");
            }}
          >
            Listening · cards
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

function Row({ line, weakest, selected, onSelect }: { line: SkillLine; weakest: boolean; selected: boolean; onSelect: () => void }) {
  const share = line.of > 0 ? line.passed / line.of : 0;
  const tone = weakest ? s.weak : share >= 0.75 ? s.strong : "";
  return (
    <button type="button" className={[s.row, tone, selected ? s.selected : ""].join(" ")} aria-pressed={selected} onClick={onSelect}>
      <span className={s.rowHead}>
        <span className={s.rowName}>{SKILL_NAMES[line.skill]}</span>
        <span className={s.count}>
          {line.passed} / {line.of}
          {weakest ? " · weakest" : ""}
        </span>
      </span>
      <span className={s.denominator}>{line.denominator}</span>
      <span className={s.bar} aria-hidden="true">
        <span style={{ width: `${Math.round(share * 100)}%` }} />
      </span>
      <span className={s.reason}>{line.reason}</span>
    </button>
  );
}

/** Desktop: what's holding the selected skill back, and its latest answers. */
function Detail({ line, onPractise }: { line: SkillLine; onPractise: () => void }) {
  return (
    <aside className={s.detail} aria-label={`${SKILL_NAMES[line.skill]}: what is holding it back`}>
      <p className={s.detailName}>{SKILL_NAMES[line.skill]}</p>
      <p className={s.mono}>What is holding it back</p>
      <p className={s.detailReason}>{line.reason}</p>
      {line.holding.length > 0 ? (
        <ul className={s.chips}>
          {line.holding.map((w) => (
            <li key={w} className={s.chip} lang="fr">
              {w}
            </li>
          ))}
          {line.holdingMore > 0 ? <li className={s.chipMore}>+{line.holdingMore}</li> : null}
        </ul>
      ) : null}
      {line.patterns.length > 0 ? (
        <dl className={s.patterns}>
          {line.patterns.map((p) => (
            <div key={p.label}>
              <dt>{p.label}</dt>
              <dd>
                {p.count} of {p.of}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {line.lastThree.length > 0 ? (
        <>
          <p className={s.mono}>Last {line.lastThree.length === 1 ? "answer" : `${line.lastThree.length} answers`}</p>
          <ul className={s.answers}>
            {line.lastThree.map((a, i) => (
              <li key={i}>
                <span lang="fr">« {a.text} »</span>
                <span className={a.verdict === "PASSED" ? s.verdictGood : s.verdict}>{a.verdict}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {line.skill === "speaking" ? (
        <p className={s.note}>
          "Slow" is read from answer latency, and only ever compared with other spoken answers. Carnet does not measure hesitation before
          you start speaking.
        </p>
      ) : null}
      {line.cards > 0 ? (
        <Button variant="ink" block onClick={onPractise}>
          Practise {verb(line.skill)} · {line.minutes} min
        </Button>
      ) : null}
    </aside>
  );
}
