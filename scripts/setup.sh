#!/usr/bin/env bash
# LumiaClip setup for Linux / macOS — installs the repo-local toolchain and
# picks a working transcription backend automatically.
#
# Usage (from inside the cloned repo):
#   bash scripts/setup.sh
#
# System packages (node, ffmpeg, python3, git, cmake, a C compiler) are NOT
# installed by this script — it checks for them and tells you the install
# command (apt on Debian/Ubuntu, brew on macOS). Everything else (npm deps,
# Python venv, yt-dlp, whisper.cpp build, model download) is done here.
#
# Transcription backend: tries faster-whisper first; if it cannot install
# (e.g. Python 3.14 has no PyAV wheel), falls back to the whisper.cpp route
# (build from source + tiny model download). Output is plain language; a
# failed step says what failed and what to run.
set -u

say() { printf '\n== %s ==\n' "$1"; }
fail() { printf '\n!! %s\n' "$1"; printf 'Fix: %s\n' "$2"; exit 1; }

[ -f "package.json" ] && grep -q '"name": "lumiaclip"' package.json 2>/dev/null \
  || fail "Run this script from inside the LumiaClip repo." "Clone it first: git clone https://github.com/21xthSerenade/lumiaclip.git"

# --- 0. System dependencies (checked, not installed) -------------------------
say "Checking system dependencies"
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
  fail "Missing system tools:$MISSING" "Debian/Ubuntu: sudo apt install -y nodejs ffmpeg python3 git cmake build-essential | macOS: brew install node ffmpeg python git cmake"
fi
say "System dependencies OK."

# --- 1. Node dependencies + build ------------------------------------------
say "Installing Node dependencies and building LumiaClip"
npm install || fail "npm install failed." "Check your internet connection and run: npm install"
npm run build || fail "Build failed." "Run: npm run build  and read the error above."

# --- 2. Python venv + yt-dlp ----------------------------------------------
say "Setting up the Python helper (yt-dlp for links)"
if [ ! -x ".venv/bin/python" ]; then
  python3 -m venv .venv || fail "Could not create the Python venv." "Run: python3 -m venv .venv"
fi
.venv/bin/pip install -U yt-dlp \
  || fail "Could not install yt-dlp." "Run: .venv/bin/pip install yt-dlp"

# --- 3. Transcription backend ----------------------------------------------
CACHE_DIR="${HOME}/.cache/lumiaclip"
PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
say "Picking a transcription backend (Python $PY_VER)"
BACKEND="none"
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

# --- 4. Verify --------------------------------------------------------------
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
