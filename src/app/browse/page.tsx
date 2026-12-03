import { BrowserConsole } from "@/components/browser-console";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Browser — open a public page and answer from it",
  description:
    "A browser agent that searches, opens a public page, and answers from the text it reads. It does not sign in or submit forms.",
};

export default function BrowsePage() {
  return <BrowserConsole />;
}
