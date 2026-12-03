import assert from "node:assert/strict";
import { test } from "node:test";
import { runPipeline } from "./graph";
import type { LanguageModel } from "./sample";
import { createSampleModel } from "./sample";
import type { Policy, RunEvent } from "./types";
import { DEFAULT_POLICY } from "./types";

const REQUEST =
  "A small team is about to ship a public API. Compare token bucket, fixed window, and a gateway-managed limiter, and recommend one they can operate without a dedicated platform group.";

function policy(overrides: Partial<Policy> = {}): Policy {
  return { ...DEFAULT_POLICY, paceMs: 60, ...overrides };
}

function collect() {
  const events: RunEvent[] = [];
  return {
    events,
    emit(event: RunEvent) {
      events.push(event);
    },
  };
}

test("recovers an injected timeout and a judge rejection, and runs the first wave in parallel", async () => {
  const sink = collect();
  const result = await runPipeline({
    request: REQUEST,
    model: createSampleModel(),
    policy: policy(),
    emit: sink.emit,
  });

  assert.equal(result.outcome, "completed");
  assert.match(result.finalAnswer, /token bucket/i);
  assert.equal(result.tasks.length, 4);

  const survey = result.outputs.filter((output) => output.taskId === "survey");
  assert.deepEqual(
    survey.map((output) => output.status),
    ["error", "ok"],
  );
  assert.equal(survey[0]?.errorKind, "timeout");
  assert.equal(survey[0]?.injected, true);

  const stress = result.outputs.filter((output) => output.taskId === "stress");
  assert.equal(stress.length, 2);
  assert.equal(stress[0]?.status, "ok");
  assert.doesNotMatch(stress[0]?.content ?? "", /^## Evidence/m);
  assert.match(stress[1]?.content ?? "", /^## Evidence/m);

  const stressJudgments = result.judgments.filter((item) => item.taskId === "stress");
  assert.deepEqual(
    stressJudgments.map((item) => item.verdict),
    ["revise", "accept"],
  );

  assert.ok(result.failures.some((failure) => failure.recovery === "retry" && failure.injected));
  assert.ok(result.failures.some((failure) => failure.recovery === "revise"));
  assert.equal(
    result.failures.some((failure) => failure.recovery === "dead_letter" || failure.recovery === "block"),
    false,
  );

  const frame = result.outputs.find((output) => output.taskId === "frame");
  const surveyFirst = survey[0];
  assert.ok(frame && surveyFirst);
  assert.ok(frame.startedAt < surveyFirst.finishedAt);
  assert.ok(surveyFirst.startedAt < frame.finishedAt);

  const surveySecond = survey[1];
  const stressFirst = stress[0];
  const stressSecond = stress[1];
  const recommend = result.outputs.find((output) => output.taskId === "recommend");
  assert.ok(surveySecond && stressFirst && stressSecond && recommend);
  assert.ok(stressFirst.startedAt >= surveySecond.finishedAt);
  assert.ok(stressSecond.startedAt >= stressFirst.finishedAt);
  assert.ok(recommend.startedAt >= stressSecond.finishedAt);

  assert.ok(sink.events.some((event) => event.type === "plan"));
  assert.ok(sink.events.some((event) => event.type === "final" && event.outcome === "completed"));
});

test("blocks dependents when a worker dies with no attempts left", async () => {
  const result = await runPipeline({
    request: REQUEST,
    model: createSampleModel(),
    policy: policy({ maxWorkerAttempts: 1 }),
    emit() {},
  });

  assert.equal(result.outcome, "partial");
  assert.equal(result.outputs.some((output) => output.taskId === "recommend"), false);
  assert.equal(result.outputs.some((output) => output.taskId === "stress"), false);
  assert.ok(result.failures.some((failure) => failure.taskId === "survey" && failure.recovery === "dead_letter"));
  assert.ok(result.failures.some((failure) => failure.taskId === "stress" && failure.recovery === "block"));
  assert.ok(result.failures.some((failure) => failure.taskId === "recommend" && failure.recovery === "block"));
  assert.match(result.finalAnswer, /Unresolved/);
  assert.match(result.finalAnswer, /Constraints a small team/);
});

test("a clean run accepts every draft on the first attempt", async () => {
  const result = await runPipeline({
    request: REQUEST,
    model: createSampleModel(),
    policy: policy({ injectFaults: false, paceMs: 0 }),
    emit() {},
  });

  assert.equal(result.outcome, "completed");
  assert.equal(result.failures.length, 0);
  assert.equal(result.outputs.length, 4);
  assert.ok(result.outputs.every((output) => output.attempt === 1 && output.status === "ok"));
  assert.ok(result.judgments.every((item) => item.verdict === "accept"));
});

test("an invalid plan is replanned once and then runs", async () => {
  let plans = 0;
  const sample = createSampleModel();
  const model: LanguageModel = {
    ...sample,
    async complete(system, user) {
      if (system.startsWith("STAGE: plan")) {
        plans += 1;
        if (plans === 1) return "not json at all";
      }
      return sample.complete(system, user);
    },
  };

  const result = await runPipeline({
    request: REQUEST,
    model,
    policy: policy({ injectFaults: false, paceMs: 0 }),
    emit() {},
  });

  assert.equal(result.planAttempts, 2);
  assert.equal(result.outcome, "completed");
  assert.ok(result.failures.some((failure) => failure.recovery === "replan"));
});

test("a plan that never validates aborts without workers", async () => {
  const model: LanguageModel = {
    id: "bad-plan",
    label: "Bad plan",
    mode: "sample",
    async complete(system) {
      if (!system.startsWith("STAGE: plan")) return "unused";
      return JSON.stringify({
        note: "This plan loops.",
        tasks: [
          {
            id: "frame",
            role: "frame",
            title: "Frame",
            brief: "Frame the decision.",
            success: "Names the constraints and what done means.",
            dependsOn: ["survey"],
          },
          {
            id: "survey",
            role: "survey",
            title: "Survey",
            brief: "Compare options.",
            success: "Compares the options and names a tradeoff for each.",
            dependsOn: ["frame"],
          },
          {
            id: "stress",
            role: "stress",
            title: "Stress",
            brief: "Find the failure.",
            success: "Includes an Evidence section with a failure mode and a rollback.",
            dependsOn: ["survey"],
          },
          {
            id: "recommend",
            role: "recommend",
            title: "Recommend",
            brief: "Choose.",
            success: "Starts with a Decision line and names the first step.",
            dependsOn: ["frame", "stress"],
          },
        ],
      });
    },
  };

  const result = await runPipeline({
    request: "Decide whether to keep the current path.",
    model,
    policy: policy({ paceMs: 0 }),
    emit() {},
  });

  assert.equal(result.outcome, "aborted");
  assert.equal(result.planAttempts, 2);
  assert.equal(result.outputs.length, 0);
  assert.match(result.planError, /depend/i);
  assert.match(result.finalAnswer, /aborted/i);
});
