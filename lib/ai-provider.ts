export interface AIProviderConfig {
  provider: "deepseek" | "dashscope";
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function resolveVisionProvider(): AIProviderConfig | null {
  const preferred = (process.env.VISION_PROVIDER || "").toLowerCase();
  const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY);
  const hasDashScope = Boolean(process.env.DASHSCOPE_API_KEY);

  const useDeepSeek =
    preferred === "deepseek" || (preferred !== "dashscope" && hasDeepSeek);

  if (useDeepSeek && hasDeepSeek) {
    return {
      provider: "deepseek",
      apiKey: process.env.DEEPSEEK_API_KEY!,
      baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
      model: process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash",
    };
  }

  if (hasDashScope) {
    return {
      provider: "dashscope",
      apiKey: process.env.DASHSCOPE_API_KEY!,
      baseUrl:
        process.env.DASHSCOPE_BASE_URL ||
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: process.env.DASHSCOPE_VISION_MODEL || "qwen-vl-ocr",
    };
  }

  return null;
}

export function resolveTextProvider(): AIProviderConfig | null {
  // An explicit text provider never silently routes to another service. When unset,
  // preserve historical text routing (DeepSeek first) for existing deployments.
  const preferred = (process.env.TEXT_PROVIDER || "").trim().toLowerCase();
  if (preferred && preferred !== "deepseek" && preferred !== "dashscope") return null;
  if (preferred !== "dashscope" && process.env.DEEPSEEK_API_KEY) {
    return {
      provider: "deepseek",
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
      model: process.env.DEEPSEEK_TEXT_MODEL || process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash",
    };
  }
  if (preferred !== "deepseek" && process.env.DASHSCOPE_API_KEY) {
    return {
      provider: "dashscope",
      apiKey: process.env.DASHSCOPE_API_KEY,
      baseUrl:
        process.env.DASHSCOPE_BASE_URL ||
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: process.env.DASHSCOPE_TEXT_MODEL || "qwen-plus",
    };
  }
  return null;
}

export function extractJsonString(text: string): string {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
    const lastArr = cleaned.lastIndexOf("]");
    if (lastArr > firstArr) return cleaned.slice(firstArr, lastArr + 1);
  }
  const lastObj = cleaned.lastIndexOf("}");
  if (firstObj !== -1 && lastObj > firstObj) {
    return cleaned.slice(firstObj, lastObj + 1);
  }
  return cleaned;
}
