// `lumia doctor` — check every dependency and say, in plain language,
// what is OK, what is MISSING or BROKEN, and exactly what to run to fix it.
// Never prints a raw stack trace as the only output: every check is
// individually guarded, and failures are reported as table rows.

import { existsSync, statSync } from "node:fs";
import { modelPath, venvBin } from "./config.js";
import {
  detectTranscriber,
  fasterWhisperCandidates,
  pythonCv2Version,
  resolveFasterWhisperPython,
  whisperCppBin,
} from "./transcribe.js";
import { bold, dim, fail, green, ok, warn } from "./style.js";
import { commandExists, runCmd } from "./util.js";

interface CheckRow {
  name: string;
  status: "ok" | "missing" | "broken";
  detail: string;
  fix: string;
  /** Optional capability: a non-ok row does not fail the doctor run. */
  optional?: boolean;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

async function checkNode(): Promise<CheckRow> {
  const major = parseInt(process.version.slice(1).split(".")[0] ?? "0", 10);
  if (major >= 20) {
    return { name: "Node.js", status: "ok", detail: process.version, fix: "" };
  }
  return {
    name: "Node.js",
    status: "broken",
    detail: `${process.version} (need 20 or newer)`,
    fix: "Install Node.js 20 or newer: https://nodejs.org (Linux: sudo apt install nodejs | macOS: brew install node | Android: pkg install nodejs)",
  };
}

async function checkCmd(
  name: string,
  cmd: string,
  versionArgs: string[],
  fix: string,
): Promise<CheckRow> {
  if (!(await commandExists(cmd))) {
    return { name, status: "missing", detail: "not found", fix };
  }
  try {
    const out = await runCmd(cmd, versionArgs, { timeoutMs: 15000 });
    const first = out.trim().split("\n")[0] ?? "";
    return { name, status: "ok", detail: first.slice(0, 60), fix: "" };
  } catch {
    return { name, status: "broken", detail: "found, but it would not run", fix };
  }
}

async function checkYtDlp(): Promise<CheckRow> {
  const venv = venvBin("yt-dlp");
  if (existsSync(venv)) {
    return { name: "yt-dlp", status: "ok", detail: "in the project venv", fix: "" };
  }
  if (await commandExists("yt-dlp")) {
    return { name: "yt-dlp", status: "ok", detail: "on PATH", fix: "" };
  }
  return {
    name: "yt-dlp",
    status: "missing",
    detail: "not found (links cannot be downloaded)",
    fix: "Run: python3 -m pip install yt-dlp  (or: scripts/setup.sh)",
  };
}

async function checkPython(): Promise<CheckRow> {
  const py = venvBin("python");
  if (!existsSync(py)) {
    if (await commandExists("python3")) {
      return { name: "Python 3", status: "ok", detail: "on PATH (no project venv)", fix: "" };
    }
    return {
      name: "Python 3",
      status: "missing",
      detail: "not found",
      fix: "Linux: sudo apt install python3 | Android: pkg install python   |   macOS: install Python 3 from python.org or your package manager",
    };
  }
  try {
    const out = await runCmd(py, ["--version"], { timeoutMs: 15000 });
    return { name: "Python 3", status: "ok", detail: `${out.trim()} (project venv)`, fix: "" };
  } catch {
    return { name: "Python 3", status: "broken", detail: "venv python would not run", fix: "Delete .venv and run: python3 -m venv .venv" };
  }
}

async function checkFasterWhisper(): Promise<CheckRow> {
  const py = await resolveFasterWhisperPython();
  if (py) {
    return { name: "faster-whisper", status: "ok", detail: `installed via ${py.label}`, fix: "" };
  }
  let pyVersion = "";
  try {
    const out = await runCmd(venvBin("python"), ["--version"], { timeoutMs: 15000 });
    pyVersion = out.trim();
  } catch {
    // Fall through: python check already reported this.
  }
  // v0.1.16 wart fix: faster-whisper MISSING is not a failure when
  // whisper.cpp is present and will be used instead — the backend
  // check (below) already reports that the run is fine. Mark it
  // optional so it prints as "Optional:" and never fails the run.
  if (await whisperCppBin()) {
    return {
      name: "faster-whisper",
      status: "missing",
      detail: "not installed — whisper.cpp is available and will be used instead",
      fix: "Optional: install faster-whisper for faster transcription, or keep using whisper.cpp",
      optional: true,
    };
  }
  const is314 = /^Python 3\.14/.test(pyVersion);
  return {
    name: "faster-whisper",
    status: "missing",
    detail: is314
      ? `not installed — Python 3.14 has no PyAV wheel, so pip cannot build it (this is expected on newer Python; use whisper.cpp instead, or a uv-managed python that already has faster-whisper)`
      : "not installed",
    fix: is314
      ? "Use the whisper.cpp backend instead: scripts/setup.sh — or install faster-whisper into a python on PATH (e.g. via uv) and re-run doctor"
      : "Run: .venv/bin/pip install faster-whisper  (or: scripts/setup.sh)",
  };
}

async function checkOpenCV(): Promise<CheckRow> {
  // OpenCV is an OPTIONAL capability: speaker-focus (v0.1.16) uses it
  // when present, and falls back to the static center-crop when it is
  // not. Report it, never fail the run over it.
  for (const cand of fasterWhisperCandidates()) {
    const version = await pythonCv2Version(cand.cmd);
    if (version) {
      return { name: "OpenCV", status: "ok", detail: `cv2 ${version} via ${cand.label}`, fix: "" };
    }
  }
  return {
    name: "OpenCV",
    status: "missing",
    detail: "not installed (optional — speaker-focus falls back to center-crop without it)",
    fix: "Optional for now. To install: pip install opencv-python (or via uv: uv pip install opencv-python)",
    optional: true,
  };
}

async function checkWhisperCpp(): Promise<CheckRow> {
  const bin = await whisperCppBin();
  if (!bin) {
    return {
      name: "whisper.cpp (whisper-cli)",
      status: "missing",
      detail: "binary not found",
      fix: "Run: scripts/setup.sh — it builds whisper.cpp from source and downloads the model",
    };
  }
  return { name: "whisper.cpp (whisper-cli)", status: "ok", detail: bin, fix: "" };
}

async function checkModel(): Promise<CheckRow> {
  const path = modelPath("tiny");
  if (existsSync(path)) {
    try {
      const size = statSync(path).size;
      if (size > 1024 * 1024) {
        return { name: "Whisper model (tiny)", status: "ok", detail: `${mb(size)} at ${path}`, fix: "" };
      }
      return { name: "Whisper model (tiny)", status: "broken", detail: "file exists but is suspiciously small (bad download?)", fix: `Delete ${path} and run: lumia doctor` };
    } catch {
      return { name: "Whisper model (tiny)", status: "broken", detail: "file cannot be read", fix: `Delete ${path} and run: lumia doctor` };
    }
  }
  return {
    name: "Whisper model (tiny)",
    status: "missing",
    detail: "not downloaded yet",
    fix: "It downloads automatically on first use, or run: scripts/setup.sh",
  };
}

async function checkBackend(): Promise<CheckRow> {
  const backend = await detectTranscriber();
  if (backend === "none") {
    return {
      name: "Transcription backend",
      status: "broken",
      detail: "no backend available — clips will be cut by equal time split, no captions",
      fix: "Run: lumia doctor  (see the rows above) or scripts/setup.sh",
    };
  }
  return { name: "Transcription backend", status: "ok", detail: `will use ${backend}`, fix: "" };
}

/** Run all checks and print a plain-language table. Returns 0 if all OK, 1 otherwise. */
export async function runDoctor(): Promise<number> {
  console.log(`\n${bold("LumiaClip doctor")} — checking your setup\n`);
  const rows: CheckRow[] = [];
  const checks = [
    checkNode,
    () => checkCmd("ffmpeg", "ffmpeg", ["-version"], "Linux: sudo apt install ffmpeg | Android: pkg install ffmpeg   |   macOS: brew install ffmpeg"),
    () => checkCmd("ffprobe", "ffprobe", ["-version"], "Comes with ffmpeg — install ffmpeg (see above)"),
    checkYtDlp,
    checkPython,
    checkFasterWhisper,
    checkOpenCV,
    checkWhisperCpp,
    checkModel,
    checkBackend,
  ];
  for (const check of checks) {
    try {
      rows.push(await check());
    } catch (e) {
      rows.push({
        name: "check",
        status: "broken",
        detail: e instanceof Error ? e.message : String(e),
        fix: "Please report this — the check itself crashed, which should never happen.",
      });
    }
  }

  const nameWidth = Math.max(...rows.map((r) => r.name.length));
  let bad = 0;
  for (const row of rows) {
    const mark =
      row.status === "ok" ? green("OK     ") : row.status === "missing" ? warn("MISSING") : fail("BROKEN ");
    console.log(`  ${mark} ${row.name.padEnd(nameWidth)}  ${dim(row.detail)}`);
    if (row.status !== "ok" && !row.optional) {
      bad += 1;
      console.log(`         ${dim("Fix:")} ${row.fix}`);
    } else if (row.status !== "ok") {
      console.log(`         ${dim("Optional:")} ${row.fix}`);
    }
  }
  console.log("");
  if (bad === 0) {
    console.log(ok("Everything is OK — you can clip videos."));
    return 0;
  }
  console.log(
    warn(
      `${bad} thing${bad === 1 ? " is" : "s are"} missing or broken. Follow the Fix lines above, then run: lumia doctor`,
    ),
  );
  return 1;
}
