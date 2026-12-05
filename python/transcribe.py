#!/usr/bin/env python3
"""Transcribe a video/audio file with faster-whisper (local, free).

Usage:
    transcribe.py <media-file> [--model tiny|base|small] [--language en|id|auto]
        [--word-timestamps] [--output <json-path>]

Prints a JSON transcript to the output file (or stdout):
    {"language": "en", "segments": [{"start": 0.0, "end": 1.2,
      "text": "...", "words": [{"word": "...", "start": 0.0, "end": 0.4}]}]}

Exit codes:
    0  ok
    2  faster-whisper is not installed
    3  media file not found / unreadable
    4  transcription failed
"""

import json
import sys


def _patch_av_open() -> None:
    """Compatibility shim: faster-whisper 1.2.x calls
    ``av.open(path, mode="r", metadata_errors="ignore")``, but newer
    PyAV (>= 15 or so) removed the ``metadata_errors`` keyword. Strip any
    keyword ``av.open`` does not accept so transcription keeps working
    on whatever PyAV version is installed.
    """
    try:
        import av

        orig_open = av.open

        def patched_open(*args, **kwargs):  # type: ignore[no-untyped-def]
            # Newer PyAV dropped this keyword; faster-whisper still passes it.
            kwargs.pop("metadata_errors", None)
            return orig_open(*args, **kwargs)

        av.open = patched_open  # type: ignore[method-assign]
    except Exception:
        pass


def fail(code: int, message: str) -> None:
    print(json.dumps({"error": message}), file=sys.stderr)
    sys.exit(code)


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="Transcribe media with faster-whisper")
    parser.add_argument("media")
    parser.add_argument("--model", default="tiny")
    parser.add_argument("--language", default="auto")
    parser.add_argument("--word-timestamps", action="store_true")
    parser.add_argument("--output", default="")
    args = parser.parse_args()

    try:
        _patch_av_open()
        from faster_whisper import WhisperModel
    except ImportError:
        fail(2, "faster-whisper is not installed in this Python environment.")

    import os

    if not os.path.exists(args.media):
        fail(3, f"Media file not found: {args.media}")

    try:
        model = WhisperModel(args.model, device="cpu", compute_type="int8")
        lang = None if args.language in ("auto", "") else args.language
        segments, info = model.transcribe(
            args.media,
            language=lang,
            word_timestamps=args.word_timestamps,
            vad_filter=True,
        )
        out_segments = []
        for seg in segments:
            words = []
            if args.word_timestamps and getattr(seg, "words", None):
                for w in seg.words:
                    words.append({"word": w.word, "start": w.start, "end": w.end})
            out_segments.append(
                {
                    "start": seg.start,
                    "end": seg.end,
                    "text": seg.text.strip(),
                    "words": words,
                }
            )
        result = {
            "language": info.language or args.language or "en",
            "segments": out_segments,
        }
    except Exception as exc:  # noqa: BLE001 - report any failure plainly
        fail(4, f"Transcription failed: {exc}")

    text = json.dumps(result, ensure_ascii=False)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
