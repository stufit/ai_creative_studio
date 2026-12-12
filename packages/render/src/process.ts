import { spawn } from 'node:child_process';
import { isAbsolute, normalize } from 'node:path';

/**
 * Child-process handling for FFmpeg/FFprobe (architecture §14):
 *  - argv array only: `spawn(command, args, { shell: false })`. Nothing is ever interpolated into a shell string, so
 *    quotes, `;`, `$()` or backticks in a path or text are plain data.
 *  - stdin is closed, stdout is capped, stderr keeps only a bounded tail.
 *  - a wall-clock timeout SIGKILLs the process.
 *  - the child gets a minimal environment (no application secrets).
 */

export type MediaProcessFailure = 'SPAWN_FAILED' | 'TIMEOUT' | 'EXIT_NONZERO' | 'OUTPUT_LIMIT';

/** A media tool could not be started, ran too long, wrote too much, or exited non-zero. `stderrTail` is the last part of its stderr. */
export class MediaProcessError extends Error {
  override readonly name = 'MediaProcessError';
  constructor(
    readonly code: MediaProcessFailure,
    /** Executable that was run (no arguments: they can contain user text). */
    readonly command: string,
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly stderrTail: string,
    detail?: string,
  ) {
    super(`${command} ${describe(code, exitCode, signal)}${detail ? `: ${detail}` : ''}${stderrTail ? `\n--- stderr (tail) ---\n${stderrTail}` : ''}`);
  }
}
function describe(code: MediaProcessFailure, exitCode: number | null, signal: NodeJS.Signals | null): string {
  switch (code) {
    case 'SPAWN_FAILED': return 'could not be started';
    case 'TIMEOUT': return 'was killed after exceeding its time limit';
    case 'OUTPUT_LIMIT': return 'was killed after exceeding its stdout limit';
    case 'EXIT_NONZERO': return signal ? `was terminated by ${signal}` : `exited with code ${exitCode}`;
  }
}

export interface RunProcessOptions {
  /** Wall-clock limit; the process is SIGKILLed when it is exceeded. */
  timeoutMs: number;
  cwd?: string;
  /** Hard cap on captured stdout (default 8 MiB). Exceeding it kills the process. */
  maxStdoutBytes?: number;
  /** Only the last N bytes of stderr are kept (default 16 KiB). */
  stderrTailBytes?: number;
  /** Resolve instead of throwing on a non-zero exit code (the caller inspects `exitCode`). */
  allowNonZeroExit?: boolean;
}
export interface RunProcessResult { exitCode: number; stdout: string; stderrTail: string; elapsedMs: number }

const DEFAULT_MAX_STDOUT = 8 * 1024 * 1024;
const DEFAULT_STDERR_TAIL = 16 * 1024;
const ENV_PASSTHROUGH = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'DYLD_FALLBACK_LIBRARY_PATH'];

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ENV_PASSTHROUGH) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

/** Keeps the last `limit` bytes written to it. */
class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly limit: number) {}
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0]!.length >= this.limit) this.size -= this.chunks.shift()!.length;
  }
  toString(): string {
    const all = Buffer.concat(this.chunks);
    return (all.length > this.limit ? all.subarray(all.length - this.limit) : all).toString('utf8').trim();
  }
}

/** Run an executable with an argv array. Never uses a shell. */
export function runProcess(command: string, args: readonly string[], opts: RunProcessOptions): Promise<RunProcessResult> {
  for (const a of [command, ...args]) {
    if (typeof a !== 'string' || a.includes('\0')) throw new TypeError('Process arguments must be strings without NUL bytes');
  }
  if (!(opts.timeoutMs > 0)) throw new RangeError('timeoutMs must be > 0');
  const maxStdout = opts.maxStdoutBytes ?? DEFAULT_MAX_STDOUT;
  const started = Date.now();

  return new Promise<RunProcessResult>((resolve, reject) => {
    const stderr = new TailBuffer(opts.stderrTailBytes ?? DEFAULT_STDERR_TAIL);
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let killedFor: 'TIMEOUT' | 'OUTPUT_LIMIT' | null = null;
    let settled = false;

    const child = spawn(command, [...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: opts.cwd, env: childEnv(), windowsHide: true });
    const kill = (why: 'TIMEOUT' | 'OUTPUT_LIMIT'): void => {
      if (killedFor) return;
      killedFor = why;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => kill('TIMEOUT'), opts.timeoutMs);
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.stdout!.on('data', (c: Buffer) => {
      stdoutBytes += c.length;
      if (stdoutBytes > maxStdout) kill('OUTPUT_LIMIT');
      else stdout.push(c);
    });
    child.stderr!.on('data', (c: Buffer) => stderr.push(c));
    child.on('error', (err) => settle(() => reject(new MediaProcessError('SPAWN_FAILED', command, null, null, stderr.toString(), err.message))));
    child.on('close', (exitCode, signal) => settle(() => {
      const tail = stderr.toString();
      if (killedFor === 'TIMEOUT') return reject(new MediaProcessError('TIMEOUT', command, exitCode, signal, tail, `limit ${opts.timeoutMs} ms`));
      if (killedFor === 'OUTPUT_LIMIT') return reject(new MediaProcessError('OUTPUT_LIMIT', command, exitCode, signal, tail, `limit ${maxStdout} bytes`));
      if (exitCode !== 0 && !(opts.allowNonZeroExit && exitCode !== null)) return reject(new MediaProcessError('EXIT_NONZERO', command, exitCode, signal, tail));
      resolve({ exitCode: exitCode ?? 0, stdout: Buffer.concat(stdout).toString('utf8'), stderrTail: tail, elapsedMs: Date.now() - started });
    }));
  });
}

/**
 * A path that is safe to hand to FFmpeg as an input/output argument: absolute, so it can never start with `-` (be read
 * as an option) and never begins with a `scheme:` prefix (be read as a protocol such as `concat:` or `http:`).
 */
export function safeMediaPath(path: string): string {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) throw new TypeError('Media path must be a non-empty string without NUL bytes');
  if (!isAbsolute(path)) throw new TypeError(`Media path must be absolute: ${JSON.stringify(path)}`);
  const n = normalize(path);
  if (n.startsWith('-')) throw new TypeError(`Media path must not start with "-": ${JSON.stringify(path)}`);
  return n;
}
