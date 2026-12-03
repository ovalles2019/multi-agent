import { z } from "zod";
import { ROLES, type Task } from "./types";

export const TaskSchema = z.object({
  id: z.string().trim().min(1).max(40),
  role: z.enum(ROLES),
  title: z.string().trim().min(1).max(140),
  brief: z.string().trim().min(1).max(700),
  success: z.string().trim().min(1).max(400),
  dependsOn: z.array(z.string().trim().min(1).max(40)).max(4),
});

const PlanSchema = z.object({
  note: z.string().trim().min(1).max(400),
  tasks: z.array(TaskSchema).length(4),
});

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) {
      throw new Error("The model did not return JSON.");
    }
    return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
  }
}

export function parsePlan(text: string): { note: string; tasks: Task[] } {
  const parsed = PlanSchema.safeParse(extractJson(text));
  if (!parsed.success) {
    throw new Error("The plan was not in the expected shape.");
  }
  return parsed.data;
}

export function validatePlan(tasks: Task[]): string | null {
  if (tasks.length !== 4) return "The plan must contain four tasks.";

  const ids = tasks.map((task) => task.id);
  if (new Set(ids).size !== ids.length) return "Two tasks share an id.";

  const roles = tasks.map((task) => task.role);
  if (new Set(roles).size !== roles.length) {
    return "Each role must appear once: frame, survey, stress, recommend.";
  }
  for (const role of ROLES) {
    if (!roles.includes(role)) {
      return "Each role must appear once: frame, survey, stress, recommend.";
    }
  }

  const byRole = Object.fromEntries(tasks.map((task) => [task.role, task])) as Record<
    (typeof ROLES)[number],
    Task
  >;

  for (const task of tasks) {
    if (task.dependsOn.includes(task.id)) {
      return `${task.role} depends on itself.`;
    }
    for (const dep of task.dependsOn) {
      if (!ids.includes(dep)) return `${task.role} depends on an unknown task.`;
    }
  }

  if (byRole.frame.dependsOn.length !== 0) return "frame must start with no dependencies.";
  if (byRole.survey.dependsOn.length !== 0) return "survey must start with no dependencies.";
  if (byRole.stress.dependsOn.length !== 1 || byRole.stress.dependsOn[0] !== byRole.survey.id) {
    return "stress must depend only on survey.";
  }
  const recommendDeps = [...byRole.recommend.dependsOn].sort();
  const expected = [byRole.frame.id, byRole.stress.id].sort();
  if (recommendDeps.join(",") !== expected.join(",")) {
    return "recommend must depend on frame and stress.";
  }

  if (hasCycle(tasks)) return "The plan has a dependency cycle.";
  return null;
}

function hasCycle(tasks: Task[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const mark = new Map<string, "visiting" | "done">();

  const visit = (id: string): boolean => {
    const state = mark.get(id);
    if (state === "visiting") return true;
    if (state === "done") return false;
    mark.set(id, "visiting");
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOn) {
        if (visit(dep)) return true;
      }
    }
    mark.set(id, "done");
    return false;
  };

  return tasks.some((task) => visit(task.id));
}

const JudgmentSchema = z.object({
  verdict: z.enum(["accept", "revise"]),
  score: z.number().min(0).max(1),
  critique: z.string().trim().min(1).max(800),
});

export function parseJudgment(text: string): z.infer<typeof JudgmentSchema> {
  const parsed = JudgmentSchema.safeParse(extractJson(text));
  if (!parsed.success) {
    throw new Error("The judge did not return a score.");
  }
  return parsed.data;
}
