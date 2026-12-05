// Configuration, paths, and platform presets.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LumiaConfig, PlatformId, PlatformPreset } from "./types.js";

export const VERSION = "0.1.16";

/** Where finished clips live, by platform. The setup script creates this
 *  folder during install; the user can change it in Settings.
 *
 *  - Android (shared storage, visible in the file manager and gallery):
 *    ~/storage/shared/LumiaClip — detected from the TERMUX_VERSION env var
 *    or a $PREFIX under com.termux.
 *  - Windows: ~/Videos/LumiaClip
 *  - macOS: ~/Movies/LumiaClip
 *  - Linux and anything else: ~/Videos/LumiaClip */
export function defaultClipsDir(): string {
  const prefix = process.env.PREFIX ?? "";
  const isAndroid = process.env.TERMUX_VERSION !== undefined || prefix.includes("com.termux");
  if (isAndroid) return join(homedir(), "storage", "shared", "LumiaClip");
  if (process.platform === "win32") return join(homedir(), "Videos", "LumiaClip");
  if (process.platform === "darwin") return join(homedir(), "Movies", "LumiaClip");
  return join(homedir(), "Videos", "LumiaClip");
}

export const PLATFORMS: Record<PlatformId, PlatformPreset> = {
  tiktok: {
    id: "tiktok",
    name: "TikTok",
    maxClipSeconds: 600,
    allowedLengths: [30, 60],
    defaultLength: 30,
    aspect: "9:16",
  },
  shorts: {
    id: "shorts",
    name: "YouTube Shorts",
    maxClipSeconds: 180,
    allowedLengths: [30, 60],
    defaultLength: 60,
    aspect: "9:16",
  },
  reels: {
    id: "reels",
    name: "Instagram Reels",
    maxClipSeconds: 540,
    allowedLengths: [30, 60, 90],
    defaultLength: 60,
    aspect: "9:16",
  },
  custom: {
    id: "custom",
    name: "Custom",
    maxClipSeconds: 600,
    allowedLengths: [30, 60, 90],
    defaultLength: 30,
    aspect: "9:16",
  },
};

export function platformById(id: string): PlatformPreset {
  const key = id.toLowerCase() as PlatformId;
  return PLATFORMS[key] ?? PLATFORMS.tiktok;
}

export function repoRoot(): string {
  // src/ is one level below the repo root; dist/ is too.
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

export function configDir(): string {
  return join(homedir(), ".config", "lumiaclip");
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function defaultConfig(): LumiaConfig {
  return {
    programLanguage: "en",
    contentLanguage: "en",
    defaultPlatform: "tiktok",
    defaultMode: "auto",
    outputDir: defaultClipsDir(),
    autoMaxClips: 0, // 0 = no limit: AUTO mode returns every qualifying moment.
    interface: "cli",
    parallelJobs: 1,
    captionStyle: "highlight",
    captionOffsetMs: 0,
    // Speaker-focus (face tracking) is ON by default (Arief, 2026-12-05:
    // a clipper-world must-have); toggle it in Settings.
    speakerFocus: true,
    mcpHttpPort: 8788,
  };
}

export function loadConfig(): LumiaConfig {
  const cfg = defaultConfig();
  try {
    if (existsSync(configPath())) {
      const raw = JSON.parse(readFileSync(configPath(), "utf-8")) as Partial<LumiaConfig>;
      return { ...cfg, ...raw };
    }
  } catch {
    // Corrupt config: fall back to defaults, do not crash.
  }
  return cfg;
}

export function saveConfig(cfg: LumiaConfig): void {
  mkdirSync(configDir(), { recursive: true });
  // The config file holds tokens (relayToken, mcpHttpToken), so it is
  // private: mode 600. writeFileSync's mode only applies when the file
  // is created, so tighten an existing file's permissions too.
  writeFileSync(configPath(), JSON.stringify(cfg, null, 2), { encoding: "utf-8", mode: 0o600 });
  try {
    chmodSync(configPath(), 0o600);
  } catch {
    // Best effort; a read-only home is the caller's problem to report.
  }
}

export function venvBin(name: string): string {
  return join(repoRoot(), ".venv", "bin", name);
}

export function pythonTranscribeScript(): string {
  return join(repoRoot(), "python", "transcribe.py");
}

/** User cache dir for models and the whisper.cpp checkout. */
export function cacheDir(): string {
  return join(homedir(), ".cache", "lumiaclip");
}

/** Where whisper.cpp is cloned and built (setup scripts use this too). */
export function whisperCppDir(): string {
  return join(cacheDir(), "whisper.cpp");
}

/** Where downloaded Whisper models live (ggml format). */
export function modelDir(): string {
  return join(cacheDir(), "models");
}

/** Path of a ggml model file, e.g. ggml-tiny.bin. */
export function modelPath(model: string): string {
  return join(modelDir(), `ggml-${model}.bin`);
}

/** Official download URL for a ggml model (ggerganov/whisper.cpp on HuggingFace). */
export function modelDownloadUrl(model: string): string {
  return `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`;
}
