import { homedir } from 'node:os';

export class StderrTail {
  // One byte of lookbehind tells us if the 4 KiB tail starts in a partial line.
  private readonly bytes = Buffer.alloc(4096 + 1);
  private cursor = 0;
  private length = 0;

  write(chunk: Buffer) {
    const size = this.bytes.length;
    const tail = chunk.subarray(-size);
    const first = Math.min(tail.length, size - this.cursor);
    tail.copy(this.bytes, this.cursor, 0, first);
    tail.copy(this.bytes, 0, first);
    this.cursor = (this.cursor + tail.length) % size;
    this.length = Math.min(size, this.length + tail.length);
  }

  diagnostic() {
    const ordered =
      this.length < this.bytes.length
        ? this.bytes.subarray(0, this.length)
        : Buffer.concat([this.bytes.subarray(this.cursor), this.bytes.subarray(0, this.cursor)]);
    // Drop the clipped line: its credential label might have been evicted.
    let complete = ordered;
    if (ordered.length === this.bytes.length) {
      const newline = ordered.indexOf(10);
      complete = ordered.subarray(newline === -1 ? ordered.length : newline + 1);
    }
    return redactDiagnostic(complete.toString('utf8')).slice(-4000);
  }
}

export function redactDiagnostic(message: string) {
  const home = homedir()
    .split(/[\\/]/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const homePath = new RegExp(
    home.join(process.platform === 'win32' ? '[\\\\/]+' : '/'),
    process.platform === 'win32' ? 'gi' : 'g',
  );
  return message
    .replace(homePath, '~')
    .replace(/\bBearer\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;]+)/gi, 'Bearer [REDACTED]')
    .replace(
      /(["']?\b[\w-]*(?:token|key)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\bsk-[\w-]+/gi, '[REDACTED]')
    .trim();
}
