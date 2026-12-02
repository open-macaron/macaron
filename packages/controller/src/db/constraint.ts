import { z } from "zod";

/** What node-postgres reports of a refused statement, wherever Drizzle nests it. */
const PgError = z.object({ code: z.string(), constraint: z.string().optional() });

/** Whether `error`, or one of its causes, is a violation of the constraint `name`. */
export function violates(error: unknown, name: string): boolean {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    const pg = PgError.safeParse(current);
    if (pg.success && pg.data.constraint === name) return true;
  }
  return false;
}
