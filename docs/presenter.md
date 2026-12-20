# Presenter bar (TypeScript client)

`createPresenter(page, options)` puts a live caption bar on a Playwright page for
walks that a person presents to an audience. It records nothing: no audio, no
video. Source: [`api/typescript-client/src/presenter.ts`](../api/typescript-client/src/presenter.ts).

```typescript
import { createPresenter, runPresentableWalk } from "screencast-narrator";

await runPresentableWalk(page, {
  reset: () => resetTestData(),
  walk: async () => {
    const p = await createPresenter(page, { shotPrefix: "onboarding" });
    await p.agenda("Onboarding", "What this walk covers", ["Hire", "Grant access"]);
    await p.setUseCase("Hire");
    await p.beat("The new employee appears in the identity list", async () => {
      await page.goto("/identities");
      await p.hold(2000);
    });
    await p.closing("Thank you");
    await p.stop();
  },
});
```

## Screen layout

- **Top bar**: `Step N`, the current use case (`setUseCase`) and, on the right, the
  text returned by the `actor` option.
- **Bottom bar**: the caption, a status chip, **▶ Next** and a button that opens
  the drawer. While a beat's action runs the chip reads "Step running" and ▶ Next
  is disabled; while the walk waits, or during `hold()`, it reads "Ready for ▶ Next".
- **Drawer**: context buttons, EN/DE, ▶▶ Play / ▮▮ Pause, go-to-step (dropdown of
  steps already reached, or a typed number), ⟲ Restart (two clicks within 4 s) and
  ↗ New tab.
- **Failure bar** (`beatFailed`, used by `runRecoverable`): step number, caption and
  error message, with contexts, language, ⟲ Restart, ⟳ Retry and ▶ Skip.
- **Cards**: `title`, `agenda` (numbered list) and `closing` (button "End demo").

The overlay lives in a closed shadow root, so Playwright locators and page-wide text
assertions do not see caption text. The root is available as `_sr` on the host
element for tests.

## Controls outside the page

Every control that matters in a stuck page has a file signal. Touching
`<signalPrefix>-next`, `-retry`, `-skip` or `-restart` has the same effect as the
button. `presenter.signalFile(kind)` returns the path.

## Go-to-step

Typing a step number (or picking one from the dropdown) arms a fast-forward. A step
ahead advances every beat as soon as its action is done until the target is reached.
A step at or behind the current one throws `PresenterRestartRequested`;
`runPresentableWalk` resets the data and re-runs the walk, which then fast-forwards
to the target. Helpers such as dwell or typing delays should check
`fastForwardActive()` and skip their pacing. The dropdown lists captions from a
manifest file `<signalPrefix>-steplabels-<shotPrefix>.json`, so it survives restarts.

## Options

| Option | Default | Purpose |
| --- | --- | --- |
| `contexts` | `[]` | Apps to switch between (`{ label, url }`). |
| `lang` | `"en"` | Starting caption language. |
| `monolingual` | `false` | Hide the EN/DE toggle everywhere. |
| `autoPlay` | `false` | Start in Play mode. |
| `autoAdvanceMs` | `3200` | Interval between beats in Play mode. |
| `gateIntro` | `false` | Under `autoPlay`, keep title, agenda and closing cards until ▶ is pressed. |
| `theme` | `DEFAULT_THEME` | Colours: `barBg`, `accent`, `accentDark`, `accentText`, `playBg`, `stepColor`, `cardSubtitle`. |
| `overlayId` | `"__sn_presenter"` | Id of the overlay host element. |
| `signalPrefix` | `<os tmpdir>/sn-presenter` | Prefix for file signals and the step manifest. The directory is created. |
| `shotDir` | none | Write `<shotDir>/<shotPrefix>-beat-NN.png` after each beat's action. |
| `shotPrefix` | none | Walk name: screenshot prefix and step-manifest key. |
| `brandLabel` | `""` | Small label above card titles. |
| `toastViewportSelector` | shadcn toaster | Bottom-fixed element lifted above the bar. |
| `stickyTopSelector` | none | Sticky or fixed top chrome moved below the top bar. |
| `hiddenSelectors` | `[]` | Elements hidden while the bar is shown. |
| `actor` | none | `() => Promise<string>` for the right side of the top bar. |
| `actorRefreshMs` | `3000` | Minimum interval between `actor` calls. |
| `onBeatEnd` | none | Runs after ▶ Next, before the beat's bar is removed. |
| `failFast` | `false` | `runRecoverable` rethrows instead of showing the failure bar. |
| `labels` | `DEFAULT_LABELS` | Texts of the bars and cards per language: `{ en?: Partial<PresenterLabels>, de?: Partial<PresenterLabels> }`, merged over the defaults. |

## Labels

The bars and the cards take their own texts from `labels[lang]`, so the EN/DE button
switches them together with the captions. `DEFAULT_LABELS` contains every key in `en`
and `de`. `{n}` in a text is replaced by the step number.

| Keys | Where |
| --- | --- |
| `step` | Top bar (`Step N`). |
| `next`, `ready`, `stepRunning`, `fastForward` (`{n}`) | Bottom bar: ▶ Next and the status chip. |
| `play`, `pause`, `goToStep`, `goToStepHint`, `stepSelect`, `stepSelectHint`, `restart`, `restartConfirm`, `restarting`, `newTab` | Drawer. |
| `beatFailed`, `beatFailedAt` (`{n}`), `retrying`, `retryingAt` (`{n}`), `retry`, `skip` | Failure bar. |
| `start`, `endDemo` | Buttons of the title and agenda cards and of the closing card. |

```typescript
const p = await createPresenter(page, { lang: "de", labels: { de: { next: "▶ Los" } } });
```

`beatFailed` and `beatRetrying` accept a `Caption`: a plain string, or `{ en, de }` to
show the failure text in the current language. The restart card and the finished card
of `runPresentableWalk` are not part of `labels`; their texts are passed as
`restartMessage` and `finishedCard`.

## Presenter methods

| Method | Purpose |
| --- | --- |
| `beat(caption, action?)` | Paint the caption, run the action, wait for ▶ Next. |
| `title` / `agenda` / `closing` | Full-screen cards. |
| `setUseCase(label \| null)` | Standing use-case line in the top bar. |
| `hold(ms)` | Audience dwell: bar reads Ready, one ▶ Next ends it, skipped during fast-forward. |
| `setBusy(busy)` | Flip the status chip by hand. |
| `runRecoverable(run)` | Run with the failure bar as recovery; resolves `true` if the bar was shown. |
| `beatFailed(message)` / `beatRetrying(message)` | The failure bar itself. |
| `repaintCaption()` | Repaint the current caption, e.g. after a failure between beats. |
| `signalFile(kind)` | Path of a file signal. |
| `stop()` | Remove the overlay and detach. |

Module functions: `runPresentableWalk`, `fastForwardActive`, `clearFastForward`,
`formatFailMessage`, `presenterSignalFile`, `stepManifestFile`, `defaultSignalPrefix`.

## Values used by the IAM e2e suite

IAM keeps its own conventions and passes them in:

| Option | IAM value |
| --- | --- |
| `overlayId` | `"__idpulse_presenter"` |
| `signalPrefix` | `join(presenterSignalDir(), "iam-presenter")` (slot-scoped dir, `PRESENTER_SIGNAL_DIR` override) |
| `lang` / `shotDir` | from `PRESENTER_LANG` / `PRESENTER_SHOT` |
| `theme` | `{ accent: accent.base, stepColor: accent.soft, accentText: accent.on }` (defaults equal idpulse crimson) |
| `stickyTopSelector` | `"header.sticky"` |
| `hiddenSelectors` | `['div.sticky:has(> span > strong[data-testid="impersonated-user-name"])']` |
| `actor` | formats `GET endpoints.auth.me()` (via `page.request`) as `name — roles  ·  via original` |
| `onBeatEnd` | `() => clearHeldHighlightRings(page)` |
| `failFast` | `process.env.PRESENTER_AUTO === "1"` |
| `runPresentableWalk` | `restartMessage: "Restarting, reloading fresh data (about a minute)…"`, German `finishedCard` on the final walk |
