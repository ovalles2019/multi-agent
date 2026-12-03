import { getIdentity } from "../../../../cursor/identity";
import { acceptsRunRequest, mayUseLiveModel } from "@/lib/pipeline/access";
import { runPipeline } from "@/lib/pipeline/graph";
import { createWindowLimiter } from "@/lib/pipeline/limit";
import { createAnthropicModel, createOpenAIModel } from "@/lib/pipeline/live";
import { createSampleModel, type LanguageModel } from "@/lib/pipeline/sample";
import { DEFAULT_POLICY, type RunEvent } from "@/lib/pipeline/types";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  request: z.string().trim().min(12).max(2000),
  injectFaults: z.boolean().optional(),
});

let activeRuns = 0;
const MAX_RUNS = 2;
const MAX_BODY_BYTES = 8_000;
const allowRun = createWindowLimiter(12, 60_000);

async function chooseModel(request: Request): Promise<{ model: LanguageModel; note: string }> {
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY);
  if (!hasOpenAI && !hasAnthropic) {
    return {
      model: createSampleModel(),
      note: "Sample model. The panel still plans, runs, judges, and recovers.",
    };
  }

  const identity = await getIdentity(request);
  if (!mayUseLiveModel(identity)) {
    return {
      model: createSampleModel(),
      note: "Sample model. A live model runs only for a signed-in person.",
    };
  }

  if (hasOpenAI) {
    return { model: createOpenAIModel(), note: "Live model from OpenAI." };
  }
  return { model: createAnthropicModel(), note: "Live model from Anthropic." };
}

function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : "The pipeline stopped.";
  if (/api[_-]?key|bearer|authorization|sk-/i.test(message)) return "The pipeline stopped.";
  return message.slice(0, 300);
}

export async function POST(request: Request) {
  if (!acceptsRunRequest(request.headers)) {
    return Response.json({ error: "This run has to start from the Quorum page." }, { status: 403 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return Response.json({ error: "The decision is too long." }, { status: 413 });
  }

  let json: unknown;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
      return Response.json({ error: "The decision is too long." }, { status: 413 });
    }
    json = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Send a JSON body." }, { status: 400 });
  }

  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return Response.json(
      { error: "Describe the decision in 12 to 2000 characters." },
      { status: 400 },
    );
  }

  if (!allowRun()) {
    return Response.json(
      { error: "Too many runs just started. Wait a minute and try again." },
      { status: 429 },
    );
  }

  if (activeRuns >= MAX_RUNS) {
    return Response.json(
      { error: "Two runs are already in progress. Wait for one to finish." },
      { status: 429 },
    );
  }

  activeRuns += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeRuns -= 1;
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RunEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      try {
        const chosen = await chooseModel(request);
        send({
          type: "meta",
          model: chosen.model.mode,
          label: chosen.model.label,
          note: chosen.note,
        });
        await runPipeline({
          request: parsed.data.request,
          model: chosen.model,
          policy: {
            ...DEFAULT_POLICY,
            injectFaults: parsed.data.injectFaults ?? true,
          },
          emit: send,
        });
        send({ type: "done" });
      } catch (error) {
        send({ type: "error", message: publicError(error) });
      } finally {
        release();
        controller.close();
      }
    },
    cancel() {
      release();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
