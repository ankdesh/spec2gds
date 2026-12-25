/** Provider credential validation and Harness --patch overlay generation for live evaluation suites. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ModelProvider = "amazon-bedrock" | "openai";

export const DEFAULT_PROVIDER: ModelProvider = "amazon-bedrock";
export const DEFAULT_BEDROCK_MODEL = "us.anthropic.claude-sonnet-4-6";
export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

export interface ResolvedProviderEnvironment {
  readonly provider: ModelProvider;
  readonly model: string;
  readonly locationLabel: string;
}

export interface ProviderPatchOptions {
  readonly specDocumentRoot: string;
  readonly specAllowlist: string;
  readonly circuitAllowlist: string;
}

export function resolveLiveScenarioEnvironment(): ResolvedProviderEnvironment {
  const provider = process.env.ASSISTANT_MODEL_PROVIDER || DEFAULT_PROVIDER;
  if (provider !== "amazon-bedrock" && provider !== "openai") {
    throw new Error("ASSISTANT_MODEL_PROVIDER must be amazon-bedrock or openai.");
  }
  return resolveProviderEnvironment(provider);
}

/** Validate provider selection and ambient credentials before starting services. */
export function resolveProviderEnvironment(
  provider: ModelProvider = DEFAULT_PROVIDER,
  modelOverride?: string,
): ResolvedProviderEnvironment {
  if (provider === "amazon-bedrock") {
    const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
    const hasAuth = Boolean(
      process.env.AWS_BEARER_TOKEN_BEDROCK ||
        process.env.AWS_PROFILE ||
        (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY),
    );
    if (!hasAuth) {
      throw new Error(
        "AWS Bedrock credentials are required (AWS_ACCESS_KEY_ID+AWS_SECRET_ACCESS_KEY, AWS_BEARER_TOKEN_BEDROCK, or AWS_PROFILE).",
      );
    }
    return {
      provider,
      model: modelOverride || process.env.BEDROCK_MODEL || DEFAULT_BEDROCK_MODEL,
      locationLabel: region,
    };
  }

  if (provider === "openai") {
    if (!process.env.OPENAI_API_KEY?.trim()) {
      throw new Error("OPENAI_API_KEY must be set for OpenAI evaluation runs.");
    }
    const rawBaseUrl = process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL;
    let safeEndpoint = DEFAULT_OPENAI_BASE_URL;
    try {
      const parsed = new URL(rawBaseUrl);
      safeEndpoint = `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "");
    } catch {
      throw new Error(`Invalid OPENAI_BASE_URL: ${rawBaseUrl}`);
    }
    return {
      provider,
      model: modelOverride || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
      locationLabel: safeEndpoint,
    };
  }

  throw new Error(`Unsupported model provider: ${String(provider)}`);
}

/** Write a runner-local Harness --patch overlay configuring the selected provider and model. */
export function writeProviderPatchFile(
  directory: string,
  provider: ModelProvider,
  model: string,
  options: ProviderPatchOptions,
): string {
  mkdirSync(directory, { recursive: true });
  const patchPath = join(directory, `${provider === "amazon-bedrock" ? "bedrock" : "openai"}.patch.yml`);

  const piAiProviders =
    provider === "amazon-bedrock"
      ? {
          "amazon-bedrock": {
            baseURL: {
              __jsExpr:
                "`https://bedrock-runtime.${process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1'}.amazonaws.com`",
            },
            models: [{ id: model }],
            retryPolicy: { mode: "normal", maxRetries: 0 },
          },
        }
      : {
          openai: {
            apiKeyEnv: "OPENAI_API_KEY",
            api: {
              __jsExpr:
                `process.env.OPENAI_API || (${JSON.stringify(["gpt-6-luna", "gpt-5.6-luna"])}.includes(${JSON.stringify(model)}) && 'openai-responses') || 'openai-completions'`,
            },
            baseURL: { __jsExpr: `process.env.OPENAI_BASE_URL || ${JSON.stringify(DEFAULT_OPENAI_BASE_URL)}` },
            models: {
              __jsExpr: `Array.from(new Set([${JSON.stringify(model)}, 'gpt-5.6-luna']), id => id === 'gpt-6-luna' ? { id, compat: { supportsStrictMode: true }, reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' } } : { id })`,
            },
          },
        };

  const patches = [
    {
      id: "agent-default-model",
      config: {
        provider,
        model,
      },
    },
    {
      id: "llm-pi-ai",
      config: {
        providers: piAiProviders,
      },
    },
    {
      id: "spec2gds-assistant",
      config: {
        provider,
        model,
        stateRoot: { __jsExpr: "process.env.ASSISTANT_STATE || dshHomePath('product')" },
        scratchRoot: { __jsExpr: "process.env.SPEC2GDS_SCRATCH_ROOT || dshHomePath('workspaces')" },
        specDocumentRoot: options.specDocumentRoot,
        specAllowlist: options.specAllowlist,
        circuitAllowlist: options.circuitAllowlist,
        requestTimeoutMs: { __jsExpr: "Number(process.env.ASSISTANT_OWNER_TIMEOUT_MS || 30000)" },
        maxStepsPerTurn: { __jsExpr: "Number(process.env.ASSISTANT_MAX_STEPS_PER_TURN || 3)" },
        maxOutputTokens: { __jsExpr: "Number(process.env.ASSISTANT_MAX_OUTPUT_TOKENS || 16384)" },
        flowReceiptPollMillis: 1000,
        interactiveForms: {
          __jsExpr:
            "process.env.ASSISTANT_INTERACTIVE_FORMS !== undefined ? process.env.ASSISTANT_INTERACTIVE_FORMS !== 'false' : (process.env.ASSISTANT_PROFILE || 'spec2gds-web') === 'spec2gds-web'",
        },
        execution: {
          goal: {
            maxRounds: 8,
            maxRequests: 32,
            maxTokens: 300000,
            maxActiveMillis: 1800000,
            maxMembers: 1,
            maxConcurrency: 1,
            maxPending: 100,
            maxEvents: 256,
            maxPayloadBytes: 131072,
            maxDepth: 16,
          },
          orchestrated: {
            maxRounds: 8,
            maxRequests: 48,
            maxTokens: 500000,
            maxActiveMillis: 2700000,
            maxMembers: 7,
            maxConcurrency: 3,
            maxPending: 1000,
            maxEvents: 1000,
            maxPayloadBytes: 131072,
            maxDepth: 16,
          },
        },
      },
    },
  ];

  writeFileSync(patchPath, JSON.stringify(patches, null, 2) + "\n", "utf8");
  return patchPath;
}
