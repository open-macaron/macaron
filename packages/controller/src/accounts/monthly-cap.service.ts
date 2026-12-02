import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { KeyMonth } from "@open-macaron/contracts";
import { eq } from "drizzle-orm";
import { Clock } from "../common/clock.ts";
import { toUsd, type UsdMicros } from "../common/money.ts";
import { formatTokens } from "../common/tokens.ts";
import type { Db } from "../db/db.module.ts";
import { llmKeys } from "../db/schema.ts";
import { RunsRepository } from "../runs/runs.repository.ts";

/** This calendar month's start, in UTC: when caps start again. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const usd = (micros: UsdMicros): string => `$${toUsd(micros).toFixed(2)}`;

/**
 * Why a run of up to `limit` would pass its key's cap, or undefined: what the month was billed,
 * plus the limits of runs not settled yet, plus this run's limit, must stay within the cap.
 */
export function capRefusal(cap: UsdMicros | null, spent: UsdMicros, reserved: UsdMicros, limit: UsdMicros, keyName: string, settings: string): string | undefined {
  if (cap === null || spent + reserved + limit <= cap) return undefined;
  const left = Math.max(0, cap - spent - reserved);
  return `this run may cost up to ${usd(limit)}, and the monthly cap of ${usd(cap)} on your key "${keyName}" has ${usd(left)} left: raise it on macaron (${settings}), or wait for next month`;
}

/**
 * Why a run on free models of up to `limit` tokens would pass its key's token cap, or undefined:
 * the same rule as dollars, over the tokens of its runs on free models.
 */
export function tokenCapRefusal(cap: number | null, used: number, reserved: number, limit: number, keyName: string, settings: string): string | undefined {
  if (cap === null || used + reserved + limit <= cap) return undefined;
  const left = Math.max(0, cap - used - reserved);
  return `this run may use up to ${formatTokens(limit)} tokens, and the monthly token cap of ${formatTokens(cap)} on your key "${keyName}" has ${formatTokens(left)} left: raise it on macaron (${settings}), or wait for next month`;
}

/** Each LLM key's monthly caps: on what it is billed, and on the tokens of its runs on free models. */
@Injectable()
export class MonthlyCapService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly runs: RunsRepository,
    private readonly clock: Clock,
  ) {}

  async month(keyId: string): Promise<KeyMonth> {
    const since = monthStart(this.clock.now());
    const [caps, spent, reserved, tokensUsed, tokensReserved] = await Promise.all([
      this.caps(keyId),
      this.runs.spentByKeySince(keyId, since),
      this.runs.reservedMicros({ keyId }),
      this.runs.tokensByKeySince(keyId, since),
      this.runs.reservedTokens(keyId),
    ]);
    return { monthlyCapUsd: caps.usd === null ? null : toUsd(caps.usd), spentUsd: toUsd(spent), reservedUsd: toUsd(reserved), monthlyTokenCap: caps.tokens, tokensUsed, tokensReserved };
  }

  /** Why the key's cap refuses a run of up to `limit`, or undefined. */
  async refusal(keyId: string, limit: UsdMicros, settings: string): Promise<string | undefined> {
    const caps = await this.caps(keyId);
    if (caps.usd === null) return undefined;
    const [spent, reserved] = await Promise.all([this.runs.spentByKeySince(keyId, monthStart(this.clock.now())), this.runs.reservedMicros({ keyId })]);
    return capRefusal(caps.usd, spent, reserved, limit, caps.name, settings);
  }

  /** Why the key's token cap refuses a run on free models of up to `limit` tokens, or undefined. */
  async tokenRefusal(keyId: string, limit: number, settings: string): Promise<string | undefined> {
    const caps = await this.caps(keyId);
    if (caps.tokens === null) return undefined;
    const [used, reserved] = await Promise.all([this.runs.tokensByKeySince(keyId, monthStart(this.clock.now())), this.runs.reservedTokens(keyId)]);
    return tokenCapRefusal(caps.tokens, used, reserved, limit, caps.name, settings);
  }

  private async caps(keyId: string): Promise<{ readonly name: string; readonly usd: UsdMicros | null; readonly tokens: number | null }> {
    const [row] = await this.db.select({ name: llmKeys.name, usd: llmKeys.monthlyCapMicros, tokens: llmKeys.monthlyTokenCap }).from(llmKeys).where(eq(llmKeys.id, keyId));
    if (row === undefined) throw new Error(`unknown LLM key ${keyId}`);
    return row;
  }
}
