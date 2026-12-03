import { cn } from "cn";
import Link from "next/link";
import type { ReactNode } from "react";

export function SiteNav({
  current,
  trailing,
}: {
  current: "quorum" | "browser";
  trailing?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-black/5 bg-[#f5f5f7]/80 backdrop-blur-xl">
      <div className="mx-auto flex h-12 max-w-5xl items-center justify-between px-5">
        <nav className="flex items-center gap-4">
          <Link
            href="/"
            className={cn(
              "text-[15px] tracking-[-0.01em]",
              current === "quorum" ? "font-semibold text-[#1d1d1f]" : "text-[#6e6e73] hover:text-[#1d1d1f]",
            )}
          >
            Quorum
          </Link>
          <Link
            href="/browse"
            className={cn(
              "text-[15px] tracking-[-0.01em]",
              current === "browser" ? "font-semibold text-[#1d1d1f]" : "text-[#6e6e73] hover:text-[#1d1d1f]",
            )}
          >
            Browser
          </Link>
        </nav>
        {trailing}
      </div>
    </header>
  );
}
