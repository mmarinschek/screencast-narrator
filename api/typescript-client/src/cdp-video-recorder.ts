import { CDPSession, Page } from "playwright";
import { spawn, ChildProcess } from "child_process";
import { mkdirSync } from "fs";
import { dirname } from "path";
import { SharedConfig } from "./index.js";

const MAX_FRAME_WAIT_ITERATIONS = 50;
const FRAME_WAIT_MULTIPLIER = 2;
// Some ffmpeg builds fail to finalize a video from fewer than 5 piped frames.
const MIN_ENCODE_FRAMES = 5;

// Pages whose browser window has already been fitted to the capture size.
// Chrome's new headless keeps its window chrome inside the window bounds, so
// the compositor surface is smaller than the emulated viewport, and screencast
// frames arrive scaled down to that surface (Chrome 154 delivers 1920x993 for
// a requested 1920x1080). The fit runs once per page; every recording on the
// same page afterwards gets native-size frames.
const fittedPages = new WeakSet<Page>();

interface SurfaceSize {
  width: number;
  height: number;
}

export class CdpVideoRecorder {
  private readonly page: Page;
  private readonly outputFile: string;
  private readonly width: number;
  private readonly height: number;
  private readonly config: SharedConfig;
  private cdpSession: CDPSession | null = null;
  private ffmpegProcess: ChildProcess | null = null;
  private ffmpegStderr = "";
  private recording = false;
  private _frameCount = 0;
  private lastFrameBytes: Buffer | null = null;
  private frameHandler: ((event: Record<string, unknown>) => void) | null = null;

  constructor(page: Page, outputFile: string, width: number, height: number, config: SharedConfig) {
    this.page = page;
    this.outputFile = outputFile;
    this.width = width;
    this.height = height;
    this.config = config;
  }

  async start(): Promise<void> {
    mkdirSync(dirname(this.outputFile), { recursive: true });

    this.cdpSession = await this.page.context().newCDPSession(this.page);
    await this.fitWindowToCapture();

    const args = this.config.ffmpegArgs(this.outputFile);
    this.ffmpegProcess = spawn(args[0], args.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
    this.ffmpegStderr = "";
    this.ffmpegProcess.stderr?.on("data", (chunk: Buffer) => {
      this.ffmpegStderr += chunk.toString();
    });
    // An ffmpeg that dies early EPIPEs the buffered frame writes. The failure
    // itself is reported with stderr through the exit-code path in stop(), so
    // the raw stream error only needs defusing.
    this.ffmpegProcess.stdin?.on("error", () => {});

    this.recording = true;
    this._frameCount = 0;

    this.frameHandler = (event) => {
      if (!this.recording) return;
      const data = event.data as string;
      const sessionId = event.sessionId as number;
      const frameBytes = Buffer.from(data, "base64");
      if (this.ffmpegProcess?.stdin?.writable) {
        this.ffmpegProcess.stdin.write(frameBytes);
      }
      this.lastFrameBytes = frameBytes;
      this._frameCount++;
      this.cdpSession!.send("Page.screencastFrameAck", { sessionId });
    };
    this.cdpSession.on("Page.screencastFrame", this.frameHandler);

    const rec = this.config.recording;
    await this.cdpSession.send("Page.startScreencast", {
      format: "jpeg",
      quality: rec.jpegQuality,
      maxWidth: this.width,
      maxHeight: this.height,
      everyNthFrame: 1,
    });

    await this.waitForMinFrames();
  }

  // Enlarges the browser window until the compositor surface reaches the
  // requested capture size. Without this, frames come downscaled (soft) and,
  // worse, at whatever odd height the window chrome leaves over.
  private async fitWindowToCapture(): Promise<void> {
    if (fittedPages.has(this.page)) return;
    // Probe before resizing: only the screencast itself reveals the real
    // surface size, no layout metric does under viewport emulation.
    const surface = await this.probeCaptureSurface();
    if (surface !== null && (surface.width < this.width || surface.height < this.height)) {
      const target = (await this.cdpSession!.send("Browser.getWindowForTarget")) as unknown as {
        windowId: number;
        bounds: { width?: number; height?: number };
      };
      const { windowId, bounds } = target;
      if (bounds.width !== undefined && bounds.height !== undefined) {
        await this.cdpSession!.send("Browser.setWindowBounds", {
          windowId,
          bounds: {
            width: bounds.width + Math.max(0, this.width - surface.width),
            height: bounds.height + Math.max(0, this.height - surface.height),
          },
        });
      }
    }
    fittedPages.add(this.page);
  }

  // Starts a short throwaway screencast and reads the first frame's metadata,
  // which carries the surface size. Null when no frame or no metadata arrives;
  // the recording then proceeds unfitted and its own frame wait reports the
  // page as dead if it is.
  private async probeCaptureSurface(): Promise<SurfaceSize | null> {
    const session = this.cdpSession!;
    const rec = this.config.recording;
    const firstFrame = new Promise<SurfaceSize | null>((resolve) => {
      const timer = setTimeout(() => {
        session.off("Page.screencastFrame", onFrame);
        resolve(null);
      }, MAX_FRAME_WAIT_ITERATIONS * rec.minFrameWaitMs);
      const onFrame = (event: Record<string, unknown>) => {
        clearTimeout(timer);
        session.off("Page.screencastFrame", onFrame);
        const sessionId = event.sessionId as number;
        // The ack may race the stopScreencast that follows; losing it on a
        // throwaway probe frame is harmless.
        Promise.resolve(session.send("Page.screencastFrameAck", { sessionId })).catch(() => {});
        const metadata = event.metadata as { deviceWidth?: number; deviceHeight?: number } | undefined;
        if (metadata?.deviceWidth === undefined || metadata?.deviceHeight === undefined) {
          resolve(null);
          return;
        }
        resolve({ width: metadata.deviceWidth, height: metadata.deviceHeight });
      };
      session.on("Page.screencastFrame", onFrame);
    });
    await session.send("Page.startScreencast", {
      format: "jpeg",
      quality: rec.jpegQuality,
      maxWidth: this.width,
      maxHeight: this.height,
      everyNthFrame: 1,
    });
    const surface = await firstFrame;
    await session.send("Page.stopScreencast");
    return surface;
  }

  private async waitForMinFrames(): Promise<void> {
    const rec = this.config.recording;
    for (let i = 0; i < MAX_FRAME_WAIT_ITERATIONS && this._frameCount < rec.minFrames; i++) {
      await this.page.waitForTimeout(rec.minFrameWaitMs);
    }
    if (this._frameCount < 1) {
      throw new Error(`CDP screencast: no frames received after ${MAX_FRAME_WAIT_ITERATIONS * rec.minFrameWaitMs}ms`);
    }
  }

  async stop(): Promise<void> {
    if (!this.recording) return;
    const rec = this.config.recording;

    if (this._frameCount < rec.minFrames) {
      const waits = (rec.minFrames - this._frameCount) * FRAME_WAIT_MULTIPLIER;
      for (let i = 0; i < waits && this._frameCount < rec.minFrames; i++) {
        await this.page.waitForTimeout(rec.minFrameWaitMs);
      }
    }

    this.recording = false;
    if (this.frameHandler) {
      this.cdpSession!.off("Page.screencastFrame", this.frameHandler);
      this.frameHandler = null;
    }
    await this.cdpSession!.send("Page.stopScreencast");
    await this.page.waitForTimeout(rec.stopSettleMs);

    await new Promise<void>((resolve, reject) => {
      const ffmpeg = this.ffmpegProcess;
      if (!ffmpeg?.stdin) {
        resolve();
        return;
      }
      if (ffmpeg.stdin.writable && this.lastFrameBytes != null) {
        while (this._frameCount < MIN_ENCODE_FRAMES) {
          ffmpeg.stdin.write(this.lastFrameBytes);
          this._frameCount++;
        }
        this.lastFrameBytes = null;
      }
      const finish = (code: number | null) => {
        if (code !== 0) {
          const stderr = this.ffmpegStderr.trim();
          reject(new Error(`ffmpeg exited with code ${code} (frames=${this._frameCount})${stderr ? `: ${stderr}` : ""}`));
        } else {
          resolve();
        }
      };
      ffmpeg.stdin.end(() => {
        // ffmpeg may already have exited (bad arguments, early encode error);
        // waiting for a close event then would hang forever.
        if (ffmpeg.exitCode !== null) {
          finish(ffmpeg.exitCode);
        } else {
          ffmpeg.on("close", finish);
        }
      });
    });

    await this.cdpSession!.detach();
  }

  get frameCount(): number {
    return this._frameCount;
  }
}
