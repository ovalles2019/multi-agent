export interface PageLink {
  href: string;
  text: string;
}

export interface OpenedPage {
  url: string;
  title: string;
  text: string;
  links: PageLink[];
  image?: string;
}

export type BrowseEvent =
  | { type: "meta"; note: string }
  | { type: "step"; label: string; detail: string }
  | { type: "page"; url: string; title: string; excerpt: string; image?: string }
  | { type: "answer"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };
