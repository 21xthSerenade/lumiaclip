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

/** Draw a bordered panel with a title, e.g. the run summary. */
export function panel(title: string, lines: string[]): string {
  const width = Math.max(title.length + 4, ...lines.map((l) => stripAnsi(l).length + 4));
  const top = `╭─ ${bold(title)} ${"─".repeat(Math.max(0, width - title.length - 4))}╮`;
  const bottom = `╰${"─".repeat(width)}╯`;
  const body = lines.map((l) => `│ ${l}${" ".repeat(Math.max(0, width - stripAnsi(l).length - 2))}│`);
  return [top, ...body, bottom].join("\n");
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
