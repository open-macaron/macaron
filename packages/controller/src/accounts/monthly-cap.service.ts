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

/** A key's monthly caps, as stored on its row. */
export interface KeyCaps {
  readonly id: string;
  readonly monthlyCapMicros: UsdMicros | null;
  readonly monthlyTokenCap: number | null;
}

/** Why a run can't start on its key: the key was deleted after it was chosen. */
export const keyDeletedMeanwhile = (settings: string): string => `this account's LLM key was deleted meanwhile: ask again, or save another (${settings})`;

/** Each LLM key's monthly caps: on what it is billed, and on the tokens of its runs on free models. */
@Injectable()
export class MonthlyCapService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly runs: RunsRepository,
    private readonly clock: Clock,
  ) {}

  /** This month of each key, by id. */
  async months(keys: readonly KeyCaps[]): Promise<ReadonlyMap<string, KeyMonth>> {
    const spend = await this.runs.monthByKeys(
      keys.map((key) => key.id),
      monthStart(this.clock.now()),
    );
    return new Map(
      keys.map((key): [string, KeyMonth] => {
        const used = spend.get(key.id) ?? { spent: 0, reserved: 0, tokensUsed: 0, tokensReserved: 0 };
        return [
          key.id,
          {
            monthlyCapUsd: key.monthlyCapMicros === null ? null : toUsd(key.monthlyCapMicros),
            spentUsd: toUsd(used.spent),
            reservedUsd: toUsd(used.reserved),
            monthlyTokenCap: key.monthlyTokenCap,
            tokensUsed: used.tokensUsed,
            tokensReserved: used.tokensReserved,
          },
        ];
      }),
    );
  }

  /** Why the key's cap refuses a run of up to `limit`, or undefined. */
  async refusal(keyId: string, limit: UsdMicros, settings: string): Promise<string | undefined> {
    const key = await this.key(keyId);
    if (key === undefined) return keyDeletedMeanwhile(settings);
    if (key.monthlyCapMicros === null) return undefined;
    const spend = (await this.runs.monthByKeys([keyId], monthStart(this.clock.now()))).get(keyId);
    return capRefusal(key.monthlyCapMicros, spend?.spent ?? 0, spend?.reserved ?? 0, limit, key.name, settings);
  }

  /** Why the key's token cap refuses a run on free models of up to `limit` tokens, or undefined. */
  async tokenRefusal(keyId: string, limit: number, settings: string): Promise<string | undefined> {
    const key = await this.key(keyId);
    if (key === undefined) return keyDeletedMeanwhile(settings);
    if (key.monthlyTokenCap === null) return undefined;
    const spend = (await this.runs.monthByKeys([keyId], monthStart(this.clock.now()))).get(keyId);
    return tokenCapRefusal(key.monthlyTokenCap, spend?.tokensUsed ?? 0, spend?.tokensReserved ?? 0, limit, key.name, settings);
  }

  /** The key's caps and name; undefined once it is deleted. */
  private async key(keyId: string): Promise<(KeyCaps & { readonly name: string }) | undefined> {
    const [row] = await this.db
      .select({ id: llmKeys.id, name: llmKeys.name, monthlyCapMicros: llmKeys.monthlyCapMicros, monthlyTokenCap: llmKeys.monthlyTokenCap })
      .from(llmKeys)
      .where(eq(llmKeys.id, keyId));
    return row;
  }
}
