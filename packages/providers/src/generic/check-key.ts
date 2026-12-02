import { z } from "zod";
import { FetchFailed, type KeyCheck, type ProviderContext } from "../provider.ts";

const ModelList = z.object({ data: z.array(z.object({ id: z.string() })) });

/**
 * Lists the endpoint's models with the key (Anthropic's `GET /v1/models`, the call Claude Code
 * makes too): a key the endpoint refuses there is refused for runs.
 */
export async function checkAnthropicKey({ baseUrl, http }: ProviderContext, key: string): Promise<KeyCheck> {
  let answer: { readonly status: number; readonly body: string };
  try {
    answer = await http(`${baseUrl}/v1/models?limit=1000`, { "x-api-key": key, "anthropic-version": "2023-06-01", accept: "application/json" });
  } catch (error) {
    return { outcome: "unreachable", reason: error instanceof FetchFailed ? error.reason : "the endpoint couldn't be reached" };
  }
  if (answer.status === 401 || answer.status === 403) return { outcome: "rejected", status: answer.status };
  if (answer.status >= 300 && answer.status < 400) return { outcome: "unreachable", reason: "the endpoint answered with a redirect" };
  if (answer.status < 200 || answer.status >= 300) return { outcome: "unreachable", reason: `the endpoint answered HTTP ${String(answer.status)}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    parsed = undefined;
  }
  const list = ModelList.safeParse(parsed);
  if (!list.success) return { outcome: "unreachable", reason: "the endpoint's answer isn't a model list" };
  return { outcome: "accepted", models: list.data.data.map((model) => model.id) };
}
