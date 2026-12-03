import { firstHttpUrl } from "./policy";
import { pickFollowLink, termsOf } from "./answer";
import type { BrowseEvent, OpenedPage } from "./types";

function excerpt(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 700 ? `${clean.slice(0, 700)}…` : clean;
}

export async function runBrowse(input: {
  task: string;
  emit: (event: BrowseEvent) => void;
  search: (query: string) => Promise<string[]>;
  open: (url: string) => Promise<OpenedPage>;
  guard: (url: string) => Promise<string>;
  answer: (task: string, pages: OpenedPage[]) => Promise<string>;
  maxPages?: number;
}): Promise<void> {
  const maxPages = input.maxPages ?? 2;
  const pages: OpenedPage[] = [];
  const direct = firstHttpUrl(input.task);
  let start: string;

  if (direct) {
    input.emit({ type: "step", label: "Open", detail: direct });
    start = await input.guard(direct);
  } else {
    const query = termsOf(input.task).join(" ") || input.task;
    input.emit({ type: "step", label: "Search", detail: query });
    const found = await input.search(query);
    const safe: string[] = [];
    for (const url of found) {
      try {
        safe.push(await input.guard(url));
      } catch {
        continue;
      }
    }
    if (safe.length === 0) {
      throw new Error("No public page matched that. Paste an https link into the task.");
    }
    start = safe[0];
    input.emit({ type: "step", label: "Open", detail: start });
  }

  const first = await input.open(start);
  const landed = await input.guard(first.url);
  pages.push({ ...first, url: landed });
  input.emit({
    type: "page",
    url: landed,
    title: first.title,
    excerpt: excerpt(first.text),
    image: first.image,
  });

  if (pages.length < maxPages) {
    const next = pickFollowLink(input.task, first);
    if (next) {
      try {
        const safe = await input.guard(next);
        if (safe !== landed) {
          input.emit({ type: "step", label: "Follow", detail: safe });
          const second = await input.open(safe);
          const secondLanded = await input.guard(second.url);
          pages.push({ ...second, url: secondLanded });
          input.emit({
            type: "page",
            url: secondLanded,
            title: second.title,
            excerpt: excerpt(second.text),
            image: second.image,
          });
        }
      } catch {
        // The first page still stands. A bad link is not a failed run.
      }
    }
  }

  input.emit({ type: "step", label: "Answer", detail: "Using only the pages that opened." });
  const text = await input.answer(input.task, pages);
  input.emit({ type: "answer", text });
}
