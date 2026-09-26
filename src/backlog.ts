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

/**
 * Shared backlog-row presence predicate (issue #25). Matches the exact
 * finalization semantics: a completed `- [x] #N — ...` row counts as
 * present (finalization is idempotent), as does an open `- [ ] #N — ...`
 * row. Anything else counts as missing. The em-dash is required, matching
 * both `parseBacklog` and `prepareFinalizationRecords`.
 */
export function hasBacklogRow(markdown: string, issueNumber: number): boolean {
  return completedRow(issueNumber).test(markdown) || openRow(issueNumber).test(markdown);
}

/**
 * Mark the issue's open backlog row complete, idempotently. Throws
 * `Backlog row for #N not found.` when neither an open nor a completed row
 * exists — the same diagnostic finalization has always produced.
 */
export function completeBacklogRow(markdown: string, issueNumber: number): string {
  if (completedRow(issueNumber).test(markdown)) return markdown;
  const pattern = openRow(issueNumber);
  if (!pattern.test(markdown)) throw new Error(`Backlog row for #${issueNumber} not found.`);
  return markdown.replace(pattern, "$1x$2");
}

function completedRow(issueNumber: number): RegExp {
  return new RegExp(`^\\s*- \\[x\\]\\s+#${issueNumber}\\s+—\\s+.+$`, "mi");
}

function openRow(issueNumber: number): RegExp {
  return new RegExp(`(^\\s*- \\[) (\\]\\s+#${issueNumber}\\s+—\\s+.+$)`, "m");
}
