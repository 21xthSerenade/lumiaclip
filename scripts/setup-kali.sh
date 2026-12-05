#!/usr/bin/env bash
# LumiaClip setup for Kali Linux (ARM) — installs the toolchain and picks a
# working transcription backend automatically.
#
# Usage:
#   bash scripts/setup-kali.sh        (from inside the cloned repo)
#   or: curl -fsSL <raw-url>/scripts/setup-kali.sh | bash   (clones the repo)
#
# What it does, in order:
#   1. Installs system packages (node, ffmpeg, python, git, cmake, clang)
#      with pkg if present, else apt-get.
#   2. Clones LumiaClip to ~/lumiaclip (skipped if already inside the repo).
#   3. npm install + npm run build.
#   4. Python venv + yt-dlp.
#   5. Transcription backend: on Python 3.14+ faster-whisper cannot install
#      (PyAV has no wheel for 3.14 and will not build from source), so the
#      script goes straight to the whisper.cpp route. On older Python it
#      tries faster-whisper first and falls back to whisper.cpp if that fails.
#   6. whisper.cpp route: clones whisper.cpp, builds whisper-cli from source
#      (about 5 minutes on a phone), downloads the tiny model.
#   7. Runs `lumia doctor` to verify everything.
#
# Output is plain language. If a step fails, the script says what failed and
# what to run — it never dumps a bare traceback and stops.
set -u

REPO_URL="https://github.com/21xthSerenade/lumiaclip.git"
REPO_DIR="${HOME}/lumiaclip"
CACHE_DIR="${HOME}/.cache/lumiaclip"

say() { printf '\n== %s ==\n' "$1"; }
fail() { printf '\n!! %s\n' "$1"; printf 'Fix: %s\n' "$2"; exit 1; }

# --- 0. Where is the repo? -------------------------------------------------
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

# --- 1. System packages ----------------------------------------------------
say "Installing system packages (node, ffmpeg, python, git, cmake, clang)"
if command -v pkg >/dev/null 2>&1; then
  pkg install -y nodejs ffmpeg python git cmake clang \
    || fail "System package install failed." "Run: pkg install -y nodejs ffmpeg python git cmake clang"
elif command -v apt-get >/dev/null 2>&1; then
  apt-get install -y nodejs ffmpeg python3 git cmake clang \
    || fail "System package install failed." "Run: sudo apt-get install -y nodejs ffmpeg python3 git cmake clang"
else
  fail "No package manager found (need pkg or apt-get)." "Install nodejs, ffmpeg, python3, git, cmake and clang, then run this script again."
fi

# --- 2. Node dependencies + build ------------------------------------------
say "Installing Node dependencies and building LumiaClip"
npm install || fail "npm install failed." "Check your internet connection and run: npm install"
npm run build || fail "Build failed." "Run: npm run build  and read the error above."

# --- 3. Python venv + yt-dlp ----------------------------------------------
say "Setting up the Python helper (yt-dlp for links)"
if [ ! -x ".venv/bin/python" ]; then
  python3 -m venv .venv || fail "Could not create the Python venv." "Run: python3 -m venv .venv"
fi
.venv/bin/pip install -U yt-dlp \
  || fail "Could not install yt-dlp." "Run: .venv/bin/pip install yt-dlp"

# --- 4. Transcription backend ----------------------------------------------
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
  say "Setting up whisper.cpp (build from source, about 5 minutes)"
  WHISPER_DIR="$CACHE_DIR/whisper.cpp"
  if [ ! -d "$WHISPER_DIR" ]; then
    git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git "$WHISPER_DIR" \
      || fail "Could not clone whisper.cpp." "Check your internet connection and try again."
  fi
  cmake -S "$WHISPER_DIR" -B "$WHISPER_DIR/build" -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF >/dev/null \
    || fail "whisper.cpp configure failed." "Make sure cmake and clang are installed, then run this script again."
  cmake --build "$WHISPER_DIR/build" --config Release -j"$(nproc)" --target whisper-cli \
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

# --- 5. Verify --------------------------------------------------------------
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
