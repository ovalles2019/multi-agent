import {
  END,
  ReducedValue,
  Send,
  START,
  StateGraph,
  StateSchema,
} from "@langchain/langgraph";
import { z } from "zod";
import { alreadyRecorded, classify, type BoardState } from "./classify";
import { parseJudgment, parsePlan, TaskSchema, validatePlan } from "./parse";
import { JUDGE_SYSTEM, PLAN_SYSTEM, SYNTHESIZE_SYSTEM, WORKER_SYSTEM } from "./prompts";
import { structuralProblems } from "./rubric";
import type { LanguageModel } from "./sample";
import type {
  Assignment,
  FailureRecord,
  Judgment,
  Outcome,
  Policy,
  RunEvent,
  Task,
  WorkerOutput,
} from "./types";

const WorkerOutputSchema = z.object({
  taskId: z.string(),
  attempt: z.number(),
  mode: z.enum(["first", "retry", "revise"]),
  status: z.enum(["ok", "error"]),
  content: z.string(),
  errorKind: z.enum(["timeout", "empty", "exception"]).optional(),
  errorMessage: z.string().optional(),
  injected: z.boolean(),
  startedAt: z.number(),
  finishedAt: z.number(),
});

const JudgmentSchema = z.object({
  taskId: z.string(),
  attempt: z.number(),
  verdict: z.enum(["accept", "revise"]),
  score: z.number(),
  critique: z.string(),
  injected: z.boolean(),
});

const FailureSchema = z.object({
  id: z.string(),
  taskId: z.string().nullable(),
  stage: z.enum(["plan", "worker", "judge", "dependency"]),
  attempt: z.number(),
  kind: z.string(),
  message: z.string(),
  recovery: z.enum(["replan", "retry", "revise", "block", "abort", "dead_letter"]),
  injected: z.boolean(),
});

const PipelineState = new StateSchema({
  request: z.string(),
  planNote: z.string().default(""),
  planAttempts: z.number().default(0),
  planError: z.string().default(""),
  tasks: z.array(TaskSchema).default(() => []),
  outputs: new ReducedValue(z.array(WorkerOutputSchema).default(() => []), {
    reducer: (left, right) => left.concat(right),
  }),
  judgments: new ReducedValue(z.array(JudgmentSchema).default(() => []), {
    reducer: (left, right) => left.concat(right),
  }),
  failures: new ReducedValue(z.array(FailureSchema).default(() => []), {
    reducer: (left, right) => left.concat(right),
  }),
  finalAnswer: z.string().default(""),
  outcome: z.enum(["", "completed", "partial", "aborted"]).default(""),
});

type State = typeof PipelineState.State;

export interface PipelineDeps {
  model: LanguageModel;
  policy: Policy;
  emit: (event: RunEvent) => void;
}

const THIN_DRAFT =
  "The risky option fails if a dependency is slow. Rolling back would take some work.";

function delay(ms: number) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function board(state: State): BoardState {
  return {
    request: state.request,
    tasks: state.tasks,
    outputs: state.outputs,
    judgments: state.judgments,
    failures: state.failures,
  };
}

/**
 * Plan → Send(worker) in parallel → judge → settle.
 * Settle either Sends retries and revisions, synthesizes, or aborts.
 * One worker error is recorded and retried. It does not fail the super-step.
 */
export function buildPipeline(deps: PipelineDeps) {
  const { model, policy, emit } = deps;

  const emitFailure = (failure: FailureRecord) => {
    emit({ type: "stage", stage: "failures" });
    emit({ type: "failure", failure });
  };

  const plan = async (state: State) => {
    emit({ type: "stage", stage: "plan" });
    const attempt = state.planAttempts + 1;
    try {
      const text = await model.complete(PLAN_SYSTEM, state.request);
      const planned = parsePlan(text);
      const problem = validatePlan(planned.tasks);
      if (problem) throw new Error(problem);
      emit({ type: "plan", attempt, note: planned.note, tasks: planned.tasks });
      return {
        planAttempts: attempt,
        planNote: planned.note,
        planError: "",
        tasks: planned.tasks,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "The planner failed.";
      const recovery = attempt < policy.maxPlanAttempts ? "replan" : "abort";
      const failure: FailureRecord = {
        id: `plan-${attempt}`,
        taskId: null,
        stage: "plan",
        attempt,
        kind: "invalid_plan",
        message,
        recovery,
        injected: false,
      };
      emitFailure(failure);
      return {
        planAttempts: attempt,
        planError: message,
        tasks: [] as Task[],
        failures: [failure],
      };
    }
  };

  const routeAfterPlan = (state: State) => {
    if (state.tasks.length > 0 && !state.planError) {
      const ready = state.tasks.filter((task) => task.dependsOn.length === 0);
      emit({
        type: "route",
        sends: ready.map((task) => ({ taskId: task.id, attempt: 1, mode: "first" as const })),
      });
      return ready.map(
        (task) =>
          new Send("worker", {
            request: state.request,
            taskId: task.id,
            role: task.role,
            title: task.title,
            brief: task.brief,
            success: task.success,
            attempt: 1,
            mode: "first",
            critique: "",
            priorContent: "",
          } satisfies Assignment),
      );
    }
    if (state.planAttempts < policy.maxPlanAttempts) return "plan";
    return "abort";
  };

  const worker = async (assignment: Assignment) => {
    emit({ type: "stage", stage: "parallel" });
    emit({ type: "worker_started", assignment });
    const startedAt = Date.now();
    const injectedTimeout =
      policy.injectFaults && assignment.role === "survey" && assignment.attempt === 1;
    const injectedThin =
      policy.injectFaults && assignment.role === "stress" && assignment.attempt === 1;

    const finish = (
      output: WorkerOutput,
      failure?: FailureRecord,
    ): { outputs: WorkerOutput[]; failures?: FailureRecord[] } => {
      emit({ type: "worker_finished", output });
      if (failure) emitFailure(failure);
      return failure ? { outputs: [output], failures: [failure] } : { outputs: [output] };
    };

    if (injectedTimeout) {
      await delay(policy.paceMs);
      const output: WorkerOutput = {
        taskId: assignment.taskId,
        attempt: assignment.attempt,
        mode: assignment.mode,
        status: "error",
        content: "",
        errorKind: "timeout",
        errorMessage: "The survey worker timed out before it could draft.",
        injected: true,
        startedAt,
        finishedAt: Date.now(),
      };
      const failure: FailureRecord = {
        id: `worker-${assignment.taskId}-a${assignment.attempt}`,
        taskId: assignment.taskId,
        stage: "worker",
        attempt: assignment.attempt,
        kind: "timeout",
        message: `${assignment.title} timed out on attempt ${assignment.attempt}. A retry is scheduled.`,
        recovery: "retry",
        injected: true,
      };
      return finish(output, failure);
    }

    try {
      const content = injectedThin
        ? THIN_DRAFT
        : (
            await model.complete(
              WORKER_SYSTEM,
              JSON.stringify({
                request: assignment.request,
                role: assignment.role,
                title: assignment.title,
                brief: assignment.brief,
                success: assignment.success,
                attempt: assignment.attempt,
                mode: assignment.mode,
                critique: assignment.critique,
                priorContent: assignment.priorContent.slice(0, 4000),
              }),
            )
          ).trim();
      await delay(policy.paceMs);
      if (!content) {
        throw Object.assign(new Error("The worker returned an empty draft."), { kind: "empty" });
      }
      const output: WorkerOutput = {
        taskId: assignment.taskId,
        attempt: assignment.attempt,
        mode: assignment.mode,
        status: "ok",
        content,
        injected: injectedThin,
        startedAt,
        finishedAt: Date.now(),
      };
      return finish(output);
    } catch (error) {
      await delay(policy.paceMs);
      const kind = error instanceof Error && "kind" in error && error.kind === "empty" ? "empty" : "exception";
      const message = error instanceof Error ? error.message : "The worker failed.";
      const safe = /api[_-]?key|bearer|sk-/i.test(message) ? "The worker failed." : message;
      const last = assignment.attempt >= policy.maxWorkerAttempts;
      const output: WorkerOutput = {
        taskId: assignment.taskId,
        attempt: assignment.attempt,
        mode: assignment.mode,
        status: "error",
        content: "",
        errorKind: kind,
        errorMessage: safe,
        injected: false,
        startedAt,
        finishedAt: Date.now(),
      };
      const failure: FailureRecord = {
        id: `worker-${assignment.taskId}-a${assignment.attempt}`,
        taskId: assignment.taskId,
        stage: "worker",
        attempt: assignment.attempt,
        kind,
        message: last
          ? `${assignment.title} failed on the last attempt. ${safe}`
          : `${assignment.title} failed on attempt ${assignment.attempt}. A retry is scheduled. ${safe}`,
        recovery: last ? "dead_letter" : "retry",
        injected: false,
      };
      return finish(output, failure);
    }
  };

  const judge = async (state: State) => {
    emit({ type: "stage", stage: "judge" });
    const pending = state.outputs.filter(
      (output) =>
        output.status === "ok" &&
        !state.judgments.some(
          (item) => item.taskId === output.taskId && item.attempt === output.attempt,
        ),
    );
    const judgments: Judgment[] = [];
    const failures: FailureRecord[] = [];

    for (const output of pending) {
      const task = state.tasks.find((item) => item.id === output.taskId);
      if (!task) continue;
      const problems = structuralProblems(task, output.content);
      let judgment: Judgment;
      if (problems.length > 0) {
        judgment = {
          taskId: output.taskId,
          attempt: output.attempt,
          verdict: "revise",
          score: 0.36,
          critique: problems.join(" "),
          injected: output.injected,
        };
      } else {
        try {
          const text = await model.complete(
            JUDGE_SYSTEM,
            JSON.stringify({
              role: task.role,
              title: task.title,
              success: task.success,
              attempt: output.attempt,
              content: output.content,
            }),
          );
          const parsed = parseJudgment(text);
          const verdict =
            parsed.verdict === "accept" && parsed.score < policy.judgeMinScore
              ? "revise"
              : parsed.verdict;
          judgment = {
            taskId: output.taskId,
            attempt: output.attempt,
            verdict,
            score: parsed.score,
            critique: parsed.critique,
            injected: false,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "The judge failed.";
          judgment = {
            taskId: output.taskId,
            attempt: output.attempt,
            verdict: "revise",
            score: 0.2,
            critique: /api[_-]?key|bearer|sk-/i.test(message)
              ? "The judge could not score this draft."
              : message,
            injected: false,
          };
        }
      }

      judgments.push(judgment);
      emit({ type: "judgment", judgment });
      if (judgment.verdict === "revise") {
        const last = output.attempt >= policy.maxWorkerAttempts;
        const failure: FailureRecord = {
          id: `judge-${output.taskId}-a${output.attempt}`,
          taskId: output.taskId,
          stage: "judge",
          attempt: output.attempt,
          kind: "rejected",
          message: last
            ? `${task.title} was rejected on the last attempt. ${judgment.critique}`
            : `${task.title} was sent back. ${judgment.critique}`,
          recovery: last ? "dead_letter" : "revise",
          injected: judgment.injected,
        };
        failures.push(failure);
        emitFailure(failure);
      }
    }

    return { judgments, failures };
  };

  const settle = (state: State) => {
    const dispositions = classify(board(state), policy);
    const fresh = dispositions
      .map((item) => item.failure)
      .filter((failure): failure is FailureRecord => Boolean(failure))
      .filter((failure) => !alreadyRecorded(state.failures, failure));
    for (const failure of fresh) emitFailure(failure);
    const sends = dispositions
      .filter((item) => item.status === "run" && item.assignment)
      .map((item) => item.assignment!);
    emit({
      type: "route",
      sends: sends.map((item) => ({
        taskId: item.taskId,
        attempt: item.attempt,
        mode: item.mode,
      })),
    });
    return { failures: fresh };
  };

  const routeAfterSettle = (state: State) => {
    const dispositions = classify(board(state), policy);
    const runs = dispositions.filter((item) => item.status === "run" && item.assignment);
    if (runs.length > 0) {
      return runs.map((item) => new Send("worker", item.assignment!));
    }
    const accepted = dispositions.filter((item) => item.status === "accepted");
    const unfinished = dispositions.some((item) => item.status === "open");
    if (unfinished || accepted.length === 0) return "abort";
    return "synthesize";
  };

  const synthesize = async (state: State) => {
    emit({ type: "stage", stage: "synthesize" });
    const dispositions = classify(board(state), policy);
    const accepted = dispositions.filter((item) => item.status === "accepted");
    const sections = accepted.map((item) => {
      const output = [...state.outputs]
        .reverse()
        .find((candidate) => candidate.taskId === item.task.id && candidate.status === "ok");
      return { title: item.task.title, content: output?.content ?? "" };
    });
    const unresolved = dispositions
      .filter((item) => item.status === "dead" || item.status === "blocked")
      .map((item) => item.failure?.message ?? item.task.title);
    const partial = unresolved.length > 0;
    let answer: string;
    try {
      answer = await model.complete(
        SYNTHESIZE_SYSTEM,
        JSON.stringify({ request: state.request, sections, unresolved }),
      );
    } catch {
      answer = sections.map((section) => `## ${section.title}\n\n${section.content}`).join("\n\n");
      if (unresolved.length > 0) {
        answer += `\n\n## Unresolved\n\n${unresolved.map((item) => `- ${item}`).join("\n")}`;
      }
    }
    const outcome: Outcome = partial ? "partial" : "completed";
    emit({ type: "final", outcome, answer });
    return { finalAnswer: answer, outcome };
  };

  const abort = (state: State) => {
    emit({ type: "stage", stage: "abort" });
    const reason = state.planError
      ? `The planner stopped after ${state.planAttempts} attempts. ${state.planError}`
      : "No accepted work was left to synthesize. The failure ledger has the retries, rejections, and blocked tasks.";
    const answer = `The pipeline aborted.\n\n${reason}`;
    emit({ type: "final", outcome: "aborted", answer });
    return { finalAnswer: answer, outcome: "aborted" as const };
  };

  return new StateGraph(PipelineState)
    .addNode("plan", plan)
    .addNode("worker", worker)
    .addNode("judge", judge)
    .addNode("settle", settle)
    .addNode("synthesize", synthesize)
    .addNode("abort", abort)
    .addEdge(START, "plan")
    .addConditionalEdges("plan", routeAfterPlan)
    .addEdge("worker", "judge")
    .addEdge("judge", "settle")
    .addConditionalEdges("settle", routeAfterSettle)
    .addEdge("synthesize", END)
    .addEdge("abort", END)
    .compile();
}

export async function runPipeline(deps: PipelineDeps & { request: string }) {
  const graph = buildPipeline(deps);
  return graph.invoke(
    { request: deps.request },
    { recursionLimit: 40 },
  );
}
