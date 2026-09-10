import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { insertChangelogEntry, markBacklogComplete } from "../src/finalize.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dev-orchestrator-test-"));
  dirs.push(dir);
  return dir;
}

describe("finalization", () => {
  it("marks only the requested open backlog row complete and is idempotent", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "BACKLOG.md"), "- [ ] #8 — First\n- [ ] #9 — Second\n", "utf8");

    await markBacklogComplete(dir, "BACKLOG.md", 8);
    await markBacklogComplete(dir, "BACKLOG.md", 8);

    expect(await readFile(join(dir, "BACKLOG.md"), "utf8")).toBe(
      "- [x] #8 — First\n- [ ] #9 — Second\n"
    );
  });

  it("inserts a new changelog entry before earlier dated entries without duplicating it", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, "CHANGELOG.md"),
      "# Changelog\n\n## Conventions\n\nKeep this short.\n\n## 2026-09-09 — Earlier\n\nOld.\n",
      "utf8"
    );

    const entry = {
      repositoryPath: dir,
      changelogPath: "CHANGELOG.md",
      repository: "owner/repo",
      issueNumber: 8,
      issueTitle: "New outcome",
      execution: { status: "COMPLETED" as const, summary: "Delivered the requested behavior.", validation: [], risks: [] },
      verification: { passed: true, checks: [{ command: "pnpm test", passed: true, output: "ok" }] },
      reviewCycle: 0,
      findings: [],
      reviewsRequired: true
    };

    await insertChangelogEntry(entry);
    await insertChangelogEntry(entry);

    const result = await readFile(join(dir, "CHANGELOG.md"), "utf8");
    expect(result.indexOf("New outcome")).toBeLessThan(result.indexOf("Earlier"));
    expect(result).toContain("`pnpm test`");
    expect(result).toContain("No unresolved in-scope findings remain.");
    expect(result.match(/issues\/8/g)).toHaveLength(1);
  });
});
