#!/usr/bin/env python3
"""Detect and track faces in a video with OpenCV (YuNet DNN detector),
and measure mouth movement per face so the caller can tell who is
speaking.

Usage:
    faces.py <video> [--fps 2] [--max-tracks 2] [--model <yunet.onnx>]
        [--output <faces.json>]

Detector: YuNet (`cv2.FaceDetectorYN`), a tiny (~230 KB) ONNX model,
CPU-fast, far more accurate than the old Haar cascade — and Haar is
not available at all in the opencv 5.x pip builds (no
`CascadeClassifier` in the module). The model file is downloaded once
by the caller (same pattern as the Whisper model) and passed with
--model.

Detection runs on frames downscaled to 640 px wide (fast on a phone
CPU); coordinates in the output are in full source-video pixels.
Tracking is greedy nearest-centre matching across sampled frames, so
each person keeps one stable track id for the whole video.

Output (JSON, written to --output, or stdout):
    {"source": ..., "width": W, "height": H, "sampleFps": 2,
     "tracks": [{"id": 0, "samples": [{"t": 0.0, "x": .., "y": ..,
       "w": .., "h": ..}], "firstSeen": 0.0, "lastSeen": 12.5,
       "avgX": 320.0}],
     "mouthMotion": [{"t": 0.5, "track": 0, "motion": 12.4}]}

`mouthMotion` is one entry per sampled frame per track: the mean
absolute frame difference in the mouth region (lower third of the
face rect, resized to 32x16) versus the same track's mouth region in
the previous sample. A talking mouth moves a lot over 0.5 s; a still
listener's mouth barely moves. It is a signal, not a proof — the
caller reports a confidence and lets the user override.

Exit codes:
    0  ok (a video with no faces is ok: empty tracks, caller falls back)
    2  OpenCV (cv2) is not installed
    3  video file not found / unreadable
    4  face detection failed (e.g. model file missing)
"""

import argparse
import json
import sys


def fail(code, message):
    print(json.dumps({"error": message}), file=sys.stderr)
    sys.exit(code)


def main():
    parser = argparse.ArgumentParser(description="Detect and track faces with OpenCV")
    parser.add_argument("video")
    parser.add_argument("--fps", type=float, default=2.0)
    parser.add_argument("--max-tracks", type=int, default=2)
    parser.add_argument("--output", default="")
    parser.add_argument(
        "--model",
        default="",
        help="Path to the YuNet ONNX model "
        "(face_detection_yunet_2023mar.onnx)",
    )
    args = parser.parse_args()

    try:
        import cv2
    except ImportError:
        fail(2, "OpenCV (cv2) is not installed in this Python environment.")

    import os

    if not os.path.exists(args.video):
        fail(3, f"Video file not found: {args.video}")

    if not args.model or not os.path.exists(args.model):
        fail(4, f"YuNet model not found: {args.model or '(no --model given)'}")
    if not hasattr(cv2, "FaceDetectorYN_create"):
        fail(4, "This OpenCV build has no FaceDetectorYN (YuNet).")

    cap = cv2.VideoCapture(args.video)
    if not cap.isOpened():
        fail(3, f"Could not open video: {args.video}")
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    if width <= 0 or height <= 0:
        cap.release()
        fail(3, f"Could not read video size: {args.video}")

    # Detection runs on a 640 px wide frame; coordinates are scaled back
    # to full source pixels on output.
    DETECT_W = 640
    scale = DETECT_W / float(width)
    detect_h = max(120, int(height * scale))
    step = max(1, int(round(src_fps / args.fps)))

    # YuNet detector, created once for the downscaled frame size.
    # Score threshold 0.8: YuNet is confident, and a low bar invites
    # false positives (posters, paintings, faces on shirts).
    detector = cv2.FaceDetectorYN_create(
        args.model, "", (DETECT_W, detect_h), 0.8, 0.3, 5000
    )
    detector.setInputSize((DETECT_W, detect_h))

    # Track state: id -> {"samples": [...], "last": (cx, cy, w, h),
    # "mouth": 32x16 gray array or None}
    tracks = {}
    next_id = 0
    mouth_motion = []
    frame_idx = 0
    sample_idx = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame_idx % step == 0:
            t = frame_idx / src_fps
            small = cv2.resize(frame, (DETECT_W, detect_h))
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            # YuNet returns Nx15: [x, y, w, h, 5 landmarks (x,y each),
            # score]. Keep detections with score >= 0.8.
            _, detected = detector.detect(small)
            # Normalise to a list of (x, y, w, h) in FULL source pixels.
            dets = []
            if detected is not None:
                for f in detected:
                    if float(f[14]) < 0.8:
                        continue
                    x, y, w, h = (float(v) for v in f[:4])
                    dets.append(
                        {
                            "x": int(round(x / scale)),
                            "y": int(round(y / scale)),
                            "w": int(round(w / scale)),
                            "h": int(round(h / scale)),
                        }
                    )
            # Greedy nearest-centre matching to existing tracks.
            used_tracks = set()
            for d in dets:
                cx, cy = d["x"] + d["w"] / 2.0, d["y"] + d["h"] / 2.0
                best_id = None
                best_dist = None
                for tid, tr in tracks.items():
                    if tid in used_tracks or tr["last"] is None:
                        continue
                    lx, ly, lw, lh = tr["last"]
                    dist = ((cx - lx) ** 2 + (cy - ly) ** 2) ** 0.5
                    # Same person: centre moved less than ~0.8 face widths,
                    # and the size did not jump wildly.
                    if dist < 0.8 * max(lw, d["w"]) and 0.5 < d["w"] / max(1, lw) < 2.0:
                        if best_dist is None or dist < best_dist:
                            best_dist = dist
                            best_id = tid
                if best_id is None:
                    best_id = next_id
                    next_id += 1
                    tracks[best_id] = {"samples": [], "last": None, "mouth": None}
                tr = tracks[best_id]
                used_tracks.add(best_id)
                tr["samples"].append({"t": round(t, 3), "x": d["x"], "y": d["y"], "w": d["w"], "h": d["h"]})
                tr["last"] = (cx, cy, d["w"], d["h"])
                # Mouth region: lower third of the face rect, resized to
                # a fixed 32x16 so motion compares across samples.
                mx0 = int(d["x"] + d["w"] * 0.15)
                mx1 = int(d["x"] + d["w"] * 0.85)
                my0 = int(d["y"] + d["h"] * 0.60)
                my1 = int(d["y"] + d["h"] * 0.95)
                mouth = gray[
                    max(0, int(my0 * scale)) : max(0, int(my1 * scale)),
                    max(0, int(mx0 * scale)) : max(0, int(mx1 * scale)),
                ]
                if mouth.size > 0:
                    mouth_small = cv2.resize(mouth, (32, 16))
                    prev = tr["mouth"]
                    if prev is not None:
                        diff = cv2.absdiff(mouth_small, prev)
                        motion = float(diff.mean())
                        mouth_motion.append({"t": round(t, 3), "track": best_id, "motion": round(motion, 2)})
                    tr["mouth"] = mouth_small
                else:
                    tr["mouth"] = None
            # A track that was not seen in this sample keeps its last
            # position; its mouth reference goes stale, so clear it —
            # the next sighting starts a fresh motion baseline.
            for tid, tr in tracks.items():
                if tid not in used_tracks:
                    tr["mouth"] = None
            sample_idx += 1
        frame_idx += 1
    cap.release()

    # v0.1.16 handles 2 speakers: keep the 2 tracks seen in the most
    # samples (most persistent = the people on screen). Renumber 0/1 by
    # average x so 0 is always the left-most face.
    ranked = sorted(tracks.items(), key=lambda kv: -len(kv[1]["samples"]))[: max(1, args.max_tracks)]
    ranked = sorted(ranked, key=lambda kv: sum(s["x"] + s["w"] / 2.0 for s in kv[1]["samples"]) / max(1, len(kv[1]["samples"])))
    old_to_new = {old: new for new, (old, _) in enumerate(ranked)}
    out_tracks = []
    for new_id, (old_id, tr) in enumerate(ranked):
        samples = tr["samples"]
        avg_x = sum(s["x"] + s["w"] / 2.0 for s in samples) / len(samples) if samples else 0.0
        out_tracks.append(
            {
                "id": new_id,
                "samples": samples,
                "firstSeen": samples[0]["t"] if samples else 0.0,
                "lastSeen": samples[-1]["t"] if samples else 0.0,
                "avgX": round(avg_x, 1),
            }
        )
    out_motion = [
        {"t": m["t"], "track": old_to_new[m["track"]], "motion": m["motion"]}
        for m in mouth_motion
        if m["track"] in old_to_new
    ]
    result = {
        "source": os.path.abspath(args.video),
        "width": width,
        "height": height,
        "sampleFps": args.fps,
        "tracks": out_tracks,
        "mouthMotion": out_motion,
    }
    text = json.dumps(result, ensure_ascii=False)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
