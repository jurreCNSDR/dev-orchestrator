import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface BacklogItem {
  issueNumber: number;
  title: string;
  completed: boolean;
}

const ITEM = /^\s*- \[([ xX])\]\s+#(\d+)\s+—\s+(.+)$/;

export function parseBacklog(markdown: string): BacklogItem[] {
  return markdown
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(ITEM);
      if (!match) return null;
      return {
        completed: match[1].toLowerCase() === "x",
        issueNumber: Number(match[2]),
        title: match[3].trim()
      } satisfies BacklogItem;
    })
    .filter((item): item is BacklogItem => item !== null);
}

export async function getNextBacklogItem(
  repositoryPath: string,
  backlogPath: string
): Promise<BacklogItem> {
  const markdown = await readFile(resolve(repositoryPath, backlogPath), "utf8");
  const next = parseBacklog(markdown).find((item) => !item.completed);
  if (!next) throw new Error("No open backlog item found.");
  return next;
}
