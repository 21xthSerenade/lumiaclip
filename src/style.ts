// Minimal terminal styling for the LumiaClip CLI, in the spirit of the
// Daytona CLI UX reference (modern styled TUI: panels, spinners, clear
// status, friendly prompts). Stdlib only, no new dependencies.
// Colours are disabled when NO_COLOR is set or output is not a TTY.

const NO_COLOR = process.env.NO_COLOR !== undefined || !process.stdout.isTTY;

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  teal: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  grey: "\x1b[90m",
};

function paint(code: string, text: string): string {
  return NO_COLOR ? text : `${code}${text}${C.reset}`;
}

export const bold = (s: string) => paint(C.bold, s);
export const dim = (s: string) => paint(C.grey, s);
export const teal = (s: string) => paint(C.teal, s);
export const green = (s: string) => paint(C.green, s);
export const yellow = (s: string) => paint(C.yellow, s);
export const red = (s: string) => paint(C.red, s);

export const ok = (s: string) => `${green("✓")} ${s}`;
export const fail = (s: string) => `${red("✗")} ${s}`;
export const warn = (s: string) => `${yellow("!")} ${s}`;

/** Terminal width in columns (80 when unknown / not a TTY). */
export function termWidth(): number {
  const w = process.stdout.columns;
  return typeof w === "number" && w > 0 ? w : 80;
}

/** Clear the whole terminal and move the cursor home — visible screen AND
 *  the scrollback (`[3J`), so nothing old stays above the new screen.
 *  A plain `[2J` leaves the old output in the scrollback, which on a phone
 *  reads as "the terminal was not cleaned". No-op when output is not a
 *  TTY (piped output stays intact). Every screen transition calls this
 *  first, so the user always sees one screen, never a pile of old panels. */
export function clearScreen(): void {
  if (process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
}

/** One-line location breadcrumb, e.g. "LumiaClip › Results", so the user
 *  always knows which screen they are on. */
export function breadcrumb(where: string): string {
  return dim(`LumiaClip › ${where}`);
}

/** Draw a bordered panel with a title, e.g. the run summary. Width is
 *  capped at the terminal width; overlong lines are truncated so a panel
 *  never wraps into a mess on a narrow screen. */
export function panel(title: string, lines: string[]): string {
  const maxW = Math.max(20, termWidth() - 2);
  const width = Math.min(maxW, Math.max(title.length + 4, ...lines.map((l) => stripAnsi(l).length + 4)));
  const top = `╭─ ${bold(title)} ${"─".repeat(Math.max(0, width - title.length - 4))}╮`;
  const bottom = `╰${"─".repeat(width)}╯`;
  const body = lines.map((l) => {
    const cut = truncateLine(l, width - 2);
    return `│ ${cut}${" ".repeat(Math.max(0, width - stripAnsi(cut).length - 2))}│`;
  });
  return [top, ...body, bottom].join("\n");
}

function truncateLine(s: string, n: number): string {
  const plain = stripAnsi(s);
  if (plain.length <= n) return s;
  // Truncate the visible text, keeping it simple (ANSI codes are rare in
  // panel lines; dropping them on truncation is acceptable).
  return plain.slice(0, Math.max(0, n - 1)) + "…";
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

/** Small spinner for long stages. Call stop() when the stage ends. */
export class Spinner {
  private frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  private i = 0;
  private timer: NodeJS.Timeout | null = null;
  private label = "";

  start(label: string): void {
    this.label = label;
    if (NO_COLOR) {
      process.stdout.write(`${label} ... `);
      return;
    }
    this.timer = setInterval(() => {
      process.stdout.write(`\r${teal(this.frames[this.i++ % this.frames.length])} ${this.label}`);
    }, 80);
  }

  stop(doneLabel?: string): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      process.stdout.write(`\r${green("✓")} ${doneLabel ?? this.label}\n`);
    } else {
      process.stdout.write("done.\n");
    }
  }
}
