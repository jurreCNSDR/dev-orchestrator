import { describe, expect, it } from "vitest";
import { parseRunArguments } from "../src/cli-args.js";

describe("run CLI arguments", () => {
  it("accepts explicit issue numbers and both backlog forms", () => {
    expect(parseRunArguments(["42"])).toBe(42);
    expect(parseRunArguments(["--backlog", "--watch"])).toBeUndefined();
    expect(parseRunArguments(["--watch", "--config", "workflow.yml"])).toBeUndefined();
  });

  it("rejects invalid and conflicting targets", () => {
    for (const target of ["0", "-1", "1.5", "abc"]) {
      expect(() => parseRunArguments([target])).toThrow("positive decimal integer");
    }
    expect(() => parseRunArguments(["42", "--backlog"])).toThrow("cannot be combined");
  });
});
