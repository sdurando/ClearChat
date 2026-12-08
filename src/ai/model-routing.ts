// First-party and large hosted APIs accept more parallel requests than an
// unknown gateway; 429 responses still halve the level immediately.
const HIGH_LIMIT_HOSTS = [
  "api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com", "api.deepseek.com", "api.moonshot.cn", "api.moonshot.ai",
  "open.bigmodel.cn", "api.z.ai", "api.siliconflow.cn", "api.siliconflow.com", "ark.cn-beijing.volces.com", "openrouter.ai",
  "dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "api.minimaxi.com", "api.minimax.io",
];

export const DEFAULT_CONCURRENCY = 3;

// High-limit hosts: reading 55 batches at six requests left each batch queued
// about 22 s of its 49 s; a rate limit still halves and holds the level.
export const MAX_CONCURRENCY = 10;
export const HIGH_LIMIT_START = 6;

export function providerConcurrencyCeiling(baseUrl: string): number {
  try { const host = new URL(baseUrl).hostname; return HIGH_LIMIT_HOSTS.includes(host) || host.endsWith(".maas.aliyuncs.com") ? MAX_CONCURRENCY : DEFAULT_CONCURRENCY; } catch { return DEFAULT_CONCURRENCY; }
}
