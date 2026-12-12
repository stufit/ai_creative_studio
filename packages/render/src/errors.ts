export type RenderErrorCode =
  /** The edit spec cannot be rendered as given (empty/non-contiguous timeline, unknown safe-zone profile, bad dimensions). */
  | 'INVALID_SPEC'
  /** A clip source, clip audio or soundtrack could not be resolved to a readable local file. */
  | 'SOURCE_NOT_FOUND'
  /** The bytes behind a URI do not match the sha256 recorded in the edit spec. */
  | 'SOURCE_HASH_MISMATCH'
  /** A text block does not fit inside the platform safe zone even at the minimum legible size. */
  | 'TEXT_OVERFLOW'
  /** FFmpeg produced a file that does not meet the delivery contract; nothing was published to `outDir`. */
  | 'OUTPUT_INVALID'
  /** A render URI does not name a file inside `outDir`. */
  | 'INVALID_URI';

/** Renderer failure that is not a process failure (those are `MediaProcessError`, which carries the stderr tail). */
export class RenderError extends Error {
  override readonly name = 'RenderError';
  constructor(readonly code: RenderErrorCode, message: string, readonly details: readonly string[] = []) {
    super(`${code}: ${message}${details.length ? ` [${details.join(', ')}]` : ''}`);
  }
}
