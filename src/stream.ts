// Bounded reading of answers that can be very long: container logs and progress streams.

/** Results longer than this are cut, so that one large answer does not fill the conversation. */
export const MAX_RESULT_CHARS = 100_000;

/** The last lines of a log. */
export class LogTail {
  constructor(
    readonly lines: string[],
    /** Lines that were asked for and left out because the result would be too long. */
    readonly omitted: number,
  ) {}
}

/** The last events of a progress stream. */
export class Progress {
  constructor(
    /** One entry per line: the parsed event, or the text of a line that is not JSON. */
    readonly events: unknown[],
    /** Earlier events that were left out because the result would be too long. */
    readonly omitted: number,
    /** Why the operation failed, if it did. */
    readonly failure?: string,
  ) {}
}

/** Keeps the last entries that fit a number of entries and a number of characters. The very last one is always kept. */
export class TailBuffer<T> {
  private readonly entries: { value: T; size: number }[] = [];
  private size = 0;
  private seen = 0;

  constructor(
    private readonly maxChars: number,
    private readonly maxEntries = Number.POSITIVE_INFINITY,
  ) {}

  push(value: T, size: number): void {
    this.entries.push({ value, size });
    this.size += size;
    this.seen += 1;
    while (this.entries.length > 1 && (this.entries.length > this.maxEntries || this.size > this.maxChars)) this.size -= this.entries.shift()!.size;
  }

  values(): T[] {
    return this.entries.map((entry) => entry.value);
  }

  /** How many entries within maxEntries are missing because of maxChars. */
  get omitted(): number {
    return Math.min(this.seen, this.maxEntries) - this.entries.length;
  }
}

/** Splits text that arrives in pieces into lines, holding at most maxLine characters of a line. */
export class LineSplitter {
  private line = '';
  private dropped = 0;

  constructor(
    private readonly onLine: (line: string, dropped: number) => void,
    private readonly maxLine = MAX_RESULT_CHARS,
  ) {}

  push(text: string): void {
    let start = 0;
    for (;;) {
      const newline = text.indexOf('\n', start);
      const end = newline < 0 ? text.length : newline;
      const kept = Math.min(end, start + this.maxLine - this.line.length);
      this.line += text.slice(start, kept);
      this.dropped += end - kept;
      if (newline < 0) return;
      this.flush();
      start = newline + 1;
    }
  }

  /** The text is complete. A line terminator at its very end does not start another line. */
  end(): void {
    if (this.line !== '' || this.dropped > 0) this.flush();
  }

  private flush(): void {
    const { line, dropped } = this;
    this.line = '';
    this.dropped = 0;
    this.onLine(line, dropped);
  }
}

/** Marks a line whose end was dropped, at its start: masking an unclosed quote takes the rest of the line. A URL at the cut is removed: its password could no longer be recognized. */
export function markCut(line: string, dropped: number): string {
  return dropped === 0 ? line : `(line cut: ${dropped} more characters at its end) ${line.replace(/:\/\/[^\s/@]*$/, '://')}`;
}
