import type { Page } from "playwright";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * A live presenter bar for interactive "watch mode" demo runs. Shows an on-screen
 * caption bar at the bottom of the page and a status bar at the top (NO audio, NO
 * video) and drives a narrated walk two ways:
 *
 * - **▶ Next**: advance one beat per click. Keyboard input is deliberately ignored
 *   so the presenter can type into the app during the demo without stealing focus.
 * - **▶▶ Play**: auto-advance the rest, one beat every {@link PresenterOptions.autoAdvanceMs},
 *   with **▮▮ Pause** to stop and drive by hand again.
 *
 * Captions are bilingual (`{ en, de }`); an **EN⇌DE** button toggles the language
 * live. Optional context buttons jump between apps mid-demo (e.g. an input mock and
 * the app under test), configured via {@link PresenterOptions.contexts}. A drawer on
 * the bar holds the secondary controls: contexts, language, Play/Pause, a ⇉ go-to-step
 * fast-forward, ⟲ Restart and a new-tab button.
 *
 * The bar is theme-driven (see {@link PresenterTheme}) so each consuming app can
 * brand it. It has NO screencast-narrator recording dependency: it is pure Playwright
 * `page.evaluate`, driven by `window` flags the bar's buttons set, re-read on the
 * current page so it survives the hard cross-origin navigations a demo makes.
 */

export type Lang = "en" | "de";
export type Caption = string | { en: string; de: string };

export interface PresenterContext {
  label: string;
  url: string;
}

export interface PresenterTheme {
  /** Bar, drawer and title-card background. */
  barBg: string;
  /** Attention colour: ▶ Next / ▶ Start buttons, the bars' rules, the active context. */
  accent: string;
  /** Darker accent for the armed Restart state. */
  accentDark: string;
  /** Text colour on {@link accent}; use a dark value for a light accent. */
  accentText: string;
  /** Play/Pause button background. */
  playBg: string;
  /** `Step N` label and brand-label colour. */
  stepColor: string;
  /** Title-card subtitle colour. */
  cardSubtitle: string;
}

export type SignalKind = "next" | "retry" | "skip" | "restart";

export interface PresenterOptions {
  /** Apps the presenter can jump between mid-walk, e.g. an input mock + the app. */
  contexts?: PresenterContext[];
  lang?: Lang;
  /** Start in auto-advance (▶▶ Play already pressed), e.g. for unattended smoke runs. */
  autoPlay?: boolean;
  /**
   * Even under autoPlay, hold the intro cards (title, agenda, closing) until the presenter
   * presses ▶. Set it for an interactive autoPlay walk; leave it off for unattended runs,
   * which have nobody to press ▶ and would hang on the first card.
   */
  gateIntro?: boolean;
  /** Suppress the EN⇌DE toggle on the bar, the failure bar and the cards. */
  monolingual?: boolean;
  /** Theme overrides merged over {@link DEFAULT_THEME}. */
  theme?: Partial<PresenterTheme>;
  /** DOM id of the overlay host element. Must be unique per app. */
  overlayId?: string;
  /**
   * File-signal path prefix (default `<os tmpdir>/sn-presenter`). The test process can
   * drive the bar out-of-band by touching `<prefix>-next` / `-retry` / `-skip` / `-restart`,
   * which keeps working even when a tight page-reload loop kills the in-page buttons.
   * The go-to-step manifest is stored next to them as `<prefix>-steplabels-<walk>.json`.
   * Scope it per checkout or per test run when several walks share one machine.
   */
  signalPrefix?: string;
  /** If set, a per-beat screenshot is written to `<shotDir>/<shotPrefix>-beat-NN.png`. */
  shotDir?: string;
  /**
   * Names the walk. Keeps sibling walks in one spec from overwriting each other's
   * screenshots and keys the go-to-step manifest that survives a ⟲ Restart.
   */
  shotPrefix?: string;
  /** Small uppercase brand label shown above the title-card headline. */
  brandLabel?: string;
  /**
   * CSS selector for a bottom-anchored fixed UI (e.g. a shadcn toast viewport)
   * that would otherwise sit behind the bar; it is lifted above the bar height.
   * Defaults to the shadcn toaster viewport selector.
   */
  toastViewportSelector?: string;
  /** CSS selector for sticky or fixed app chrome at the top that is moved below the top bar. */
  stickyTopSelector?: string;
  /** CSS selectors for app elements hidden while the bar is on stage (e.g. an impersonation banner). */
  hiddenSelectors?: string[];
  /** Interval between auto-advance ticks in Play mode (ms). */
  autoAdvanceMs?: number;
  /**
   * Resolves the text shown at the right of the top bar, typically who is acting in the
   * app right now. Called at most once per {@link actorRefreshMs}; the bar paints with the
   * last known value and updates when the call resolves.
   */
  actor?: () => Promise<string>;
  /** Minimum interval between two {@link actor} calls (ms). */
  actorRefreshMs?: number;
  /** Runs after the presenter advanced past a beat, before its bar is removed. */
  onBeatEnd?: () => Promise<void>;
  /**
   * Make {@link Presenter.runRecoverable} rethrow instead of showing the failure bar.
   * Set it for unattended runs, where nobody can press Retry or Skip.
   */
  failFast?: boolean;
  /**
   * Overrides of the bar's own labels per language, merged over {@link DEFAULT_LABELS}.
   * The EN⇌DE button switches them together with the captions.
   */
  labels?: { [L in Lang]?: Partial<PresenterLabels> };
}

/**
 * The bars' and the cards' own texts, in one language. `{n}` in a text is replaced by
 * the step number.
 */
export interface PresenterLabels {
  /** Prefix of the beat counter ("Step 3"). */
  step: string;
  next: string;
  play: string;
  pause: string;
  restart: string;
  /** The armed Restart button, before the second click. */
  restartConfirm: string;
  /** The Restart button after the second click. */
  restarting: string;
  /** The advance button of the title and the agenda card. */
  start: string;
  /** The closing card's advance button. */
  endDemo: string;
  /** Status chip while the walk waits for the presenter. */
  ready: string;
  /** Status chip while a beat's action runs. */
  stepRunning: string;
  /** Status chip while a fast-forward to step `{n}` is armed. */
  fastForward: string;
  goToStep: string;
  /** Tooltip of the go-to-step button. */
  goToStepHint: string;
  /** Empty entry of the go-to-step dropdown. */
  stepSelect: string;
  /** Tooltip of the go-to-step dropdown. */
  stepSelectHint: string;
  newTab: string;
  /** Head of the failure bar when no beat has started yet. */
  beatFailed: string;
  /** Head of the failure bar for beat `{n}`. */
  beatFailedAt: string;
  /** Head of the failure bar while an action re-runs and no beat has started yet. */
  retrying: string;
  /** Head of the failure bar while the action of beat `{n}` re-runs. */
  retryingAt: string;
  retry: string;
  skip: string;
}

// WHY U+25AE and not U+23F8 for Pause: minimal Linux font stacks lack Miscellaneous
// Technical, so ⏸ renders as a box; Geometric Shapes (like ▶) is covered.
export const DEFAULT_LABELS: Readonly<Record<Lang, Readonly<PresenterLabels>>> = {
  en: {
    step: "Step",
    next: "▶ Next",
    play: "▶▶ Play",
    pause: "▮▮ Pause",
    restart: "⟲ Restart",
    restartConfirm: "⟲ Sure? Restart!",
    restarting: "Restarting…",
    start: "▶ Start",
    endDemo: "■ End demo",
    ready: "Ready for ▶ Next",
    stepRunning: "Step running…",
    fastForward: "Fast-forward to step {n}…",
    goToStep: "⇉ Go to step",
    goToStepHint:
      "Fast-forward: replays to the step at full speed; a step at or before the current one restarts on fresh data first",
    stepSelect: "Step…",
    stepSelectHint: "Jump to a step you have already reached",
    newTab: "↗ New tab",
    beatFailed: "Beat failed",
    beatFailedAt: "Beat {n} failed",
    retrying: "Retrying…",
    retryingAt: "Retrying beat {n}…",
    retry: "⟳ Retry",
    skip: "▶ Skip & continue",
  },
  de: {
    step: "Schritt",
    next: "▶ Weiter",
    play: "▶▶ Abspielen",
    pause: "▮▮ Pause",
    restart: "⟲ Neustart",
    restartConfirm: "⟲ Sicher? Neustart!",
    restarting: "Neustart…",
    start: "▶ Start",
    endDemo: "■ Demo beenden",
    ready: "Bereit für ▶ Weiter",
    stepRunning: "Schritt läuft…",
    fastForward: "Vorlauf bis Schritt {n}…",
    goToStep: "⇉ Zu Schritt",
    goToStepHint:
      "Vorlauf: spielt in voller Geschwindigkeit bis zum Schritt; für einen Schritt bis und mit dem aktuellen wird zuerst mit frischen Daten neu gestartet",
    stepSelect: "Schritt…",
    stepSelectHint: "Zu einem bereits erreichten Schritt springen",
    newTab: "↗ Neuer Tab",
    beatFailed: "Schritt fehlgeschlagen",
    beatFailedAt: "Schritt {n} fehlgeschlagen",
    retrying: "Wird wiederholt…",
    retryingAt: "Schritt {n} wird wiederholt…",
    retry: "⟳ Wiederholen",
    skip: "▶ Überspringen & weiter",
  },
};

export const DEFAULT_THEME: PresenterTheme = {
  barBg: "#1d3a5c",
  accent: "#e5285b",
  accentDark: "#a01d3f",
  accentText: "#fff",
  playBg: "#3a5a7c",
  stepColor: "#f6799c",
  cardSubtitle: "#a9c2de",
};

const DEFAULT_OVERLAY_ID = "__sn_presenter";
const DEFAULT_TOAST_SELECTOR = 'ol[class*="sm:bottom-0"]';
const DEFAULT_AUTO_ADVANCE_MS = 3200;
const DEFAULT_ACTOR_REFRESH_MS = 3000;
const FAIL_MESSAGE_MAX_CHARS = 400;
const POLL_MS = 120;

const FAIL_BG = "#5c1d28";
const FAIL_RULE = "#ff5470";
const FAIL_LABEL = "#ff8ba0";
const FAIL_TEXT = "#ffd9df";
const FAIL_CTX_ACTIVE_BG = "#7a2233";
const FAIL_SKIP_BG = "#e5285b";
const RETRYING_BG = "#4a3a12";
const RETRYING_RULE = "#e0a83c";
const RETRYING_LABEL = "#f0c674";
const RETRYING_TEXT = "#f5e6c8";
const READY_GREEN = "#3fa76f";
const LOCKED_BG = "#4a5866";

const FONT = "font-family:-apple-system,'Helvetica Neue',Arial,sans-serif";
const NO_ANIMATION = "opacity:1 !important;transition:none !important;animation:none !important";
const OUTLINE = "border:1px solid rgba(255,255,255,.35);";

export interface Presenter {
  beat(caption: Caption, action?: () => Promise<void>): Promise<void>;
  title(title: Caption, subtitle?: Caption): Promise<void>;
  /** Closing card: same chrome as {@link title}, but the advance button reads "End demo". */
  closing(title: Caption, subtitle?: Caption): Promise<void>;
  /** Opening card with a numbered list of the points the walk covers. */
  agenda(title: Caption, subtitle: Caption, points: readonly Caption[]): Promise<void>;
  /**
   * Show a red failure bar for a failed beat action, in the language the EN⇌DE button
   * last selected; resolves with the presenter's choice.
   */
  beatFailed(message: Caption): Promise<"retry" | "skip">;
  /** Repaint the failure bar in a running "Retrying" state while the beat's action re-runs. */
  beatRetrying(message: Caption): Promise<void>;
  /**
   * Repaint the caption bar of the beat currently on screen without advancing the step,
   * e.g. after a failure between beats was retried or skipped.
   */
  repaintCaption(): Promise<void>;
  /**
   * Flip the bar between "Step running" (▶ Next locked) and "Ready for ▶ Next". `beat()`
   * marks its whole action busy; an action that deliberately idles so the room can read
   * the screen marks that stretch not busy. {@link hold} does this for you.
   */
  setBusy(busy: boolean): Promise<void>;
  /** Set (or clear, with null) the standing use-case line in the top bar. */
  setUseCase(label: Caption | null): Promise<void>;
  /**
   * Hold the current screen for the audience. The bar reads "Ready" meanwhile; one ▶ Next
   * press ends exactly one hold, ⟲ Restart and a typed ⇉ step end it too (and are handled
   * by the next wait). Skipped entirely while a fast-forward is armed.
   */
  hold(ms: number): Promise<void>;
  /**
   * Run `run`; on failure show the failure bar with Retry / Skip instead of throwing
   * (unless {@link PresenterOptions.failFast}). Resolves with whether the failure bar
   * was shown.
   */
  runRecoverable(run: () => Promise<void>): Promise<boolean>;
  /** The file whose existence drives the given control out-of-band. */
  signalFile(kind: SignalKind): string;
  stop(): Promise<void>;
}

function pick(caption: Caption | undefined, lang: Lang): string {
  if (caption === undefined) return "";
  return typeof caption === "string" ? caption : caption[lang];
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Thrown out of a wait when the presenter asks for ⟲ Restart; {@link runPresentableWalk} re-runs the walk. */
export class PresenterRestartRequested extends Error {
  constructor() {
    super("presenter requested a fresh restart");
  }
}

export function defaultSignalPrefix(): string {
  return join(tmpdir(), "sn-presenter");
}

export function presenterSignalFile(signalPrefix: string, kind: SignalKind): string {
  return `${signalPrefix}-${kind}`;
}

export function stepManifestFile(signalPrefix: string, walk: string | undefined): string {
  return `${signalPrefix}-steplabels-${(walk ?? "walk").replace(/[^a-zA-Z0-9._-]/g, "_")}.json`;
}

const ANSI_SGR = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");

/**
 * Turn a thrown value into a failure-bar message: colour codes stripped, whitespace
 * collapsed, and cut to `maxChars` by keeping head AND tail. A Playwright click log puts
 * a long element dump between the locator (head) and the actionability verdict (tail),
 * so a head-only cut drops the part that says what blocked.
 */
export function formatFailMessage(error: unknown, maxChars = FAIL_MESSAGE_MAX_CHARS): string {
  const raw = error instanceof Error ? error.message : String(error);
  const message = raw.replace(ANSI_SGR, "").replace(/\s+/g, " ").trim();
  if (message.length <= maxChars) return message;
  const half = Math.floor((maxChars - 3) / 2);
  return `${message.slice(0, half)} … ${message.slice(-half)}`;
}

// WHY module scope: a jump to a step at or before the current one is a restart, which
// re-creates the presenter. The target must outlive the presenter that armed it so the
// replay knows where to stop.
let fastForwardTarget: number | null = null;

/** Whether a ⇉ fast-forward is armed; pacing helpers should skip their dwells while it is. */
export function fastForwardActive(): boolean {
  return fastForwardTarget !== null;
}

/** Drop an armed fast-forward, e.g. when a walk completes before reaching the target. */
export function clearFastForward(): void {
  fastForwardTarget = null;
}

function barStyle(theme: PresenterTheme, rule: string): string {
  return [
    "position:fixed;left:0;right:0;bottom:0;z-index:2147483647",
    "display:flex;align-items:center;gap:16px;padding:14px 22px",
    `background:${theme.barBg} !important;color:#fff;border-top:3px solid ${rule}`,
    NO_ANIMATION,
    FONT,
    "box-shadow:0 -6px 26px rgba(0,0,0,.30)",
    // WHY: click-transparent bar. An automated click on a page element at the bottom edge
    // must not be intercepted; the caption and the button cluster re-enable pointer events.
    "pointer-events:none",
  ].join(";");
}

function topBarStyle(theme: PresenterTheme): string {
  return [
    "position:fixed;left:0;right:0;top:0;z-index:2147483647",
    "display:flex;align-items:center;gap:16px;padding:14px 22px",
    `background:${theme.barBg} !important;color:#fff;border-bottom:3px solid ${theme.accent}`,
    NO_ANIMATION,
    FONT,
    "box-shadow:0 6px 26px rgba(0,0,0,.30)",
    "pointer-events:none",
  ].join(";");
}

function cardStyle(theme: PresenterTheme, listed: boolean): string {
  return [
    "position:fixed;inset:0;z-index:2147483647",
    "display:flex;flex-direction:column;align-items:center;justify-content:center",
    listed ? "gap:16px" : "gap:24px",
    `background:${theme.barBg} !important;color:#fff;text-align:center`,
    listed ? "padding:48px 64px;overflow-y:auto" : "padding:64px",
    NO_ANIMATION,
    FONT,
  ].join(";");
}

interface ButtonLook {
  bg: string;
  flag?: string;
  pad?: string;
  extra?: string;
  disabled?: boolean;
  tooltip?: string;
}

function button(id: string, text: string, look: ButtonLook): string {
  return (
    `<button id="${id}"` +
    (look.flag ? ` data-pflag="${look.flag}"` : "") +
    (look.tooltip ? ` title="${esc(look.tooltip)}"` : "") +
    (look.disabled ? " disabled" : "") +
    ` style="cursor:${look.disabled ? "default" : "pointer"};pointer-events:auto;border:none;border-radius:9px;` +
    `padding:${look.pad ?? "12px 20px"};font-size:14px;font-weight:700;background:${look.bg};color:#fff;${look.extra ?? ""}">` +
    esc(text) +
    "</button>"
  );
}

function withStep(text: string, step: number): string {
  return text.replace("{n}", String(step));
}

function contextButtons(contexts: PresenterContext[], activeIndex: number, activeBorder: string, activeBg: string): string {
  if (!contexts.length) return "";
  return (
    '<span style="display:flex;gap:8px">' +
    contexts
      .map(
        (c, i) =>
          `<button data-pctx="${i}" style="cursor:pointer;pointer-events:auto;border:1px solid ` +
          (i === activeIndex ? activeBorder : "rgba(255,255,255,.28)") +
          ";border-radius:7px;padding:8px 12px;font-size:13px;font-weight:600;background:" +
          (i === activeIndex ? activeBg : "transparent") +
          `;color:#fff">${esc(c.label)}</button>`,
      )
      .join("") +
    "</span>"
  );
}

function langButton(lang: Lang, pad = "8px 12px"): string {
  return button("__p_lang", lang === "en" ? "DE" : "EN", {
    bg: "transparent",
    flag: "__pLang",
    pad,
    extra: "border:1px solid rgba(255,255,255,.28)",
  });
}

function restartButton(labels: PresenterLabels): string {
  return button("__p_restart", labels.restart, { bg: "transparent", pad: "12px 14px", extra: OUTLINE });
}

interface BarModel {
  theme: PresenterTheme;
  labels: PresenterLabels;
  overlayId: string;
  step: number;
  caption: string;
  useCase: string | null;
  actor: string;
  contexts: PresenterContext[];
  activeIndex: number;
  lang: Lang;
  playing: boolean;
  monolingual: boolean;
  busy: boolean;
  fastForwardTo: number | null;
  stepLabels: { n: number; label: string }[];
}

function statusChip(m: BarModel): string {
  const spinner =
    `<span style="width:12px;height:12px;flex:none;border:2px solid ${m.theme.accent};` +
    'border-top-color:transparent;border-radius:50%;animation:__pspin .8s linear infinite"></span>';
  const shell = (inner: string, look: string) =>
    '<span style="display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:160px;' +
    `padding:9px 14px;border-radius:9px;font-size:13px;font-weight:600;white-space:nowrap;${look}">${inner}</span>`;
  const busyLook = `border:1px solid ${m.theme.accent};background:rgba(255,255,255,.06);color:#fff`;
  if (m.fastForwardTo !== null) return shell(spinner + esc(withStep(m.labels.fastForward, m.fastForwardTo)), busyLook);
  if (m.busy) return shell(spinner + esc(m.labels.stepRunning), busyLook);
  return shell(
    `<span style="width:10px;height:10px;flex:none;border-radius:50%;background:${READY_GREEN}"></span>` + esc(m.labels.ready),
    "border:1px solid rgba(255,255,255,.25);background:rgba(63,167,111,.14);color:#8fe0b0",
  );
}

function stepPicker(m: BarModel): string {
  const field = "border:1px solid rgba(255,255,255,.35);border-radius:9px;color:#fff;";
  return (
    '<span style="display:flex;align-items:center;gap:8px">' +
    `<select id="__p_ff_sel" title="${esc(m.labels.stepSelectHint)}" style="pointer-events:auto;` +
    `max-width:240px;padding:10px 8px;${field}background:rgba(255,255,255,.10);font-size:13px;font-weight:600">` +
    `<option value="">${esc(m.labels.stepSelect)}</option>` +
    m.stepLabels.map((s) => `<option value="${s.n}" style="color:#111">${s.n} — ${esc(s.label)}</option>`).join("") +
    "</select>" +
    '<input id="__p_ff_n" type="number" min="1" placeholder="#" style="pointer-events:auto;' +
    `width:56px;padding:10px 8px;${field}background:rgba(255,255,255,.08);font-size:14px;font-weight:700;text-align:center">` +
    button("__p_ff", m.labels.goToStep, {
      bg: "transparent",
      pad: "12px 14px",
      extra: OUTLINE,
      tooltip: m.labels.goToStepHint,
    }) +
    "</span>"
  );
}

function renderBar(m: BarModel, expanded: boolean): string {
  const locked = m.busy || m.fastForwardTo !== null;
  // WHY this wrapper re-enables pointer events across the whole button region and eats the
  // bar's padding: a presenter press that misses ▶ Next by a few pixels must be absorbed,
  // not fall through the click-transparent bar onto the app.
  const cluster =
    '<span style="align-self:stretch;display:flex;align-items:center;gap:16px;pointer-events:auto;' +
    'margin:-14px -22px -14px 0;padding:14px 22px 14px 0">' +
    statusChip(m) +
    // WHY disabled while the walk drives the UI: a press mid-drive lands against a page the
    // walk is still building. A disabled button still absorbs the click.
    button("__p_next", m.labels.next, {
      bg: locked ? LOCKED_BG : m.theme.accent,
      flag: "__pAdv",
      pad: "12px 24px",
      extra: `font-size:15px;color:${locked ? "rgba(255,255,255,.5)" : m.theme.accentText}`,
      disabled: locked,
    }) +
    button("__p_expand", expanded ? "▼" : "▲", {
      bg: "transparent",
      pad: "12px 12px",
      extra: OUTLINE + "font-size:12px",
    }) +
    "</span>";
  const panel =
    '<div id="__p_panel" style="position:absolute;right:22px;bottom:calc(100% + 10px);display:' +
    (expanded ? "flex" : "none") +
    `;align-items:center;gap:10px;padding:12px 16px;background:${m.theme.barBg};` +
    `border:1px solid rgba(255,255,255,.22);border-top:3px solid ${m.theme.accent};` +
    'border-radius:12px;box-shadow:0 -6px 26px rgba(0,0,0,.30);pointer-events:auto">' +
    contextButtons(m.contexts, m.activeIndex, m.theme.accent, m.theme.accent) +
    (m.monolingual ? "" : langButton(m.lang)) +
    (m.playing
      ? button("__p_pause", m.labels.pause, { bg: m.theme.playBg, flag: "__pPause" })
      : button("__p_play", m.labels.play, { bg: m.theme.playBg, flag: "__pPlay" })) +
    stepPicker(m) +
    restartButton(m.labels) +
    button("__p_newtab", m.labels.newTab, { bg: "transparent", pad: "12px 14px", extra: OUTLINE }) +
    "</div>";
  return (
    "<style>@keyframes __pspin{to{transform:rotate(360deg)}}</style>" +
    '<span style="flex:1;font-size:18px;font-weight:600;line-height:1.3;pointer-events:auto;user-select:text;cursor:text">' +
    esc(m.caption) +
    "</span>" +
    cluster +
    panel
  );
}

function renderTopBar(m: BarModel): string {
  return (
    '<span style="font:700 14px ui-monospace,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:' +
    `${m.theme.stepColor};white-space:nowrap">${esc(m.labels.step)} ${m.step}</span>` +
    (m.useCase
      ? '<span style="font-size:19px;font-weight:600;line-height:1.3;color:#fff;white-space:nowrap;overflow:hidden;' +
        `text-overflow:ellipsis;max-width:44vw">${esc(m.useCase)}</span>`
      : "") +
    '<span style="flex:1"></span>' +
    `<span id="${m.overlayId}_topme" style="font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;` +
    `text-overflow:ellipsis;max-width:40vw">${esc(m.actor)}</span>`
  );
}

interface FailBarModel {
  labels: PresenterLabels;
  step: number;
  caption: string;
  message: string;
  retrying: boolean;
  contexts: PresenterContext[];
  activeIndex: number;
  lang: Lang;
  monolingual: boolean;
}

function renderFailBar(m: FailBarModel): string {
  const head = m.retrying
    ? m.step > 0 ? withStep(m.labels.retryingAt, m.step) : m.labels.retrying
    : m.step > 0 ? withStep(m.labels.beatFailedAt, m.step) : m.labels.beatFailed;
  return (
    '<span style="font:600 12px ui-monospace,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:' +
    `${m.retrying ? RETRYING_LABEL : FAIL_LABEL};white-space:nowrap">${esc(head)}</span>` +
    // WHY min-width:0 + overflow-wrap: a flex item will not shrink below its longest
    // unbreakable token, and a long locator pushed Retry / Skip off screen. The span is
    // selectable so the presenter can copy the error out.
    '<span style="flex:1;min-width:0;overflow-wrap:anywhere;font-size:15px;font-weight:500;line-height:1.3;' +
    `pointer-events:auto;user-select:text;cursor:text;color:${m.retrying ? RETRYING_TEXT : FAIL_TEXT}">` +
    esc(m.caption ? `${m.caption} — ${m.message}` : m.message) +
    "</span>" +
    (m.retrying
      ? ""
      : contextButtons(m.contexts, m.activeIndex, FAIL_LABEL, FAIL_CTX_ACTIVE_BG) +
        (m.monolingual ? "" : langButton(m.lang)) +
        restartButton(m.labels) +
        button("__p_retry", m.labels.retry, { bg: "#3a5a7c", flag: "__pRetry", pad: "12px 22px" }) +
        button("__p_skip", m.labels.skip, { bg: FAIL_SKIP_BG, flag: "__pSkip", pad: "12px 22px" }))
  );
}

interface CardModel {
  theme: PresenterTheme;
  title: string;
  subtitle: string;
  points: string[];
  brandLabel: string;
  lang: Lang;
  monolingual: boolean;
  nextLabel: string;
}

function renderCard(m: CardModel): string {
  const listed = m.points.length > 0;
  return (
    (m.brandLabel
      ? '<div style="font:600 13px ui-monospace,Menlo,monospace;letter-spacing:.24em;text-transform:uppercase;color:' +
        `${m.theme.stepColor}">${esc(m.brandLabel)}</div>`
      : "") +
    `<div style="width:104px;height:2px;background:${m.theme.accent}"></div>` +
    `<h1 style="margin:0;color:#fff;font-size:${listed ? "38px" : "52px"};font-weight:700;letter-spacing:-.02em;max-width:22ch;line-height:1.06">` +
    esc(m.title) +
    "</h1>" +
    `<p style="margin:0;color:${m.theme.cardSubtitle};font-size:${listed ? "17px" : "20px"};max-width:52ch;line-height:1.5">` +
    esc(m.subtitle) +
    "</p>" +
    (listed
      ? '<ol style="margin:4px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:11px;text-align:left;max-width:64ch">' +
        m.points
          .map(
            (p, i) =>
              '<li style="display:flex;gap:14px;align-items:baseline;color:#e8f0f8;font-size:18px;line-height:1.4">' +
              `<span style="flex:none;min-width:22px;color:${m.theme.accent};font-weight:700;font-variant-numeric:tabular-nums">` +
              `${i + 1}</span><span>${esc(p)}</span></li>`,
          )
          .join("") +
        "</ol>"
      : "") +
    '<div style="display:flex;gap:12px;margin-top:12px">' +
    (m.monolingual ? "" : langButton(m.lang, "12px 18px")) +
    button("__p_next", m.nextLabel, {
      bg: m.theme.accent,
      flag: "__pAdv",
      pad: "13px 28px",
      extra: `font-size:15px;color:${m.theme.accentText}`,
    }) +
    "</div>"
  );
}

interface MountArgs {
  id: string;
  kind: "bar" | "fail" | "card";
  html: string;
  style: string;
  topHtml: string | null;
  topStyle: string;
  resetFlags: string[];
  armedBg: string;
  restartConfirm: string;
  restarting: string;
  stage: {
    toastSelector: string;
    stickyTopSelector: string | null;
    hiddenSelectors: string[];
  };
}

/**
 * Runs in the page. The overlay lives in a CLOSED shadow root so Playwright locators and
 * a walk's full-page text assertions cannot see caption text; the root is stashed on the
 * host as `_sr` so tests can still reach in.
 */
function mountInPage(a: MountArgs): void {
  const w = window as unknown as Record<string, unknown>;
  for (const flag of a.resetFlags) w[flag] = flag === "__pGoto" || flag === "__pFF" ? null : false;
  type Host = HTMLElement & { _sr?: ShadowRoot };
  let host = document.getElementById(a.id) as Host | null;
  if (!host) {
    host = document.createElement("div") as Host;
    host.id = a.id;
    host._sr = host.attachShadow({ mode: "closed" });
    document.body.appendChild(host);
  }
  const root = host._sr as ShadowRoot;
  const ensure = (suffix: string): HTMLElement => {
    let el = root.getElementById(a.id + suffix);
    if (!el) {
      el = document.createElement("div");
      el.id = a.id + suffix;
      root.appendChild(el);
    }
    return el;
  };
  if (a.kind === "card") {
    root.getElementById(a.id + "_bar")?.remove();
    root.getElementById(a.id + "_top")?.remove();
    document.getElementById(a.id + "_toastfix")?.remove();
    const card = ensure("_card");
    card.setAttribute("style", a.style);
    card.innerHTML = a.html;
  } else {
    root.getElementById(a.id + "_card")?.remove();
    const bar = ensure("_bar");
    bar.setAttribute("style", a.style);
    bar.innerHTML = a.html;
    if (a.topHtml !== null) {
      // Appended after the bar so the bar stays the root's firstElementChild.
      const top = ensure("_top");
      top.setAttribute("style", a.topStyle);
      top.innerHTML = a.topHtml;
    }
    const topHeight = (root.getElementById(a.id + "_top") as HTMLElement | null)?.offsetHeight ?? 0;
    let stage = document.getElementById(a.id + "_toastfix") as HTMLStyleElement | null;
    if (!stage) {
      stage = document.createElement("style");
      stage.id = a.id + "_toastfix";
      document.head.appendChild(stage);
    }
    // WHY body padding + scroll-margin: in-flow content (a form footer) scrolled to the
    // viewport edge would sit under the fixed bars and fail Playwright's hit test.
    stage.textContent =
      a.stage.toastSelector + "{bottom:" + (bar.offsetHeight + 8) + "px !important;}" +
      "body{padding-bottom:" + bar.offsetHeight + "px !important;padding-top:" + topHeight + "px !important;}" +
      "*{scroll-margin-bottom:" + (bar.offsetHeight + 8) + "px;scroll-margin-top:" + (topHeight + 8) + "px;}" +
      (a.stage.stickyTopSelector ? a.stage.stickyTopSelector + "{top:" + topHeight + "px !important;}" : "") +
      (a.stage.hiddenSelectors.length ? a.stage.hiddenSelectors.join(",") + "{display:none !important;}" : "");
  }

  root.querySelectorAll("[data-pflag]").forEach((el) => {
    (el as HTMLElement).onclick = () => (w[el.getAttribute("data-pflag") as string] = true);
  });
  root.querySelectorAll("[data-pctx]").forEach((el) => {
    (el as HTMLElement).onclick = () => (w.__pGoto = el.getAttribute("data-pctx"));
  });

  const restartBtn = root.getElementById("__p_restart") as HTMLButtonElement | null;
  if (restartBtn) {
    // WHY two-step arm and not confirm(): Playwright auto-dismisses native dialogs.
    const idle = restartBtn.innerHTML;
    let armed = false;
    let disarmTimer: ReturnType<typeof setTimeout> | undefined;
    restartBtn.onclick = () => {
      if (armed) {
        if (disarmTimer !== undefined) clearTimeout(disarmTimer);
        restartBtn.textContent = a.restarting;
        w.__pRestart = true;
        return;
      }
      armed = true;
      restartBtn.textContent = a.restartConfirm;
      restartBtn.style.background = a.armedBg;
      restartBtn.style.border = "1px solid " + a.armedBg;
      disarmTimer = setTimeout(() => {
        armed = false;
        restartBtn.innerHTML = idle;
        restartBtn.style.background = "transparent";
        restartBtn.style.border = "1px solid rgba(255,255,255,.35)";
      }, 4000);
    };
  }

  const panel = root.getElementById("__p_panel");
  const expandBtn = root.getElementById("__p_expand");
  if (panel && expandBtn) {
    expandBtn.onclick = () => {
      const open = w.__pExpanded !== true;
      w.__pExpanded = open;
      panel.style.display = open ? "flex" : "none";
      expandBtn.textContent = open ? "▼" : "▲";
    };
  }

  const newTab = root.getElementById("__p_newtab");
  if (newTab) newTab.onclick = () => void window.open(window.location.href, "_blank");

  const armStep = (value: string): boolean => {
    const stepNo = Math.floor(Number(value));
    if (!Number.isFinite(stepNo) || stepNo < 1) return false;
    w.__pFFDraft = "";
    w.__pFF = stepNo;
    return true;
  };
  const ffInput = root.getElementById("__p_ff_n") as HTMLInputElement | null;
  const ffBtn = root.getElementById("__p_ff");
  if (ffInput && ffBtn) {
    // WHY the draft mirror: the bar is rebuilt on every repaint, which would eat digits mid-typing.
    ffInput.value = typeof w.__pFFDraft === "string" ? (w.__pFFDraft as string) : "";
    ffInput.oninput = () => (w.__pFFDraft = ffInput.value);
    ffBtn.onclick = () => void armStep(ffInput.value);
    // WHY stopPropagation: keystrokes would bubble out of the shadow host into app hotkeys.
    ffInput.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") armStep(ffInput.value);
    };
  }
  const ffSel = root.getElementById("__p_ff_sel") as HTMLSelectElement | null;
  if (ffSel) ffSel.onchange = () => void armStep(ffSel.value);
}

interface Signals {
  adv: boolean;
  lang: boolean;
  play: boolean;
  pause: boolean;
  goto: number | null;
  restart: boolean;
  ff: number | null;
}

const NO_SIGNALS: Signals = { adv: false, lang: false, play: false, pause: false, goto: null, restart: false, ff: null };

export async function createPresenter(page: Page, opts: PresenterOptions = {}): Promise<Presenter> {
  const contexts = opts.contexts ?? [];
  const theme: PresenterTheme = { ...DEFAULT_THEME, ...opts.theme };
  const overlayId = opts.overlayId ?? DEFAULT_OVERLAY_ID;
  const signalPrefix = opts.signalPrefix ?? defaultSignalPrefix();
  const autoAdvanceMs = opts.autoAdvanceMs ?? DEFAULT_AUTO_ADVANCE_MS;
  const actorRefreshMs = opts.actorRefreshMs ?? DEFAULT_ACTOR_REFRESH_MS;
  const brandLabel = opts.brandLabel ?? "";
  const monolingual = opts.monolingual ?? false;
  const gateIntro = opts.gateIntro ?? false;
  const shotDir = opts.shotDir;
  const shotPrefix = opts.shotPrefix ? `${opts.shotPrefix}-` : "";
  const stage = {
    toastSelector: opts.toastViewportSelector ?? DEFAULT_TOAST_SELECTOR,
    stickyTopSelector: opts.stickyTopSelector ?? null,
    hiddenSelectors: opts.hiddenSelectors ?? [],
  };
  const labels: Record<Lang, PresenterLabels> = {
    en: { ...DEFAULT_LABELS.en, ...opts.labels?.en },
    de: { ...DEFAULT_LABELS.de, ...opts.labels?.de },
  };
  let lang: Lang = opts.lang ?? "en";
  let autoPlay = opts.autoPlay ?? false;
  let step = 0;
  let useCase: Caption | null = null;
  // WHY the authored Caption and not a rendered string: a language toggle mid-beat must
  // apply to every later repaint, whichever path triggers it.
  let liveCaption: Caption = "";
  // WHY state here and not a paint argument: the framenavigated repaint only knows the
  // caption, and must not flip a running beat to "Ready".
  let running = false;
  let barShown = false;
  let holdDepth = 0;
  let holdResume = false;
  let actorText = "";
  let actorFetchedAt = 0;
  let actorInFlight = false;

  mkdirSync(dirname(signalPrefix), { recursive: true });
  const signalFile = (kind: SignalKind) => presenterSignalFile(signalPrefix, kind);

  function consumeFileSignal(kind: SignalKind): boolean {
    const file = signalFile(kind);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }

  // WHY restart is kept: nothing reads signal files while an action runs, so a restart
  // touched during a failing action would otherwise be deleted unread.
  function clearStaleFileSignals(): void {
    for (const kind of ["next", "retry", "skip"] as const) rmSync(signalFile(kind), { force: true });
  }

  const manifestFile = stepManifestFile(signalPrefix, opts.shotPrefix);
  const stepLabels: Record<number, Caption> = (() => {
    if (!existsSync(manifestFile)) return {};
    try {
      return JSON.parse(readFileSync(manifestFile, "utf-8")) as Record<number, Caption>;
    } catch (readFailed) {
      console.debug("presenter: step-label manifest unreadable, starting from empty", readFailed);
      return {};
    }
  })();

  // WHY: a beat's action often starts with a navigation, and the fresh document has no
  // bar. Repaint as soon as the new document is ready so the bar stays up during input.
  let liveRepaint: (() => Promise<void>) | null = null;
  const onNavigated = (frame: unknown) => {
    if (frame !== page.mainFrame() || !liveRepaint) return;
    void page
      .waitForLoadState("domcontentloaded")
      .then(() => liveRepaint?.())
      .catch(() => {});
  };
  page.on("framenavigated", onNavigated);

  // WHY retire before throwing: the walk re-runs with a NEW presenter; this one's
  // navigation listener would otherwise keep repainting its stale caption over it.
  function requestRestart(): never {
    liveRepaint = null;
    page.off("framenavigated", onNavigated);
    throw new PresenterRestartRequested();
  }

  function requestFreshRestart(): never {
    fastForwardTarget = null;
    return requestRestart();
  }

  function activeContextIndex(): number {
    if (!contexts.length) return -1;
    let origin: string;
    try {
      origin = new URL(page.url()).origin;
    } catch (_opaqueUrl) {
      // opaque page URL (about:blank during navigation): no context is active
      return -1;
    }
    return contexts.findIndex((c) => {
      try {
        return new URL(c.url).origin === origin;
      } catch (_badUrl) {
        // malformed context URL: cannot be the active one
        return false;
      }
    });
  }

  function refreshActor(): void {
    if (!opts.actor || actorInFlight || Date.now() - actorFetchedAt < actorRefreshMs) return;
    actorInFlight = true;
    opts
      .actor()
      .then(async (text) => {
        actorFetchedAt = Date.now();
        if (text === actorText) return;
        actorText = text;
        await page.evaluate(
          ({ id, text }) => {
            const host = document.getElementById(id) as (HTMLElement & { _sr?: ShadowRoot }) | null;
            const el = host?._sr?.getElementById(id + "_topme");
            if (el) el.textContent = text;
          },
          { id: overlayId, text },
        );
      })
      .catch((failed) => {
        actorFetchedAt = Date.now();
        console.debug("presenter: actor lookup failed, keeping the last known value", failed);
      })
      .finally(() => (actorInFlight = false));
  }

  async function mount(args: Pick<MountArgs, "kind" | "html" | "style" | "topHtml" | "topStyle" | "resetFlags">): Promise<void> {
    await page.evaluate(mountInPage, {
      ...args,
      id: overlayId,
      armedBg: theme.accentDark,
      restartConfirm: labels[lang].restartConfirm,
      restarting: labels[lang].restarting,
      stage,
    });
  }

  async function paintBar(): Promise<void> {
    barShown = true;
    refreshActor();
    const model: BarModel = {
      theme,
      labels: labels[lang],
      overlayId,
      step,
      caption: pick(liveCaption, lang),
      useCase: useCase === null ? null : pick(useCase, lang),
      actor: actorText,
      contexts,
      activeIndex: activeContextIndex(),
      lang,
      playing: autoPlay,
      monolingual,
      busy: running,
      fastForwardTo: fastForwardTarget,
      stepLabels: Object.keys(stepLabels)
        .map((k) => ({ n: Number(k), label: pick(stepLabels[Number(k)], lang) }))
        .sort((a, b) => a.n - b.n),
    };
    const expanded = await page
      .evaluate(() => (window as unknown as Record<string, unknown>).__pExpanded === true)
      .catch(() => false);
    // WHY only these flags reset on paint: a beat repaints after its action and on every
    // navigation inside it, so Next, Restart, Play, Pause and ⇉ pressed mid-action must
    // survive until a wait consumes them.
    await mount({
      kind: "bar",
      html: renderBar(model, expanded),
      style: barStyle(theme, theme.accent),
      topHtml: renderTopBar(model),
      topStyle: topBarStyle(theme),
      resetFlags: ["__pLang", "__pGoto", "__pRetry", "__pSkip"],
    });
  }

  async function paintFailBar(failure: Caption, retrying: boolean): Promise<void> {
    barShown = true;
    await mount({
      kind: "fail",
      html: renderFailBar({
        labels: labels[lang],
        step,
        caption: pick(liveCaption, lang),
        message: pick(failure, lang),
        retrying,
        contexts,
        activeIndex: activeContextIndex(),
        lang,
        monolingual,
      }),
      style:
        barStyle(theme, retrying ? RETRYING_RULE : FAIL_RULE) +
        `;background:${retrying ? RETRYING_BG : FAIL_BG} !important`,
      topHtml: null,
      topStyle: "",
      // WHY the failure bar clears Restart: a click that landed just before the beat failed
      // must not restart a walk the presenter only wanted to retry.
      resetFlags: ["__pRetry", "__pSkip", "__pRestart", "__pGoto", "__pLang"],
    });
  }

  async function paintCard(title: string, subtitle: string, points: string[], nextLabel: string): Promise<void> {
    barShown = false;
    await mount({
      kind: "card",
      html: renderCard({ theme, title, subtitle, points, brandLabel, lang, monolingual, nextLabel }),
      style: cardStyle(theme, points.length > 0),
      topHtml: null,
      topStyle: "",
      // WHY Next is cleared but Restart is not: a leftover Next must not skip the card,
      // a Restart is an abort the presenter still means.
      resetFlags: ["__pAdv", "__pLang"],
    });
  }

  async function readSignals(): Promise<Signals> {
    return page
      .evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        const out = {
          adv: !!w.__pAdv,
          lang: !!w.__pLang,
          play: !!w.__pPlay,
          pause: !!w.__pPause,
          goto: w.__pGoto == null ? null : Number(w.__pGoto),
          restart: !!w.__pRestart,
          ff: w.__pFF == null ? null : Number(w.__pFF),
        };
        w.__pAdv = false;
        w.__pLang = false;
        w.__pPlay = false;
        w.__pPause = false;
        w.__pGoto = null;
        w.__pRestart = false;
        w.__pFF = null;
        return out;
      })
      .catch(() => NO_SIGNALS);
  }

  async function overlayPresent(): Promise<boolean> {
    return page
      .evaluate((id) => {
        const host = document.getElementById(id) as (HTMLElement & { _sr?: ShadowRoot }) | null;
        return !!host?._sr && host._sr.childElementCount > 0;
      }, overlayId)
      .catch(() => true);
  }

  async function switchContext(index: number | null, repaint: () => Promise<void>): Promise<boolean> {
    if (index == null || !contexts[index]) return false;
    await page.goto(contexts[index].url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await repaint().catch(() => {});
    return true;
  }

  async function waitForAdvance(repaint: () => Promise<void>, gateManually = false): Promise<void> {
    // WHY: an armed fast-forward ends every wait short of the target the moment its action
    // is done. Restart still aborts, and a newly typed step re-targets mid-flight.
    if (fastForwardTarget !== null) {
      if (consumeFileSignal("restart")) requestFreshRestart();
      const s = await readSignals();
      if (s.restart) requestFreshRestart();
      if (s.ff !== null) fastForwardTarget = s.ff;
      if (step < fastForwardTarget) return;
      if (s.ff !== null && s.ff <= step) requestRestart();
      fastForwardTarget = null;
      await repaint().catch(() => {});
    }
    let waited = 0;
    for (;;) {
      if (consumeFileSignal("restart")) requestFreshRestart();
      if (consumeFileSignal("next")) return;
      // WHY: a manual navigation loads a fresh document without the bar; repaint it.
      if (!(await overlayPresent())) await repaint().catch(() => {});
      const s = await readSignals();
      if (s.restart) requestFreshRestart();
      // WHY ahead of adv: a forward target arms and advances; a target at or before this
      // step can only be reached by replaying from a clean board, i.e. a restart.
      if (s.ff !== null) {
        fastForwardTarget = s.ff;
        if (s.ff > step) return;
        requestRestart();
      }
      if (s.play) {
        // On a gated intro card ▶ Play is the kick-off, not just a mode switch.
        if (gateManually) return;
        autoPlay = true;
        await repaint().catch(() => {});
      }
      if (s.pause) {
        autoPlay = false;
        waited = 0;
        await repaint().catch(() => {});
      }
      if (await switchContext(s.goto, repaint)) continue;
      if (s.lang) {
        lang = lang === "en" ? "de" : "en";
        await repaint().catch(() => {});
        continue;
      }
      if (s.adv) return;
      if (!gateManually && autoPlay) {
        waited += POLL_MS;
        if (waited >= autoAdvanceMs) return;
      }
      await page.waitForTimeout(POLL_MS);
    }
  }

  // WHY the stylesheet goes too: left behind, it keeps padding the body and lifting the
  // toasts for the rest of the document's life.
  async function clearOverlay(): Promise<void> {
    barShown = false;
    await page
      .evaluate((id) => {
        document.getElementById(id)?.remove();
        document.getElementById(id + "_toastfix")?.remove();
      }, overlayId)
      .catch(() => {});
  }

  async function showCard(title: Caption, subtitle: Caption | undefined, points: readonly Caption[], advance: "start" | "endDemo") {
    const repaint = () =>
      paintCard(pick(title, lang), pick(subtitle, lang), points.map((p) => pick(p, lang)), labels[lang][advance]);
    await repaint();
    await waitForAdvance(repaint, gateIntro);
    await clearOverlay();
  }

  async function setBusy(busy: boolean): Promise<void> {
    if (running === busy) return;
    running = busy;
    // WHY gated: liveRepaint outlives its beat, so repainting while nothing is shown
    // would resurrect the previous beat's bar.
    if (!barShown) return;
    await liveRepaint?.().catch(() => {});
  }

  async function pollingHold(ms: number): Promise<void> {
    // WHY Next is consumed but Restart and ⇉ are only peeked: one press ends exactly one
    // hold, and the following wait turns Restart / ⇉ into their real effect. Pause is not
    // an interrupt: pressing it to slow down must never shorten a hold.
    for (let waited = 0; waited < ms; waited += POLL_MS) {
      const interrupted = await page
        .evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          if (w.__pRestart) return true;
          if (w.__pFF != null) return true;
          if (!w.__pAdv) return false;
          w.__pAdv = false;
          return true;
        })
        .catch(() => false);
      if (interrupted) return;
      await page.waitForTimeout(POLL_MS);
    }
  }

  async function beatFailed(message: Caption): Promise<"retry" | "skip"> {
    console.error(`[presenter] beat ${step} FAILED — ${pick(liveCaption, lang)} — ${pick(message, lang)}`);
    const chosen = (c: "retry" | "skip"): "retry" | "skip" => {
      console.error(`[presenter] beat ${step} ${c === "retry" ? "retrying" : "SKIPPED"}`);
      return c;
    };
    const repaint = () => paintFailBar(message, false);
    liveRepaint = repaint;
    clearStaleFileSignals();
    await repaint().catch(() => {});
    for (;;) {
      if (consumeFileSignal("restart")) requestFreshRestart();
      if (consumeFileSignal("retry")) return chosen("retry");
      if (consumeFileSignal("skip")) return chosen("skip");
      if (!(await overlayPresent())) await repaint().catch(() => {});
      const choice = await page
        .evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          const out = w.__pRetry ? "retry" : w.__pSkip ? "skip" : null;
          w.__pRetry = false;
          w.__pSkip = false;
          return out;
        })
        .catch(() => null);
      if (choice === "retry" || choice === "skip") return chosen(choice);
      const s = await readSignals();
      if (s.restart) requestFreshRestart();
      if (await switchContext(s.goto, repaint)) continue;
      if (s.lang) {
        lang = lang === "en" ? "de" : "en";
        await repaint().catch(() => {});
        continue;
      }
      await page.waitForTimeout(POLL_MS);
    }
  }

  async function beatRetrying(message: Caption): Promise<void> {
    const repaint = () => paintFailBar(message, true);
    liveRepaint = repaint;
    await repaint().catch(() => {});
  }

  return {
    // WHY act first, then hold: the caption paints, the action runs beneath it, the
    // caption re-asserts over the result, and only then does the presenter wait.
    async beat(caption, action) {
      step += 1;
      stepLabels[step] = caption;
      try {
        writeFileSync(manifestFile, JSON.stringify(stepLabels));
      } catch (writeFailed) {
        console.debug("presenter: step-label manifest write failed, this step will be absent from the dropdown after a restart", writeFailed);
      }
      liveCaption = caption;
      const repaint = paintBar;
      liveRepaint = repaint;
      // WHY: a Next that outlived the previous beat must not skip this one on sight.
      await page.evaluate(() => ((window as unknown as Record<string, unknown>).__pAdv = false)).catch(() => {});
      running = true;
      await repaint().catch(() => {});
      if (action) await action();
      running = false;
      await repaint().catch(() => {});
      if (shotDir) {
        await page
          .screenshot({ path: `${shotDir}/${shotPrefix}beat-${String(step).padStart(2, "0")}.png` })
          .catch(() => {});
      }
      await waitForAdvance(repaint);
      if (opts.onBeatEnd) await opts.onBeatEnd();
      await clearOverlay();
    },

    title: (title, subtitle) => showCard(title, subtitle, [], "start"),

    closing: (title, subtitle) => showCard(title, subtitle, [], "endDemo"),

    agenda: (title, subtitle, points) => showCard(title, subtitle, points, "start"),

    beatFailed,

    beatRetrying,

    async repaintCaption() {
      liveRepaint = paintBar;
      await paintBar().catch(() => {});
    },

    setBusy,

    async setUseCase(label) {
      useCase = label;
      if (!barShown) return;
      await liveRepaint?.().catch(() => {});
    },

    async hold(ms) {
      if (fastForwardTarget !== null) return;
      holdDepth += 1;
      if (holdDepth === 1) {
        holdResume = running;
        await setBusy(false);
      }
      try {
        await pollingHold(ms);
      } finally {
        holdDepth -= 1;
        if (holdDepth === 0) await setBusy(holdResume);
      }
    },

    async runRecoverable(run) {
      let showedFailBar = false;
      for (;;) {
        try {
          await run();
          return showedFailBar;
        } catch (e) {
          if (opts.failFast || e instanceof PresenterRestartRequested) throw e;
          showedFailBar = true;
          const message = formatFailMessage(e);
          if ((await beatFailed(message)) === "skip") return showedFailBar;
          await beatRetrying(message);
        }
      }
    },

    signalFile,

    async stop() {
      liveRepaint = null;
      page.off("framenavigated", onNavigated);
      await clearOverlay();
    },
  };
}

export interface FinishedCard {
  title: string;
  subtitle: string;
  button: string;
}

export const DEFAULT_FINISHED_CARD: FinishedCard = {
  title: "✓ Demo finished",
  subtitle: "The whole demo has ended.",
  button: "▶ Close",
};

export interface PresentableWalkOptions {
  /** One run of the walk, from its first beat. */
  walk: () => Promise<void>;
  /** Restore the walk's starting data before a restarted run. */
  reset: () => void | Promise<void>;
  /** Shown while {@link reset} runs. */
  restartMessage?: string;
  /**
   * Paint an end card after the walk completes and hold until it is clicked (or three
   * minutes pass), so the room can tell the demo ended rather than broke. Set it only on
   * a spec's final walk.
   */
  finishedCard?: FinishedCard;
}

const FINISHED_POLL_MS = 250;
const FINISHED_MAX_HOLD_MS = 180_000;
const SCREEN_CARD_STYLE =
  "position:fixed;inset:0;z-index:2147483000;background:#0c1420;color:#fff;display:flex;" +
  `flex-direction:column;gap:22px;align-items:center;justify-content:center;${FONT}`;

async function paintRestartCard(page: Page, message: string): Promise<void> {
  await page
    .evaluate(
      ({ style, message }) => {
        const el = document.createElement("div");
        el.id = "__sn_restart_card";
        el.setAttribute("style", style + ";font-size:28px");
        el.textContent = message;
        document.body.appendChild(el);
      },
      { style: SCREEN_CARD_STYLE, message },
    )
    .catch(() => {});
}

async function holdOnFinishedCard(page: Page, card: FinishedCard): Promise<void> {
  await page
    .evaluate(
      ({ style, card }) => {
        const el = document.createElement("div");
        el.id = "__sn_finished_card";
        el.setAttribute("style", style);
        const title = document.createElement("div");
        title.setAttribute("style", "font-size:42px;font-weight:700");
        title.textContent = card.title;
        const subtitle = document.createElement("div");
        subtitle.setAttribute("style", "font-size:19px;color:#9fb3c8");
        subtitle.textContent = card.subtitle;
        const ack = document.createElement("button");
        ack.id = "__sn_finished_ack";
        ack.setAttribute(
          "style",
          "cursor:pointer;border:none;border-radius:10px;padding:14px 30px;font-size:16px;font-weight:700;background:#2f6f4f;color:#fff",
        );
        ack.textContent = card.button;
        const w = window as unknown as Record<string, unknown>;
        w.__snFinishedAck = false;
        ack.onclick = () => (w.__snFinishedAck = true);
        el.append(title, subtitle, ack);
        document.body.appendChild(el);
      },
      { style: SCREEN_CARD_STYLE, card },
    )
    .catch(() => {});
  for (let waited = 0; waited < FINISHED_MAX_HOLD_MS; waited += FINISHED_POLL_MS) {
    const acked = await page
      .evaluate(() => (window as unknown as Record<string, unknown>).__snFinishedAck === true)
      .catch(() => true);
    if (acked) return;
    await page.waitForTimeout(FINISHED_POLL_MS);
  }
}

/**
 * Run a presenter walk with ⟲ Restart wired up: on {@link PresenterRestartRequested} the
 * restart card is shown, `reset` runs and the walk starts again from its first beat. Any
 * other failure propagates. An armed fast-forward that the walk never reached is dropped
 * when it completes, so it cannot leak into a sibling walk.
 */
export async function runPresentableWalk(page: Page, opts: PresentableWalkOptions): Promise<void> {
  for (;;) {
    try {
      await opts.walk();
      clearFastForward();
      if (opts.finishedCard) await holdOnFinishedCard(page, opts.finishedCard);
      return;
    } catch (e) {
      if (!(e instanceof PresenterRestartRequested)) throw e;
      await paintRestartCard(page, opts.restartMessage ?? "Restarting, reloading fresh data…");
      await opts.reset();
      await page.evaluate(() => document.getElementById("__sn_restart_card")?.remove()).catch(() => {});
    }
  }
}
