import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel, type JSONValue, type LanguageModel, type LanguageModelMiddleware } from "ai";
import {
    AI_NVIDIA_TIMEOUT_MS,
    AI_PROVIDER_ORDER,
    AI_TIMEOUT_MS,
    GROQ_API_KEY,
    GROQ_BASE_URL,
    GROQ_FALLBACK_MODEL,
    GROQ_MODEL,
    NODE_ENV,
    NVIDIA_API_KEY,
    NVIDIA_BASE_URL,
    NVIDIA_MODEL,
    NVIDIA_RPM,
} from "../../constants/env";
import type { Attempt, AttemptRecord } from "./runWithFallback";
import { getAiRedis } from "../redis";
import { takeSlot } from "./rateLimit";
import { isOpen, recordFailure, recordSuccess } from "./circuitBreaker";

export type ProviderId = "nvidia" | "groq";
export type ProviderOptions = Record<string, Record<string, JSONValue>>;

export interface ProviderModel {
    provider: ProviderId;
    modelId: string;
    /** Human-readable model name for the UI. */
    label: string;
    model: LanguageModel;
    timeoutMs: number;
    /** Can read images. Set per model (see VISION_MODELS). */
    vision?: boolean;
    /** Request-body extras for this provider, passed straight through as `providerOptions`. */
    providerOptions?: ProviderOptions;
}

// Short model tags that are acronyms, not words.
const ACRONYMS = new Set(["vl", "gpt", "oss"]);

const titleCase = (text: string) =>
    text
        .split(/[-_]/)
        .filter(Boolean)
        .map((word) =>
            /^\d/.test(word) ? word : ACRONYMS.has(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)
        )
        .join(" ");

/** "nvidia/nemotron-3.5-super-vl-120b-a12b" -> "Nemotron 3.5 Super VL"; "openai/gpt-oss-120b" -> "GPT OSS". */
export const friendlyModelName = (modelId: string) =>
    titleCase((modelId.split("/").pop() ?? modelId).replace(/-\d+b(?:-a\d+b)?$/i, "").replace(/-instruct$/i, ""));

const nvidia = NVIDIA_API_KEY
    ? createOpenAICompatible({
          name: "nvidia",
          baseURL: NVIDIA_BASE_URL,
          apiKey: NVIDIA_API_KEY,
          supportsStructuredOutputs: true,
          includeUsage: true,
      })
    : null;

const groq = GROQ_API_KEY
    ? createOpenAICompatible({
          name: "groq",
          baseURL: GROQ_BASE_URL,
          apiKey: GROQ_API_KEY,
          // Groq's schema mode is strict: every property must be required, and our plan schema has optional
          // fields, so it rejects the request (400). Plain JSON mode works; the result is still parsed against
          // the schema, repaired and quality-checked like any other provider's.
          supportsStructuredOutputs: false,
          includeUsage: true,
      })
    : null;

// Models known to read images, for sketch-to-diagram. A model not listed here is never sent an image.
const VISION_MODELS = new Set(["nvidia/nemotron-3.5-super-vl-120b-a12b"]);

// gpt-oss models think before answering; low effort keeps structured edits fast without hurting them.
const groqOptions = (modelId: string): ProviderOptions | undefined =>
    modelId.startsWith("openai/gpt-oss") ? { groq: { reasoning_effort: "low" } } : undefined;

/*
  Groq's JSON mode sends no schema and insists the messages mention JSON. So when a structured answer is
  asked for, the schema itself goes into a system message: the model sees exactly what shape to return.
 */
const jsonSchemaInPrompt: LanguageModelMiddleware = {
    specificationVersion: "v4",
    transformParams: async ({ params }) => {
        if (params.responseFormat?.type !== "json") return params;
        const schema = params.responseFormat.schema ? `\n${JSON.stringify(params.responseFormat.schema)}` : "";
        const content = `Reply with a single JSON object only: no prose, no code fences. It must match this JSON schema:${schema}`;
        return { ...params, prompt: [{ role: "system", content }, ...params.prompt] };
    },
};

const buildGroq = (modelId: string): ProviderModel => ({
    provider: "groq",
    modelId,
    label: friendlyModelName(modelId),
    model: wrapLanguageModel({ model: groq!(modelId), middleware: jsonSchemaInPrompt }),
    timeoutMs: AI_TIMEOUT_MS,
    vision: VISION_MODELS.has(modelId),
    providerOptions: groqOptions(modelId),
});

// Every model this provider id stands for, best first. Groq contributes two: the main model and a backup.
const build = (id: ProviderId): ProviderModel[] => {
    if (id === "nvidia" && nvidia) {
        return [
            {
                provider: "nvidia",
                modelId: NVIDIA_MODEL,
                label: friendlyModelName(NVIDIA_MODEL),
                model: nvidia(NVIDIA_MODEL),
                timeoutMs: AI_NVIDIA_TIMEOUT_MS,
                vision: VISION_MODELS.has(NVIDIA_MODEL),
                // Nemotron is a reasoning model. Measured against this key, thinking off was both faster and more
                // reliable for structured edits (one thinking-on run produced 11 nodes and a single edge).
                providerOptions: { nvidia: { chat_template_kwargs: { enable_thinking: false } } },
            },
        ];
    }
    if (id === "groq" && groq) {
        const backup = GROQ_FALLBACK_MODEL && GROQ_FALLBACK_MODEL !== GROQ_MODEL ? [buildGroq(GROQ_FALLBACK_MODEL)] : [];
        return [buildGroq(GROQ_MODEL), ...backup];
    }
    return [];
};

/*
  The configured providers in priority order (AI_PROVIDER_ORDER, NVIDIA first by default). A provider
  without a key is skipped. Empty means "no AI configured": development then uses the offline
  generators, but production refuses so canned output can never pass for AI.
 */
export const getProviderChain = (): ProviderModel[] => {
    const wanted = AI_PROVIDER_ORDER.split(",")
        .map((id) => id.trim().toLowerCase())
        .filter((id): id is ProviderId => id === "nvidia" || id === "groq");

    const chain = [...new Set(wanted)].flatMap(build);

    if (chain.length === 0 && NODE_ENV === "production") {
        throw new Error("No AI provider is configured: set NVIDIA_API_KEY and/or GROQ_API_KEY");
    }
    return chain;
};

/** Drops providers whose circuit is open, but NEVER drops the last remaining provider. */
export const filterOpenCircuits = async (chain: ProviderModel[]): Promise<ProviderModel[]> => {
    if (chain.length <= 1) return chain;
    try {
        const redis = getAiRedis();
        const checks = await Promise.all(chain.map((p) => isOpen(redis, p.provider)));
        const available = chain.filter((_, index) => !checks[index]);
        return available.length > 0 ? available : chain;
    } catch {
        return chain;
    }
};

/** Records circuit breaker outcomes from run attempts. */
export const recordCircuitBreakerAttempts = async (attempts: AttemptRecord[]): Promise<void> => {
    try {
        const redis = getAiRedis();
        for (const attempt of attempts) {
            if (attempt.ok) {
                await recordSuccess(redis, attempt.provider);
            } else {
                // Do not count PlanQualityError / validation or cancellations as provider outages
                const err = (attempt.error ?? "").toLowerCase();
                if (!err.includes("not good enough") && !err.includes("quality") && !err.includes("thin")) {
                    await recordFailure(redis, attempt.provider);
                }
            }
        }
    } catch {
        // Fail open
    }
};

/** Turns one provider-specific call into the attempt list `runWithFallback` walks. */
export const attemptsFor = <T>(
    call: (provider: ProviderModel, signal: AbortSignal) => Promise<T>,
    chain: ProviderModel[] = getProviderChain(),
    timeoutScale = 1
): Attempt<T>[] =>
    chain.map((provider) => ({
        provider: provider.provider,
        modelId: provider.modelId,
        label: provider.label,
        timeoutMs: provider.timeoutMs * timeoutScale,
        run: async (signal) => {
            if (provider.provider === "nvidia") {
                const redis = getAiRedis();
                const wait = await takeSlot(redis, "nvidia", Number(NVIDIA_RPM));
                if (wait > 0) {
                    throw Object.assign(new Error("shared limiter"), {
                        statusCode: 429,
                        responseHeaders: { "retry-after": String(Math.ceil(wait / 1000)) },
                    });
                }
            }
            return call(provider, signal);
        },
    }));

/** The models that can read an image: sketches skip text-only models. */
export const getVisionChain = (): ProviderModel[] => getProviderChain().filter((provider) => provider.vision);
