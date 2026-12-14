/** A problem the user can act on. Printed as one message without a stack, with exit code 2. */
export class UserError extends Error {
  override name = 'UserError';
}

export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
