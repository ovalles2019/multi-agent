"use client";

import { SiteNav } from "@/components/site-nav";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { BrowseEvent } from "@/lib/browser/types";
import { cn } from "cn";
import { useState } from "react";

const EXAMPLES = [
  {
    label: "The web",
    task: "When was the World Wide Web proposed?",
  },
  {
    label: "HTTP",
    task: "What does HTTP stand for? https://en.wikipedia.org/wiki/HTTP",
  },
  {
    label: "Playwright",
    task: "What is Playwright used for? https://playwright.dev/",
  },
];

interface PageView {
  url: string;
  title: string;
  excerpt: string;
  image?: string;
}

interface View {
  status: "idle" | "running" | "done" | "error";
  note: string;
  steps: { label: string; detail: string }[];
  page?: PageView;
  answer: string;
  error: string;
}

const INITIAL: View = {
  status: "idle",
  note: "",
  steps: [],
  answer: "",
  error: "",
};

function safeImage(image: string | undefined): string | undefined {
  if (!image) return undefined;
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)) return undefined;
  return image;
}

async function readEvents(response: Response, onEvent: (event: BrowseEvent) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The browser returned no stream.");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const chunk of chunks) {
      const line = chunk.split("\n").find((item) => item.startsWith("data: "));
      if (!line) continue;
      onEvent(JSON.parse(line.slice(6)) as BrowseEvent);
    }
  }
}

function apply(current: View, event: BrowseEvent): View {
  if (event.type === "step") {
    return { ...current, steps: [...current.steps, { label: event.label, detail: event.detail }] };
  }
  if (event.type === "page") {
    return {
      ...current,
      page: {
        url: event.url,
        title: event.title,
        excerpt: event.excerpt,
        image: safeImage(event.image),
      },
    };
  }
  if (event.type === "answer") return { ...current, answer: event.text };
  if (event.type === "meta") return { ...current, note: event.note };
  if (event.type === "error") return { ...current, status: "error", error: event.message };
  if (event.type === "done") return { ...current, status: "done" };
  return current;
}

export function BrowserConsole() {
  const [task, setTask] = useState(EXAMPLES[0].task);
  const [view, setView] = useState<View>(INITIAL);
  const started = view.status !== "idle";

  async function run() {
    const text = task.trim();
    if (text.length < 12 || view.status === "running") return;
    setView({ ...INITIAL, status: "running" });
    try {
      const response = await fetch("/api/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Quorum-Request": "1" },
        body: JSON.stringify({ task: text }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        setView((current) => ({
          ...current,
          status: "error",
          error: payload?.error ?? "The browse could not start.",
        }));
        return;
      }
      await readEvents(response, (event) => {
        setView((current) => apply(current, event));
      });
      setView((current) => (current.status === "running" ? { ...current, status: "done" } : current));
    } catch {
      setView((current) => ({
        ...current,
        status: "error",
        error: "The connection dropped before the browse finished.",
      }));
    }
  }

  return (
    <div className="min-h-full">
      <SiteNav current="browser" />
      <section className="mx-auto max-w-3xl px-5 pt-16 text-center sm:pt-24">
        <p className="text-[13px] font-medium text-[#6e6e73]">Public pages only</p>
        <h1 className="mt-3 text-[44px] leading-[1.05] font-semibold tracking-[-0.035em] text-[#1d1d1f] sm:text-[68px]">
          Open the page.
          <br />
          Answer from it.
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-[19px] leading-snug text-[#6e6e73] sm:text-[21px]">
          Give it a question. It searches, opens a public page in a real browser, and answers from the text on that page. It does not sign in or submit forms.
        </p>
      </section>

      <figure className="mx-auto mt-10 w-full max-w-3xl px-5">
        <video
          className="w-full overflow-hidden rounded-[28px] bg-black shadow-[0_12px_40px_rgba(0,0,0,0.06)]"
          controls
          playsInline
          preload="metadata"
          poster="/browser-demo.jpg"
          src="/browser-demo.mp4"
        >
          A 30-second run of the Browser agent.
        </video>
        <figcaption className="mt-3 text-center text-[13px] text-[#6e6e73]">
          A run on the World Wide Web question, then a refusal of a metadata address.
        </figcaption>
      </figure>

      <section className="mx-auto mt-12 w-full max-w-3xl px-5">
        <div className="rounded-[28px] bg-white px-5 py-6 shadow-[0_12px_40px_rgba(0,0,0,0.06)] sm:px-8 sm:py-8">
          <div className="flex flex-wrap justify-center gap-2">
            {EXAMPLES.map((example) => {
              const selected = task === example.task;
              return (
                <Button
                  key={example.label}
                  type="button"
                  variant={selected ? "default" : "outline"}
                  size="sm"
                  disabled={view.status === "running"}
                  onClick={() => {
                    setTask(example.task);
                    if (view.status === "done" || view.status === "error") setView(INITIAL);
                  }}
                  className={cn(
                    "h-8 rounded-full px-3.5 text-[13px] font-normal",
                    selected
                      ? "bg-[#1d1d1f] text-white hover:bg-[#1d1d1f]"
                      : "border-black/10 bg-white text-[#1d1d1f] hover:bg-[#f5f5f7]",
                  )}
                >
                  {example.label}
                </Button>
              );
            })}
          </div>
          <Textarea
            value={task}
            onChange={(event) => {
              setTask(event.target.value);
              if (view.status === "done" || view.status === "error") setView(INITIAL);
            }}
            disabled={view.status === "running"}
            rows={4}
            className="mt-5 min-h-28 resize-none rounded-2xl border-black/10 bg-[#f5f5f7] px-4 py-3 text-[16px] leading-relaxed text-[#1d1d1f] shadow-none focus-visible:ring-[#0071e3]"
          />
          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              disabled={view.status === "running" || task.trim().length < 12}
              onClick={() => void run()}
              className="h-11 rounded-full bg-[#0071e3] px-6 text-[15px] font-medium text-white hover:bg-[#0077ed]"
            >
              {view.status === "running" ? "Reading…" : "Run"}
            </Button>
          </div>
        </div>
      </section>

      {started ? (
        <section className="mx-auto mt-8 grid w-full max-w-5xl items-start gap-4 px-5 pb-16 lg:grid-cols-[minmax(0,1.4fr)_minmax(16rem,0.8fr)]">
          <div className="overflow-hidden rounded-[28px] bg-white shadow-[0_12px_40px_rgba(0,0,0,0.06)]">
            <div className="flex items-center gap-2 border-b border-black/5 px-4 py-3">
              <span className="size-2.5 rounded-full bg-[#ff5f57]" />
              <span className="size-2.5 rounded-full bg-[#febc2e]" />
              <span className="size-2.5 rounded-full bg-[#28c840]" />
              <p className="ml-2 truncate text-[13px] text-[#6e6e73]">{view.page?.url ?? "Waiting for a page"}</p>
            </div>
            {view.page?.image ? (
              // The screenshot is a JPEG this server captured. It is not page HTML.
              <img src={view.page.image} alt="" className="max-h-[420px] w-full object-cover object-top" />
            ) : (
              <div className="px-5 py-6">
                <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
                  {view.page?.title || (view.status === "running" ? "Opening…" : "No page yet")}
                </h2>
                <p className="mt-3 text-[15px] leading-relaxed text-[#6e6e73]">
                  {view.page?.excerpt || "The page text shows up here once the browser has read it."}
                </p>
              </div>
            )}
            {view.page?.image ? (
              <div className="px-5 py-5">
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">{view.page.title}</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-[#6e6e73]">{view.page.excerpt}</p>
              </div>
            ) : null}
          </div>

          <div className="space-y-4">
            <div className="rounded-[28px] bg-white px-5 py-5 shadow-[0_12px_40px_rgba(0,0,0,0.06)]">
              <h2 className="text-[13px] font-medium text-[#6e6e73]">Steps</h2>
              <ol className="mt-3 space-y-3">
                {view.steps.map((step, index) => (
                  <li key={`${step.label}-${index}`}>
                    <p className="text-[14px] font-medium text-[#1d1d1f]">{step.label}</p>
                    <p className="truncate text-[13px] text-[#6e6e73]">{step.detail}</p>
                  </li>
                ))}
                {view.steps.length === 0 ? <li className="text-[14px] text-[#6e6e73]">Starting…</li> : null}
              </ol>
            </div>
            <div className="rounded-[28px] bg-white px-5 py-5 shadow-[0_12px_40px_rgba(0,0,0,0.06)]">
              <h2 className="text-[13px] font-medium text-[#6e6e73]">Answer</h2>
              <p className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-[#1d1d1f]">
                {view.error || view.answer || (view.status === "running" ? "Reading the page…" : "")}
              </p>
              {view.note ? <p className="mt-3 text-[13px] text-[#6e6e73]">{view.note}</p> : null}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
