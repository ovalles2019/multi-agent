export const ROLES = ["frame", "survey", "stress", "recommend"] as const;

export type Role = (typeof ROLES)[number];

export type RunMode = "first" | "retry" | "revise";

export type Recovery =
  | "replan"
  | "retry"
  | "revise"
  | "block"
  | "abort"
  | "dead_letter";

export interface Task {
  id: string;
  role: Role;
  title: string;
  brief: string;
  success: string;
  dependsOn: string[];
}

export interface Assignment {
  request: string;
  taskId: string;
  role: Role;
  title: string;
  brief: string;
  success: string;
  attempt: number;
  mode: RunMode;
  critique: string;
  priorContent: string;
}

export interface WorkerOutput {
  taskId: string;
  attempt: number;
  mode: RunMode;
  status: "ok" | "error";
  content: string;
  errorKind?: "timeout" | "empty" | "exception";
  errorMessage?: string;
  injected: boolean;
  startedAt: number;
  finishedAt: number;
}

export interface Judgment {
  taskId: string;
  attempt: number;
  verdict: "accept" | "revise";
  score: number;
  critique: string;
  injected: boolean;
}

export interface FailureRecord {
  id: string;
  taskId: string | null;
  stage: "plan" | "worker" | "judge" | "dependency";
  attempt: number;
  kind: string;
  message: string;
  recovery: Recovery;
  injected: boolean;
}

export type Outcome = "" | "completed" | "partial" | "aborted";

export interface Policy {
  maxPlanAttempts: number;
  maxWorkerAttempts: number;
  judgeMinScore: number;
  injectFaults: boolean;
  paceMs: number;
}

export const DEFAULT_POLICY: Policy = {
  maxPlanAttempts: 2,
  maxWorkerAttempts: 2,
  judgeMinScore: 0.72,
  injectFaults: true,
  paceMs: 420,
};

export type RunEvent =
  | {
      type: "meta";
      model: "sample" | "live";
      label: string;
      note: string;
    }
  | { type: "stage"; stage: "plan" | "parallel" | "judge" | "failures" | "synthesize" | "abort" }
  | { type: "plan"; attempt: number; note: string; tasks: Task[] }
  | { type: "worker_started"; assignment: Assignment }
  | { type: "worker_finished"; output: WorkerOutput }
  | { type: "judgment"; judgment: Judgment }
  | { type: "failure"; failure: FailureRecord }
  | {
      type: "route";
      sends: { taskId: string; attempt: number; mode: RunMode }[];
    }
  | { type: "final"; outcome: Exclude<Outcome, "">; answer: string }
  | { type: "error"; message: string }
  | { type: "done" };
