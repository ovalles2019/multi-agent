"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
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
import { Scale, Split, TriangleAlert, Waypoints } from "lucide-react";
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
        headers: { "Content-Type": "application/json" },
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
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-8 sm:px-6 sm:py-12">
      <header className="flex flex-col gap-6 border-b border-border pb-8 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <p className="font-mono text-xs tracking-[0.22em] text-primary uppercase">
            LangGraph pipeline
          </p>
          <h1 className="mt-2 font-serif text-5xl leading-none text-foreground sm:text-6xl">
            Quorum
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-muted-foreground">
            One graph, four jobs. A planner splits the decision, workers run side by side,
            a judge accepts or sends work back, and failures retry, revise, block, or stop.
          </p>
        </div>
        <StageRail stage={started ? view.stage : null} />
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Card className="lg:sticky lg:top-6">
          <CardHeader>
            <CardTitle className="font-serif text-2xl">The decision</CardTitle>
            <CardDescription>
              Quorum plans four tasks: two start together, then a stress test, then a recommendation.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              {EXAMPLES.map((example) => (
                <Button
                  key={example.label}
                  type="button"
                  variant={request === example.request ? "secondary" : "outline"}
                  size="sm"
                  disabled={view.status === "running"}
                  onClick={() => {
                    if (example.request === request) return;
                    setRequest(example.request);
                    if (view.status !== "running") setView(INITIAL);
                  }}
                >
                  {example.label}
                </Button>
              ))}
            </div>
            <label className="flex flex-col gap-2 text-sm" htmlFor="decision">
              <span className="text-muted-foreground">What should the panel decide?</span>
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
                className="min-h-40 text-sm leading-relaxed"
              />
            </label>
            <label className="flex items-start gap-3 text-sm">
              <Switch
                checked={injectFaults}
                onCheckedChange={setInjectFaults}
                disabled={view.status === "running"}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">Inject faults</span>
                <span className="text-muted-foreground">
                  The survey worker times out once, and the first stress draft fails the judge.
                  Both are scheduled so the recovery path is visible. Turn this off for a clean run.
                </span>
              </span>
            </label>
            <Button
              type="button"
              size="lg"
              className="w-full"
              disabled={view.status === "running" || request.trim().length < 12}
              onClick={() => void run()}
            >
              {view.status === "running" ? "Pipeline running" : "Run the pipeline"}
            </Button>
            {view.note ? <p className="text-xs leading-relaxed text-muted-foreground">{view.note}</p> : null}
            {view.modelLabel ? (
              <Badge variant="outline" className="w-fit">
                {view.modelLabel}
              </Badge>
            ) : null}
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
          {!started ? <IdleBrief /> : null}
          {view.error ? (
            <p className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">
              {view.error}
            </p>
          ) : null}
          {view.tasks.length > 0 ? (
            <section className="flex flex-col gap-3" aria-live="polite">
              <SectionTitle icon={Waypoints} title="Plan" detail={view.planNote} />
              <div className="grid gap-3 sm:grid-cols-2">
                {view.tasks.map((task, index) => (
                  <Card key={task.id} size="sm">
                    <CardHeader>
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="outline">{task.role}</Badge>
                        <span className="font-mono text-xs text-muted-foreground">0{index + 1}</span>
                      </div>
                      <CardTitle className="text-base">{task.title}</CardTitle>
                      <CardDescription>{task.brief}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <p className="text-xs text-muted-foreground">
                        {task.dependsOn.length === 0
                          ? "Starts immediately, in parallel with the other free task."
                          : `Waits on ${task.dependsOn.join(" and ")}.`}
                      </p>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </section>
          ) : null}

          {lanes.length > 0 ? (
            <section className="flex flex-col gap-3">
              <SectionTitle
                icon={Split}
                title="Parallel"
                detail="Ready workers share one super-step. A dependent worker is not sent until the judge accepts what it needs."
              />
              <div className="grid gap-3 xl:grid-cols-2">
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
            <section className="flex flex-col gap-3">
              <SectionTitle
                icon={Scale}
                title="Judge"
                detail="A draft is accepted at 0.72. Below that, it goes back with a critique if an attempt remains."
              />
              <div className="flex flex-col gap-2">
                {view.judgments.map((judgment) => {
                  const task = view.tasks.find((item) => item.id === judgment.taskId);
                  return (
                    <div
                      key={`${judgment.taskId}-${judgment.attempt}`}
                      className="grid gap-2 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 sm:grid-cols-[minmax(0,1fr)_8rem]"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{task?.title ?? judgment.taskId}</span>
                          <Badge variant={judgment.verdict === "accept" ? "secondary" : "destructive"}>
                            {judgment.verdict === "accept" ? "Accept" : "Revise"}
                          </Badge>
                          <span className="font-mono text-xs text-muted-foreground">
                            attempt {judgment.attempt}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">{judgment.critique}</p>
                      </div>
                      <div className="flex items-center gap-2 sm:flex-col sm:items-end">
                        <span className="font-mono text-sm">{judgment.score.toFixed(2)}</span>
                        <span className="h-1.5 w-full overflow-hidden rounded-full bg-muted sm:w-24">
                          <span
                            className={cn(
                              "block h-full rounded-full",
                              judgment.verdict === "accept" ? "bg-pass" : "bg-fail",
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
            <section className="flex flex-col gap-3">
              <SectionTitle
                icon={TriangleAlert}
                title="Failures"
                detail="Every miss is a record: what broke, and the recovery the graph chose."
              />
              {view.failures.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                  No failures. Every draft cleared on the first attempt.
                </p>
              ) : (
                <ol className="flex flex-col gap-2">
                  {view.failures.map((failure, index) => (
                    <li
                      key={failure.id}
                      className="grid gap-2 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 sm:grid-cols-[2rem_minmax(0,1fr)_auto]"
                    >
                      <span className="font-mono text-xs text-muted-foreground">{index + 1}</span>
                      <div>
                        <p className="text-sm leading-relaxed">{failure.message}</p>
                        <p className="mt-1 font-mono text-[11px] tracking-wide text-muted-foreground uppercase">
                          {failure.stage} · {failure.kind}
                          {failure.injected ? " · injected" : ""}
                        </p>
                      </div>
                      <Badge variant="outline" className="h-fit w-fit">
                        {RECOVERY[failure.recovery]}
                      </Badge>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ) : null}

          {view.answer ? (
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-serif text-3xl">Answer</h2>
                <OutcomeBadge outcome={view.outcome} />
              </div>
              <div className="rounded-2xl bg-paper px-5 py-6 text-ink shadow-[0_20px_60px_-30px_rgba(0,0,0,0.7)] sm:px-8 sm:py-8">
                <Markdown text={view.answer} className="flex flex-col gap-4 text-[15px]" />
              </div>
            </section>
          ) : null}
        </div>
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
    <ol className="grid grid-cols-4 gap-2 sm:w-80">
      {items.map((item, index) => {
        const active = stage === item.id || (item.id === "failures" && stage === "abort");
        return (
          <li key={item.id} className="flex flex-col gap-1">
            <span
              className={cn(
                "h-1 rounded-full bg-border",
                active && "bg-primary",
                stage && !active && "bg-primary/40",
              )}
            />
            <span className={cn("font-mono text-[10px] tracking-wide uppercase", active ? "text-primary" : "text-muted-foreground")}>
              0{index + 1} {item.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function SectionTitle({
  icon: Icon,
  title,
  detail,
}: {
  icon: typeof Waypoints;
  title: string;
  detail: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="flex items-center gap-2 font-serif text-3xl">
        <Icon className="size-5 text-primary" aria-hidden />
        {title}
      </h2>
      {detail ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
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
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{task.title}</CardTitle>
          <Badge
            variant={label === "Failed" || label === "Blocked" ? "destructive" : "outline"}
            className={cn(label === "Accepted" && "border-pass/40 text-pass")}
          >
            {label}
          </Badge>
        </div>
        <CardDescription>
          {running
            ? `Attempt ${running.attempt}`
            : output
              ? `Attempt ${output.attempt}${output.injected ? " · injected fault" : ""}`
              : task.dependsOn.length
                ? `Waiting on ${task.dependsOn.join(" and ")}`
                : "Not sent yet"}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {output?.status === "error" ? (
          <p className="text-sm text-fail">{output.errorMessage}</p>
        ) : output?.content ? (
          <Markdown text={output.content} className="flex flex-col gap-3 text-sm" />
        ) : (
          <p className="text-sm text-muted-foreground">
            {label === "Running" || label === "Retrying" || label === "Revising"
              ? "Writing."
              : "This lane is quiet."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  if (outcome === "completed") return <Badge variant="secondary">Completed</Badge>;
  if (outcome === "partial") return <Badge variant="outline">Partial</Badge>;
  if (outcome === "aborted") return <Badge variant="destructive">Aborted</Badge>;
  return null;
}

function IdleBrief() {
  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-dashed border-border px-5 py-6">
      <h2 className="font-serif text-3xl">How a run moves</h2>
      <ol className="grid gap-4 sm:grid-cols-2">
        <BriefStep n="01" title="Plan" body="The planner returns four tasks with roles and dependencies. A bad plan is attempted once more, then the run aborts." />
        <BriefStep n="02" title="Parallel" body="Frame and survey are Sent together. Stress waits for survey. Recommend waits for frame and stress." />
        <BriefStep n="03" title="Judge" body="Each finished draft is scored against its success criteria. Under 0.72, the worker gets the critique and one more attempt." />
        <BriefStep n="04" title="Failures" body="Timeouts retry. Rejected drafts revise. A dead task blocks whatever was waiting on it. If nothing was accepted, the run stops." />
      </ol>
      <Separator />
      <p className="text-sm leading-relaxed text-muted-foreground">
        The graph is a LangGraph StateGraph. Workers are a conditional edge that returns one
        Send per ready task, and their writes merge through a reducer. One worker catching an
        error records it. It does not tear down the others in that super-step.
      </p>
    </div>
  );
}

function BriefStep({ n, title, body }: { n: string; title: string; body: string }) {
  return (
    <li className="flex flex-col gap-1">
      <span className="font-mono text-[11px] text-primary">{n}</span>
      <span className="font-medium">{title}</span>
      <span className="text-sm leading-relaxed text-muted-foreground">{body}</span>
    </li>
  );
}
