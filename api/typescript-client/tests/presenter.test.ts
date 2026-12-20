import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { chromium, type Browser, type Page } from "playwright";
import {
  clearFastForward,
  createPresenter,
  DEFAULT_LABELS,
  fastForwardActive,
  formatFailMessage,
  presenterSignalFile,
  PresenterRestartRequested,
  runPresentableWalk,
  stepManifestFile,
  type PresenterOptions,
} from "../src/index.js";

const ID = "__sn_presenter";

let browser: Browser;
let page: Page;
let signalPrefix: string;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(
    '<header class="sticky" style="position:sticky;top:0">App header</header>' +
      '<div id="banner">Impersonating someone</div><main>App content</main>',
  );
  signalPrefix = join(mkdtempSync(join(tmpdir(), "sn-presenter-test-")), "signals");
});

afterEach(async () => {
  clearFastForward();
  await page.close();
});

function present(opts: PresenterOptions = {}) {
  return createPresenter(page, { signalPrefix, ...opts });
}

async function part(suffix: string): Promise<{ text: string; html: string } | null> {
  return page.evaluate(
    ({ id, suffix }) => {
      const host = document.getElementById(id) as (HTMLElement & { _sr?: ShadowRoot }) | null;
      const el = host?._sr?.getElementById(id + suffix);
      return el ? { text: el.textContent ?? "", html: el.innerHTML } : null;
    },
    { id: ID, suffix },
  );
}

async function waitForPart(suffix: string, contains: string): Promise<void> {
  await page.waitForFunction(
    ({ id, suffix, contains }) => {
      const host = document.getElementById(id) as (HTMLElement & { _sr?: ShadowRoot }) | null;
      return (host?._sr?.getElementById(id + suffix)?.textContent ?? "").includes(contains);
    },
    { id: ID, suffix, contains },
  );
}

async function control(controlId: string): Promise<{ text: string; tooltip: string } | null> {
  return page.evaluate(
    ({ id, controlId }) => {
      const host = document.getElementById(id) as (HTMLElement & { _sr?: ShadowRoot }) | null;
      const el = host?._sr?.getElementById(controlId);
      return el ? { text: el.textContent ?? "", tooltip: el.title } : null;
    },
    { id: ID, controlId },
  );
}

async function press(buttonId: string): Promise<void> {
  await page.evaluate(
    ({ id, buttonId }) => {
      const host = document.getElementById(id) as HTMLElement & { _sr: ShadowRoot };
      (host._sr.getElementById(buttonId) as HTMLButtonElement).click();
    },
    { id: ID, buttonId },
  );
}

async function nextDisabled(): Promise<boolean> {
  return page.evaluate((id) => {
    const host = document.getElementById(id) as HTMLElement & { _sr: ShadowRoot };
    return (host._sr.getElementById("__p_next") as HTMLButtonElement).disabled;
  }, ID);
}

async function setFlag(name: string, value: unknown): Promise<void> {
  await page.evaluate(({ name, value }) => ((window as unknown as Record<string, unknown>)[name] = value), {
    name,
    value,
  });
}

async function overlayGone(): Promise<boolean> {
  return page.evaluate(
    (id) => document.getElementById(id) === null && document.getElementById(id + "_toastfix") === null,
    ID,
  );
}

describe("formatFailMessage", () => {
  it("strips colour codes and collapses whitespace", () => {
    const esc = String.fromCharCode(27);
    expect(formatFailMessage(new Error(`${esc}[31mExpected${esc}[39m:\n   "a"`))).toBe('Expected: "a"');
  });

  it("keeps head and tail of a long message", () => {
    const message = "HEAD " + "x".repeat(1000) + " TAIL";
    const formatted = formatFailMessage(message, 40);
    expect(formatted.startsWith("HEAD ")).toBe(true);
    expect(formatted.endsWith(" TAIL")).toBe(true);
    expect(formatted).toContain(" … ");
    expect(formatted.length).toBeLessThanOrEqual(41);
  });
});

describe("signal paths", () => {
  it("derives control and manifest files from the prefix", () => {
    expect(presenterSignalFile("/x/iam-presenter", "restart")).toBe("/x/iam-presenter-restart");
    expect(stepManifestFile("/x/iam-presenter", "da03 walk/de")).toBe("/x/iam-presenter-steplabels-da03_walk_de.json");
    expect(stepManifestFile("/x/iam-presenter", undefined)).toBe("/x/iam-presenter-steplabels-walk.json");
  });
});

describe("beat", () => {
  it("shows Step running with ▶ Next locked during the action, then Ready, and advances on ▶ Next", async () => {
    const p = await present();
    const during: { chip: string; locked: boolean }[] = [];
    const beat = p.beat("Open the identity list", async () => {
      during.push({ chip: (await part("_bar"))!.text, locked: await nextDisabled() });
    });
    await waitForPart("_bar", "Ready for");
    expect(during[0].chip).toContain("Step running");
    expect(during[0].locked).toBe(true);
    expect(await nextDisabled()).toBe(false);
    expect((await part("_bar"))!.text).toContain("Open the identity list");
    expect((await part("_top"))!.text).toContain("Step 1");

    await press("__p_next");
    await beat;
    expect(await overlayGone()).toBe(true);
  });

  it("advances on the next file signal", async () => {
    const p = await present();
    const beat = p.beat("Caption");
    await waitForPart("_bar", "Ready for");
    writeFileSync(p.signalFile("next"), "");
    await beat;
    expect(existsSync(p.signalFile("next"))).toBe(false);
  });

  it("keeps a ⟲ Restart pressed during the action and throws it from the wait", async () => {
    const p = await present();
    const beat = p.beat("Caption", async () => {
      await setFlag("__pRestart", true);
    });
    await expect(beat).rejects.toBeInstanceOf(PresenterRestartRequested);
  });

  it("runs onBeatEnd after the advance while the bar is still on screen", async () => {
    let barDuringHook: boolean | null = null;
    const p = await present({
      onBeatEnd: async () => {
        barDuringHook = (await part("_bar")) !== null;
      },
    });
    const beat = p.beat("Caption");
    await waitForPart("_bar", "Ready for");
    await press("__p_next");
    await beat;
    expect(barDuringHook).toBe(true);
  });

  it("releases its navigation listener when a restart is requested", async () => {
    const before = page.listenerCount("framenavigated");
    const p = await present();
    expect(page.listenerCount("framenavigated")).toBe(before + 1);
    const beat = p.beat("Caption");
    await waitForPart("_bar", "Ready for");
    writeFileSync(p.signalFile("restart"), "");
    await expect(beat).rejects.toBeInstanceOf(PresenterRestartRequested);
    expect(page.listenerCount("framenavigated")).toBe(before);
  });
});

describe("top bar and stage", () => {
  it("shows the use case and the actor", async () => {
    const p = await present({ actor: async () => "Susi Sorglos — User" });
    await p.setUseCase({ en: "Joiner", de: "Eintritt" });
    const beat = p.beat("Caption");
    await waitForPart("_top", "Susi Sorglos — User");
    expect((await part("_top"))!.text).toContain("Joiner");
    await press("__p_next");
    await beat;
  });

  it("moves sticky chrome below the top bar and hides the configured elements", async () => {
    const p = await present({ stickyTopSelector: "header.sticky", hiddenSelectors: ["#banner"] });
    const beat = p.beat("Caption");
    await waitForPart("_bar", "Ready for");
    const stage = await page.evaluate(() => ({
      bannerDisplay: getComputedStyle(document.getElementById("banner")!).display,
      headerTop: getComputedStyle(document.querySelector("header")!).top,
      bodyPaddingBottom: getComputedStyle(document.body).paddingBottom,
    }));
    expect(stage.bannerDisplay).toBe("none");
    expect(parseInt(stage.headerTop, 10)).toBeGreaterThan(0);
    expect(parseInt(stage.bodyPaddingBottom, 10)).toBeGreaterThan(0);
    await press("__p_next");
    await beat;
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("banner")!).display)).toBe("block");
  });
});

describe("hold", () => {
  it("reads Ready during the hold and Step running again after it", async () => {
    const p = await present();
    const chips: string[] = [];
    const beat = p.beat("Caption", async () => {
      const hold = p.hold(60_000);
      await waitForPart("_bar", "Ready for");
      chips.push((await part("_bar"))!.text);
      await press("__p_next");
      await hold;
      chips.push((await part("_bar"))!.text);
    });
    await expect.poll(() => chips.length).toBe(2);
    expect(chips[0]).toContain("Ready for");
    expect(chips[1]).toContain("Step running");
    await waitForPart("_bar", "Ready for");
    await press("__p_next");
    await beat;
  });

  it("ends exactly one hold per ▶ Next press", async () => {
    const p = await present();
    await setFlag("__pAdv", true);
    await p.hold(60_000);
    const started = Date.now();
    await p.hold(600);
    expect(Date.now() - started).toBeGreaterThanOrEqual(600);
  });
});

describe("failure bar", () => {
  it("shows the step and caption, re-runs on Retry and continues on Skip", async () => {
    const p = await present();
    let attempts = 0;
    const beat = p.beat("Approve the request", async () => {
      await p.runRecoverable(async () => {
        attempts += 1;
        throw new Error("button not found");
      });
    });
    await waitForPart("_bar", "Beat 1 failed");
    expect((await part("_bar"))!.text).toContain("Approve the request — button not found");
    await press("__p_retry");
    await expect.poll(() => attempts).toBe(2);
    await waitForPart("_bar", "Beat 1 failed");
    await press("__p_skip");
    await waitForPart("_bar", "Ready for");
    expect(attempts).toBe(2);
    await press("__p_next");
    await beat;
  });

  it("rethrows instead of waiting when failFast is set", async () => {
    const p = await present({ failFast: true });
    await expect(p.runRecoverable(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  it("honours a restart file signal raised while the failing action ran", async () => {
    const p = await present();
    const run = p.runRecoverable(async () => {
      writeFileSync(p.signalFile("restart"), "");
      throw new Error("boom");
    });
    await expect(run).rejects.toBeInstanceOf(PresenterRestartRequested);
  });
});

describe("cards", () => {
  it("lists agenda points escaped and in order", async () => {
    const p = await present();
    const agenda = p.agenda("Scope", "What this walk covers", ["Joiner", "<b>Mover</b>", "Leaver"]);
    await waitForPart("_card", "Leaver");
    const html = (await part("_card"))!.html;
    expect(html.indexOf("Joiner")).toBeLessThan(html.indexOf("Mover"));
    expect(html).toContain("&lt;b&gt;Mover&lt;/b&gt;");
    await press("__p_next");
    await agenda;
  });

  it("labels the closing card's button End demo and hides the language toggle when monolingual", async () => {
    const p = await present({ monolingual: true });
    const closing = p.closing("Thanks");
    await waitForPart("_card", "End demo");
    expect((await part("_card"))!.html).not.toContain("__p_lang");
    await press("__p_next");
    await closing;
  });

  it("holds a gated intro card under autoPlay until ▶▶ Play", async () => {
    const p = await present({ autoPlay: true, autoAdvanceMs: 200, gateIntro: true });
    let advanced = false;
    const title = p.title("Welcome").then(() => (advanced = true));
    await waitForPart("_card", "Welcome");
    // WHY a timed wait: the behaviour under test is that the auto-advance timer does NOT fire.
    await page.waitForTimeout(1000);
    expect(advanced).toBe(false);
    await setFlag("__pPlay", true);
    await title;
  });
});

describe("fast-forward", () => {
  it("runs through beats short of the target and stops at it", async () => {
    const p = await present();
    const first = p.beat("One");
    await waitForPart("_bar", "Ready for");
    await setFlag("__pFF", 3);
    await first;
    expect(fastForwardActive()).toBe(true);
    await p.beat("Two");
    const third = p.beat("Three");
    await waitForPart("_bar", "Ready for");
    expect(fastForwardActive()).toBe(false);
    expect((await part("_top"))!.text).toContain("Step 3");
    await press("__p_next");
    await third;
  });

  it("replays a backward jump through runPresentableWalk, keeping the target", async () => {
    let runs = 0;
    let resets = 0;
    await runPresentableWalk(page, {
      reset: () => {
        resets += 1;
      },
      walk: async () => {
        runs += 1;
        const p = await present();
        if (runs === 1) {
          const first = p.beat("One");
          await waitForPart("_bar", "Ready for");
          await press("__p_next");
          await first;
          const second = p.beat("Two");
          await waitForPart("_bar", "Ready for");
          await setFlag("__pFF", 2);
          await second;
          return;
        }
        await p.beat("One");
        const second = p.beat("Two");
        await waitForPart("_top", "Step 2");
        await waitForPart("_bar", "Ready for");
        expect(fastForwardActive()).toBe(false);
        await press("__p_next");
        await second;
        await p.stop();
      },
      restartMessage: "Reloading",
    });
    expect(resets).toBe(1);
    expect(runs).toBe(2);
    expect(fastForwardActive()).toBe(false);
  });
});

describe("step manifest", () => {
  it("offers the steps reached before a restart in the go-to-step dropdown", async () => {
    const first = await present({ shotPrefix: "walk-a" });
    for (const caption of ["Open the list", "Open the detail"]) {
      const beat = first.beat(caption);
      await waitForPart("_top", `Step ${caption === "Open the list" ? 1 : 2}`);
      await waitForPart("_bar", "Ready for");
      await press("__p_next");
      await beat;
    }

    const second = await present({ shotPrefix: "walk-a" });
    const next = second.beat("Open the list");
    await waitForPart("_bar", "Ready for");
    expect((await part("_bar"))!.text).toContain("2 — Open the detail");
    await press("__p_next");
    await next;
    const other = await present({ shotPrefix: "walk-b" });
    const unrelated = other.beat("Another walk");
    await waitForPart("_bar", "Ready for");
    expect((await part("_bar"))!.text).not.toContain("Open the detail");
    await press("__p_next");
    await unrelated;
  });
});

describe("runPresentableWalk", () => {
  it("rethrows a failure that is not a restart", async () => {
    await expect(
      runPresentableWalk(page, { reset: () => {}, walk: async () => Promise.reject(new Error("real failure")) }),
    ).rejects.toThrow("real failure");
  });

  it("holds on the finished card until it is acknowledged", async () => {
    const done = runPresentableWalk(page, {
      reset: () => {},
      walk: async () => {},
      finishedCard: { title: "Fertig", subtitle: "Ende", button: "Schliessen" },
    });
    await page.waitForSelector("#__sn_finished_ack");
    expect(await page.textContent("#__sn_finished_card")).toContain("Fertig");
    await page.click("#__sn_finished_ack");
    await done;
  });
});

describe("labels", () => {
  const en = DEFAULT_LABELS.en;
  const de = DEFAULT_LABELS.de;
  const failure = { en: "the menu shows no EUR", de: "das Menü zeigt kein EUR" };

  it("paints the failure bar in the language the EN/DE button selected", async () => {
    const p = await present({ lang: "en" });
    const beat = p.beat({ en: "Open the menu", de: "Menü öffnen" });
    await waitForPart("_bar", en.ready);
    await press("__p_lang");
    await waitForPart("_bar", "Menü öffnen");
    await press("__p_next");
    await beat;

    const choice = p.beatFailed(failure);
    await waitForPart("_bar", failure.de);

    expect((await part("_bar"))!.text).toContain("Schritt 1 fehlgeschlagen");
    expect((await control("__p_retry"))!.text).toBe(de.retry);
    expect((await control("__p_skip"))!.text).toBe(de.skip);
    expect((await control("__p_restart"))!.text).toBe(de.restart);
    await press("__p_skip");
    expect(await choice).toBe("skip");
  });

  it("paints the retrying bar in the current language", async () => {
    const p = await present({ lang: "de" });

    await p.beatRetrying(failure);

    const bar = (await part("_bar"))!.text;
    expect(bar).toContain(failure.de);
    expect(bar).toContain(de.retrying);
    expect(await control("__p_retry")).toBeNull();
  });

  it("shows a plain failure text as it is", async () => {
    const p = await present();

    const choice = p.beatFailed("boom");
    await waitForPart("_bar", "boom");

    expect((await part("_bar"))!.text).toContain(en.beatFailed);
    expect((await control("__p_retry"))!.text).toBe(en.retry);
    expect((await control("__p_skip"))!.text).toBe(en.skip);
    expect((await control("__p_restart"))!.text).toBe(en.restart);
    await press("__p_skip");
    expect(await choice).toBe("skip");
  });

  it("switches the bar's and the title card's labels with the language", async () => {
    const p = await present({ lang: "de" });

    const title = p.title({ en: "Demo", de: "Vorführung" });
    await waitForPart("_card", "Vorführung");
    expect((await control("__p_next"))!.text).toBe(de.start);
    await press("__p_lang");
    await waitForPart("_card", "Demo");
    expect((await control("__p_next"))!.text).toBe(en.start);
    await press("__p_next");
    await title;

    const beat = p.beat("x");
    await waitForPart("_bar", en.ready);
    expect((await control("__p_next"))!.text).toBe(en.next);
    expect((await control("__p_play"))!.text).toBe(en.play);
    expect((await control("__p_restart"))!.text).toBe(en.restart);
    expect((await part("_top"))!.text).toContain(`${en.step} 1`);
    await press("__p_next");
    await beat;
  });

  it("switches the closing card's button with the language", async () => {
    const p = await present({ lang: "de" });
    const closing = p.closing({ en: "Thanks", de: "Danke" });
    await waitForPart("_card", "Danke");
    expect((await control("__p_next"))!.text).toBe(de.endDemo);
    await press("__p_lang");
    await waitForPart("_card", "Thanks");
    expect((await control("__p_next"))!.text).toBe(en.endDemo);
    await press("__p_next");
    await closing;
  });

  it("takes the caller's labels over the defaults, per language", async () => {
    const p = await present({ lang: "de", labels: { de: { next: "▶ Los" } } });

    const beat = p.beat("x");
    await waitForPart("_bar", de.ready);

    expect((await control("__p_next"))!.text).toBe("▶ Los");
    expect((await control("__p_play"))!.text).toBe(de.play);
    expect((await control("__p_restart"))!.text).toBe(de.restart);
    expect((await part("_top"))!.text).toContain(`${de.step} 1`);
    await press("__p_lang");
    await waitForPart("_bar", en.ready);
    expect((await control("__p_next"))!.text).toBe(en.next);
    await press("__p_next");
    await beat;
  });

  it("offers every label in both languages", () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    for (const lang of ["en", "de"] as const) {
      for (const text of Object.values(DEFAULT_LABELS[lang])) expect(text.trim()).not.toBe("");
    }
  });

  it("labels the status chip and the drawer in the current language", async () => {
    const p = await present({ lang: "de" });
    let chipDuringAction = "";
    const beat = p.beat("x", async () => {
      chipDuringAction = (await part("_bar"))!.text;
    });
    await waitForPart("_bar", de.ready);

    expect(chipDuringAction).toContain(de.stepRunning);
    expect(await control("__p_ff")).toEqual({ text: de.goToStep, tooltip: de.goToStepHint });
    expect((await control("__p_ff_sel"))!.tooltip).toBe(de.stepSelectHint);
    expect((await control("__p_ff_sel"))!.text).toContain(de.stepSelect);
    expect((await control("__p_newtab"))!.text).toBe(de.newTab);
    await press("__p_next");
    await beat;
  });

  it("labels the Pause button in the current language", async () => {
    const p = await present({ lang: "de", autoPlay: true, autoAdvanceMs: 60_000 });
    const beat = p.beat("x");
    await waitForPart("_bar", de.ready);
    expect((await control("__p_pause"))!.text).toBe(de.pause);
    await press("__p_next");
    await beat;
  });

  it("names the target step on the status chip during a fast-forward", async () => {
    const p = await present({ lang: "de" });
    const first = p.beat("One");
    await waitForPart("_bar", de.ready);
    await setFlag("__pFF", 3);
    await first;
    let chipDuringSecond = "";
    await p.beat("Two", async () => {
      chipDuringSecond = (await part("_bar"))!.text;
    });
    expect(chipDuringSecond).toContain("Vorlauf bis Schritt 3…");
    const third = p.beat("Three");
    await waitForPart("_bar", de.ready);
    await press("__p_next");
    await third;
  });

  it("names the beat in the failure bar's head, failed and retrying", async () => {
    const p = await present({ lang: "de" });
    let retryingHead = "";
    const beat = p.beat("x", async () => {
      const choice = p.beatFailed("boom");
      await waitForPart("_bar", "Schritt 1 fehlgeschlagen");
      await press("__p_retry");
      expect(await choice).toBe("retry");
      await p.beatRetrying("boom");
      retryingHead = (await part("_bar"))!.text;
      await p.repaintCaption();
    });
    await waitForPart("_bar", de.ready);
    expect(retryingHead).toContain("Schritt 1 wird wiederholt…");
    await press("__p_next");
    await beat;
  });

  it("arms and confirms ⟲ Restart in the current language", async () => {
    const p = await present({ lang: "de" });
    const beat = p.beat("x");
    await waitForPart("_bar", de.ready);

    await press("__p_restart");
    expect((await control("__p_restart"))!.text).toBe(de.restartConfirm);
    await press("__p_restart");

    await expect(beat).rejects.toBeInstanceOf(PresenterRestartRequested);
    expect((await control("__p_restart"))!.text).toBe(de.restarting);
  });
});
