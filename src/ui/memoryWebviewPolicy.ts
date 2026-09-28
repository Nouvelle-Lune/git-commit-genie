import { parseCommitStageLog, PipelineLogLike } from './pipelineDisplay';

interface MemoryConsolidationEvent {
    operationId: string;
    status: string;
    trigger: string;
}

interface MemoryConsolidationRetryEvent {
    operationId: string;
    attempt: number;
    totalAttempts: number;
    trigger: string;
}

const VISIBLE_MEMORY_TERMINAL_STATUSES = new Set(['published', 'failed', 'cancelled']);
const VISIBLE_AGENT_MEMORY_TOOLS = new Set(['searchRepositoryMemory', 'readMemorySources']);

function isManualTrigger(trigger: string): boolean {
    return trigger === 'manual' || trigger === 'manual-recheck';
}

function parseMemoryConsolidation(log: PipelineLogLike): MemoryConsolidationEvent | undefined {
    const payload = parseCommitStageLog(log);
    if (payload?.stage !== 'memoryStep'
        || payload.data.tool !== 'consolidate'
        || typeof payload.data.operationId !== 'string'
        || typeof payload.data.status !== 'string'
        || typeof payload.data.trigger !== 'string') {
        return undefined;
    }
    return {
        operationId: payload.data.operationId,
        status: payload.data.status,
        trigger: payload.data.trigger,
    };
}

function parseMemoryConsolidationRetry(log: PipelineLogLike): MemoryConsolidationRetryEvent | undefined {
    const payload = parseCommitStageLog(log);
    const attempt = payload?.data.attempt;
    const totalAttempts = payload?.data.totalAttempts;
    if (payload?.stage !== 'memoryStep'
        || payload.data.tool !== 'consolidation-attempt'
        || payload.data.status !== 'validation-failed'
        || typeof payload.data.trigger !== 'string'
        || typeof payload.data.operationId !== 'string'
        || payload.data.operationId.trim().length === 0
        || typeof attempt !== 'number'
        || !Number.isSafeInteger(attempt)
        || typeof totalAttempts !== 'number'
        || !Number.isSafeInteger(totalAttempts)
        || attempt < 1
        || totalAttempts <= attempt
        || !Array.isArray(payload.data.issues)
        || payload.data.issues.length === 0
        || !payload.data.issues.every(issue => typeof issue === 'string' && issue.trim().length > 0)) {
        return undefined;
    }
    return {
        operationId: payload.data.operationId,
        attempt,
        totalAttempts,
        trigger: payload.data.trigger,
    };
}

/** Returns true only for a live consolidation operation that is still running. */
export function isRunningMemoryConsolidation(log: PipelineLogLike): boolean {
    return log.restoredFromPreviousSession !== true
        && parseMemoryConsolidation(log)?.status === 'running';
}

/** Returns true only for a manual validation failure that schedules another attempt. */
export function isRetryingMemoryConsolidation(log: PipelineLogLike): boolean {
    const retry = parseMemoryConsolidationRetry(log);
    return log.restoredFromPreviousSession !== true
        && retry !== undefined
        && isManualTrigger(retry.trigger);
}

/** Identifies live lifecycle rows that must become inert after persistence reload. */
export function isMemoryConsolidationLifecycleLog(log: PipelineLogLike): boolean {
    if (log.restoredFromPreviousSession === true) {
        return false;
    }
    const consolidation = parseMemoryConsolidation(log);
    return consolidation?.status === 'running'
        || (consolidation !== undefined && VISIBLE_MEMORY_TERMINAL_STATUSES.has(consolidation.status))
        || parseMemoryConsolidationRetry(log) !== undefined;
}

/**
 * Hide low-level Memory maintenance diagnostics while keeping model tool calls and
 * the operation lifecycle visible. Terminal events close their matching running
 * row; automatic failures stay in diagnostics instead of the Webview. Manual
 * retries remain individual rows after the terminal close signal.
 */
export function filterMemoryLogsForWebview<T extends PipelineLogLike>(logs: readonly T[]): T[] {
    const finishedOperations = new Set<string>();
    const visible: T[] = [];

    for (let index = logs.length - 1; index >= 0; index -= 1) {
        const log = logs[index];
        const payload = parseCommitStageLog(log);
        if (payload?.stage !== 'memoryStep') {
            visible.push(log);
            continue;
        }

        const consolidation = parseMemoryConsolidation(log);
        if (!consolidation) {
            const isModelMemoryTool = payload?.stage === 'memoryStep'
                && typeof payload.data.tool === 'string'
                && VISIBLE_AGENT_MEMORY_TOOLS.has(payload.data.tool);
            if (isRetryingMemoryConsolidation(log) || isModelMemoryTool) {
                visible.push(log);
            }
            continue;
        }
        if (VISIBLE_MEMORY_TERMINAL_STATUSES.has(consolidation.status)
            && log.restoredFromPreviousSession !== true) {
            finishedOperations.add(consolidation.operationId);
            if (consolidation.status === 'published' || isManualTrigger(consolidation.trigger)) {
                visible.push(log);
            }
            continue;
        }
        if (consolidation.status !== 'running') {
            finishedOperations.add(consolidation.operationId);
            continue;
        }
        if (!finishedOperations.has(consolidation.operationId) && isRunningMemoryConsolidation(log)) {
            visible.push(log);
        }
    }

    return visible.reverse();
}
