# Presenter port notes (0.5.0 to 0.6.0)

Source: IAM `frontend/e2e/helpers/presenter.ts` and the presenter parts of
`demo-driver.ts`, from IAM 07ec0cd765 (the 0.5.0 extraction base) to `origin/main`
as of 2026-09-28.

## Why one feature commit instead of one commit per IAM commit

Several IAM commits replace each other's intermediate state (d0af793a32 "never dim
▶ Next" was replaced in 0fd7f6b323 by a disabled ▶ Next; the 758b7f2b86 per-beat
auto-advance was deleted again in 9b977fb92f). The package was ported straight to the
end state and restructured while doing so: bar, top bar, failure bar and card HTML are
built by plain functions in Node and mounted by one in-page routine, which replaced
three copies of the host setup and two copies of the Restart arm logic. DOM ids are
unchanged (`<id>_bar`, `_top`, `_card`, `_toastfix`, `__p_*`, `_sr`), so IAM's
geometry, restart and fast-forward specs can keep reading them.

## IAM commit to package feature

| IAM commit | Ported as |
| --- | --- |
| 1864160e45 | Failure bar keeps contexts and language live; readSignals in `beatFailed`. |
| 47d96f4340 | Accent (theme `accent`/`stepColor`/`accentText`), `monolingual`, `shotPrefix`, `repaintCaption`, restart file signal, Restart on the failure bar, failure message wrapping, U+25AE Pause glyph, `runPresentableWalk`, `formatFailMessage`. |
| b6d72bd2fc | `agenda()` card with its tighter style. |
| 758b7f2b86 | Interruptible dwell, now `hold(ms)`. Per-beat auto-advance not ported (IAM deleted it in 9b977fb92f). |
| 0cae78959d | `gateIntro`; Play/Pause flags survive repaints; finished card in `runPresentableWalk`. |
| 7a12ee3672 | Signal files under a configurable directory. Slot resolution stays in IAM (see below). |
| 9b977fb92f | Sticky Next/Restart flags, beat-start Next clear, busy state, button cluster that absorbs near misses, body padding and scroll margins, stylesheet removal, authored `liveCaption`, restart signal kept when entering the failure loop, failure-bar rule colour. |
| d0af793a32 | `setBusy`, `barShown` gating, dwell reads Ready (in `hold`). The "never dimmed" part was superseded. |
| 0fd7f6b323 | Top bar (step, use case, actor), status chip, disabled ▶ Next, drawer, New tab, go-to-step fast-forward, `setUseCase`, `fastForwardActive`, `clearFastForward`. |
| 202aecc2d8 | `closing()` card. |
| ecb668a9b5 | Step number and caption on the failure bar, stderr log of failures and choices, head+tail message truncation. |
| e45fa2b2ca | Step dropdown and step manifest. |
| f3cfc8272f | Manifest read/write failures logged with `console.debug`. |
| 9275d04a26 | Caption span selectable and click-absorbing. |

## Extension points and what IAM passes

| Extension point | Purpose | IAM value |
| --- | --- | --- |
| `overlayId` | Host element id | `"__idpulse_presenter"` (IAM's `OVERLAY_ID`) |
| `signalPrefix` | File signals and step manifest | `join(presenterSignalDir(), "iam-presenter")`, giving the same paths as today |
| `lang`, `shotDir` | Start language, screenshot dir | `PRESENTER_LANG`, `PRESENTER_SHOT` |
| `theme` | Colours | `{ accent: a.base, stepColor: a.soft, accentText: a.on }`; defaults equal `IDPULSE_ACCENT` |
| `stickyTopSelector` | App top chrome moved below the top bar | `"header.sticky"` |
| `hiddenSelectors` | App elements hidden on stage | `['div.sticky:has(> span > strong[data-testid="impersonated-user-name"])']` |
| `actor` | Right side of the top bar | `GET endpoints.auth.me()` through `page.request`, formatted `name — roles  ·  via originalUser.name` |
| `onBeatEnd` | After ▶ Next, before the bar goes | `() => clearHeldHighlightRings(page)` |
| `failFast` | `runRecoverable` rethrows | `process.env.PRESENTER_AUTO === "1"` |
| `gateIntro`, `autoPlay`, `monolingual`, `shotPrefix`, `contexts` | as before in `createDemo` | unchanged |
| `runPresentableWalk({ restartMessage, finishedCard })` | Restart and end cards | `"Restarting, reloading fresh data (about a minute)…"`; `{ title: "✓ Demo beendet", subtitle: "Die gesamte Demo ist zu Ende.", button: "▶ Schliessen" }` when `finalWalk` |

IAM adapter mapping for `demo-driver.ts`: `softFail` becomes `pres.runRecoverable`,
`check` becomes `if (await pres.runRecoverable(fn)) await pres.repaintCaption()`,
`audienceHold(page, ms)` becomes `activePresenter?.hold(ms)` in watch mode, `outro`
becomes `repaintCaption()` then `hold(ms)`. The panic-switch log line can use
`pres.signalFile("restart")`.

## Not ported, on purpose

- Slot resolution (`presenterSlot`, `presenterSignalDir`, `IAM_SLOT`, `.local/slot`,
  `PRESENTER_SIGNAL_DIR`) and all `PRESENTER_*` environment reads: IAM conventions,
  passed in through `signalPrefix`, `lang`, `shotDir`, `failFast`.
- `createDemo` modes, `DemoBudget`, `fillVisibly`, `DEFAULT_BEAT_LEAD_MS` /
  `PRESENTER_LEAD_MS`, highlight accent: demo orchestration. The caption-read lead
  stays in IAM on purpose (IAM's geometry spec drives the presenter without it).
  `fillVisibly` should check `fastForwardActive()` from the package.
- German copy ("Demo beendet", restart text): passed in by IAM; package defaults are English.

## Behaviour that differs from IAM main

- Actor text is resolved in Node by the `actor` callback and cached there, not fetched
  in the page with a `window.__pMe` cache. IAM's `demo-driver.unit.test.ts` lists
  `__pMe` among the flags it resets; that entry becomes unnecessary.
- A presenter that throws `PresenterRestartRequested` detaches its `framenavigated`
  listener and clears `liveRepaint`. In IAM the old presenter's listener stays
  attached after a restart and its last `liveRepaint` still runs on navigation.
  Found by reading the code; not reproduced live in IAM.
- `hold()` restores the busy state it found instead of always setting busy afterwards
  (from reading IAM's `audienceHold`: after an outro dwell it sets busy and the bar reads "Step running").
- Cards remove the top bar and the stage stylesheet (IAM leaves the top bar behind the card).
- `runPresentableWalk` removes its restart card after `reset` (IAM relied on the reset
  reloading the page). Finished and restart card ids are `__sn_finished_card`,
  `__sn_finished_ack`, `__sn_restart_card`.
- `runPresentableWalk` takes an options object; the IAM version took positional
  `(page, reset, walk, { finalWalk })` and checked the E2E mode itself.

## Tests

`tests/presenter.test.ts` drives the presenter in headless chromium (Playwright is
already a dev dependency) plus pure tests for `formatFailMessage` and the signal paths.
The tests were written together with the port, not before it, so there is no recorded
RED run against 0.5.0. One test uses a timed wait (`gateIntro`): the behaviour under
test is that the auto-advance timer does not fire.
