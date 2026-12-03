import { structuralProblems } from "./rubric";
import type { Role, Task } from "./types";

export interface LanguageModel {
  id: string;
  label: string;
  mode: "sample" | "live";
  complete(system: string, user: string): Promise<string>;
}

type Scenario = "limit" | "migrate" | "digest" | "generic";

interface WorkerInput {
  request: string;
  role: Role;
  title: string;
  brief: string;
  success: string;
  attempt: number;
  mode: string;
  critique: string;
  priorContent: string;
}

function scenarioOf(request: string): Scenario {
  const text = request.toLowerCase();
  if (text.includes("rate limit") || text.includes("token bucket") || text.includes("limiter")) {
    return "limit";
  }
  if (text.includes("postgres") || text.includes("cutover")) return "migrate";
  if (text.includes("digest") || (text.includes("cron") && text.includes("queue"))) return "digest";
  return "generic";
}

function planTasks(scenario: Scenario): { note: string; tasks: Task[] } {
  const shared = {
    frame: {
      id: "frame",
      role: "frame" as const,
      dependsOn: [],
      success: "Names the constraints and what done means.",
    },
    survey: {
      id: "survey",
      role: "survey" as const,
      dependsOn: [],
      success: "Compares the options and names a tradeoff for each.",
    },
    stress: {
      id: "stress",
      role: "stress" as const,
      dependsOn: ["survey"],
      success: "Includes an Evidence section with a failure mode and a rollback.",
    },
    recommend: {
      id: "recommend",
      role: "recommend" as const,
      dependsOn: ["frame", "stress"],
      success: "Starts with a Decision line and names the first step.",
    },
  };

  if (scenario === "limit") {
    return {
      note: "Decide which limiter a small team can operate, then drill the outage it can cause.",
      tasks: [
        {
          ...shared.frame,
          title: "Constraints a small team cannot fake",
          brief: "Name who operates the limiter, what public traffic will do, and what done means.",
        },
        {
          ...shared.survey,
          title: "Token bucket, fixed window, or a managed gateway",
          brief: "Compare the three limiters a public API team actually chooses between.",
        },
        {
          ...shared.stress,
          title: "When the limiter becomes the outage",
          brief: "Find the failure that turns the limiter into the reason requests stall, and the rollback.",
        },
        {
          ...shared.recommend,
          title: "What to ship before the API is public",
          brief: "Pick one limiter and the first afternoon of work.",
        },
      ],
    };
  }

  if (scenario === "migrate") {
    return {
      note: "Pick a Postgres 14 to 16 cutover that fits a short read-only window and can be undone.",
      tasks: [
        {
          ...shared.frame,
          title: "The window and the rollback rule",
          brief: "State the size, the read-only window, and what must still be true after the app writes to 16.",
        },
        {
          ...shared.survey,
          title: "Dump, logical replication, or pg_upgrade",
          brief: "Compare the three cutovers that can move about 180 GB.",
        },
        {
          ...shared.stress,
          title: "Where a short window actually fails",
          brief: "Name the divergence that survives a green rehearsal, and how to get back to 14.",
        },
        {
          ...shared.recommend,
          title: "The cutover to run",
          brief: "Choose the path and the first preparation step.",
        },
      ],
    };
  }

  if (scenario === "digest") {
    return {
      note: "Decide whether the daily digest is a cron that sends, or a cron that only enqueues.",
      tasks: [
        {
          ...shared.frame,
          title: "What the digest is allowed to lose",
          brief: "Name the volume, the failure the reader will notice, and what done means.",
        },
        {
          ...shared.survey,
          title: "A cron that sends, or a cron that enqueues",
          brief: "Compare running the send inside the schedule against a queue of send jobs.",
        },
        {
          ...shared.stress,
          title: "The mail provider slows down",
          brief: "Show what piles up, and how to stop without dropping the whole day.",
        },
        {
          ...shared.recommend,
          title: "How to schedule the digest",
          brief: "Pick the shape and the first thing to build.",
        },
      ],
    };
  }

  return {
    note: "Frame the decision, compare two real approaches, stress the reversible one, then choose.",
    tasks: [
      {
        ...shared.frame,
        title: "Constraints and what done means",
        brief: "Restate the decision and the constraints the other agents have to respect.",
      },
      {
        ...shared.survey,
        title: "Two ways to answer it",
        brief: "Compare a small reversible step with designing the full mechanism first.",
      },
      {
        ...shared.stress,
        title: "How the small step fails",
        brief: "Name the failure mode and a rollback that keeps the old path up.",
      },
      {
        ...shared.recommend,
        title: "The step to take",
        brief: "Choose, say who it is for, and name the first action.",
      },
    ],
  };
}

function writeWorker(input: WorkerInput): string {
  const scenario = scenarioOf(input.request);
  if (scenario === "limit") return limitWorker(input);
  if (scenario === "migrate") return migrateWorker(input);
  if (scenario === "digest") return digestWorker(input);
  return genericWorker(input);
}

function limitWorker(input: WorkerInput): string {
  if (input.role === "frame") {
    return `The decision is which limiter a small team can operate on a public API, not which algorithm is fairest on paper.

Constraints the rest of the panel has to respect:
- Nobody on this team is a platform group. The limiter has to be understandable by whoever is on call.
- The API will be scraped. A polite default will be hit on purpose.
- Limits have to change for one customer without a deploy.
- Done means one limiter, one place the numbers live, and a way to watch it before it rejects traffic.`;
  }
  if (input.role === "survey") {
    return `**Token bucket.** Bursts are allowed up to a bucket, then the rate refills. This matches how real clients call APIs. Tradeoff: you operate the store behind the bucket, usually Redis, and its latency becomes request latency.

**Fixed window.** A counter resets on a clock boundary. It is a few lines and easy to explain. Tradeoff: a client can spend the whole budget at the end of one window and the start of the next, so the allowed rate briefly doubles, and customers feel the cliff.

**Gateway-managed limiter.** A hosted gateway or an edge proxy owns the algorithm and the dashboard. Tradeoff: the numbers live outside the app, local tests lie unless the gateway is stubbed, and a small team has taken on a product they do not staff.

Copying a large company's service mesh fails the staffing constraint, so it is not a candidate.`;
  }
  if (input.role === "stress") {
    return `## Evidence
Failure mode: Redis slows down and every public request waits on the limiter. The limiter is now the outage, and raising the limit does not help because the wait is the store, not the budget.
Rollback: ship the check in report-only mode. Requests are logged against the limit and still served. If error rate or p95 moves after you flip enforcement on, flip the flag back to report-only. That rollback is a config change, not a deploy, and it does not touch a schema.
A second, smaller failure: one legitimate import job shares the default budget with scrapers. Keep a per-key override so support can raise a single key without raising the global limit.`;
  }
  return `Decision: use a token bucket at the edge of the public API, backed by Redis, and enforce it only after a day of report-only traffic.
Who it is for: the small team that can already run Redis and cannot staff a gateway.
First step: add report-only middleware on the noisiest route. Log the key id, the limit, and whether the request would have been rejected. Do not reject anyone until that log has been quiet for a day.`;
}

function migrateWorker(input: WorkerInput): string {
  if (input.role === "frame") {
    return `The decision is how to move a single Postgres 14 primary, about 180 GB, to Postgres 16 over a weekend, with a short read-only window.

Constraints:
- Rollback has to exist after the application has started writing to 16. Keeping the 14 primary intact is part of the design, not a nice-to-have.
- The read-only window stays short. A restore that takes hours does not fit.
- One person may be the only one awake. The cutover steps have to be a checklist, not a meeting.
- Done means the app writes to 16, 14 can still be promoted, and someone has rehearsed the command that points the app back.`;
  }
  if (input.role === "survey") {
    return `**Dump and restore.** pg_dump into 16, then cut the app over. The story is easy to tell. Tradeoff: 180 GB plus index builds will not fit a short read-only window, and a failed restore leaves you starting over.

**Logical replication.** A 16 subscriber catches up while 14 still serves writes. The window is the time to pause writes, let replication drain, and move the connection string. Tradeoff: sequences, DDL, and large objects diverge quietly if they are not on a checklist.

**Replica plus pg_upgrade.** A physical replica is caught up, then upgraded in place. The upgrade itself is fast. Tradeoff: once 16 has taken writes, you cannot un-upgrade. Rollback is promoting the untouched 14 primary, which only works if you stopped writes first and did not let 16 become the only copy.`;
  }
  if (input.role === "stress") {
    return `## Evidence
Failure mode: logical replication looks caught up, the app is pointed at 16, and a sequence or a table that was created mid-week was never added to the publication. Writes succeed, and a slice of data is missing. The rehearsal on a small clone did not include that table.
Rollback: keep the 14 primary for 48 hours and do not drop it. The app connection string is a config change back to 14. That is safe only if 16 has not taken writes you are unwilling to lose, so the first hour on 16 stays read-only from the application's point of view except for a single canary writer. If the canary's row counts disagree, point the app back before opening general writes.
The rollback does not need a deploy if the connection string is already config.`;
  }
  return `Decision: use logical replication onto Postgres 16, with a short read-only drain, and keep the Postgres 14 primary untouched for 48 hours.
Who it is for: the person who will be awake for the cutover.
First step: create the publication on 14 and write the checklist of sequences, new tables, and large objects. Rehearse the drain on a restore of production, not on an empty database. Do not schedule the weekend until that rehearsal has a timed window.`;
}

function digestWorker(input: WorkerInput): string {
  if (input.role === "frame") {
    return `The decision is how to send a daily product digest to about 40,000 accounts.

Constraints:
- A late digest is acceptable. Two copies of the same digest are not.
- The mail provider will slow down. That has to become lag, not overlapping runs.
- One missed day should be visible and recoverable. It should not require a backfill script written that morning.
- Done means a single schedule, a way to pause sends, and a record of which accounts were handed to the provider.`;
  }
  if (input.role === "survey") {
    return `**Cron that sends.** One scheduled process walks the accounts and calls the provider. There is nothing else to operate. Tradeoff: if the provider slows down, the next morning's cron starts while the first is still running, and you send twice or you lock the job and then have no idea how far it got.

**Cron that enqueues.** The schedule inserts one send job per account, and a fixed pool of workers calls the provider. Tradeoff: you now run a queue. The gain is that provider slowness lengthens the queue instead of stacking crons, and pausing consumers stops the bleed without losing the list of who was still waiting.

A third option, sending from the web request that "schedules" the digest, ties delivery to a request timeout. It fails the volume constraint, so it is not a candidate.`;
  }
  if (input.role === "stress") {
    return `## Evidence
Failure mode: the provider starts taking 30 seconds per call. A cron that sends in-process is still running at the next midnight, takes the lock or doesn't, and either skips a day silently or double-sends the accounts it already finished.
Rollback: workers are the only thing that talk to the provider. Pause the consumers. Jobs already on the queue stay there, with the account id and the digest date, so resuming does not rebuild the audience. The schedule itself does not need to be turned off. That pause is a flag on the worker, not a deploy, and not a change to the cron.
If a bad digest was already handed to the provider, the queue cannot unsend it. The record of handed-off account ids is what support uses to apologize to a slice, not to the whole 40,000.`;
  }
  return `Decision: the cron only enqueues one job per account per digest date, and a small worker pool performs the sends.
Who it is for: the person who gets paged when the provider slows down, not a future messaging team.
First step: make the enqueue idempotent on account id plus digest date, and ship the worker paused. Run one digest date into the queue, inspect the count, then unpause. If the count is wrong, drop the queue. Nothing has been sent.`;
}

function genericWorker(input: WorkerInput): string {
  const topic = input.request.replace(/\s+/g, " ").trim();
  if (input.role === "frame") {
    return `The decision is: ${topic}

Constraints the other agents should treat as fixed:
- Reversibility beats completeness. Prefer a step that can be undone inside a day.
- One person has to operate the result. A design that needs a new on-call rotation does not qualify.
- Done means a named choice, the reason it won, and a first step someone can do without a meeting.

The other agents should not invent a platform, and should not recommend a tool the request did not ask anyone to run.`;
  }
  if (input.role === "survey") {
    return `Two ways to answer "${topic}":

**Smallest reversible step.** Change one path, keep the old path, and measure a real cycle. Tradeoff: the team can mistake the experiment for the destination, and learning is slow on purpose.

**Full design first.** Write the end state, the failure modes, and the owner before changing anything. Tradeoff: the spec goes stale if nobody is blocked on it, and it delays the first real signal.

Copying a larger organization's setup fails the constraint that one person has to operate this, so it is not a third candidate.`;
  }
  if (input.role === "stress") {
    return `## Evidence
Failure mode: the smallest step looks fine in a happy-path check, then fails when the real volume, the real permission boundary, or the real deadline shows up. If the old path was already removed, there is nothing to go back to.
Rollback: leave the previous path in place for one full cycle. Switching back is a flag, not a migration. If the new path errors, traffic returns to the old path and the loss is the time spent on the trial, not the data.
What would change this: evidence that the old path cannot legally or operationally stay up for that cycle. The rollback does not need a deploy if the flag is already config.`;
  }
  return `Decision: take the smallest reversible step on "${topic}", and keep the current path running until the new one has survived one real cycle.
Who it is for: the person who has to operate this next week.
First step: write the flag and the command that points traffic back, before writing the new path. If the rollback cannot be named, the work has not started.`;
}

function leadFor(scenario: Scenario, partial: boolean, request: string): string {
  const decision = request.replace(/\s+/g, " ").trim();
  if (partial) {
    return `This is a partial answer to: ${decision}\n\nAt least one agent did not clear, and any task that depended on it was blocked. Only accepted drafts are used below.`;
  }
  if (scenario === "limit") {
    return "Ship a token bucket in report-only mode, then enforce it. A managed gateway is the wrong operational burden for this team.";
  }
  if (scenario === "migrate") {
    return "Replicate logically onto Postgres 16, drain during a short read-only window, and leave Postgres 14 in place for 48 hours as the rollback.";
  }
  if (scenario === "digest") {
    return "Let the cron enqueue the digest, and let a worker pool send it. Provider slowness should become queue lag, not a second cron.";
  }
  return `Take the smallest reversible step on this decision: ${decision}\n\nKeep the current path until that step has survived one real cycle.`;
}

export function createSampleModel(): LanguageModel {
  return {
    id: "sample",
    label: "Sample model",
    mode: "sample",
    async complete(system, user) {
      if (system.startsWith("STAGE: plan")) {
        const scenario = scenarioOf(user);
        return JSON.stringify(planTasks(scenario));
      }
      if (system.startsWith("STAGE: worker")) {
        return writeWorker(JSON.parse(user) as WorkerInput);
      }
      if (system.startsWith("STAGE: judge")) {
        const payload = JSON.parse(user) as { role: Role; success: string; content: string; title: string };
        const task: Task = {
          id: "judge",
          role: payload.role,
          title: payload.title,
          brief: payload.title,
          success: payload.success,
          dependsOn: [],
        };
        const problems = structuralProblems(task, payload.content);
        if (problems.length > 0) {
          return JSON.stringify({ verdict: "revise", score: 0.36, critique: problems.join(" ") });
        }
        return JSON.stringify({
          verdict: "accept",
          score: 0.88,
          critique: "The draft meets the success criteria.",
        });
      }
      if (system.startsWith("STAGE: synthesize")) {
        const payload = JSON.parse(user) as {
          request: string;
          sections: { title: string; content: string }[];
          unresolved: string[];
        };
        const scenario = scenarioOf(payload.request);
        const lead = leadFor(scenario, payload.unresolved.length > 0, payload.request);
        const body = payload.sections
          .map((section) => `## ${section.title}\n\n${section.content}`)
          .join("\n\n");
        const gaps =
          payload.unresolved.length > 0
            ? `\n\n## Unresolved\n\n${payload.unresolved.map((item) => `- ${item}`).join("\n")}`
            : "";
        return `${lead}\n\n${body}${gaps}`;
      }
      throw new Error("Unknown pipeline stage.");
    },
  };
}
