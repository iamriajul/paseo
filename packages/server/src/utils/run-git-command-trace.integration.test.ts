import { setProcessSpawnBackend } from "@getpaseo/plugin/internal/process-backend";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProcessLauncher } from "../process-launcher/index.js";
import { flushGitCommandTrace } from "./git-command-trace.js";
import { runGitCommand } from "./run-git-command.js";

describe("git command trace", () => {
  const tempDirectories: string[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
      tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  it("writes one asynchronous settlement record for a real git process", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-git-trace-"));
    tempDirectories.push(directory);
    const tracePath = path.join(directory, "git.jsonl");
    vi.stubEnv("PASEO_GIT_TRACE_FILE", tracePath);

    await runGitCommand(["--version"], { cwd: directory });
    await flushGitCommandTrace();

    const events = (await readFile(tracePath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "git_command",
      event: "settled",
      args: ["--version"],
      cwd: directory,
      queue: {
        submitted: { active: 0, pending: 0 },
        started: expect.objectContaining({
          active: expect.any(Number),
          pending: expect.any(Number),
        }),
      },
      queueWaitMs: expect.any(Number),
      spawnCallMs: expect.any(Number),
      pid: expect.any(Number),
      outcome: "closed",
      exitCode: 0,
      signal: null,
      durationMs: expect.any(Number),
    });
  });

  it.runIf(process.platform === "linux")(
    "records the spawned pid on the async spawn event when the proxy process launcher is active",
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "paseo-git-trace-proxy-"));
      tempDirectories.push(directory);
      const tracePath = path.join(directory, "git-proxy.jsonl");
      vi.stubEnv("PASEO_GIT_TRACE_FILE", tracePath);

      const launcher = createProcessLauncher({ mode: "proxy" });
      await launcher.start();
      setProcessSpawnBackend(launcher);
      try {
        await runGitCommand(["--version"], { cwd: directory });
      } finally {
        setProcessSpawnBackend(null);
        await launcher.close();
      }
      await flushGitCommandTrace();

      const events = (await readFile(tracePath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: "git_command",
        event: "settled",
        pid: expect.any(Number),
        outcome: "closed",
        exitCode: 0,
      });
    },
  );

  it("records the pid when the process starts and ends in the same tick", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-git-trace-tick-"));
    tempDirectories.push(directory);
    const tracePath = path.join(directory, "git-tick.jsonl");
    vi.stubEnv("PASEO_GIT_TRACE_FILE", tracePath);

    // The proxy launcher delivers batched messages, so a short command can report both at once.
    const child = Object.assign(new EventEmitter(), {
      pid: undefined as number | undefined,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    setProcessSpawnBackend({
      spawn: () => {
        setImmediate(() => {
          child.pid = 4242;
          child.emit("spawn");
          child.emit("exit", 0, null);
          child.emit("close", 0, null);
        });
        return child as unknown as ChildProcess;
      },
    } as unknown as Parameters<typeof setProcessSpawnBackend>[0]);
    try {
      await runGitCommand(["--version"], { cwd: directory });
    } finally {
      setProcessSpawnBackend(null);
    }
    await flushGitCommandTrace();

    const event: unknown = JSON.parse(await readFile(tracePath, "utf8"));
    expect(event).toMatchObject({ event: "settled", pid: 4242, exitCode: 0 });
  });
});
