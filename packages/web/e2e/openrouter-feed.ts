/** A slice of OpenRouter's public model list, as the fake controller's OpenRouter serves it. */

const MESSAGES = ["/api/v1/chat/completions", "/api/v1/messages"];
const entry = (id: string, name: string, pricing: Record<string, unknown>, images = true): Record<string, unknown> => ({
  id,
  name,
  architecture: { input_modalities: images ? ["text", "image"] : ["text"] },
  supported_parameters: ["tools", "tool_choice", "max_tokens"],
  endpoints: MESSAGES,
  pricing,
});

export const OPENROUTER_FEED = [
  entry("anthropic/claude-opus-5.5", "Anthropic: Claude Opus 5.5", { prompt: "0.000004", completion: "0.00002", input_cache_read: "0.0000002", input_cache_write: "0.000005", web_search: "0.01" }),
  entry("anthropic/claude-sonnet-5.5", "Anthropic: Claude Sonnet 5.5", { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000001", input_cache_write: "0.0000025", web_search: "0.01" }),
  entry("anthropic/claude-haiku-5.5", "Anthropic: Claude Haiku 5.5", {
    prompt: "0.0000001",
    completion: "0.0000005",
    input_cache_read: "0.00000001",
    overrides: [{ min_prompt_tokens: 100000, prompt: "0.0000005", completion: "0.0000025", input_cache_read: "0.00000005" }],
  }),
  entry("deepseek/deepseek-v4", "DeepSeek: DeepSeek V4", { prompt: "0.0000003", completion: "0.0000012", input_cache_read: "0.00000003" }, false),
  entry("deepseek/deepseek-v4-flash", "DeepSeek: DeepSeek V4 Flash", { prompt: "0.0000001", completion: "0.0000004" }, false),
  entry("google/gemini-4-carbon", "Google: Gemini 4 Carbon", { prompt: "0.00000125", completion: "0.00001", image: "0.00516" }),
  entry("google/gemini-4-neon", "Google: Gemini 4 Neon", { prompt: "0.0000003", completion: "0.0000025", overrides: [{ min_prompt_tokens: 200000, prompt: "0.0000006", completion: "0.000005" }] }),
  entry("moonshotai/kimi-k3.1", "MoonshotAI: Kimi K3.1", { prompt: "0.0000006", completion: "0.0000025" }, false),
  entry("openai/gpt-6.2-sol", "OpenAI: GPT-6.2 Sol", { prompt: "0.00000125", completion: "0.00001", input_cache_read: "0.000000125", overrides: [{ min_prompt_tokens: 272000, prompt: "0.0000025", completion: "0.000015" }] }),
  entry("openai/gpt-6.2-astra", "OpenAI: GPT-6.2 Astra", { prompt: "0.00000025", completion: "0.000002", request: "0.001" }),
  entry("qwen/qwen4-coder", "Qwen: Qwen4 Coder", { prompt: "0.00000022", completion: "0.00000095" }, false),
  entry("x-ai/grok-5-fast", "xAI: Grok 5 Fast", { prompt: "0.0000002", completion: "0.0000005" }),
  entry("z-ai/glm-5.2", "Z.ai: GLM 5.2", { prompt: "0.0000006", completion: "0.0000022" }, false),
  entry("baidu/ernie-5.5-flash-preview:free", "Baidu: ERNIE 5.5 Flash Preview (free)", { prompt: "0", completion: "0" }, false),
];
