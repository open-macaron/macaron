import { z } from "zod";
import { FetchFailed, type KeyCheck, type ProviderContext } from "../provider.ts";

/** What OpenRouter says of the key it was called with; only its shape is checked, nothing is kept. */
const KeyInfo = z.object({ data: z.object({}) });

/**
 * Asks OpenRouter about the key itself (`GET /v1/key`). Its model list is public, so listing
 * models would accept any key. The key goes in `x-api-key`, as runs send it through the gateway.
 */
export async function checkOpenRouterKey({ baseUrl, http }: ProviderContext, key: string): Promise<KeyCheck> {
  let answer: { readonly status: number; readonly body: string };
  try {
    answer = await http(`${baseUrl}/v1/key`, { "x-api-key": key, accept: "application/json" });
  } catch (error) {
    return { outcome: "unreachable", reason: error instanceof FetchFailed ? error.reason : "OpenRouter couldn't be reached" };
  }
  if (answer.status === 401 || answer.status === 403) return { outcome: "rejected", status: answer.status };
  if (answer.status < 200 || answer.status >= 300) return { outcome: "unreachable", reason: `OpenRouter answered HTTP ${String(answer.status)}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    parsed = undefined;
  }
  if (!KeyInfo.safeParse(parsed).success) return { outcome: "unreachable", reason: "OpenRouter's answer isn't a key's description" };
  return { outcome: "accepted" };
}
