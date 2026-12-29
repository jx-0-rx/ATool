// Shared identifiers and provider defaults for ATool's gateway.

const SERVICE_NAME = "atool-opencode-gateway"
const DEFAULT_PROVIDER = "opencode-go"
const CODEX_PROVIDER_ID = "codex"
const ALL_PROVIDERS = "all"
const DEFAULT_PORT = 8788
const MAX_BODY_BYTES = 64 * 1024 * 1024
const MAX_ANTIGRAVITY_MODELS = 32
const PREFERRED_DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash"
const DIRECT_HEADER_ENV = "AGY_LLM_GATEWAY_HEADERS"
const DIRECT_SESSION_HEADER = "x-opencode-session"
const CLAUDE_DIRECT_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
]
const PROVIDER_DEFAULTS = {
  "opencode-go": { label: "OpenCode Go", baseURL: "https://opencode.ai/inference/go/openai/v1" },
  opencode: { label: "OpenCode API", baseURL: "https://opencode.ai/inference/openai/v1" },
}
const GENERIC_PROVIDER_DEFAULTS = {
  lmstudio: { label: "LM Studio", baseURL: "http://127.0.0.1:1234/v1" },
  ollama: { label: "Ollama", baseURL: "http://127.0.0.1:11434/v1" },
  vllm: { label: "vLLM", baseURL: "http://127.0.0.1:8000/v1" },
  anthropic: { label: "Anthropic", baseURL: "https://api.anthropic.com" },
  google: { label: "Google Gemini", baseURL: "https://generativelanguage.googleapis.com/v1beta" },
  openrouter: { label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1" },
  openai: { label: "OpenAI", baseURL: "https://api.openai.com/v1" },
  groq: { label: "Groq", baseURL: "https://api.groq.com/openai/v1" },
  xai: { label: "xAI", baseURL: "https://api.x.ai/v1" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com/v1" },
  mistral: { label: "Mistral", baseURL: "https://api.mistral.ai/v1" },
  moonshot: { label: "Moonshot", baseURL: "https://api.moonshot.ai/v1" },
  minimax: { label: "MiniMax", baseURL: "https://api.minimax.io/v1" },
  together: { label: "Together AI", baseURL: "https://api.together.xyz/v1" },
  fireworks: { label: "Fireworks", baseURL: "https://api.fireworks.ai/inference/v1" },
  cerebras: { label: "Cerebras", baseURL: "https://api.cerebras.ai/v1" },
  baseten: { label: "Baseten", baseURL: "https://inference.baseten.co/v1" },
  deepinfra: { label: "DeepInfra", baseURL: "https://api.deepinfra.com/v1/openai" },
  venice: { label: "Venice AI", baseURL: "https://api.venice.ai/api/v1" },
  alibaba: { label: "Alibaba", baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
}
const KNOWN_PROVIDER_ENV = {
  opencode: ["OPENCODE_API_KEY"],
  "opencode-go": ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  moonshot: ["MOONSHOT_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  baseten: ["BASETEN_API_KEY"],
  deepinfra: ["DEEPINFRA_API_KEY"],
  venice: ["VENICE_API_KEY"],
  alibaba: ["ALIBABA_API_KEY", "DASHSCOPE_API_KEY"],
  ollama: ["OLLAMA_API_KEY"],
  lmstudio: ["LMSTUDIO_API_KEY"],
  vllm: ["VLLM_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY", "AZURE_API_KEY"],
}

export {
  SERVICE_NAME,
  DEFAULT_PROVIDER,
  CODEX_PROVIDER_ID,
  ALL_PROVIDERS,
  DEFAULT_PORT,
  MAX_BODY_BYTES,
  MAX_ANTIGRAVITY_MODELS,
  PREFERRED_DEFAULT_MODEL,
  DIRECT_HEADER_ENV,
  DIRECT_SESSION_HEADER,
  CLAUDE_DIRECT_ENV_KEYS,
  PROVIDER_DEFAULTS,
  GENERIC_PROVIDER_DEFAULTS,
  KNOWN_PROVIDER_ENV,
}
