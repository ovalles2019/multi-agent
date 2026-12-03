import { chromium, type Browser } from "playwright";
import { assertPublicUrl } from "./guard";
import type { OpenedPage, PageLink } from "./types";

let browserPromise: Promise<Browser> | null = null;

function browser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({
        headless: true,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      })
      .catch((error: unknown) => {
        browserPromise = null;
        throw error;
      });
  }
  return browserPromise;
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

export async function openWithPlaywright(target: string): Promise<OpenedPage> {
  const instance = await browser();
  const context = await instance.newContext({
    viewport: { width: 1100, height: 800 },
    javaScriptEnabled: true,
    acceptDownloads: false,
  });
  const allowed = new Map<string, Promise<void>>();
  const allow = (raw: string) => {
    const host = hostOf(raw);
    if (!host) return Promise.reject(new Error("That is not a public web page."));
    const existing = allowed.get(host);
    if (existing) return existing;
    const pending = assertPublicUrl(raw).then(() => undefined);
    allowed.set(host, pending);
    return pending;
  };

  try {
    await context.route("**/*", async (route) => {
      const requestUrl = route.request().url();
      if (requestUrl.startsWith("data:") || requestUrl.startsWith("blob:")) {
        await route.continue();
        return;
      }
      try {
        await allow(requestUrl);
      } catch {
        await route.abort();
        return;
      }
      const type = route.request().resourceType();
      if (type === "websocket" || type === "media") {
        await route.abort();
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 15_000 });
    const landed = page.url();
    await allow(landed);
    const extracted = await page.evaluate(() => {
      const title = document.title || "";
      const root =
        document.querySelector("#mw-content-text") ||
        document.querySelector("article") ||
        document.querySelector("main") ||
        document.body;
      const paragraphs = Array.from(root?.querySelectorAll("p") ?? [])
        .map((paragraph) => (paragraph as HTMLElement).innerText.replace(/\s+/g, " ").trim())
        .filter((paragraph) => paragraph.length > 80);
      const text = (paragraphs.join("\n\n") || (root as HTMLElement | null)?.innerText || "")
        .trim()
        .slice(0, 12_000);
      const links = Array.from(document.querySelectorAll("a[href]"))
        .slice(0, 40)
        .map((anchor) => ({
          href: (anchor as HTMLAnchorElement).href,
          text: (anchor.textContent || "").replace(/\s+/g, " ").trim().slice(0, 140),
        }))
        .filter((link) => link.text.length > 0 && link.href.startsWith("http"));
      return { title, text, links };
    });
    let image: string | undefined;
    try {
      const shot = await page.screenshot({ type: "jpeg", quality: 35, timeout: 5_000 });
      if (shot.length > 0 && shot.length <= 150_000) {
        image = `data:image/jpeg;base64,${shot.toString("base64")}`;
      }
    } catch {
      image = undefined;
    }
    return {
      url: landed,
      title: extracted.title,
      text: extracted.text,
      links: extracted.links as PageLink[],
      image,
    };
  } finally {
    await context.close();
  }
}
