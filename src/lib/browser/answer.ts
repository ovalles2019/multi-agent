import type { OpenedPage } from "./types";

const STOP = new Set([
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "from", "with",
  "what", "when", "where", "who", "why", "how", "is", "are", "was", "were",
  "does", "do", "did", "this", "that", "it", "its", "be", "by", "at", "as",
]);

export function termsOf(task: string): string[] {
  return task
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 2 && !STOP.has(term));
}

function hasTerm(text: string, term: string): boolean {
  return new RegExp(`\\b${term}\\b`, "i").test(text);
}

export function relevance(task: string, text: string): number {
  const terms = termsOf(task);
  if (terms.length === 0) return 0;
  return terms.filter((term) => hasTerm(text, term)).length / terms.length;
}

function earliestYear(text: string): number | null {
  const years = [...text.matchAll(/\b(?:1[0-9]{3}|20[0-9]{2})\b/g)].map((match) => Number(match[0]));
  if (years.length === 0) return null;
  return Math.min(...years);
}

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 40 && sentence.length <= 400);
}

export function answerFromPages(task: string, pages: OpenedPage[]): string {
  const asksWhen = /\bwhen\b/i.test(task);
  const ranked = pages.flatMap((page) => {
    const paragraphs = page.text
      .split(/\n\n/)
      .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
      .filter((paragraph) => paragraph.length >= 40);
    const chunks = paragraphs.length > 0 ? paragraphs : sentences(page.text);
    return chunks.map((sentence) => ({
      sentence,
      url: page.url,
      title: page.title,
      score: relevance(task, sentence),
      year: earliestYear(sentence),
    }));
  });
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (!asksWhen) return 0;
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return a.year - b.year;
  });
  const best = ranked.find((item) => item.score > 0);
  const top = best
    ? ranked.filter((item) => item.score === best.score && (!asksWhen || item.year === best.year)).slice(0, 1)
    : [];
  const page = pages[0];
  if (!page) return "No page opened.";
  if (top.length === 0) {
    const title = page.title || page.url;
    return `I opened ${title}, and the page did not state a direct answer to that question.\n\n${page.url}`;
  }
  const title = top[0].title || "the page";
  return `${top.map((item) => item.sentence).join(" ")}\n\nFrom ${title} (${top[0].url}).`;
}

export function pickFollowLink(task: string, page: OpenedPage): string | null {
  if (relevance(task, page.text) >= 0.34) return null;
  let best: { href: string; score: number } | null = null;
  for (const link of page.links) {
    if (/\.(pdf|zip|png|jpe?g|gif|svg|mp4|mp3|webm)(\?|$)/i.test(link.href)) continue;
    const score = relevance(task, link.text);
    if (!best || score > best.score) best = { href: link.href, score };
  }
  if (!best || best.score === 0) return null;
  if (best.href === page.url) return null;
  return best.href;
}
