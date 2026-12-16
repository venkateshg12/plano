import { orm } from "../../prisma/db";
import type { AiMeta } from "@repo/types";
import type { RunMeta } from "./runWithFallback";
import type { TokenUsage } from "./design";

export type RunStatus = "completed" | "failed" | "cancelled";

interface RunResultFields {
    status: RunStatus;
    meta?: RunMeta;
    usage?: TokenUsage;
    snapshotPath?: string | null;
    queuedMs?: number;
}

/*
  Writes how a run ended onto its TaskRun row: which model answered, how long it took, the token cost
  and where the undo snapshot lives. Observability must never break the run it describes, so a failed
  write is logged and swallowed.
 */
export const recordRunResult = async (runId: string, { status, meta, usage, snapshotPath, queuedMs }: RunResultFields) => {
    try {
        await orm.TaskRun.where({ runId }).update({
            status,
            completedAt: new Date().toISOString(),
            ...(meta ? { provider: meta.provider, model: meta.modelId, latencyMs: Math.round(meta.latencyMs), fellBack: meta.fellBack } : {}),
            ...(queuedMs !== undefined ? { queuedMs: Math.round(queuedMs) } : {}),
            ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
            ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
            ...(snapshotPath ? { snapshotPath } : {}),
        });
    } catch (error) {
        console.warn(`[ai] could not record result for run ${runId}:`, error);
    }
};

/** The model details shown under a reply in the chat. */
export const toAiMeta = (meta: RunMeta, usage: TokenUsage = {}): AiMeta => ({
    provider: meta.provider,
    model: meta.modelId,
    label: meta.label,
    latencyMs: Math.round(meta.latencyMs),
    fellBack: meta.fellBack,
    ...(meta.cached !== undefined ? { cached: meta.cached } : {}),
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
});
