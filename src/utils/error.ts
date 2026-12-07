/**
 * Best-effort human-readable text for a value caught by `catch`.
 *
 * A `catch` binding is `unknown`, and `throw` accepts anything — so reaching
 * straight for `.message` is only correct for the values that happen to be
 * `Error`s. For anything else this falls back to `String()`, which at least
 * prints the value instead of the word "undefined".
 */
export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
