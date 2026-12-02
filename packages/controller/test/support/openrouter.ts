import { type HttpGet, FetchFailed } from "@open-macaron/providers";

const MESSAGES = ["/api/v1/chat/completions", "/api/v1/messages"];
const TOOLS = ["tools", "tool_choice"];

/** One entry of OpenRouter's public model list, with what macaron reads of it. */
export function feedModel(id: string, pricing: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: id, architecture: { input_modalities: ["text", "image"] }, supported_parameters: TOOLS, endpoints: MESSAGES, pricing, ...extra };
}

/** A small list: two priced models, one billed per request, one free, one below the floor. */
export const FEED = [
  feedModel("anthropic/claude-sonnet-5.5", { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000001", web_search: "0.01" }),
  feedModel("deepseek/deepseek-v4", { prompt: "0.0000003", completion: "0.0000012" }, { architecture: { input_modalities: ["text"] } }),
  feedModel("vendor/per-request", { prompt: "0.000001", completion: "0.000002", request: "0.005" }),
  feedModel("vendor/gratis:free", { prompt: "0", completion: "0" }),
  feedModel("vendor/too-cheap", { prompt: "0.000000001", completion: "0.000000001" }),
];

/** OpenRouter as tests see it: the list `models()` returns, a key check for `key` alone. */
export function fakeOpenRouter(models: () => readonly unknown[], key = "sk-or-v1-test"): HttpGet {
  return (url, headers) => {
    if (url.startsWith("https://openrouter.ai/api/v1/models")) return Promise.resolve({ status: 200, body: JSON.stringify({ data: models() }) });
    if (url === "https://openrouter.ai/api/v1/key") return Promise.resolve(headers["x-api-key"] === key ? { status: 200, body: JSON.stringify({ data: { label: "sk-or-v1-tes...", limit: null } }) } : { status: 401, body: "{}" });
    return Promise.reject(new FetchFailed("no network in tests"));
  };
}
