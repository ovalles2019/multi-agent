import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFromPages } from "./answer";
import { isPublicAddress, parsePublicUrl } from "./policy";
import { runBrowse } from "./run";
import type { BrowseEvent, OpenedPage } from "./types";

test("public URL policy rejects local, private, and non-web targets", () => {
  assert.equal(isPublicAddress("1.1.1.1"), true);
  assert.equal(isPublicAddress("8.8.8.8"), true);
  for (const blocked of [
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.5",
    "172.16.0.1",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPublicAddress(blocked), false, blocked);
  }

  assert.equal(parsePublicUrl("https://example.com/docs").hostname, "example.com");
  for (const blocked of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://localhost/admin",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.5/",
    "https://user:pass@example.com/",
    "https://example.com:8443/",
    "http://printer.local/",
  ]) {
    assert.throws(() => parsePublicUrl(blocked), blocked);
  }
});

test("the answer quotes the page that mentions the question", () => {
  const pages: OpenedPage[] = [
    {
      url: "https://example.com/web",
      title: "World Wide Web",
      text: "Unrelated sentence about cooking that is long enough to be a sentence. Tim Berners-Lee proposed the World Wide Web in 1989 while working at CERN. Another long sentence about a different topic that should not win.",
      links: [],
    },
  ];
  const answer = answerFromPages("When was the World Wide Web proposed?", pages);
  assert.match(answer, /1989/);
  assert.match(answer, /https:\/\/example\.com\/web/);
});

test("a direct link opens that page and does not follow a blocked next link", async () => {
  const opened: string[] = [];
  const events: BrowseEvent[] = [];
  await runBrowse({
    task: "When was the web proposed? https://example.com/web",
    emit: (event) => events.push(event),
    search: async () => {
      throw new Error("search should not run");
    },
    guard: async (url) => {
      if (url.includes("secret.internal")) throw new Error("blocked");
      return url;
    },
    open: async (url) => {
      opened.push(url);
      return {
        url,
        title: "World Wide Web",
        text: "Tim Berners-Lee proposed the World Wide Web in 1989 while working at CERN, and this sentence is long enough.",
        links: [{ href: "https://secret.internal/admin", text: "proposed web details" }],
      };
    },
    answer: async (_task, pages) => answerFromPages(_task, pages),
  });
  assert.deepEqual(opened, ["https://example.com/web"]);
  assert.equal(events.some((event) => event.type === "answer" && event.text.includes("1989")), true);
});

test("search opens the first public result", async () => {
  const opened: string[] = [];
  await runBrowse({
    task: "When was the World Wide Web proposed?",
    emit: () => undefined,
    search: async () => ["http://127.0.0.1/nope", "https://example.com/web"],
    guard: async (url) => {
      if (url.includes("127.0.0.1")) throw new Error("blocked");
      return url;
    },
    open: async (url) => {
      opened.push(url);
      return {
        url,
        title: "World Wide Web",
        text: "Tim Berners-Lee proposed the World Wide Web in 1989 while working at CERN, and this sentence is long enough.",
        links: [],
      };
    },
    answer: async () => "1989",
  });
  assert.deepEqual(opened, ["https://example.com/web"]);
});
