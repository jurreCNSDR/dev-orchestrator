import { describe, expect, it } from "vitest";
import { completeBacklogRow, hasBacklogRow, parseBacklog } from "../src/backlog.js";

describe("parseBacklog", () => {
  it("preserves execution order and completion state", () => {
    const result = parseBacklog(`
### Billing
- [x] #7 — Billing persistence
- [ ] #8 — Mollie lifecycle
- [ ] #9 — Mollie webhooks
`);

    expect(result).toEqual([
      { issueNumber: 7, title: "Billing persistence", completed: true },
      { issueNumber: 8, title: "Mollie lifecycle", completed: false },
      { issueNumber: 9, title: "Mollie webhooks", completed: false }
    ]);
  });

  it("ignores unrelated markdown", () => {
    expect(parseBacklog("# Backlog\nSome prose\n- plain bullet")).toEqual([]);
  });

  it("shares finalization's open/completed row rules with preflight", () => {
    for (const row of ["- [ ] #8 — Work", "- [x] #8 — Work", "- [X] #8 — Work"]) {
      expect(hasBacklogRow(row, 8)).toBe(true);
    }
    for (const row of ["- [ ] #80 — Other", "- [ ] #8 - Wrong dash", "- [ ] #8 — "]) {
      expect(hasBacklogRow(row, 8)).toBe(false);
      expect(() => completeBacklogRow(row, 8)).toThrow("Backlog row for #8 not found.");
    }
    expect(completeBacklogRow("- [ ] #8 — Work", 8)).toBe("- [x] #8 — Work");
    expect(completeBacklogRow("- [x] #8 — Work", 8)).toBe("- [x] #8 — Work");
  });
});
