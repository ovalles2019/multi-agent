"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/components/markdown";
import type {
  FailureRecord,
  Judgment,
  Outcome,
  Recovery,
  RunEvent,
  RunMode,
  Task,
  WorkerOutput,
} from "@/lib/pipeline/types";
import { cn } from "cn";
import { useMemo, useState } from "react";

const EXAMPLES = [
  {
    label: "Rate limiting",
    request:
      "A small team is about to ship a public API. Compare token bucket, fixed window, and a gateway-managed limiter, and recommend one they can operate without a dedicated platform group.",
  },
  {
    label: "Postgres migration",
    request:
      "Plan a weekend cutover from a single Postgres 14 primary to Postgres 16. The database is about 180 GB and the app can take a short read-only window. The rollback has to be real.",
  },
  {
    label: "Daily digest",
    request:
      "We send a daily product digest to 40,000 accounts. Should this be a cron job or a queue, and what fails first when the mail provider slows down?",
  },
];

const RECOVERY: Record<Recovery, string> = {
  replan: "Plan again",
  retry: "Retry the worker",
  revise: "Send it back",
  block: "Block dependents",
  abort: "Stop the run",
  dead_letter: "Stop retrying",
};

type StageName = Extract<RunEvent, { type: "stage" }>["stage"];

interface View {
  status: "idle" | "running" | "done" | "error";
  stage: StageName;
  modelLabel: string;
  note: string;
  planNote: string;
  tasks: Task[];
  outputs: WorkerOutput[];
  judgments: Judgment[];
  failures: FailureRecord[];
  running: { taskId: string; attempt: number; mode: RunMode }[];
  answer: string;
  outcome: Outcome;
  error: string;
}

const INITIAL: View = {
  status: "idle",
  stage: "plan",
  modelLabel: "",
  note: "",
  planNote: "",
  tasks: [],
  outputs: [],
  judgments: [],
  failures: [],
  running: [],
  answer: "",
  outcome: "",
  error: "",
};

function apply(state: View, event: RunEvent): View {
  switch (event.type) {
    case "meta":
      return { ...state, modelLabel: event.label, note: event.note };
    case "stage":
      return { ...state, stage: event.stage };
    case "plan":
      return { ...state, planNote: event.note, tasks: event.tasks };
    case "worker_started":
      return {
        ...state,
        running: [
          ...state.running.filter((item) => item.taskId !== event.assignment.taskId),
          {
            taskId: event.assignment.taskId,
            attempt: event.assignment.attempt,
            mode: event.assignment.mode,
          },
        ],
      };
    case "worker_finished":
      return {
        ...state,
        running: state.running.filter((item) => item.taskId !== event.output.taskId),
        outputs: [...state.outputs.filter((item) => item !== event.output), event.output],
      };
    case "judgment":
      return { ...state, judgments: [...state.judgments, event.judgment] };
    case "failure":
      if (state.failures.some((item) => item.id === event.failure.id)) return state;
      return { ...state, failures: [...state.failures, event.failure] };
    case "final":
      return { ...state, answer: event.answer, outcome: event.outcome };
    case "error":
      return { ...state, status: "error", error: event.message };
    case "done":
      return { ...state, status: state.status === "error" ? "error" : "done", running: [] };
    default:
      return state;
  }
}

async function readRun(
  response: Response,
  onEvent: (event: RunEvent) => void,
) {
  if (!response.body) throw new Error("The run returned no stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const chunk of chunks) {
      const line = chunk.split("\n").find((item) => item.startsWith("data: "));
      if (!line) continue;
      onEvent(JSON.parse(line.slice(6)) as RunEvent);
    }
  }
}

function latestOutput(outputs: WorkerOutput[], taskId: string) {
  return outputs
    .filter((output) => output.taskId === taskId)
    .reduce<WorkerOutput | undefined>((latest, output) => {
      if (!latest || output.attempt > latest.attempt) return output;
      return latest;
    }, undefined);
}

export function PipelineConsole() {
  const [request, setRequest] = useState(EXAMPLES[0].request);
  const [injectFaults, setInjectFaults] = useState(true);
  const [view, setView] = useState<View>(INITIAL);

  const started = view.status !== "idle";

  const lanes = useMemo(() => {
    return view.tasks.map((task) => {
      const output = latestOutput(view.outputs, task.id);
      const judgment = output
        ? view.judgments.find(
            (item) => item.taskId === task.id && item.attempt === output.attempt,
          )
        : undefined;
      const running = view.running.find((item) => item.taskId === task.id);
      const blocked = view.failures.find(
        (item) => item.taskId === task.id && item.recovery === "block",
      );
      return { task, output, judgment, running, blocked };
    });
  }, [view]);

  async function run() {
    const text = request.trim();
    if (text.length < 12 || view.status === "running") return;
    setView({ ...INITIAL, status: "running" });
    try {
      const response = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Quorum-Request": "1" },
        body: JSON.stringify({ request: text, injectFaults }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        setView((current) => ({
          ...current,
          status: "error",
          error: payload?.error ?? "The run could not start.",
        }));
        return;
      }
      await readRun(response, (event) => {
        setView((current) => apply(current, event));
      });
      setView((current) =>
        current.status === "running" ? { ...current, status: "done", running: [] } : current,
      );
    } catch {
      setView((current) => ({
        ...current,
        status: "error",
        error: "The connection dropped before the pipeline finished.",
      }));
    }
  }

  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-20 border-b border-black/5 bg-[#f5f5f7]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-12 max-w-5xl items-center justify-between px-5">
          <span className="text-[15px] font-semibold tracking-[-0.01em]">Quorum</span>
          <StageRail stage={started ? view.stage : null} />
        </div>
      </header>

      <section className="mx-auto max-w-3xl px-5 pt-16 text-center sm:pt-24">
        <p className="text-[13px] font-medium text-[#6e6e73]">LangGraph</p>
        <h1 className="mt-3 text-[44px] leading-[1.05] font-semibold tracking-[-0.035em] text-[#1d1d1f] sm:text-[68px]">
          Four agents.
          <br />
          One decision.
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-[19px] leading-snug text-[#6e6e73] sm:text-[21px]">
          Plan the work. Run what can run together. Judge every draft. Recover when something fails.
        </p>
      </section>

      <section className="mx-auto mt-12 w-full max-w-3xl px-5">
        <div className="rounded-[28px] bg-white px-5 py-6 shadow-[0_12px_40px_rgba(0,0,0,0.06)] sm:px-8 sm:py-8">
          <div className="flex flex-wrap justify-center gap-2">
            {EXAMPLES.map((example) => {
              const selected = request === example.request;
              return (
                <Button
                  key={example.label}
                  type="button"
                  variant={selected ? "default" : "outline"}
                  size="sm"
                  disabled={view.status === "running"}
                  className={cn(
                    "h-8 rounded-full px-3.5 text-[13px] font-normal",
                    selected
                      ? "bg-[#1d1d1f] text-white hover:bg-[#1d1d1f]"
                      : "border-black/10 bg-white text-[#1d1d1f] hover:bg-[#f5f5f7]",
                  )}
                  onClick={() => {
                    if (example.request === request) return;
                    setRequest(example.request);
                    if (view.status !== "running") setView(INITIAL);
                  }}
                >
                  {example.label}
                </Button>
              );
            })}
          </div>
          <label className="mt-6 flex flex-col gap-2 text-left" htmlFor="decision">
            <span className="text-[13px] font-medium text-[#6e6e73]">The decision</span>
            <Textarea
              id="decision"
              value={request}
              onChange={(event) => {
                const next = event.target.value;
                setRequest(next);
                if ((view.status === "done" || view.status === "error") && next !== request) {
                  setView(INITIAL);
                }
              }}
              disabled={view.status === "running"}
              className="min-h-36 rounded-2xl border-black/10 bg-[#f5f5f7] px-4 py-3 text-[16px] leading-relaxed text-[#1d1d1f] shadow-none"
            />
          </label>
          <div className="mt-5 flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex items-start gap-3 text-left text-[14px]">
              <Switch
                checked={injectFaults}
                onCheckedChange={setInjectFaults}
                disabled={view.status === "running"}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-[#1d1d1f]">Show recovery</span>
                <span className="text-[#6e6e73]">
                  One timeout and one rejected draft, so the retry and the revision are visible.
                </span>
              </span>
            </label>
            <Button
              type="button"
              size="lg"
              className="h-11 shrink-0 rounded-full bg-[#0071e3] px-6 text-[17px] font-normal text-white hover:bg-[#0077ed]"
              disabled={view.status === "running" || request.trim().length < 12}
              onClick={() => void run()}
            >
              {view.status === "running" ? "Running" : "Run"}
            </Button>
          </div>
          {view.note ? (
            <p className="mt-5 text-center text-[13px] text-[#6e6e73]">
              {view.note}
              {view.modelLabel ? ` · ${view.modelLabel}` : ""}
            </p>
          ) : null}
        </div>
      </section>

      <div className="mx-auto flex w-full max-w-5xl flex-col gap-20 px-5 pt-20 pb-24">
        {!started ? <IdleBrief /> : null}
        {view.error ? (
          <p
            className="rounded-2xl bg-white px-5 py-4 text-[15px] text-[#ff3b30] shadow-[0_8px_30px_rgba(0,0,0,0.04)]"
            role="alert"
          >
            {view.error}
          </p>
        ) : null}

        {view.tasks.length > 0 ? (
          <section className="flex flex-col gap-8" aria-live="polite">
            <SectionTitle title="Plan." detail={view.planNote} />
            <div className="grid items-start gap-4 sm:grid-cols-2">
              {view.tasks.map((task, index) => (
                <article key={task.id} className="rounded-[24px] bg-white p-6 shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
                  <div className="flex items-center justify-between text-[13px] text-[#6e6e73]">
                    <span className="capitalize">{task.role}</span>
                    <span>0{index + 1}</span>
                  </div>
                  <h3 className="mt-3 text-[22px] leading-tight font-semibold tracking-[-0.02em]">
                    {task.title}
                  </h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-[#6e6e73]">{task.brief}</p>
                  <p className="mt-4 text-[13px] text-[#6e6e73]">
                    {task.dependsOn.length === 0
                      ? "Starts immediately, beside the other free task."
                      : `Waits on ${task.dependsOn.join(" and ")}.`}
                  </p>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {lanes.length > 0 ? (
          <section className="flex flex-col gap-8">
            <SectionTitle
              title="Parallel."
              detail="Ready workers share one step. A dependent worker waits until the judge accepts what it needs."
            />
            <div className="grid items-start gap-4 lg:grid-cols-2">
              {lanes.map(({ task, output, judgment, running, blocked }) => (
                <WorkerCard
                  key={task.id}
                  task={task}
                  output={output}
                  judgment={judgment}
                  running={running}
                  blocked={Boolean(blocked)}
                />
              ))}
            </div>
          </section>
        ) : null}

        {view.judgments.length > 0 ? (
          <section className="flex flex-col gap-8">
            <SectionTitle
              title="Judge."
              detail="Accepted at 0.72. Below that, the draft goes back with a critique if an attempt remains."
            />
            <div className="overflow-hidden rounded-[24px] bg-white shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
              {view.judgments.map((judgment, index) => {
                const task = view.tasks.find((item) => item.id === judgment.taskId);
                return (
                  <div
                    key={`${judgment.taskId}-${judgment.attempt}`}
                    className={cn(
                      "grid gap-3 px-6 py-5 sm:grid-cols-[minmax(0,1fr)_7rem]",
                      index > 0 && "border-t border-black/5",
                    )}
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[17px] font-medium tracking-tight">
                          {task?.title ?? judgment.taskId}
                        </span>
                        <Badge
                          variant={judgment.verdict === "accept" ? "secondary" : "destructive"}
                          className="rounded-full font-normal"
                        >
                          {judgment.verdict === "accept" ? "Accept" : "Revise"}
                        </Badge>
                        <span className="text-[13px] text-[#6e6e73]">Attempt {judgment.attempt}</span>
                      </div>
                      <p className="mt-1 text-[15px] leading-relaxed text-[#6e6e73]">{judgment.critique}</p>
                    </div>
                    <div className="flex items-center gap-3 sm:flex-col sm:items-end">
                      <span className="text-[15px] tabular-nums">{judgment.score.toFixed(2)}</span>
                      <span className="h-1 w-full overflow-hidden rounded-full bg-[#e8e8ed] sm:w-24">
                        <span
                          className={cn(
                            "block h-full rounded-full",
                            judgment.verdict === "accept" ? "bg-[#34c759]" : "bg-[#ff3b30]",
                          )}
                          style={{ width: `${Math.round(judgment.score * 100)}%` }}
                        />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {view.tasks.length > 0 && (view.failures.length > 0 || view.status !== "running") ? (
          <section className="flex flex-col gap-8">
            <SectionTitle
              title="Failures."
              detail="Every miss is a record: what broke, and the recovery the graph chose."
            />
            {view.failures.length === 0 ? (
              <p className="rounded-[24px] bg-white px-6 py-8 text-[17px] text-[#6e6e73] shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
                No failures. Every draft cleared on the first attempt.
              </p>
            ) : (
              <ol className="overflow-hidden rounded-[24px] bg-white shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
                {view.failures.map((failure, index) => (
                  <li
                    key={failure.id}
                    className={cn(
                      "grid gap-3 px-6 py-5 sm:grid-cols-[2rem_minmax(0,1fr)_auto]",
                      index > 0 && "border-t border-black/5",
                    )}
                  >
                    <span className="text-[13px] text-[#6e6e73]">{index + 1}</span>
                    <div>
                      <p className="text-[15px] leading-relaxed">{failure.message}</p>
                      <p className="mt-1 text-[12px] text-[#6e6e73]">
                        {failure.stage} · {failure.kind}
                        {failure.injected ? " · injected" : ""}
                      </p>
                    </div>
                    <Badge variant="outline" className="h-fit w-fit rounded-full border-black/10 font-normal">
                      {RECOVERY[failure.recovery]}
                    </Badge>
                  </li>
                ))}
              </ol>
            )}
          </section>
        ) : null}

        {view.answer ? (
          <section className="flex flex-col gap-8">
            <div className="flex items-end justify-between gap-4">
              <h2 className="text-[40px] leading-none font-semibold tracking-[-0.03em] sm:text-[48px]">
                The answer.
              </h2>
              <OutcomeBadge outcome={view.outcome} />
            </div>
            <div className="rounded-[28px] bg-white px-6 py-8 text-[#1d1d1f] shadow-[0_12px_40px_rgba(0,0,0,0.06)] sm:px-10 sm:py-10">
              <Markdown text={view.answer} className="flex flex-col gap-4 text-[17px] leading-relaxed" />
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function StageRail({ stage }: { stage: StageName | null }) {
  const items = [
    { id: "plan", label: "Plan" },
    { id: "parallel", label: "Parallel" },
    { id: "judge", label: "Judge" },
    { id: "failures", label: "Failures" },
  ] as const;
  return (
    <ol className="flex items-center gap-3 text-[12px] sm:gap-4">
      {items.map((item) => {
        const active = stage === item.id || (item.id === "failures" && stage === "abort");
        return (
          <li key={item.id} className={cn(active ? "text-[#1d1d1f]" : "text-[#6e6e73]")}>
            {item.label}
          </li>
        );
      })}
    </ol>
  );
}

function SectionTitle({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="max-w-2xl">
      <h2 className="text-[40px] leading-none font-semibold tracking-[-0.03em] sm:text-[48px]">{title}</h2>
      {detail ? <p className="mt-3 text-[17px] leading-snug text-[#6e6e73]">{detail}</p> : null}
    </div>
  );
}

function WorkerCard({
  task,
  output,
  judgment,
  running,
  blocked,
}: {
  task: Task;
  output?: WorkerOutput;
  judgment?: Judgment;
  running?: { attempt: number; mode: RunMode };
  blocked: boolean;
}) {
  const label = running
    ? running.mode === "retry"
      ? "Retrying"
      : running.mode === "revise"
        ? "Revising"
        : "Running"
    : blocked
      ? "Blocked"
      : judgment?.verdict === "accept"
        ? "Accepted"
        : judgment?.verdict === "revise"
          ? "Revise"
          : output?.status === "error"
            ? "Failed"
            : "Waiting";

  return (
    <article className="min-w-0 rounded-[24px] bg-white p-6 shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[20px] leading-tight font-semibold tracking-[-0.02em]">{task.title}</h3>
        <Badge
          variant={label === "Failed" || label === "Blocked" ? "destructive" : "outline"}
          className={cn(
            "rounded-full border-black/10 font-normal",
            label === "Accepted" && "border-transparent bg-[#e8f8ec] text-[#248a3d]",
          )}
        >
          {label}
        </Badge>
      </div>
      <p className="mt-1 text-[13px] text-[#6e6e73]">
        {running
          ? `Attempt ${running.attempt}`
          : output
            ? `Attempt ${output.attempt}${output.injected ? " · injected fault" : ""}`
            : task.dependsOn.length
              ? `Waiting on ${task.dependsOn.join(" and ")}`
              : "Not sent yet"}
      </p>
      <div className="mt-4">
        {output?.status === "error" ? (
          <p className="text-[15px] text-[#ff3b30]">{output.errorMessage}</p>
        ) : output?.content ? (
          <Markdown text={output.content} className="flex flex-col gap-3 text-[15px] leading-relaxed" />
        ) : (
          <p className="text-[15px] text-[#6e6e73]">
            {label === "Running" || label === "Retrying" || label === "Revising"
              ? "Writing."
              : "This lane is quiet."}
          </p>
        )}
      </div>
    </article>
  );
}

function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  if (outcome === "completed") {
    return <Badge className="rounded-full bg-[#e8f8ec] font-normal text-[#248a3d]">Completed</Badge>;
  }
  if (outcome === "partial") {
    return (
      <Badge variant="outline" className="rounded-full border-black/10 font-normal">
        Partial
      </Badge>
    );
  }
  if (outcome === "aborted") return <Badge variant="destructive" className="rounded-full font-normal">Aborted</Badge>;
  return null;
}

function IdleBrief() {
  return (
    <section className="flex flex-col gap-8">
      <h2 className="text-[40px] leading-none font-semibold tracking-[-0.03em] sm:text-[48px]">
        How a run moves.
      </h2>
      <ol className="grid gap-4 sm:grid-cols-2">
        <BriefStep
          title="Plan"
          body="Four tasks, with roles and dependencies. A bad plan is attempted once more, then the run stops."
        />
        <BriefStep
          title="Parallel"
          body="Frame and survey start together. Stress waits for survey. Recommend waits for both."
        />
        <BriefStep
          title="Judge"
          body="Each draft is scored against its own criteria. Under 0.72, it goes back once with a critique."
        />
        <BriefStep
          title="Failures"
          body="Timeouts retry. Rejected drafts revise. A dead task blocks whatever was waiting on it."
        />
      </ol>
    </section>
  );
}

function BriefStep({ title, body }: { title: string; body: string }) {
  return (
    <li className="rounded-[24px] bg-white p-6 shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
      <span className="text-[22px] font-semibold tracking-[-0.02em]">{title}</span>
      <p className="mt-2 text-[15px] leading-relaxed text-[#6e6e73]">{body}</p>
    </li>
  );
}
