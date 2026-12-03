export function wikipediaUrl(title: string): string {
  const slug = encodeURIComponent(title.trim().replace(/ /g, "_"));
  return `https://en.wikipedia.org/wiki/${slug}`;
}

export async function searchWikipedia(query: string): Promise<string[]> {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "search");
  url.searchParams.set("srsearch", query.slice(0, 200));
  url.searchParams.set("srlimit", "3");
  url.searchParams.set("format", "json");
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
    headers: {
      accept: "application/json",
      "user-agent": "QuorumBrowser/0.1 (public page reader)",
    },
  });
  if (!response.ok) throw new Error("Search did not respond.");
  const data = (await response.json()) as {
    query?: { search?: { title?: string }[] };
  };
  return (data.query?.search ?? [])
    .map((item) => item.title)
    .filter((title): title is string => typeof title === "string" && title.length > 0)
    .map(wikipediaUrl);
}
