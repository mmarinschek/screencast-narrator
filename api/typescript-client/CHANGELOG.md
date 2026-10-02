# Changelog (TypeScript client)

## 0.6.1

### Fixed

- Recorder: the browser window is enlarged when the compositor surface is smaller than the
  requested capture size. Chrome's new headless keeps its window chrome inside the window
  bounds (Chrome 154 delivers 1920x993 for a requested 1920x1080), which downscaled every
  frame and, with the odd height, failed the x264 encode outright.
- Recorder: frames whose dimensions are odd are cropped by one pixel instead of failing
  the encode (`yuv420p`/x264 accept only even dimensions).
- Recorder: ffmpeg's stderr is captured and included in the error when the encode fails;
  previously the exit code was all the error carried.
- Recorder: an ffmpeg that exits before stdin is closed no longer hangs `stop()` forever
  or crashes the process with an unhandled EPIPE.

## 0.6.0

Presenter bar brought up to the version used by the IAM e2e suite. Details and the
full option list: [docs/presenter.md](../../docs/presenter.md).

### Added

- Top bar with `Step N`, a use-case line (`setUseCase`) and an actor line (`actor`, `actorRefreshMs`).
- Status chip (Step running / Ready for ▶ Next / Fast-forward); ▶ Next is disabled while an action runs.
- Drawer for secondary controls, including ↗ New tab.
- Go-to-step fast-forward with a step dropdown backed by a per-walk manifest file;
  `fastForwardActive()`, `clearFastForward()`.
- `agenda()` and `closing()` cards; options `gateIntro`, `monolingual`, `shotPrefix`.
- `hold(ms)`, `setBusy()`, `repaintCaption()`, `runRecoverable()` (option `failFast`), `signalFile()`.
- `runPresentableWalk()` with a restart card and an optional finished card (`DEFAULT_FINISHED_CARD`).
- `formatFailMessage()`, `presenterSignalFile()`, `stepManifestFile()`, `defaultSignalPrefix()`.
- `restart` file signal.
- Options `stickyTopSelector`, `hiddenSelectors`, `onBeatEnd`; theme field `accentText`.
- Failure bar: step number and caption in the message, contexts, language and ⟲ Restart stay usable,
  long messages wrap, every failure and choice is logged to stderr.

### Changed (breaking)

- The `Step N` label moved from the bottom bar to the new top bar; Play/Pause, language,
  contexts and Restart moved into the drawer.
- Default `signalPrefix` is `<os tmpdir>/sn-presenter` instead of `/tmp/sn-presenter`
  (`/tmp` does not reach the shell's temp directory on Windows).
- Button presses during an action (▶ Next, ⟲ Restart, Play, Pause, go-to-step) are kept until
  a wait reads them instead of being cleared by the next repaint.
- The bars reserve their height as body padding and scroll margin while shown.

### Fixed

- The stage stylesheet is removed together with the overlay.
- A presenter that requests a restart detaches its navigation listener, so it no longer
  repaints its old caption over the re-run.
- A restart file signal raised during a failing action is no longer deleted unread.
