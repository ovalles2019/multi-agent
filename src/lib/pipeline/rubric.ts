import type { Task } from "./types";

export function structuralProblems(task: Task, content: string): string[] {
  const text = content.trim();
  const problems: string[] = [];

  if (text.length < 40) {
    problems.push("The draft is too short to use.");
  }
  if (/evidence/i.test(task.success) && !/^## Evidence\b/m.test(text)) {
    problems.push(
      "Add an ## Evidence section with one concrete failure mode and a rollback that does not need a deploy.",
    );
  }
  if (task.role === "survey" && !/tradeoff/i.test(text)) {
    problems.push("Name a tradeoff for each option.");
  }
  if (task.role === "recommend" && !/^Decision:/m.test(text)) {
    problems.push("State the choice on its own line, starting with Decision:.");
  }
  return problems;
}
