import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as EventLoopMonitor from "./EventLoopMonitor.ts";

const makeReadings = (
  overrides: Partial<EventLoopMonitor.EventLoopReadings> = {},
): EventLoopMonitor.EventLoopReadings => ({
  delayMaxNs: 1_010_000_000,
  activeMs: 500,
  utilization: 0.02,
  usage: {
    userCPUTime: 100_000,
    systemCPUTime: 20_000,
    majorPageFault: 0,
    minorPageFault: 10,
    involuntaryContextSwitches: 5,
  },
  rssBytes: 256 * 1024 * 1024,
  heapUsedBytes: 128 * 1024 * 1024,
  elapsedMs: 30_010,
  loadAverage: undefined,
  cpuCount: 8,
  ...overrides,
});

describe("EventLoopMonitor", () => {
  it("detects single-turn stalls when Node 24 reports negative or zero delayMs after reset", () => {
    // Node 24 monitorEventLoopDelay({ resolution: 1000 }) reports max = 0 -> delayMs = -1000
    assert.strictEqual(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 0,
          elapsedMs: 51_164,
          activeMs: 50_774,
          utilization: 0.992,
        }),
      ),
      21_164,
    );

    // Zero effective histogram delay (delayMaxNs === 1s resolution) with high elapsedMs + activeMs
    assert.strictEqual(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 1_000_000_000,
          elapsedMs: 38_000,
          activeMs: 8_500,
          utilization: 0.22,
        }),
      ),
      8_000,
    );
  });

  it("ignores OS sleep and unblocked busy periods while keeping histogram stall detection", () => {
    // Machine sleep: huge elapsedMs and delayMaxNs, tiny activeMs
    assert.isUndefined(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 600_000_000_000,
          elapsedMs: 600_000,
          activeMs: 50,
          utilization: 0.0001,
        }),
      ),
    );

    // Machine sleep after normal prior async work: activeMs still far below timer overrun
    assert.isUndefined(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 600_000_000_000,
          elapsedMs: 615_000,
          activeMs: 5_000,
          utilization: 0.008,
        }),
      ),
    );

    // Zero activeMs with high elapsedMs must not report a stall
    assert.isUndefined(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 0,
          elapsedMs: 55_000,
          activeMs: 0,
          utilization: 0,
        }),
      ),
    );

    // Responsive 100% CPU async workload (timer fires on time)
    assert.isUndefined(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 1_050_000_000,
          elapsedMs: 30_050,
          activeMs: 29_900,
          utilization: 0.995,
        }),
      ),
    );

    // Standard histogram-detected stall within a normal 30s sample window
    assert.strictEqual(
      EventLoopMonitor.stallMs(
        makeReadings({
          delayMaxNs: 7_000_000_000,
          elapsedMs: 30_000,
          activeMs: 6_200,
          utilization: 0.21,
        }),
      ),
      6_000,
    );
  });

  it.effect(
    "logs fallback stalls to event-loop-stalls.ndjson and records latestNoticeableStall",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-event-loop-monitor-" });
        const stallLogPath = path.join(tmpDir, "event-loop-stalls.ndjson");

        const samples: ReadonlyArray<EventLoopMonitor.EventLoopReadings> = [
          // Warmup sample (skipped by EventLoopMonitor)
          makeReadings(),
          // Single-turn stall where Node 24 reports delayMaxNs = 0
          makeReadings({
            delayMaxNs: 0,
            elapsedMs: 51_164,
            activeMs: 50_774,
            utilization: 0.992,
          }),
          // Subsequent connect-time sample with no new stall
          makeReadings({
            delayMaxNs: 1_005_000_000,
            elapsedMs: 500,
            activeMs: 10,
            utilization: 0.02,
          }),
        ];
        let index = 0;
        const makeSampler = Effect.succeed(
          Effect.sync(() => samples[Math.min(index++, samples.length - 1)]!),
        );
        const monitorLayer = EventLoopMonitor.layerWith(makeSampler, {
          filePath: stallLogPath,
          maxBytes: 64 * 1024,
        });

        yield* Effect.gen(function* () {
          // Advance through warmup (30s) and the stalled tick (30s)
          yield* TestClock.adjust("30 seconds");
          yield* TestClock.adjust("30 seconds");

          const monitor = yield* EventLoopMonitor.EventLoopMonitor;
          const latest = yield* monitor.latestNoticeableStall;

          assert.isDefined(latest);
          assert.strictEqual(latest?.durationMs, 21_164);
        }).pipe(Effect.provide(monitorLayer));

        const content = yield* fs.readFileString(stallLogPath);
        const logLines = content
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { delayMaxMs: number; utilization: number });
        assert.lengthOf(logLines, 1);
        assert.strictEqual(logLines[0]?.delayMaxMs, 21_164);
        assert.strictEqual(logLines[0]?.utilization, 0.99);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
