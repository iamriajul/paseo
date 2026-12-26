import type { WakeUpHolds } from "../agent/wake-up-hold.js";
import { describeCacheMissBlock } from "../agent/cache-miss-limit.js";
import { formatSystemNotificationPrompt } from "../agent/agent-messages/index.js";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { curateAgentActivity } from "../agent/activity-curator.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { startAgentRun, type AgentRunController } from "../agent/agent-prompt.js";
import { resolveCreateAgentTitles } from "../agent/create-agent-title.js";
import { type BoundCreateAgentCommand, formatProviderModel } from "../agent/create-agent/create.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import type { BackgroundTaskDescriptor } from "../agent/background-tasks/store.js";
import type { ProviderHeartbeatDescriptor } from "../agent/provider-heartbeats/store.js";
import { InvalidScheduleIdError, ScheduleStore } from "./store.js";

export { InvalidScheduleIdError };
import { computeNextRunAt, validateScheduleCadence } from "./cron.js";
import { foldFeatureValues } from "../agent/option-controls.js";
import {
  findScheduleRunLiveWork,
  type ScheduleRunLiveWork,
  type ScheduleRunTerminalSnapshot,
} from "./live-work.js";
import type {
  CreateScheduleInput,
  ScheduleExecutionResult,
  ScheduleRun,
  ScheduleTarget,
  StoredSchedule,
  UpdateScheduleInput,
  UpdateScheduleNewAgentConfig,
} from "@getpaseo/protocol/schedule/types";
import type { FirstAgentContext } from "@getpaseo/protocol/messages";
import type { CacheExpiryStopPolicy } from "@getpaseo/protocol/agent-cache-warm";
import { shouldSkipWakeForExpiredCache } from "../agent/prompt-cache-expiry.js";

const SCHEDULE_TICK_INTERVAL_MS = 1000;
// Re-checking a deferred archive costs a schedule-store read and a terminal
// lookup per workspace. Cleanup is not urgent, so it does not ride the 1s tick.
const DEFERRED_ARCHIVE_RETRY_INTERVAL_MS = 30_000;

// A run failed because its target no longer exists: the agent was deleted or
// archived, or a new-agent cwd was removed. These are permanent, so the schedule
// is completed instead of retried until it burns down to its expiry.
export class ScheduleTargetGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleTargetGoneError";
  }
}

export class ScheduleNotFoundError extends Error {
  constructor(id: string) {
    super(`Schedule not found: ${id}`);
    this.name = "ScheduleNotFoundError";
  }
}

export class ScheduleStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleStateConflictError";
  }
}

function advanceNextRunAtPast(
  cadence: StoredSchedule["cadence"],
  nextRunAt: Date,
  now: Date,
): Date {
  let next = nextRunAt;
  while (next.getTime() <= now.getTime()) {
    next = computeNextRunAt(cadence, next);
  }
  return next;
}

function trimOptionalName(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildScheduleFireBody(schedule: StoredSchedule, runId: string): string {
  const heading = schedule.name
    ? `Schedule "${schedule.name}" fired (id=${schedule.id}, run=${runId}).`
    : `Schedule fired (id=${schedule.id}, run=${runId}).`;
  return `${heading}\n${schedule.prompt}`;
}

function normalizePrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) {
    throw new Error("Schedule prompt is required");
  }
  return trimmed;
}

function applyNewAgentConfig(
  target: Extract<ScheduleTarget, { type: "new-agent" }>,
  patch: UpdateScheduleNewAgentConfig,
): Extract<ScheduleTarget, { type: "new-agent" }> {
  const config = { ...target.config };
  if (patch.provider !== undefined) {
    const trimmed = patch.provider.trim();
    if (!trimmed) {
      throw new Error("provider cannot be empty");
    }
    config.provider = trimmed;
  }
  if (patch.cwd !== undefined) {
    const trimmed = patch.cwd.trim();
    if (!trimmed) {
      throw new Error("cwd cannot be empty");
    }
    config.cwd = trimmed;
  }
  if (patch.model !== undefined) {
    const trimmed = patch.model?.trim();
    if (trimmed) {
      config.model = trimmed;
    } else {
      delete config.model;
    }
  }
  if (patch.modeId !== undefined) {
    const trimmed = patch.modeId?.trim();
    if (trimmed) {
      config.modeId = trimmed;
    } else {
      delete config.modeId;
    }
  }
  if (patch.thinkingOptionId !== undefined) {
    const trimmed = patch.thinkingOptionId?.trim();
    if (trimmed) {
      config.thinkingOptionId = trimmed;
    } else {
      delete config.thinkingOptionId;
    }
  }
  if (patch.archiveOnFinish !== undefined) {
    config.archiveOnFinish = patch.archiveOnFinish;
  }
  if (patch.isolation !== undefined) {
    config.isolation = patch.isolation;
  }
  if (patch.featureValues !== undefined) {
    config.featureValues = patch.featureValues;
  }
  return { ...target, config };
}

function normalizeMaxRuns(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("maxRuns must be a positive integer");
  }
  return value;
}

/**
 * Records a skipped trigger. Back-to-back skips share one run entry so a long-open agent on a
 * short cadence does not grow the run log by one entry per trigger: `startedAt` keeps the first
 * skip, `endedAt` and `skipReason` follow the latest, and `skipCount` counts them.
 */
function appendSkippedRun(
  runs: ScheduleRun[],
  input: { scheduledFor: string; skipReason: string; now: Date },
): ScheduleRun[] {
  const at = input.now.toISOString();
  const last = runs.at(-1);
  if (last?.skipReason !== undefined) {
    return [
      ...runs.slice(0, -1),
      {
        ...last,
        endedAt: at,
        skipReason: input.skipReason,
        skipCount: (last.skipCount ?? 1) + 1,
      },
    ];
  }
  return [
    ...runs,
    {
      id: randomUUID(),
      scheduledFor: input.scheduledFor,
      startedAt: at,
      endedAt: at,
      status: "succeeded",
      agentId: null,
      output: null,
      error: null,
      skipReason: input.skipReason,
    },
  ];
}

// A skipped trigger started nothing, so it does not use up one of the schedule's runs.
function countCompletedRuns(schedule: StoredSchedule): number {
  return schedule.runs.filter((run) => run.status !== "running" && run.skipReason === undefined)
    .length;
}

function shouldArchiveScheduleRunWorkspace(input: {
  agentId: string | null;
  archiveOnFinish?: boolean;
}): boolean {
  return input.agentId === null || (input.archiveOnFinish ?? true);
}

/** A run workspace archive that is pending, or waiting on the run's live work to finish. */
interface DeferredScheduleArchive {
  scheduleId: string;
  runId: string;
  workspaceId: string;
  agentId: string | null;
  cwd: string | null;
  isolation: "local" | "worktree";
  trigger: "run" | "recovery";
}

const ARCHIVE_FAILURE_MESSAGE: Record<DeferredScheduleArchive["trigger"], string> = {
  run: "Failed to archive scheduled workspace after run",
  recovery: "Failed to archive interrupted scheduled workspace after daemon restart",
};

function shouldCompleteSchedule(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.expiresAt && new Date(schedule.expiresAt).getTime() <= now.getTime()) {
    return true;
  }
  if (schedule.maxRuns == null) {
    return false;
  }
  return countCompletedRuns(schedule) >= schedule.maxRuns;
}

function requireSchedule(schedule: StoredSchedule | null, id: string): StoredSchedule {
  if (!schedule) {
    throw new ScheduleNotFoundError(id);
  }
  return schedule;
}

function completeSchedule(schedule: StoredSchedule, now: Date): StoredSchedule {
  return {
    ...schedule,
    status: "completed",
    nextRunAt: null,
    pausedAt: null,
    updatedAt: now.toISOString(),
  };
}

function mergeScheduleCadenceTimezone(
  current: StoredSchedule["cadence"],
  next: StoredSchedule["cadence"],
): StoredSchedule["cadence"] {
  if (
    current.type === "cron" &&
    next.type === "cron" &&
    next.timezone === undefined &&
    current.timezone !== undefined
  ) {
    return {
      ...next,
      timezone: current.timezone,
    };
  }
  return next;
}

// A repeated create that omits Archive on finish keeps the value saved on the
// schedule, so re-registering it does not undo a choice made in the app.
function mergeArchiveOnFinish(current: ScheduleTarget, next: ScheduleTarget): ScheduleTarget {
  if (
    current.type === "new-agent" &&
    next.type === "new-agent" &&
    next.config.archiveOnFinish === undefined &&
    current.config.archiveOnFinish !== undefined
  ) {
    return {
      ...next,
      config: { ...next.config, archiveOnFinish: current.config.archiveOnFinish },
    };
  }
  return next;
}

function buildRunOutput(params: {
  output: string | null;
  timelineText: string;
  finalText: string;
}): string | null {
  if (params.output && params.output.trim().length > 0) {
    return params.output;
  }
  if (params.finalText.trim().length > 0) {
    return params.finalText.trim();
  }
  if (params.timelineText.trim().length > 0) {
    return params.timelineText.trim();
  }
  return null;
}

type ScheduleAgentManager = Pick<
  AgentRunController,
  | "admitPromptDispatch"
  | "getAgent"
  | "reloadAgentSession"
  | "reloadStalePluginSession"
  | "tryRunOutOfBand"
  | "hasInFlightRun"
  | "replaceAgentRun"
  | "steerOrReplaceActiveTurn"
  | "streamAgent"
> &
  Pick<
    AgentManager,
    | "createAgentFromRecord"
    | "getRegisteredProviderIds"
    | "listAgents"
    | "listBackgroundTasks"
    | "listProviderHeartbeats"
    | "resumeAgentFromPersistence"
    | "runAgent"
    | "waitForAgentEvent"
    | "waitForAgentClose"
    | "setDaemonBackgroundWork"
    | "removeDaemonBackgroundWork"
    | "getRateLimitAutoResumeManager"
  >;

interface ScheduleWorkspaceCreateInput {
  cwd: string;
  firstAgentContext: FirstAgentContext;
}

export interface ScheduleServiceOptions {
  paseoHome: string;
  logger: Logger;
  agentManager: ScheduleAgentManager;
  agentStorage: AgentStorage;
  createAgent: BoundCreateAgentCommand;
  createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  archiveWorkspace: (workspaceId: string) => Promise<void>;
  /**
   * Terminals living in a run workspace. Defaults to none, which only disables
   * the terminal half of the live-work check.
   */
  listWorkspaceTerminals?: (input: {
    cwd: string;
    workspaceId: string;
  }) => Promise<ScheduleRunTerminalSnapshot[]>;
  now?: () => Date;
  /** Host setting `cacheExpiryStop`; a heartbeat leaves an agent with an expired cache asleep. */
  cacheExpiryStop?: () => CacheExpiryStopPolicy;
  /** Holds a heartbeat while the agent's serving account is blocked and due back soon. */
  wakeUpHolds?: Pick<WakeUpHolds, "hold">;
  runner?: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>;
}

function createDispatchReadiness() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

export class ScheduleService {
  private readonly store: ScheduleStore;
  private readonly logger: Logger;
  private readonly agentManager: ScheduleAgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly createAgent: BoundCreateAgentCommand;
  private readonly createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  private readonly createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  private readonly archiveWorkspace: (workspaceId: string) => Promise<void>;
  private readonly listWorkspaceTerminals: (input: {
    cwd: string;
    workspaceId: string;
  }) => Promise<ScheduleRunTerminalSnapshot[]>;
  private readonly now: () => Date;
  private readonly cacheExpiryStop: () => CacheExpiryStopPolicy;
  private readonly wakeUpHolds: Pick<WakeUpHolds, "hold"> | null;
  private readonly runner: (
    schedule: StoredSchedule,
    runId: string,
  ) => Promise<ScheduleExecutionResult>;
  private readonly runningScheduleIds = new Set<string>();
  private readonly heartbeatStops = new Map<string, () => Promise<void>>();
  private recovering = false;
  private recovery: Promise<void> | null = null;
  private dispatchReady: ReturnType<typeof createDispatchReadiness> | null =
    createDispatchReadiness();
  // Run workspaces whose archive is waiting on live work to finish, keyed by
  // workspace id. In-memory: a restart forgets them, which keeps the workspace.
  private readonly deferredArchives = new Map<string, DeferredScheduleArchive>();
  private lastDeferredArchiveFlushAt: number | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: ScheduleServiceOptions) {
    this.logger = options.logger.child({ module: "schedule-service" });
    this.agentManager = options.agentManager;
    this.store = new ScheduleStore(
      join(options.paseoHome, "schedules"),
      this.logger,
      (schedule, change) => this.syncHeartbeat(schedule, change),
    );
    this.agentStorage = options.agentStorage;
    this.createAgent = options.createAgent;
    this.createDirectoryWorkspace = options.createDirectoryWorkspace;
    this.createPaseoWorktreeWorkspace = options.createPaseoWorktreeWorkspace;
    this.archiveWorkspace = options.archiveWorkspace;
    this.listWorkspaceTerminals = options.listWorkspaceTerminals ?? (async () => []);
    this.now = options.now ?? (() => new Date());
    this.cacheExpiryStop = options.cacheExpiryStop ?? (() => "off");
    this.wakeUpHolds = options.wakeUpHolds ?? null;
    this.runner = options.runner ?? ((schedule, runId) => this.executeSchedule(schedule, runId));
  }

  recover(): Promise<void> {
    const ready = (this.dispatchReady ??= createDispatchReadiness());
    return (this.recovery ??= this.recoverSchedules().catch((error) => {
      if (this.dispatchReady === ready) {
        this.recovery = null;
        this.dispatchReady = null;
        ready.resolve();
      }
      throw error;
    }));
  }

  private async recoverSchedules(): Promise<void> {
    this.recovering = true;
    try {
      await this.recoverInterruptedRuns();
      await this.sweepOrphanedSchedules();
    } finally {
      this.recovering = false;
    }
    for (const schedule of await this.store.list()) {
      this.syncHeartbeat(schedule, "write");
    }
  }

  async start(): Promise<void> {
    const recovery = this.recover();
    await recovery;
    if (this.tickTimer || this.recovery !== recovery) {
      return;
    }
    const timer = setInterval(() => {
      void this.tick().catch((error) => {
        this.logger.error({ err: error }, "Failed to process schedule tick");
      });
    }, SCHEDULE_TICK_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.tickTimer = timer;
    this.dispatchReady?.resolve();
  }

  async stop(): Promise<void> {
    this.recovery = null;
    this.dispatchReady?.resolve();
    this.dispatchReady = null;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async create(input: CreateScheduleInput): Promise<StoredSchedule> {
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    return this.createScheduleRecord(input, {
      name: trimOptionalName(input.name),
      prompt,
      target: input.target,
    });
  }

  private async createScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Promise<StoredSchedule> {
    return this.store.create(this.buildScheduleRecord(input, fields));
  }

  private buildScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Omit<StoredSchedule, "id"> {
    const now = this.now();
    const runOnCreate = input.runOnCreate ?? input.cadence.type === "every";
    const nextRunAt = runOnCreate ? now : computeNextRunAt(input.cadence, now);
    return {
      name: fields.name,
      prompt: fields.prompt,
      cadence: input.cadence,
      target: fields.target,
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: nextRunAt.toISOString(),
      lastRunAt: null,
      pausedAt: null,
      expiresAt: input.expiresAt ?? null,
      maxRuns: normalizeMaxRuns(input.maxRuns),
      ...(input.skipWhileActive ? { skipWhileActive: true } : {}),
      runs: [],
    };
  }

  // Idempotent create for the MCP write path: repeating a create with the same
  // name and target (e.g. babysit-pr re-registering its heartbeat) refreshes the
  // existing non-completed schedule in place instead of minting a duplicate.
  async createOrReplace(input: CreateScheduleInput): Promise<StoredSchedule> {
    const name = trimOptionalName(input.name);
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    if (name === null) {
      return this.createScheduleRecord(input, { name, prompt, target: input.target });
    }

    const inputTarget = input.target;
    return this.store.upsertByNameAndTarget(name, inputTarget, {
      create: async () => {
        return this.buildScheduleRecord(input, { name, prompt, target: inputTarget });
      },
      update: async (current) => {
        const now = this.now();
        const cadence = mergeScheduleCadenceTimezone(current.cadence, input.cadence);
        const runOnCreate = input.runOnCreate ?? cadence.type === "every";
        const nextRunAt = runOnCreate ? now : computeNextRunAt(cadence, now);
        return {
          ...current,
          name,
          prompt,
          cadence,
          target: mergeArchiveOnFinish(current.target, inputTarget),
          status: "active",
          pausedAt: null,
          nextRunAt: nextRunAt.toISOString(),
          expiresAt: input.expiresAt ?? null,
          maxRuns: normalizeMaxRuns(input.maxRuns),
          skipWhileActive: input.skipWhileActive === true,
          updatedAt: now.toISOString(),
        };
      },
    });
  }

  async list(): Promise<StoredSchedule[]> {
    return this.store.list();
  }

  /** Every persisted change, including runs and skips the daemon records on its own ticks. */
  subscribeToChanges(listener: (scheduleId: string) => void): () => void {
    return this.store.subscribeToChanges(listener);
  }

  async inspect(id: string): Promise<StoredSchedule> {
    const schedule = await this.store.get(id);
    return requireSchedule(schedule, id);
  }

  async logs(id: string): Promise<ScheduleRun[]> {
    const schedule = await this.inspect(id);
    return [...schedule.runs].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  }

  async pause(id: string): Promise<StoredSchedule> {
    const paused = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "paused") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "paused" as const,
        nextRunAt: null,
        pausedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(paused, id);
  }

  async resume(id: string): Promise<StoredSchedule> {
    const resumed = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "active") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "active" as const,
        pausedAt: null,
        nextRunAt: computeNextRunAt(schedule.cadence, now).toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(resumed, id);
  }

  async update(input: UpdateScheduleInput): Promise<StoredSchedule> {
    const next = await this.store.update(input.id, async (schedule) => {
      const now = this.now();
      let updated: StoredSchedule = schedule;

      if (input.prompt !== undefined) {
        updated = { ...updated, prompt: normalizePrompt(input.prompt) };
      }

      if (input.name !== undefined) {
        updated = { ...updated, name: trimOptionalName(input.name) };
      }

      if (input.cadence !== undefined) {
        const cadence = mergeScheduleCadenceTimezone(updated.cadence, input.cadence);
        validateScheduleCadence(cadence);
        const nextRunAt =
          updated.status === "active" ? computeNextRunAt(cadence, now).toISOString() : null;
        updated = { ...updated, cadence, nextRunAt };
      }

      if (input.newAgentConfig !== undefined) {
        if (updated.target.type !== "new-agent") {
          throw new Error("new-agent config updates are only valid for new-agent target schedules");
        }
        const patchedTarget = applyNewAgentConfig(updated.target, input.newAgentConfig);
        updated = {
          ...updated,
          target: patchedTarget,
        };
      }

      if (input.maxRuns !== undefined) {
        updated = { ...updated, maxRuns: normalizeMaxRuns(input.maxRuns) };
      }

      if (input.expiresAt !== undefined) {
        updated = { ...updated, expiresAt: input.expiresAt };
      }

      if (input.skipWhileActive !== undefined) {
        updated = { ...updated, skipWhileActive: input.skipWhileActive };
      }

      return { ...updated, updatedAt: now.toISOString() };
    });
    return requireSchedule(next, input.id);
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
  }

  private syncHeartbeat(schedule: StoredSchedule, change: "write" | "delete"): void {
    if (schedule.target.type !== "agent") {
      return;
    }
    const { agentId } = schedule.target;
    const { id, name, createdAt } = schedule;
    if (change === "delete" || schedule.status !== "active") {
      this.heartbeatStops.delete(id);
      this.agentManager.removeDaemonBackgroundWork({ agentId, namespace: "heartbeat", id });
      return;
    }
    if (this.recovering) {
      return;
    }
    let stop = this.heartbeatStops.get(id);
    if (!stop) {
      const stopHeartbeat = () =>
        this.store.delete(id, (current) => {
          // A queued Stop can reach the store after a pause and resume replaced its row.
          if (
            current?.status !== "active" ||
            current.target.type !== "agent" ||
            current.target.agentId !== agentId ||
            this.heartbeatStops.get(id) !== stopHeartbeat
          ) {
            throw new ScheduleStateConflictError("Background work is no longer available to stop");
          }
        });
      this.heartbeatStops.set(id, stopHeartbeat);
      stop = stopHeartbeat;
    }
    this.agentManager.setDaemonBackgroundWork({
      agentId,
      namespace: "heartbeat",
      id,
      kind: "heartbeat",
      countsAsRunning: false,
      description: name,
      startedAt: createdAt,
      stop,
    });
  }

  async completeForAgent(agentId: string): Promise<number> {
    const now = this.now();
    const schedules = await this.store.list();
    const matches = schedules.filter(
      (schedule) =>
        schedule.target.type === "agent" &&
        schedule.target.agentId === agentId &&
        schedule.status !== "completed",
    );
    const results = await Promise.allSettled(
      matches.map((schedule) => this.completeScheduleForAgent(schedule.id, agentId, now)),
    );
    let completed = 0;
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled" && result.value) {
        completed += 1;
      } else if (result.status === "rejected") {
        this.logger.warn(
          {
            err: result.reason,
            scheduleId: matches[index].id,
            agentId,
          },
          "Failed to complete schedule for archived agent; continuing",
        );
      }
    }
    return completed;
  }

  private async completeScheduleForAgent(
    scheduleId: string,
    agentId: string,
    now: Date,
  ): Promise<boolean> {
    let completed = false;
    const updated = await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.target.type !== "agent" ||
        schedule.target.agentId !== agentId ||
        schedule.status === "completed"
      ) {
        return schedule;
      }
      completed = true;
      return completeSchedule(schedule, now);
    });
    requireSchedule(updated, scheduleId);
    return completed;
  }

  async runOnce(id: string): Promise<StoredSchedule> {
    const ready = this.dispatchReady;
    await ready?.promise;
    if (!this.tickTimer || this.dispatchReady !== ready) {
      throw new Error("Schedule service stopped before dispatch");
    }
    const schedule = await this.inspect(id);
    if (schedule.status === "completed") {
      throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
    }
    if (this.runningScheduleIds.has(id)) {
      throw new ScheduleStateConflictError(`Schedule ${id} is already running`);
    }
    await this.runSchedule(schedule, this.now(), { manual: true });
    return this.inspect(id);
  }

  async tick(): Promise<void> {
    const now = this.now();
    await this.flushDeferredArchives();
    const schedules = await this.store.listActive();
    for (const schedule of schedules) {
      if (schedule.status !== "active" || !schedule.nextRunAt) {
        continue;
      }
      if (this.runningScheduleIds.has(schedule.id)) {
        continue;
      }
      if (shouldCompleteSchedule(schedule, now)) {
        await this.completeScheduleIfDue(schedule.id, now);
        continue;
      }
      if (new Date(schedule.nextRunAt).getTime() > now.getTime()) {
        continue;
      }
      await this.runSchedule(schedule, now);
    }
  }

  private async completeScheduleIfDue(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        !shouldCompleteSchedule(schedule, now)
      ) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const schedules = await this.store.list();
    const now = this.now();
    await Promise.all(
      schedules.map((schedule) => this.recoverInterruptedSchedule(schedule.id, now)),
    );
  }

  private async recoverInterruptedSchedule(scheduleId: string, now: Date): Promise<void> {
    const interruptedWorkspaces: Array<{
      workspaceId: string;
      agentId: string | null;
      runId: string;
      isolation: "local" | "worktree";
    }> = [];
    await this.store.update(scheduleId, (current) => {
      let updated = { ...current };
      let dirty = false;

      const runningIndex = updated.runs.findIndex((run) => run.status === "running");
      if (runningIndex !== -1) {
        const runs = [...updated.runs];
        const runningRun = runs[runningIndex];
        if (
          updated.target.type === "new-agent" &&
          runningRun.workspaceId &&
          shouldArchiveScheduleRunWorkspace({
            agentId: runningRun.agentId,
            archiveOnFinish: updated.target.config.archiveOnFinish,
          })
        ) {
          interruptedWorkspaces.push({
            workspaceId: runningRun.workspaceId,
            agentId: runningRun.agentId,
            runId: runningRun.id,
            isolation: updated.target.config.isolation ?? "local",
          });
        }
        runs[runningIndex] = {
          ...runningRun,
          status: "failed",
          endedAt: now.toISOString(),
          error: "Daemon restarted before the scheduled run completed",
        };
        updated = { ...updated, runs };
        dirty = true;
      }

      if (
        (updated.status === "active" || runningIndex !== -1) &&
        shouldCompleteSchedule(updated, now)
      ) {
        return completeSchedule(updated, now);
      }

      if (
        updated.status === "active" &&
        updated.nextRunAt &&
        new Date(updated.nextRunAt).getTime() <= now.getTime()
      ) {
        let nextRunAt = computeNextRunAt(updated.cadence, new Date(updated.nextRunAt));
        while (nextRunAt.getTime() <= now.getTime()) {
          nextRunAt = computeNextRunAt(updated.cadence, nextRunAt);
        }
        updated = { ...updated, nextRunAt: nextRunAt.toISOString() };
        dirty = true;
      }

      if (dirty) {
        return { ...updated, updatedAt: now.toISOString() };
      }
      return current;
    });
    const interruptedWorkspace = interruptedWorkspaces[0];
    if (!interruptedWorkspace) {
      return;
    }
    // The run record has no cwd; the agent it created was started in the run
    // workspace, so its record carries the directory the archive would delete.
    const agentRecord = interruptedWorkspace.agentId
      ? await this.agentStorage.get(interruptedWorkspace.agentId)
      : null;
    await this.archiveRunWorkspaceWhenIdle({
      scheduleId,
      runId: interruptedWorkspace.runId,
      workspaceId: interruptedWorkspace.workspaceId,
      agentId: interruptedWorkspace.agentId,
      cwd: agentRecord?.cwd ?? null,
      isolation: interruptedWorkspace.isolation,
      trigger: "recovery",
    });
  }

  // Orphaned agent-target schedules (agent deleted while the daemon was down, or
  // archived before completeForAgent existed) can never fire successfully. Complete
  // them on startup so they stop ticking and surface as ended in the UI.
  private async sweepOrphanedSchedules(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.list();
    await Promise.all(schedules.map((schedule) => this.sweepOrphanedSchedule(schedule.id, now)));
  }

  private async sweepOrphanedSchedule(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, async (schedule) => {
      if (schedule.target.type !== "agent" || schedule.status === "completed") {
        return schedule;
      }
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (record && !record.archivedAt) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private listRunBackgroundTasks(agentId: string): BackgroundTaskDescriptor[] {
    try {
      return this.agentManager.listBackgroundTasks(agentId);
    } catch {
      // Agent archived, deleted, or never loaded — both list calls reject an
      // unknown id, and a missing agent has no live work either way.
      return [];
    }
  }

  private listRunProviderHeartbeats(agentId: string): ProviderHeartbeatDescriptor[] {
    try {
      return this.agentManager.listProviderHeartbeats(agentId);
    } catch {
      return [];
    }
  }

  private async findRunLiveWork(entry: DeferredScheduleArchive): Promise<ScheduleRunLiveWork[]> {
    const { agentId, cwd, workspaceId } = entry;
    let terminals: ScheduleRunTerminalSnapshot[] = [];
    if (cwd) {
      try {
        terminals = await this.listWorkspaceTerminals({ cwd, workspaceId });
      } catch (error) {
        this.logger.warn({ err: error, ...entry }, "Failed to list scheduled run terminals");
      }
    }
    return findScheduleRunLiveWork({
      agentId,
      workspaceId,
      cwd,
      isolation: entry.isolation,
      backgroundTasks: agentId ? this.listRunBackgroundTasks(agentId) : [],
      providerHeartbeats: agentId ? this.listRunProviderHeartbeats(agentId) : [],
      schedules: await this.store.list(),
      terminals,
      agents: this.agentManager.listAgents().map((agent) => ({
        id: agent.id,
        workspaceId: agent.workspaceId ?? null,
        lifecycle: agent.lifecycle,
      })),
    });
  }

  /**
   * Archives a finished run's workspace once nothing the run started is still
   * running. The archive kills background tasks and heartbeats with their agent,
   * kills the workspace terminals, and for a worktree deletes the directory, so
   * a run that left work behind keeps its workspace and retries on later ticks.
   */
  private async archiveRunWorkspaceWhenIdle(entry: DeferredScheduleArchive): Promise<void> {
    const liveWork = await this.findRunLiveWork(entry);
    if (liveWork.length > 0) {
      if (!this.deferredArchives.has(entry.workspaceId)) {
        this.logger.info(
          { ...entry, liveWork },
          "Kept scheduled run workspace; work started by the run is still running",
        );
      }
      this.deferredArchives.set(entry.workspaceId, entry);
      return;
    }
    this.deferredArchives.delete(entry.workspaceId);
    try {
      await this.archiveWorkspace(entry.workspaceId);
    } catch (error) {
      this.logger.warn({ err: error, ...entry }, ARCHIVE_FAILURE_MESSAGE[entry.trigger]);
    }
  }

  private async flushDeferredArchives(): Promise<void> {
    if (this.deferredArchives.size === 0) {
      return;
    }
    const now = this.now().getTime();
    if (
      this.lastDeferredArchiveFlushAt !== null &&
      now - this.lastDeferredArchiveFlushAt < DEFERRED_ARCHIVE_RETRY_INTERVAL_MS
    ) {
      return;
    }
    this.lastDeferredArchiveFlushAt = now;
    for (const entry of Array.from(this.deferredArchives.values())) {
      await this.archiveRunWorkspaceWhenIdle(entry);
    }
  }

  private async runSchedule(
    schedule: StoredSchedule,
    now: Date,
    options?: { manual?: boolean },
  ): Promise<void> {
    const manual = options?.manual === true;
    // Reserve before store I/O; persisted history cannot prove a run is still alive.
    this.runningScheduleIds.add(schedule.id);
    try {
      let runId: string;
      let scheduleWithRun: StoredSchedule;
      if (manual) {
        runId = randomUUID();
        const runningRun: ScheduleRun = {
          id: runId,
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: null,
          output: null,
          error: null,
        };
        scheduleWithRun = await this.appendRunningRun(schedule.id, runningRun);
      } else {
        // The fire waits before it claims a run, so a fire that never goes out records no run.
        if (!(await this.holdForServingAccount(schedule))) return;
        const claimed = await this.claimDueRun(schedule.id, this.now());
        if (!claimed) {
          return;
        }
        ({ schedule: scheduleWithRun, runId } = claimed);
      }

      try {
        const result = await this.runner(scheduleWithRun, runId);
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "succeeded",
          agentId: result.agentId,
          output: result.output,
          error: null,
          targetGone: false,
          manual,
        });
      } catch (error) {
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "failed",
          agentId: null,
          output: null,
          error: error instanceof Error ? error.message : String(error),
          targetGone: error instanceof ScheduleTargetGoneError,
          manual,
        });
      }
    } finally {
      this.runningScheduleIds.delete(schedule.id);
    }
  }

  private async claimDueRun(
    scheduleId: string,
    now: Date,
  ): Promise<{ schedule: StoredSchedule; runId: string } | null> {
    let claimed: { schedule: StoredSchedule; runId: string } | null = null;
    await this.store.update(scheduleId, async (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        shouldCompleteSchedule(schedule, now) ||
        new Date(schedule.nextRunAt).getTime() > now.getTime()
      ) {
        return schedule;
      }

      const scheduledFor = schedule.nextRunAt;
      const skipReason = await this.findActiveRunSkipReason(schedule);
      if (skipReason !== null) {
        this.logger.info(
          { scheduleId, scheduledFor, skipReason },
          "Skipped scheduled run; an earlier run is still active",
        );
        return {
          ...schedule,
          nextRunAt: advanceNextRunAtPast(
            schedule.cadence,
            computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
            now,
          ).toISOString(),
          lastSkippedAt: now.toISOString(),
          updatedAt: now.toISOString(),
          runs: appendSkippedRun(schedule.runs, { scheduledFor, skipReason, now }),
        };
      }

      const isFinalRun =
        schedule.maxRuns !== null && countCompletedRuns(schedule) + 1 >= schedule.maxRuns;
      const nextRunAt = isFinalRun
        ? null
        : advanceNextRunAtPast(
            schedule.cadence,
            computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
            now,
          ).toISOString();

      // Claim the due slot and advance its cursor in the same serialized update.
      // A tick can hold a stale list while another tick finishes this schedule.
      const runId = randomUUID();
      const runningRun: ScheduleRun = {
        id: runId,
        scheduledFor,
        startedAt: now.toISOString(),
        endedAt: null,
        status: "running",
        agentId: null,
        output: null,
        error: null,
      };
      const updated: StoredSchedule = {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: [...schedule.runs, runningRun],
      };
      claimed = { schedule: updated, runId };
      return updated;
    });
    return claimed;
  }

  /**
   * Why a due trigger of a `skipWhileActive` schedule must not start, or null when it may.
   *
   * A new-agent schedule is active while any agent one of its runs created is still
   * unarchived: a finished run that kept its workspace (archiveOnFinish off, or archive
   * deferred on live work) still holds the user's attention. The archive flag lives in agent
   * storage, so the answer survives a daemon restart.
   *
   * An agent-target schedule never creates agents and its target is never archived while
   * the schedule lives, so it is active only while that agent has a turn in flight.
   */
  private async findActiveRunSkipReason(schedule: StoredSchedule): Promise<string | null> {
    if (!schedule.skipWhileActive) {
      return null;
    }
    if (schedule.target.type === "agent") {
      const agentId = schedule.target.agentId;
      return this.agentManager.hasInFlightRun(agentId)
        ? `Agent ${agentId} is still running a turn`
        : null;
    }
    const checked = new Set<string>();
    for (let index = schedule.runs.length - 1; index >= 0; index -= 1) {
      const run = schedule.runs[index];
      if (!run.agentId || checked.has(run.agentId)) {
        continue;
      }
      checked.add(run.agentId);
      const record = await this.agentStorage.get(run.agentId);
      if (!record || record.archivedAt) {
        continue;
      }
      const lifecycle = this.agentManager.getAgent(run.agentId)?.lifecycle;
      return lifecycle === "running" || lifecycle === "initializing"
        ? `Agent ${run.agentId} from an earlier run is still running`
        : `Agent ${run.agentId} from an earlier run is not archived yet`;
    }
    return null;
  }

  private async appendRunningRun(
    scheduleId: string,
    runningRun: ScheduleRun,
  ): Promise<StoredSchedule> {
    const updated = await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: runningRun.startedAt,
      runs: [...schedule.runs, runningRun],
    }));
    return requireSchedule(updated, scheduleId);
  }

  private async finishRun(params: {
    scheduleId: string;
    runId: string;
    status: "succeeded" | "failed";
    agentId: string | null;
    output: string | null;
    error: string | null;
    targetGone: boolean;
    manual: boolean;
  }): Promise<void> {
    // A Stop can delete the schedule while its already launched turn is still running.
    await this.store.update(params.scheduleId, (schedule) => {
      const now = this.now();
      const completedRuns = schedule.runs.map((run) =>
        run.id === params.runId
          ? {
              ...run,
              status: params.status,
              endedAt: now.toISOString(),
              agentId: params.agentId ?? run.agentId,
              output: params.output,
              error: params.error,
            }
          : run,
      );
      let updated: StoredSchedule = {
        ...schedule,
        runs: completedRuns,
        lastRunAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      if (params.targetGone) {
        // The target is permanently gone; retrying only burns the schedule down to
        // its expiry, so complete it now regardless of manual/scheduled origin.
        updated = completeSchedule(updated, now);
      } else if (updated.status === "completed") {
        // Completed concurrently (e.g. the target agent was archived mid-run);
        // record the run outcome but leave the schedule terminal — don't advance.
      } else if (params.manual) {
        // Manual one-shot runs do not advance the cadence or recompute completion.
      } else if (shouldCompleteSchedule(updated, now)) {
        updated = completeSchedule(updated, now);
      } else if (updated.status === "paused") {
        updated = {
          ...updated,
          nextRunAt: null,
        };
      } else {
        // A final slot has no successor until its run limit is raised or cleared.
        // Every runner invocation has a recorded run with this id.
        const finishedRun = completedRuns.find((run) => run.id === params.runId)!;
        const nextRunAt = updated.nextRunAt
          ? new Date(updated.nextRunAt)
          : computeNextRunAt(updated.cadence, new Date(finishedRun.scheduledFor));
        // Move an overdue cursor past a long run without advancing a future one twice.
        updated = {
          ...updated,
          nextRunAt: advanceNextRunAtPast(updated.cadence, nextRunAt, now).toISOString(),
        };
      }

      return updated;
    });
  }

  private async recordRunWorkspace(params: {
    scheduleId: string;
    runId: string;
    workspaceId: string;
    agentId: string | null;
  }): Promise<void> {
    const updatedSchedule = await this.store.update(params.scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.map((run) =>
        run.id === params.runId && run.status === "running"
          ? {
              ...run,
              workspaceId: params.workspaceId,
              agentId: params.agentId,
            }
          : run,
      ),
    }));
    requireSchedule(updatedSchedule, params.scheduleId);
  }

  private async executeSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    if (schedule.target.type === "agent") {
      return this.executeAgentSchedule(schedule, runId);
    }
    return this.executeNewAgentSchedule(schedule, runId);
  }

  private async executeAgentSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    if (schedule.target.type !== "agent") {
      throw new Error("executeAgentSchedule requires an agent target");
    }
    const record = await this.agentStorage.get(schedule.target.agentId);
    if (!record) {
      throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} no longer exists`);
    }
    if (record.archivedAt) {
      throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} is archived`);
    }

    const missBlock = (this.agentManager.getAgent(schedule.target.agentId) ?? record).promptCache
      ?.missBlock;
    if (missBlock) {
      this.logger.info(
        { agentId: schedule.target.agentId, scheduleId: schedule.id },
        "Skipping heartbeat: the cache miss limit blocked the agent",
      );
      return {
        agentId: schedule.target.agentId,
        output: buildRunOutput({
          output: null,
          timelineText: "",
          finalText: `Skipped: ${describeCacheMissBlock(missBlock)}`,
        }),
      };
    }

    if (this.agentManager.getRateLimitAutoResumeManager?.()?.hasPending(schedule.target.agentId)) {
      this.logger.info(
        { agentId: schedule.target.agentId, scheduleId: schedule.id },
        "Skipping heartbeat: rate limit cooldown is active",
      );
      return {
        agentId: schedule.target.agentId,
        output: buildRunOutput({
          output: null,
          timelineText: "",
          finalText: "Skipped: rate limit cooldown active",
        }),
      };
    }

    const liveTarget = this.agentManager.getAgent(schedule.target.agentId);
    if (
      !this.agentManager.hasInFlightRun(schedule.target.agentId) &&
      shouldSkipWakeForExpiredCache({
        agent: liveTarget ?? record,
        policy: this.cacheExpiryStop(),
        nowMs: this.now().getTime(),
      })
    ) {
      this.logger.info(
        { agentId: schedule.target.agentId, scheduleId: schedule.id },
        "Skipping heartbeat: the agent's prompt cache has expired",
      );
      return {
        agentId: schedule.target.agentId,
        output: buildRunOutput({
          output: null,
          timelineText: "",
          finalText: "Skipped: the agent's prompt cache has expired",
        }),
      };
    }

    const agent = await ensureAgentLoaded(schedule.target.agentId, {
      agentManager: this.agentManager,
      agentStorage: this.agentStorage,
      logger: this.logger,
    });
    if (this.agentManager.hasInFlightRun(agent.id)) {
      if (schedule.target.asUserMessage) {
        await this.agentManager.waitForAgentEvent(agent.id, {
          waitForActive: true,
        });
      } else {
        throw new Error(`Agent ${agent.id} already has an active run`);
      }
    }
    const promptToDeliver = schedule.target.asUserMessage
      ? schedule.prompt
      : formatSystemNotificationPrompt(buildScheduleFireBody(schedule, runId));
    await startAgentRun(this.agentManager, agent.id, promptToDeliver, this.logger, {
      replaceRunning: true,
      activeTurnBehavior: "steer",
    });
    const waitResult = await this.agentManager.waitForAgentEvent(agent.id, {
      waitForActive: true,
    });
    if (waitResult.permission) {
      throw new Error(`Scheduled agent ${agent.id} is waiting for permission`);
    }
    if (waitResult.status === "error") {
      throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agent.id} failed`);
    }
    return {
      agentId: agent.id,
      output: buildRunOutput({
        output: null,
        timelineText: "",
        finalText: waitResult.lastMessage ?? "",
      }),
    };
  }

  /**
   * Waits while the target's serving account is blocked and due back soon; false when the fire
   * must not go out (a repeat of a fire already waiting, or a daemon stopping). That fire is
   * recorded as skipped, so it does not use up one of the schedule's runs, and a crash during the
   * wait leaves no run behind to be recovered as failed. A manual run is never held: a person
   * asked for it.
   */
  private async holdForServingAccount(schedule: StoredSchedule): Promise<boolean> {
    if (schedule.target.type !== "agent" || !this.wakeUpHolds) return true;
    const held = await this.wakeUpHolds.hold({
      agentId: schedule.target.agentId,
      kind: "heartbeat",
      coalesceKey: `schedule:${schedule.id}`,
    });
    if (held.status === "send") return true;
    const skipReason =
      held.status === "coalesced"
        ? "An earlier fire is waiting for the serving account"
        : "The daemon stopped while this fire waited for the serving account";
    const now = this.now();
    await this.store.update(schedule.id, (current) => {
      const scheduledFor = current.nextRunAt;
      if (current.status !== "active" || !scheduledFor) return current;
      return {
        ...current,
        nextRunAt: advanceNextRunAtPast(
          current.cadence,
          computeNextRunAt(current.cadence, new Date(scheduledFor)),
          now,
        ).toISOString(),
        lastSkippedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        runs: appendSkippedRun(current.runs, { scheduledFor, skipReason, now }),
      };
    });
    this.logger.info({ scheduleId: schedule.id, skipReason }, "Skipped scheduled run");
    return false;
  }

  private async executeNewAgentSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    const config = schedule.target.type === "new-agent" ? schedule.target.config : null;
    if (!config) {
      throw new Error(`Schedule ${schedule.id} target changed during execution`);
    }
    await this.assertNewAgentCwdDirectory(config.cwd);
    let workspace: PersistedWorkspaceRecord | null = null;
    let agentId: string | null = null;
    try {
      workspace = await this.createScheduleRunWorkspace(config, schedule.prompt);
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId: null,
      });
      const runConfig = { ...config, cwd: workspace.cwd };
      const created = await this.createAgent({
        kind: "mcp",
        provider: formatScheduleProviderModel(runConfig),
        config: buildScheduleAgentConfig(runConfig),
        cwd: workspace.cwd,
        workspaceId: workspace.workspaceId,
        title: resolveScheduleAgentTitle(config, schedule.prompt),
        labels: {
          "paseo.schedule-id": schedule.id,
          "paseo.schedule-run": runId,
        },
        mode: config.modeId,
        thinking: config.thinkingOptionId,
        unattended: true,
        promptFailure: "return-error",
        subscribe: false,
      });
      const agent = created.snapshot;
      agentId = agent.id;
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId,
      });
      if (created.initialPromptError) {
        throw created.initialPromptError;
      }
      const result = await this.agentManager.runAgent(agent.id, schedule.prompt);
      const waitResult = await this.agentManager.waitForAgentEvent(agent.id, {
        waitForActive: true,
      });
      if (result.canceled) {
        throw new Error(`Scheduled agent ${agent.id} was canceled`);
      }
      if (waitResult.permission) {
        throw new Error(`Scheduled agent ${agent.id} is waiting for permission`);
      }
      if (waitResult.status === "error") {
        throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agent.id} failed`);
      }
      const timelineText = curateAgentActivity(result.timeline);
      return {
        agentId: agent.id,
        output: buildRunOutput({
          output: waitResult.lastMessage ?? null,
          timelineText,
          finalText: result.finalText,
        }),
      };
    } finally {
      if (
        workspace &&
        shouldArchiveScheduleRunWorkspace({ agentId, archiveOnFinish: config.archiveOnFinish })
      ) {
        await this.archiveRunWorkspaceWhenIdle({
          scheduleId: schedule.id,
          runId,
          workspaceId: workspace.workspaceId,
          agentId,
          cwd: workspace.cwd,
          isolation: config.isolation ?? "local",
          trigger: "run",
        });
      }
    }
  }

  private async createScheduleRunWorkspace(
    config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
    prompt: string,
  ): Promise<PersistedWorkspaceRecord> {
    const firstAgentContext = { prompt };
    switch (config.isolation ?? "local") {
      case "local":
        return this.createDirectoryWorkspace({ cwd: config.cwd, firstAgentContext });
      case "worktree":
        return (await this.createPaseoWorktreeWorkspace({ cwd: config.cwd, firstAgentContext }))
          .workspace;
    }
  }

  private async assertNewAgentCwdDirectory(cwd: string): Promise<void> {
    try {
      const stats = await stat(cwd);
      if (!stats.isDirectory()) {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} is not a directory`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} no longer exists`);
      }
      throw error;
    }
  }
}

function buildScheduleAgentConfig(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): AgentSessionConfig {
  return {
    provider: config.provider,
    cwd: config.cwd,
    modeId: config.modeId,
    model: config.model,
    thinkingOptionId: config.thinkingOptionId,
    title: config.title,
    // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
    providerOptions: foldFeatureValues(config).providerOptions,
    systemPrompt: config.systemPrompt,
    mcpServers: config.mcpServers as AgentSessionConfig["mcpServers"],
  };
}

function resolveScheduleAgentTitle(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
  prompt: string,
): string {
  return (
    resolveCreateAgentTitles({
      configTitle: config.title,
      initialPrompt: prompt,
    }).provisionalTitle ?? ""
  );
}

function formatScheduleProviderModel(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): string {
  return formatProviderModel(config.provider, config.model);
}
