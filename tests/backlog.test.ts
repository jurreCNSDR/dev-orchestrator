import { describe, expect, it } from "vitest";
import { parseBacklog } from "../src/backlog.js";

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
});
