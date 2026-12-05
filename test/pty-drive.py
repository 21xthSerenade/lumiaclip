#!/usr/bin/env python3
"""Drive the `lumia` CLI through a pty, feeding scripted answers.

Fix vs the v0.1.0 driver: prompt matching strips ANSI colour codes first.
The CLI paints prompts with ANSI (e.g. the chat prompt is
"\\x1b[36myou\\x1b[0m › "), so a plain-text marker like "you ›" never
matched and the old driver waited out its 600s deadline. Every chunk of
output is also appended to a log file immediately, so a timeout can never
lose the transcript again.

Usage: pty-drive.py <answers-file> <log-file> [cmd...]
Runs from the repo root. Answers files: test/answers-chat.txt (chat render),
test/answers-download.txt (results-screen download checkboxes),
test/answers-settings.txt (parallel-jobs warning).
"""
import os
import pty
import re
import select
import sys
import time

ANSI = re.compile(rb"\x1b\[[0-9;]*m")

answers_path, log_path = sys.argv[1], sys.argv[2]
cmd = sys.argv[3:] or ["lumia"]
answers = open(answers_path, encoding="utf-8").read().splitlines()

log = open(log_path, "wb", buffering=0)
sent_log = open(log_path + ".sent", "w", buffering=1)

pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))  # repo root
    os.execvp(cmd[0], cmd)

out = b""
idx = 0
deadline = time.time() + 900
# Markers matched against ANSI-stripped output.
MARKERS = [b"[1-", b"[Y/n", b"Run? ", b"you \xe2\x80\xba", b"Press Enter",
           b"Output folder:", b"Max clips", b"Parallel jobs",
           b"Language / Bahasa", b"Video file path", b"Choose an option",
           b"results \xe2\x80\xba", b"download \xe2\x80\xba", b"Download folder"]


def prompt_seen(buf: bytes) -> bool:
    clean = ANSI.sub(b"", buf)
    return any(m in clean for m in MARKERS)


buf = b""
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        buf += chunk
        log.write(chunk)
        if prompt_seen(buf) and idx < len(answers):
            time.sleep(0.3)
            os.write(fd, (answers[idx] + "\n").encode())
            sent_log.write(f"[{time.time():.0f}] sent {idx + 1}/{len(answers)}: {answers[idx]!r}\n")
            idx += 1
            buf = b""
    wpid, status = os.waitpid(pid, os.WNOHANG)
    if wpid == pid:
        try:
            while True:
                r, _, _ = select.select([fd], [], [], 0.2)
                if not r:
                    break
                chunk = os.read(fd, 65536)
                if not chunk:
                    break
                out += chunk
                log.write(chunk)
        except OSError:
            pass
        sent_log.write(f"child exited status={status} sent={idx}/{len(answers)}\n")
        break
else:
    sent_log.write(f"DEADLINE hit sent={idx}/{len(answers)}\n")

log.close()
sent_log.close()
print(f"[chat-drive: sent {idx}/{len(answers)} answers, {len(out)} bytes logged]")
