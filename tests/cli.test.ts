import { describe, expect, it } from "vitest";
import { parseRefineArguments, parseRunArguments } from "../src/cli-args.js";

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

describe("refine CLI arguments", () => {
  it("accepts one positive issue number and preserves config", () => {
    expect(parseRefineArguments(["42", "--config", "workflow.yml"])).toBe(42);
  });

  it("rejects invalid targets and unexpected options", () => {
    for (const target of ["0", "-1", "1.5", "abc"]) {
      expect(() => parseRefineArguments([target])).toThrow("positive decimal integer");
    }
    expect(() => parseRefineArguments(["42", "43"])).toThrow("exactly one");
    expect(() => parseRefineArguments(["42", "--watch"])).toThrow("Unexpected refine option");
  });
});
