/** JSON responses and UNIQUE error detection — shared use of api/*.ts. */

export function isUniqueConstraintError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.message} ${String((error as any)?.code ?? '')}`
      : String(error);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT/i.test(msg);
}

export function jsonResponse(data: any, status: number = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

/** Anti-corruption limit for page/profile JSON.
 *  A healthy `data` is tens to hundreds of bytes (grid + layout mode).
 *  The 2026-11 incident (a page with 118 MB from `{...string}`)
 *  blocked Bun's event loop ~16 s and the frontend parse ~22 s.
 *  Anything over the limit is rejected with 413 before touching the DB. */
export const MAX_PAGE_PROFILE_DATA_BYTES = 256 * 1024;

export function dataTooLarge(data: unknown, limit: number = MAX_PAGE_PROFILE_DATA_BYTES): boolean {
  if (data === undefined || data === null) return false;
  try {
    return JSON.stringify(data)?.length > limit;
  } catch {
    return true;
  }
}

export function errorResponse(message: string, error?: any, status: number = 500): Response {
  // Stack always in the server log, never to the client (CodeQL js/stack-trace-exposure).
  if (error) {
    console.error('[api]', message, error);
  }
  // In DEV_MODE the message is returned for debugging; in prod only the generic error.
  const details =
    error && process.env.DEV_MODE === 'true'
      ? {
          message: error instanceof Error ? error.message : String(error),
        }
      : undefined;

  return jsonResponse(
    {
      error: message,
      ...(details ? { details } : {}),
    },
    status
  );
}
