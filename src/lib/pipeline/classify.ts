import type {
  Assignment,
  FailureRecord,
  Judgment,
  Policy,
  Task,
  WorkerOutput,
} from "./types";

export interface BoardState {
  request: string;
  tasks: Task[];
  outputs: WorkerOutput[];
  judgments: Judgment[];
  failures: FailureRecord[];
}

export interface Disposition {
  task: Task;
  status: "run" | "accepted" | "dead" | "blocked" | "open";
  assignment?: Assignment;
  failure?: FailureRecord;
}

export function latestOutput(outputs: WorkerOutput[], taskId: string): WorkerOutput | undefined {
  return outputs
    .filter((output) => output.taskId === taskId)
    .reduce<WorkerOutput | undefined>((latest, output) => {
      if (!latest || output.attempt > latest.attempt) return output;
      return latest;
    }, undefined);
}

export function judgmentFor(
  judgments: Judgment[],
  taskId: string,
  attempt: number,
): Judgment | undefined {
  return judgments.find((item) => item.taskId === taskId && item.attempt === attempt);
}

export function classify(state: BoardState, policy: Policy): Disposition[] {
  const byId = new Map<string, Disposition>();
  const pending = [...state.tasks];
  let guard = 0;

  while (pending.length > 0 && guard < state.tasks.length + 2) {
    guard += 1;
    const index = pending.findIndex((task) => task.dependsOn.every((dep) => byId.has(dep)));
    if (index < 0) {
      for (const task of pending) {
        byId.set(task.id, {
          task,
          status: "dead",
          failure: failureFor(task, {
            id: `dead-${task.id}`,
            stage: "dependency",
            attempt: 0,
            kind: "unresolved_dependency",
            message: `${task.title} could not be scheduled.`,
            recovery: "dead_letter",
            injected: false,
          }),
        });
      }
      break;
    }

    const task = pending.splice(index, 1)[0];
    const deps = task.dependsOn.map((id) => byId.get(id)!);
    const blockedBy = deps.filter((dep) => dep.status === "dead" || dep.status === "blocked");
    if (blockedBy.length > 0) {
      const names = blockedBy.map((dep) => dep.task.title).join(", ");
      byId.set(task.id, {
        task,
        status: "blocked",
        failure: failureFor(task, {
          id: `block-${task.id}`,
          stage: "dependency",
          attempt: 0,
          kind: "upstream_failed",
          message: `${task.title} is blocked because ${names} did not clear.`,
          recovery: "block",
          injected: false,
        }),
      });
      continue;
    }

    if (deps.some((dep) => dep.status !== "accepted")) {
      byId.set(task.id, { task, status: "open" });
      continue;
    }

    const latest = latestOutput(state.outputs, task.id);
    if (!latest) {
      byId.set(task.id, {
        task,
        status: "run",
        assignment: assignment(state.request, task, 1, "first", "", ""),
      });
      continue;
    }

    if (latest.status === "error") {
      if (latest.attempt < policy.maxWorkerAttempts) {
        byId.set(task.id, {
          task,
          status: "run",
          assignment: assignment(state.request, task, latest.attempt + 1, "retry", "", ""),
        });
      } else {
        byId.set(task.id, {
          task,
          status: "dead",
          failure: failureFor(task, {
            id: `dead-${task.id}`,
            stage: "worker",
            attempt: latest.attempt,
            kind: latest.errorKind ?? "exception",
            message: `${task.title} failed on attempt ${latest.attempt} and has no attempts left. ${latest.errorMessage ?? ""}`.trim(),
            recovery: "dead_letter",
            injected: latest.injected,
          }),
        });
      }
      continue;
    }

    const judgment = judgmentFor(state.judgments, task.id, latest.attempt);
    if (!judgment) {
      byId.set(task.id, { task, status: "open" });
      continue;
    }

    if (judgment.verdict === "accept") {
      byId.set(task.id, { task, status: "accepted" });
      continue;
    }

    if (latest.attempt < policy.maxWorkerAttempts) {
      byId.set(task.id, {
        task,
        status: "run",
        assignment: assignment(
          state.request,
          task,
          latest.attempt + 1,
          "revise",
          judgment.critique,
          latest.content,
        ),
      });
    } else {
      byId.set(task.id, {
        task,
        status: "dead",
        failure: failureFor(task, {
          id: `dead-${task.id}`,
          stage: "judge",
          attempt: latest.attempt,
          kind: "rejected",
          message: `${task.title} was rejected on the last attempt. ${judgment.critique}`,
          recovery: "dead_letter",
          injected: judgment.injected,
        }),
      });
    }
  }

  return state.tasks.map((task) => byId.get(task.id)!).filter(Boolean);
}

function assignment(
  request: string,
  task: Task,
  attempt: number,
  mode: Assignment["mode"],
  critique: string,
  priorContent: string,
): Assignment {
  return {
    request,
    taskId: task.id,
    role: task.role,
    title: task.title,
    brief: task.brief,
    success: task.success,
    attempt,
    mode,
    critique,
    priorContent,
  };
}

function failureFor(
  task: Task,
  fields: Omit<FailureRecord, "taskId">,
): FailureRecord {
  return { ...fields, taskId: task.id };
}

export function alreadyRecorded(failures: FailureRecord[], failure: FailureRecord): boolean {
  return failures.some(
    (existing) => existing.taskId === failure.taskId && existing.recovery === failure.recovery,
  );
}
