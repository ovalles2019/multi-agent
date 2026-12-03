function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={index} className="rounded-md bg-[#f5f5f7] px-1 py-0.5 font-mono text-[0.92em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  return (
    <div className={className}>
      {blocks.map((block, index) => {
        const lines = block.split("\n");
        const heading = /^(#{1,3})\s+(.+)$/.exec(lines[0] ?? "");
        if (heading) {
          const level = heading[1].length;
          const content = heading[2];
          const rest = lines.slice(1).filter((line) => line.trim().length > 0);
          const title =
            level === 1 ? (
              <h3 className="text-[22px] font-semibold tracking-tight">
                <Inline text={content} />
              </h3>
            ) : (
              <h4 className="text-[19px] font-semibold tracking-tight">
                <Inline text={content} />
              </h4>
            );
          if (rest.length === 0) return <div key={index}>{title}</div>;
          return (
            <div key={index} className="flex flex-col gap-2">
              {title}
              <p className="leading-relaxed">
                {rest.map((line, lineIndex) => (
                  <span key={lineIndex}>
                    {lineIndex > 0 ? <br /> : null}
                    <Inline text={line} />
                  </span>
                ))}
              </p>
            </div>
          );
        }
        if (lines.every((line) => line.trim().startsWith("- "))) {
          return (
            <ul key={index} className="list-disc space-y-1 pl-5">
              {lines.map((line, lineIndex) => (
                <li key={lineIndex}>
                  <Inline text={line.trim().slice(2)} />
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index} className="leading-relaxed">
            {lines.map((line, lineIndex) => (
              <span key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                <Inline text={line} />
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
