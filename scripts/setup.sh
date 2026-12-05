#!/usr/bin/env bash
# LumiaClip setup — one script for every platform (Android, Windows,
# Linux, macOS). Installs the toolchain and picks a working transcription
# backend automatically.
#
# Usage:
#   bash scripts/setup.sh            (from inside the cloned repo)
#   or: curl -fsSL <raw-url>/scripts/setup.sh | bash   (clones the repo)
#
# What it does, in order:
#   0. Detects the OS first and creates the clips folder where finished
#      clips live: Android shared storage (~/storage/shared/LumiaClip),
#      Windows ~/Videos/LumiaClip, macOS ~/Movies/LumiaClip, Linux
#      ~/Videos/LumiaClip. If an existing install still points its output
#      folder at the old default (lumiaclip-output under the repo), the
#      setting is moved to the new folder.
#   1. Clones LumiaClip to ~/lumiaclip (skipped if already inside the repo).
#   2. Installs system packages (node, ffmpeg, python, git, cmake, a C
#      compiler) with the package manager for the OS (pkg only inside
#      Termux and never as root, apt-get on Debian/Ubuntu, brew on
#      macOS). If the chosen manager fails it tries the next one; if
#      none works it checks for the tools and tells you the install
#      command instead.
#   3. npm install + npm run build.
#   4. Python venv + yt-dlp.
#   5. Transcription backend: tries faster-whisper first — including a
#      uv-managed `python` on PATH that already has it, even when the
#      system python3 is 3.14 (no PyAV wheel); if it cannot install
#      (e.g. Python 3.14 has no PyAV wheel), falls back to the whisper.cpp
#      route (build from source + tiny model download). Also notes
#      OpenCV availability (optional capability, future face tracking).
#   6. Moves an old output folder setting (v0.1.2 default) to the new
#      clips folder; user-chosen folders are untouched.
#   7. Runs `lumia doctor` to verify everything.
#
# Output is plain language. If a step fails, the script says what failed
# and what to run — it never dumps a bare traceback and stops.
set -u

REPO_URL="https://github.com/21xthSerenade/lumiaclip.git"
REPO_DIR="${HOME}/lumiaclip"

say() { printf '\n== %s ==\n' "$1"; }
fail() { printf '\n!! %s\n' "$1"; printf 'Fix: %s\n' "$2"; exit 1; }

# --- 0. Detect the OS, create the clips folder ------------------------------
# Where finished clips live. Android uses shared storage so the clips show
# up in the file manager and gallery; desktop uses the Videos/Movies folder.
detect_clips_dir() {
  local os_name
  os_name="$(uname -s 2>/dev/null || echo unknown)"
  if [ -n "${TERMUX_VERSION:-}" ] || [ -d "$HOME/storage/shared" ] || case "${PREFIX:-}" in *com.termux*) true;; *) false;; esac; then
    echo "android"
  elif case "$os_name" in MINGW*|MSYS*|CYGWIN*) true;; *) false;; esac; then
    echo "windows"
  elif [ "$os_name" = "Darwin" ]; then
    echo "macos"
  else
    echo "linux"
  fi
}

PLATFORM="$(detect_clips_dir)"
case "$PLATFORM" in
  android)
    if [ ! -d "$HOME/storage/shared" ]; then
      say "Setting up shared storage (your phone will ask for permission)"
      termux-setup-storage 2>/dev/null || true
      sleep 2
    fi
    if [ -d "$HOME/storage/shared" ]; then
      CLIPS_DIR="$HOME/storage/shared/LumiaClip"
    else
      CLIPS_DIR="$HOME/LumiaClip"
      echo "Shared storage is not available, so clips will go to $CLIPS_DIR instead."
      echo "To use shared storage, run: termux-setup-storage"
    fi
    ;;
  windows) CLIPS_DIR="$HOME/Videos/LumiaClip" ;;
  macos)   CLIPS_DIR="$HOME/Movies/LumiaClip" ;;
  *)       CLIPS_DIR="$HOME/Videos/LumiaClip" ;;
esac
mkdir -p "$CLIPS_DIR" || fail "Could not create the clips folder $CLIPS_DIR." "Check the folder permissions and run this script again."
say "Clips folder ($PLATFORM): $CLIPS_DIR"

# --- 1. Where is the repo? -------------------------------------------------
if [ -f "package.json" ] && grep -q '"name": "lumiaclip"' package.json 2>/dev/null; then
  REPO_DIR="$(pwd)"
  say "Using the repo in this folder: $REPO_DIR"
else
  if [ ! -d "$REPO_DIR" ]; then
    say "Cloning LumiaClip to $REPO_DIR"
    git clone "$REPO_URL" "$REPO_DIR" || fail "Could not clone the repo." "Check your internet connection and try again."
  fi
  cd "$REPO_DIR" || fail "Could not enter $REPO_DIR." "Check the folder exists and try again."
  say "Using the repo at $REPO_DIR"
fi

# --- 2. System dependencies (install if a package manager exists) -----------
# Pick the package manager by OS, not just by what is on PATH: inside a
# proot Ubuntu the Termux `pkg` wrapper is visible on PATH, but it refuses
# to run as root — so `pkg` is only used when actually inside Termux and
# not root. If the chosen manager fails, fall through to the next one
# instead of dying (a failed install is a signal to try another manager,
# not a dead end). Only when no manager works do we check which tools are
# actually missing and report them.
say "Installing system packages (node, ffmpeg, python, git, cmake, compiler)"

is_termux() {
  [ -n "${TERMUX_VERSION:-}" ] || case "${PREFIX:-}" in *com.termux*) true;; *) false;; esac
}

try_pkg() {
  is_termux || return 1
  [ "$(id -u)" -eq 0 ] && return 1
  command -v pkg >/dev/null 2>&1 || return 1
  pkg install -y nodejs ffmpeg python git cmake clang
}

try_apt() {
  command -v apt-get >/dev/null 2>&1 || return 1
  local sudo_cmd=""
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
    sudo_cmd="sudo"
  fi
  $sudo_cmd apt-get update >/dev/null 2>&1 || true
  $sudo_cmd apt-get install -y nodejs ffmpeg python3 git cmake build-essential
}

try_brew() {
  command -v brew >/dev/null 2>&1 || return 1
  brew install node ffmpeg python git cmake
}

INSTALL_OK=0
if try_pkg; then INSTALL_OK=1;
elif try_apt; then INSTALL_OK=1;
elif try_brew; then INSTALL_OK=1;
fi

if [ "$INSTALL_OK" -eq 0 ]; then
  MISSING=""
  for cmd in node npm ffmpeg ffprobe python3 git cmake; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      MISSING="$MISSING $cmd"
      echo "  missing: $cmd"
    fi
  done
  if ! command -v cc >/dev/null 2>&1 && ! command -v clang >/dev/null 2>&1 && ! command -v gcc >/dev/null 2>&1; then
    MISSING="$MISSING c-compiler"
    echo "  missing: a C compiler (cc/clang/gcc)"
  fi
  if [ -n "$MISSING" ]; then
    fail "Missing system tools:$MISSING" "Linux: sudo apt install -y nodejs ffmpeg python3 git cmake build-essential | macOS: brew install node ffmpeg python git cmake | Android: pkg install -y nodejs ffmpeg python git cmake clang"
  fi
  say "System dependencies OK."
fi

# --- 3. Node dependencies + build ------------------------------------------
say "Installing Node dependencies and building LumiaClip"
npm install || fail "npm install failed." "Check your internet connection and run: npm install"
npm run build || fail "Build failed." "Run: npm run build  and read the error above."

# --- 4. Python venv + yt-dlp ----------------------------------------------
say "Setting up the Python helper (yt-dlp for links)"
if [ ! -x ".venv/bin/python" ]; then
  python3 -m venv .venv || fail "Could not create the Python venv." "Run: python3 -m venv .venv"
fi
.venv/bin/pip install -U yt-dlp \
  || fail "Could not install yt-dlp." "Run: .venv/bin/pip install yt-dlp"

# --- 5. Transcription backend ----------------------------------------------
CACHE_DIR="${HOME}/.cache/lumiaclip"
PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
say "Picking a transcription backend (Python $PY_VER)"
BACKEND="none"
# A uv-managed `python` on PATH may already have faster-whisper even when
# the system python3 is 3.14 (no PyAV wheel for pip to build). Detect it
# first: the pipeline prefers it over building whisper.cpp, and no venv
# install is needed for it.
if command -v python >/dev/null 2>&1 && python -c "import faster_whisper" >/dev/null 2>&1; then
  BACKEND="faster-whisper"
  say "faster-whisper is already installed for python on PATH (e.g. via uv) — using it, no venv install needed."
fi
if [ "$BACKEND" = "none" ]; then
if python3 -c 'import sys; exit(0 if sys.version_info < (3, 14) else 1)'; then
  say "Trying faster-whisper (works on Python older than 3.14)"
  if .venv/bin/pip install faster-whisper >/dev/null 2>&1 \
      && .venv/bin/python -c "import faster_whisper" >/dev/null 2>&1; then
    BACKEND="faster-whisper"
    say "faster-whisper is installed and working."
  else
    say "faster-whisper did not install — falling back to whisper.cpp (this is normal)."
  fi
else
  say "Python 3.14 has no PyAV wheel, so faster-whisper cannot install here."
  say "Going straight to the whisper.cpp backend (no Python needed for transcription)."
fi
fi

if [ "$BACKEND" = "none" ]; then
  say "Setting up whisper.cpp (build from source, a few minutes)"
  WHISPER_DIR="$CACHE_DIR/whisper.cpp"
  if [ ! -d "$WHISPER_DIR" ]; then
    git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git "$WHISPER_DIR" \
      || fail "Could not clone whisper.cpp." "Check your internet connection and try again."
  fi
  cmake -S "$WHISPER_DIR" -B "$WHISPER_DIR/build" -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF >/dev/null \
    || fail "whisper.cpp configure failed." "Make sure cmake and a C compiler are installed, then run this script again."
  JOBS="$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)"
  cmake --build "$WHISPER_DIR/build" --config Release -j"$JOBS" --target whisper-cli \
    || fail "whisper.cpp build failed." "Check the error above (usually a missing compiler). Then run this script again."
  if [ ! -x "$WHISPER_DIR/build/bin/whisper-cli" ] && [ ! -x "$WHISPER_DIR/build/bin/main" ]; then
    fail "whisper.cpp built but no whisper-cli binary was produced." "Re-run this script; if it keeps failing, report the build log."
  fi
  mkdir -p "$CACHE_DIR/models"
  if [ ! -s "$CACHE_DIR/models/ggml-tiny.bin" ]; then
    say "Downloading the tiny Whisper model (~75 MB)"
    curl -fL -o "$CACHE_DIR/models/ggml-tiny.bin" \
      https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin \
      || fail "Model download failed." "Check your internet connection and run this script again."
  fi
  BACKEND="whisper-cpp"
  say "whisper.cpp is ready."
fi

# OpenCV is an optional capability for now (face tracking is a future
# feature, not this release). Just note it when it is already there.
if command -v python >/dev/null 2>&1 && python -c "import cv2" >/dev/null 2>&1; then
  say "OpenCV is available for python on PATH (noted for later; nothing to do now)."
fi

# --- 6. Move an old output folder setting to the new clips folder --------
# Fresh installs already get the new default from the app. An install from
# v0.1.2 or earlier may still point at <repo>/lumiaclip-output; move that
# setting to the platform clips folder (user-chosen folders are untouched).
CONFIG_FILE="${HOME}/.config/lumiaclip/config.json"
if [ -f "$CONFIG_FILE" ]; then
  node -e "
const fs = require('fs');
const f = process.argv[1];
const dir = process.argv[2];
const oldDir = process.argv[3];
try {
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (cfg.outputDir && (cfg.outputDir === oldDir || cfg.outputDir.endsWith('/lumiaclip-output'))) {
    cfg.outputDir = dir;
    fs.writeFileSync(f, JSON.stringify(cfg, null, 2), 'utf8');
    console.log('Moved the output folder setting to ' + dir);
  }
} catch (e) { /* corrupt config: leave it alone, the app falls back to defaults */ }
" "$CONFIG_FILE" "$CLIPS_DIR" "$REPO_DIR/lumiaclip-output" 2>/dev/null || true
fi

# --- 7. Verify --------------------------------------------------------------
say "Verifying with lumia doctor"
node dist/index.js doctor
DOCTOR_CODE=$?
echo ""
if [ "$DOCTOR_CODE" -eq 0 ]; then
  say "Done — LumiaClip is ready (transcription backend: $BACKEND)."
  echo "Try it:  lumia clip <video-file-or-link> --platform tiktok --mode auto"
else
  echo "Setup finished, but lumia doctor found things to fix (see above)."
  echo "Follow the Fix lines, then run: lumia doctor"
fi
