// The journal (FRONTEND.md, The journal editor; canvas Journal / JournalPhone).
// A ruled page: the ruling is the page's background, ruled before anything is
// written, and every row's line-height is the rule, so text sits on the lines.
// No rich-text library: plain inputs styled to the rule.
import { AskLink } from "../components/AskLink.tsx";
import { AskIcon } from "../components/icons.tsx";
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { JournalLine } from "../../shared/types.ts";
import { ApiError } from "../lib/api.ts";
import { useStartChat } from "../lib/ask.ts";
import { frenchLongDay, isoDay } from "../lib/dates.ts";
import { ACCENT_ROW, typeAccents, useAddLine, useEditLine, useJournalDay, useJournalIndex, useUndoWord } from "../lib/journal.ts";
import { useCurriculum } from "../lib/curriculum.ts";
import { useMe } from "../lib/session.ts";
import { useSpeech } from "../lib/speech.ts";
import { FixSheet } from "./FixSheet.tsx";
import { addOpened, fixKey, KIND_LABELS, loadOpened, markSegments, saveOpened } from "./marks.ts";
import s from "./Journal.module.css";

type Mode = JournalLine["mode"];
const MODES: { mode: Mode; label: string }[] = [
  { mode: "attempt", label: "I attempt it" },
  { mode: "hint", label: "Hint" },
  { mode: "reveal", label: "Show me" },
];

/**
 * On a phone the keyboard covers the page instead of shrinking it (iOS Safari
 * only scrolls the window, and the journal is a fixed layer with its own
 * scroll area). So: size the page to the visible part, and whenever that part
 * or the page's scroll area changes size (keyboard, accent row), scroll the
 * line being typed back into view, two rules clear of the bottom.
 */
function useVisualViewport(ref: React.RefObject<HTMLElement | null>, scroller: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    const el = ref.current;
    const box = scroller.current;
    if (!el) return;

    const keepTypingVisible = () => {
      const field = document.activeElement;
      if (!box || !(field instanceof HTMLInputElement) || !box.contains(field)) return;
      const rule = parseFloat(getComputedStyle(el).getPropertyValue("--rule")) || 32;
      const f = field.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const bottom = b.bottom - rule * 2;
      const top = b.top + rule;
      if (f.bottom > bottom) box.scrollTop += f.bottom - bottom;
      else if (f.top < top) box.scrollTop -= top - f.top;
    };
    const fit = () => {
      if (vv) {
        el.style.setProperty("--vvh", `${vv.height}px`);
        el.style.setProperty("--vvt", `${vv.offsetTop}px`);
      }
      requestAnimationFrame(keepTypingVisible);
    };
    // The keyboard animates in after focus: check again once it has settled.
    const onFocus = () => {
      requestAnimationFrame(keepTypingVisible);
      window.setTimeout(keepTypingVisible, 350);
    };

    fit();
    vv?.addEventListener("resize", fit);
    vv?.addEventListener("scroll", fit);
    el.addEventListener("focusin", onFocus);
    const watch = box ? new ResizeObserver(() => requestAnimationFrame(keepTypingVisible)) : null;
    if (box) watch?.observe(box);
    return () => {
      vv?.removeEventListener("resize", fit);
      vv?.removeEventListener("scroll", fit);
      el.removeEventListener("focusin", onFocus);
      watch?.disconnect();
    };
  }, [ref, scroller]);
}

export default function Journal() {
  const { data: me } = useMe();
  const params = useParams();
  const today = isoDay(new Date(), me?.timezone);
  const date = params.date ?? today;
  const day = useJournalDay(date);
  const curriculum = useCurriculum().data;
  const [mode, setMode] = useState<Mode>("attempt");
  const [frenchFocus, setFrenchFocus] = useState<HTMLInputElement | null>(null);
  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useVisualViewport(shell, scroller);
  const undo = useUndoWord(date);
  // The fix open in the sheet, and the fixes opened before (on this device).
  const [open, setOpen] = useState<{ lineId: string; index: number | null } | null>(null);
  const [opened, setOpened] = useState<string[]>(() => loadOpened());
  const openedSet = new Set(opened);

  const lines = day.data?.lines ?? [];
  const openLine = open
    ? lines.find((l) => l.id === open.lineId && (open.index === null ? !!l.correction : (l.correction?.fixes.length ?? 0) > open.index))
    : undefined;
  const show = (lineId: string, index: number | null) => {
    const line = lines.find((l) => l.id === lineId);
    if (!line?.correction) return;
    if (index === null) return setOpen({ lineId, index });
    const fix = line.correction.fixes[index];
    if (!fix) return;
    setOpen({ lineId, index });
    setOpened((list) => {
      const next = addOpened(list, fixKey(lineId, index, fix));
      saveOpened(next);
      return next;
    });
  };
  const fixes = lines.reduce((n, l) => n + (l.correction?.fixes.length ?? 0), 0);
  const added = lines.reduce((n, l) => n + (l.correction?.added.filter((a) => a.isNew).length ?? 0), 0);

  return (
    <div className={s.journal} ref={shell} data-panel={openLine ? "open" : undefined}>
      <Entries current={date} today={today} />
      <div className={s.main}>
        <header className={s.top}>
          <Link to="/journal/entries" className={s.back}>
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M8.5 2.5 4 7l4.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Entries
          </Link>
          <h1 className={s.title}>{frenchLongDay(date)}</h1>
          <span className={s.topRight}>
            <span className={s.saved} aria-live="polite">
              {day.isFetching ? "" : "Saved"}
            </span>
            {lines.length > 0 ? <JournalAsk date={date} /> : <AskLink />}
          </span>
        </header>
        <div className={s.status}>
          <span>
            {curriculum ? <span className={s.practising}>Practising · {curriculum.current.short} · </span> : null}
            {lines.length} {lines.length === 1 ? "pair" : "pairs"} · {fixes} {fixes === 1 ? "fix" : "fixes"}
          </span>
          <ModeSwitch mode={mode} onChange={setMode} className={s.modesDesktop} />
        </div>

        <div className={s.scroll} ref={scroller}>
          <div className={s.page}>
            {lines.map((line) => (
              <Fragment key={line.id}>
                <LinePair
                  line={line}
                  date={date}
                  onFrenchFocus={setFrenchFocus}
                  opened={openedSet}
                  current={open?.lineId === line.id ? open.index : null}
                  onShow={(i) => show(line.id, i)}
                />
                {/* One blank rule after every pair, and nothing else between pairs. */}
                <div className={s.gap} aria-hidden="true" />
              </Fragment>
            ))}
            <Composer date={date} mode={mode} onFrenchFocus={setFrenchFocus} prompt={lines.length === 0 ? curriculum?.journalPrompt : undefined} />
            {/* Ruled to the bottom: empty rows are paper, not a form. */}
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className={s.gap} aria-hidden="true" />
            ))}
          </div>
        </div>

        <footer className={s.foot}>
          {lines.length} {lines.length === 1 ? "line" : "lines"} · {fixes} {fixes === 1 ? "correction" : "corrections"} · {added}{" "}
          {added === 1 ? "word" : "words"} added to the pool
        </footer>

        {openLine && open ? (
          <FixSheet
            key={openLine.id}
            line={openLine}
            date={date}
            index={open.index}
            onIndex={(i) => show(openLine.id, i)}
            onClose={() => setOpen(null)}
            onUndo={(wordId) => undo.mutate({ id: openLine.id, wordId })}
            undoing={undo.isPending}
            undoError={undo.error?.message ?? null}
          />
        ) : null}

        <div className={s.dock}>
          {frenchFocus ? <AccentRow target={frenchFocus} /> : null}
          <div className={s.dockRow}>
            <ModeSwitch mode={mode} onChange={setMode} className={s.modesPhone} pills />
          </div>
        </div>
      </div>
    </div>
  );
}

function ModeSwitch({ mode, onChange, className, pills }: { mode: Mode; onChange: (m: Mode) => void; className?: string; pills?: boolean }) {
  return (
    <div role="group" aria-label="How the French line is produced" className={`${pills ? s.pills : s.segments} ${className ?? ""}`}>
      {MODES.map((m) => (
        <button key={m.mode} type="button" aria-pressed={mode === m.mode} className={pills ? s.pill : s.segment} onClick={() => onChange(m.mode)}>
          {m.label}
        </button>
      ))}
    </div>
  );
}

/** The days written, newest first: a column on desktop, its own screen on a phone. */
function Entries({ current, today }: { current?: string; today: string }) {
  const index = useJournalIndex();
  const days = index.data ?? [];
  const list = days.some((d) => d.date === today) ? days : [{ date: today, lines: 0, fixes: 0 }, ...days];
  return (
    <nav className={s.entries} aria-label="Journal entries">
      <p className={s.entriesLabel}>Entries</p>
      {list.map((d) => (
        <Link key={d.date} to={d.date === today ? "/journal" : `/journal/${d.date}`} className={s.entry} aria-current={d.date === current ? "page" : undefined}>
          <span>{d.date === today ? "Today" : frenchLongDay(d.date)}</span>
          <span className={d.fixes > 0 ? s.entryFixes : s.entryCount}>{d.lines}</span>
        </Link>
      ))}
    </nav>
  );
}

/** The phone's entry list: the journal tab's other screen. */
export function JournalEntries() {
  const { data: me } = useMe();
  const today = isoDay(new Date(), me?.timezone);
  return (
    <div className={s.entriesScreen}>
      <h1 className={s.entriesTitle}>Journal</h1>
      <Link to="/journal" className={s.newEntry}>
        Write today's page
      </Link>
      <Entries today={today} />
    </div>
  );
}

/** The journal's Ask: a chat about this page, which sees every line and its fixes (one chat per day). */
function JournalAsk({ date }: { date: string }) {
  const navigate = useNavigate();
  const start = useStartChat();
  return (
    <button
      type="button"
      className={s.ask}
      aria-label="Ask about this page"
      disabled={start.isPending}
      onClick={() => start.mutate({ journalDate: date }, { onSuccess: ({ id }) => navigate(`/ask/${id}`) })}
    >
      <AskIcon />
      <span>Ask</span>
    </button>
  );
}

type Label = "EN" | "FR" | "HINT" | "";

/**
 * One ruled row (canvas Journal · B): its label in the margin (EN, FR), the
 * pair's bar beside it, and the text from the same left edge for both
 * languages. A row that wraps takes whole rules.
 */
function Row({ label, text, children, dim }: { label: Label; text: string | undefined; children: ReactNode; dim?: boolean }) {
  const cls = label === "FR" ? s.labelFr : label === "HINT" ? s.labelHint : s.label;
  return (
    <div className={s.row}>
      <span className={`${cls} ${dim ? s.labelDim : ""}`} aria-hidden="true">
        {label}
      </span>
      {/* The row's font sits on the cell itself: a span in another font would stretch the line box off the rule. */}
      <div className={`${s.text} ${text ?? ""}`}>{children}</div>
    </div>
  );
}

/**
 * The corrected French, each fix marked where it sits: red and wavy until
 * opened, then a quiet dotted line. A fix that can't be placed gets its mark
 * after the sentence, so every fix can be reached from the page.
 */
function MarkedFrench({
  line,
  opened,
  current,
  onShow,
}: {
  line: JournalLine;
  opened: ReadonlySet<string>;
  current: number | null;
  onShow: (index: number) => void;
}) {
  const fixes = line.correction!.fixes;
  const { segments, unplaced } = markSegments(line.french ?? "", fixes, (f) => f.right);
  const mark = (index: number, text: string | null, key: string) => {
    const fix = fixes[index]!;
    const seen = opened.has(fixKey(line.id, index, fix));
    const cls = [s.mark, seen ? s.markSeen : "", current === index ? s.markOpen : ""].join(" ");
    const label = `Fix ${index + 1} of ${fixes.length}${fix.kind ? `, ${KIND_LABELS[fix.kind].toLowerCase()}` : ""}${seen ? "" : ", not opened yet"}`;
    return (
      <button key={key} type="button" className={cls} onClick={() => onShow(index)} aria-label={text ? `${text}: ${label}` : label}>
        {text}
        <span className={s.markNo} aria-hidden="true">
          {index + 1}
        </span>
      </button>
    );
  };
  return (
    <>
      {segments.map((seg, i) => (seg.fix === null ? <span key={i}>{seg.text}</span> : mark(seg.fix, seg.text, `m${i}`)))}
      {unplaced.map((index) => (
        <span key={`u${index}`}> {mark(index, null, `u${index}`)}</span>
      ))}
    </>
  );
}

/** How a pair went, for its bar and chip: right first try, fixed, or shown. */
function toneOf(line: JournalLine): "first" | "fixed" | "shown" | null {
  if (line.mode === "reveal") return "shown";
  if (!line.french) return null;
  return (line.correction?.fixes.length ?? 0) > 0 ? "fixed" : "first";
}

const TONE_CLASS = { first: s.toneFirst, fixed: s.toneFixed, shown: s.toneShown } as const;

/** A pair: the English, then the French. Nothing else sits between pairs but one blank rule. */
function LinePair({
  line,
  date,
  onFrenchFocus,
  opened,
  current,
  onShow,
}: {
  line: JournalLine;
  date: string;
  onFrenchFocus: (el: HTMLInputElement | null) => void;
  opened: ReadonlySet<string>;
  current: number | null;
  /** A fix by its number, or null for the line's own notes (shown, or words it added). */
  onShow: (index: number | null) => void;
}) {
  const edit = useEditLine(date);
  const awaitingAttempt = line.mode === "hint" && line.french === null;
  const tone = toneOf(line);
  const added = line.correction?.added ?? [];

  return (
    <div className={`${s.pair} ${tone ? TONE_CLASS[tone] : ""}`}>
      <Row label="EN" text={s.en}>
        {line.english}
      </Row>
      {awaitingAttempt ? (
        <>
          {line.hint ? (
            <Row label="HINT" text={s.hint}>
              {line.hint}
            </Row>
          ) : null}
          <FrenchInput
            id={`fr-${line.id}`}
            busy={edit.isPending}
            error={edit.error}
            onFocus={onFrenchFocus}
            onSubmit={(attempt) => edit.mutate({ id: line.id, attempt })}
          />
        </>
      ) : line.french ? (
        <Row label="FR" text={s.fr}>
          <span lang="fr" translate="no">
            {tone === "fixed" ? <MarkedFrench line={line} opened={opened} current={current} onShow={onShow} /> : line.french}
          </span>
          {tone === "first" ? (
            added.length > 0 ? (
              <button type="button" className={`${s.chip} ${s.chipFirst}`} onClick={() => onShow(null)} aria-label="Right first try. Words it added">
                <span aria-hidden="true">✓</span>
                <span className={s.chipWide}>First try</span>
              </button>
            ) : (
              <span className={`${s.chip} ${s.chipFirst}`} role="img" aria-label="Right first try">
                ✓<span className={s.chipWide}>First try</span>
              </span>
            )
          ) : tone === "shown" ? (
            <button type="button" className={`${s.chip} ${s.chipShown}`} onClick={() => onShow(null)} aria-label="Shown by Carnet. Words it added">
              Shown
            </button>
          ) : null}
        </Row>
      ) : null}
    </div>
  );
}

function FrenchInput({
  id,
  busy,
  error,
  onFocus,
  onSubmit,
  autoFocus,
}: {
  id: string;
  busy: boolean;
  error: Error | null;
  onFocus: (el: HTMLInputElement | null) => void;
  onSubmit: (french: string) => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const speech = useSpeech();
  useEffect(() => {
    if (speech.state === "done") setText((t) => (t ? `${t} ${speech.text}` : speech.text));
  }, [speech.state, speech.text]);
  const send = () => {
    const french = typeAccents(text).trim();
    if (french && !busy) onSubmit(french);
  };
  return (
    <>
      <Row label="FR" text={s.fr}>
        <span className={s.inputRow}>
          <label htmlFor={id} className="visually-hidden">
            Your French
          </label>
          <input
            id={id}
            ref={ref}
            className={s.frInput}
            lang="fr"
            translate="no"
            autoFocus={autoFocus}
            autoComplete="off"
            autoCapitalize="sentences"
            spellCheck={false}
            enterKeyHint="send"
            placeholder={speech.state === "listening" ? "Listening…" : "Your French"}
            value={text}
            readOnly={busy}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => onFocus(ref.current)}
            onBlur={() => setText((t) => typeAccents(t))}
            onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {speech.path !== "none" ? (
            <button
              type="button"
              className={`${s.dictate} ${speech.state === "listening" ? s.dictateOn : ""}`}
              aria-label={speech.state === "listening" ? "Stop dictating" : "Dictate this line"}
              aria-pressed={speech.state === "listening"}
              onClick={() => (speech.state === "listening" ? speech.stop() : speech.start())}
            >
              <svg width="15" height="19" viewBox="0 0 16 20" fill="none" aria-hidden="true">
                <rect x="5" y="1" width="6" height="10" rx="3" stroke="currentColor" strokeWidth="1.6" />
                <path d="M1.5 9a6.5 6.5 0 0 0 13 0M8 15.5V19" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </span>
      </Row>
      {busy ? <Status>Checking…</Status> : null}
      {speech.state === "transcribing" ? <Status>Transcribing…</Status> : null}
      {error && !busy ? <Status error>{error instanceof ApiError ? error.message : "Couldn't check that line. Try again."}</Status> : null}
      {speech.error ? <Status error>{speech.error}</Status> : null}
    </>
  );
}

/** A passing word under the line being written (checking, an error): gone once the pair is done. */
function Status({ children, error }: { children: ReactNode; error?: boolean }) {
  return (
    <Row label="" text={error ? s.error : s.note}>
      <span role={error ? "alert" : undefined}>{children}</span>
    </Row>
  );
}

/** The next line: English first, then the French (attempt), a hint, or nothing (reveal). */
function Composer({
  date,
  mode,
  onFrenchFocus,
  prompt,
}: {
  date: string;
  mode: Mode;
  onFrenchFocus: (el: HTMLInputElement | null) => void;
  /** The grammar stage's nudge, on an empty page. A suggestion: write whatever you like. */
  prompt?: string;
}) {
  const add = useAddLine(date);
  const [english, setEnglish] = useState("");
  const [step, setStep] = useState<"english" | "french">("english");
  const englishRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setEnglish("");
    setStep("english");
    requestAnimationFrame(() => englishRef.current?.focus());
  };

  const commitEnglish = () => {
    const text = english.trim();
    if (!text || add.isPending) return;
    if (mode === "attempt") return setStep("french");
    // Hint and reveal go to Carnet straight away; a hint's attempt is typed under it.
    add.mutate({ english: text, mode }, { onSuccess: reset });
  };

  return (
    <div className={s.pair}>
      <Row label="EN" text={s.en} dim={!english && step === "english"}>
        <label htmlFor="en-next" className="visually-hidden">
          Your next line, in English
        </label>
        <input
          id="en-next"
          ref={englishRef}
          className={s.enInput}
          autoComplete="off"
          enterKeyHint={mode === "attempt" ? "next" : "send"}
          placeholder={prompt ?? (mode === "reveal" ? "Write the next line in English, then Enter to see it in French" : "Write the next line in English…")}
          value={english}
          readOnly={step === "french" || add.isPending}
          onChange={(e) => setEnglish(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commitEnglish();
            }
          }}
        />
      </Row>
      {step === "french" ? (
        <FrenchInput
          id="fr-next"
          autoFocus
          busy={add.isPending}
          error={add.error}
          onFocus={onFrenchFocus}
          onSubmit={(attempt) => add.mutate({ english: english.trim(), mode: "attempt", attempt }, { onSuccess: reset })}
        />
      ) : add.isPending ? (
        <Status>{mode === "hint" ? "Finding a hint…" : "Translating…"}</Status>
      ) : add.error ? (
        <Status error>{add.error instanceof ApiError ? add.error.message : "Couldn't do that. Try again."}</Status>
      ) : null}
    </div>
  );
}

/** Accents a touch keyboard doesn't offer, inserted where the caret is. */
function AccentRow({ target }: { target: HTMLInputElement }) {
  const insert = (ch: string) => {
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    // Set through the native setter so React's onChange sees the new value.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(target, target.value.slice(0, start) + ch + target.value.slice(end));
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.setSelectionRange(start + ch.length, start + ch.length);
  };
  return (
    <div className={s.accents} role="toolbar" aria-label="Accents">
      {ACCENT_ROW.map((ch) => (
        <button
          key={ch}
          type="button"
          className={s.accent}
          // Keep the focus (and the keyboard) on the French line.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => insert(ch)}
          lang="fr"
        >
          {ch}
        </button>
      ))}
    </div>
  );
}
