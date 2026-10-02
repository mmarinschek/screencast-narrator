import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { CDPSession, Page } from "playwright";
import { CdpVideoRecorder } from "../src/cdp-video-recorder.js";
import { loadSharedConfig } from "../src/index.js";

let frameJpeg: Buffer;
let oddHeightJpeg: Buffer;

function makeJpeg(dir: string, name: string, size: string): Buffer {
  const jpegPath = join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", `color=c=red:s=${size}:d=1`,
    "-frames:v", "1", "-strict", "-1", jpegPath,
  ]);
  return readFileSync(jpegPath);
}

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
  frameJpeg = makeJpeg(dir, "frame.jpg", "64x64");
  oddHeightJpeg = makeJpeg(dir, "odd.jpg", "64x57");
});

interface FakeSetup {
  framesToEmit: number;
  // Attached to the frames of the FIRST startScreencast only — the probe's.
  probeFrameMetadata?: { deviceWidth: number; deviceHeight: number };
  windowBounds?: { width: number; height: number };
  jpeg?: Buffer;
}

interface FakePage {
  page: Page;
  setWindowBoundsCalls: Array<{ width: number; height: number }>;
}

function makeFakePage(setup: FakeSetup): FakePage {
  let handler: ((event: Record<string, unknown>) => void) | null = null;
  const setWindowBoundsCalls: Array<{ width: number; height: number }> = [];
  let screencastStarts = 0;
  const session = {
    on(_event: string, h: (event: Record<string, unknown>) => void) {
      handler = h;
    },
    off() {
      handler = null;
    },
    async send(method: string, params?: Record<string, unknown>) {
      if (method === "Page.startScreencast") {
        screencastStarts++;
        const metadata = screencastStarts === 1 ? setup.probeFrameMetadata : undefined;
        for (let i = 0; i < setup.framesToEmit; i++) {
          handler?.({
            data: (setup.jpeg ?? frameJpeg).toString("base64"),
            sessionId: i,
            ...(metadata ? { metadata } : {}),
          });
        }
      }
      if (method === "Browser.getWindowForTarget") {
        return { windowId: 7, bounds: setup.windowBounds ?? { width: 64, height: 64 } };
      }
      if (method === "Browser.setWindowBounds") {
        setWindowBoundsCalls.push({ ...(params as { bounds: { width: number; height: number } }).bounds });
      }
      return undefined;
    },
    async detach() {},
  };
  const page = {
    context() {
      return {
        async newCDPSession() {
          return session as unknown as CDPSession;
        },
      };
    },
    async waitForTimeout(_ms: number) {},
  };
  return { page: page as unknown as Page, setWindowBoundsCalls };
}

function probeFrameCount(file: string): number {
  const out = execFileSync("ffprobe", [
    "-v", "error", "-count_frames",
    "-show_entries", "stream=nb_read_frames",
    "-of", "csv=p=0", file,
  ]);
  return parseInt(out.toString().trim(), 10);
}

function probeDimensions(file: string): string {
  const out = execFileSync("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=width,height",
    "-of", "csv=p=0", file,
  ]);
  return out.toString().trim();
}

describe("CdpVideoRecorder", () => {
  it("pads recordings with fewer than 5 frames by repeating the last frame", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "short.mp4");
    const { page } = makeFakePage({ framesToEmit: 2 });
    const recorder = new CdpVideoRecorder(page, outputFile, 64, 64, loadSharedConfig());

    await recorder.start();
    expect(recorder.frameCount).toBe(2);
    await recorder.stop();

    expect(recorder.frameCount).toBe(5);
    expect(statSync(outputFile).size).toBeGreaterThan(0);
    // ffmpeg encodes N or N-1 frames from N piped frames depending on version
    // (-r 25 timestamp rounding drops the last frame on e.g. ffmpeg 6.x)
    expect([4, 5]).toContain(probeFrameCount(outputFile));
  });

  it("does not pad recordings that already have enough frames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "long.mp4");
    const { page } = makeFakePage({ framesToEmit: 6 });
    const recorder = new CdpVideoRecorder(page, outputFile, 64, 64, loadSharedConfig());

    await recorder.start();
    await recorder.stop();

    expect(recorder.frameCount).toBe(6);
    expect([5, 6]).toContain(probeFrameCount(outputFile));
  });

  it("encodes frames with an odd height by cropping to even dimensions", async () => {
    // Chrome's window chrome can leave the capture surface at an odd height
    // (1920x993 on Chrome 154); x264 with yuv420p refuses odd dimensions.
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "odd.mp4");
    const { page } = makeFakePage({ framesToEmit: 6, jpeg: oddHeightJpeg });
    const recorder = new CdpVideoRecorder(page, outputFile, 64, 57, loadSharedConfig());

    await recorder.start();
    await recorder.stop();

    expect(probeDimensions(outputFile)).toBe("64,56");
  });

  it("enlarges the window when the capture surface is smaller than requested", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "fitted.mp4");
    const fake = makeFakePage({
      framesToEmit: 6,
      probeFrameMetadata: { deviceWidth: 60, deviceHeight: 57 },
      windowBounds: { width: 64, height: 64 },
    });
    const recorder = new CdpVideoRecorder(fake.page, outputFile, 64, 64, loadSharedConfig());

    await recorder.start();
    await recorder.stop();

    // Window grown by the shortfall: 64-60=4 wide, 64-57=7 high.
    expect(fake.setWindowBoundsCalls).toEqual([{ width: 68, height: 71 }]);
  });

  it("leaves the window alone when the capture surface matches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "matching.mp4");
    const fake = makeFakePage({
      framesToEmit: 6,
      probeFrameMetadata: { deviceWidth: 64, deviceHeight: 64 },
    });
    const recorder = new CdpVideoRecorder(fake.page, outputFile, 64, 64, loadSharedConfig());

    await recorder.start();
    await recorder.stop();

    expect(fake.setWindowBoundsCalls).toEqual([]);
  });

  it("surfaces ffmpeg's stderr when the encode fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cdp-recorder-test-"));
    const outputFile = join(dir, "broken.mp4");
    const config = loadSharedConfig();
    config.recording.codec = "no-such-codec";
    const { page } = makeFakePage({ framesToEmit: 6 });
    const recorder = new CdpVideoRecorder(page, outputFile, 64, 64, config);

    await recorder.start();
    await expect(recorder.stop()).rejects.toThrow(/no-such-codec/);
  });
});
