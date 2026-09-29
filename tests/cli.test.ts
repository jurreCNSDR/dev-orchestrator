import { describe, expect, it } from "vitest";
import { parseCorrectedSummary, parseRefineArguments, parseRunArguments } from "../src/cli-args.js";

describe("run CLI arguments", () => {
  it("accepts explicit issue numbers and both backlog forms", () => {
    expect(parseRunArguments(["42"])).toBe(42);
    expect(parseRunArguments(["--backlog", "--watch"])).toBeUndefined();
    expect(parseRunArguments(["--watch", "--config", "workflow.yml"])).toBeUndefined();
  });

  it("accepts supported flags in every documented position", () => {
    expect(parseRunArguments(["42", "--watch"])).toBe(42);
    expect(parseRunArguments(["--watch", "42"])).toBe(42);
    expect(parseRunArguments(["--config", "custom.yml", "42"])).toBe(42);
    expect(parseRunArguments(["42", "--config", "custom.yml"])).toBe(42);
    expect(parseRunArguments(["--poll-seconds", "30", "--backlog"])).toBeUndefined();
    expect(parseRunArguments(["--backlog", "--poll-seconds", "30", "--watch", "--config", "custom.yml"])).toBeUndefined();
    expect(parseRunArguments(["42", "--watch", "--config", "custom.yml", "--poll-seconds", "30"])).toBe(42);
  });

  it("ignores the resume-only correction flag value when parsing a run target", () => {
    expect(parseRunArguments(["42", "--corrected-summary", "correction"])).toBe(42);
  });

  it("rejects invalid and conflicting targets", () => {
    for (const target of ["0", "-1", "1.5", "abc"]) {
      expect(() => parseRunArguments([target])).toThrow("positive decimal integer");
    }
    expect(() => parseRunArguments(["42", "--backlog"])).toThrow("cannot be combined");
  });

  it("rejects unknown options naming the offender", () => {
    expect(() => parseRunArguments(["42", "--json"])).toThrow("Unexpected run option: --json");
    expect(() => parseRunArguments(["42", "--watc"])).toThrow("Unexpected run option: --watc");
    expect(() => parseRunArguments(["--backlogg"])).toThrow("Unexpected run option: --backlogg");
    expect(() => parseRunArguments(["run", "--poll-seconds", "30"])).toThrow("positive decimal integer");
  });

  it("rejects --flag=value forms with an explicit message", () => {
    expect(() => parseRunArguments(["--poll-seconds=30"])).toThrow("Unexpected run option: --poll-seconds=30");
    expect(() => parseRunArguments(["42", "--config=workflow.yml"])).toThrow("Unexpected run option: --config=workflow.yml");
    expect(() => parseRunArguments(["--backlog=true"])).toThrow("Unexpected run option: --backlog=true");
  });

  it("requires values for value-taking flags", () => {
    expect(() => parseRunArguments(["--poll-seconds"])).toThrow("--poll-seconds requires a value");
    expect(() => parseRunArguments(["42", "--config"])).toThrow("--config requires a path");
    expect(() => parseRunArguments(["--poll-seconds", "--watch"])).toThrow("--poll-seconds requires a value");
    expect(() => parseRunArguments(["--corrected-summary", "--watch"])).toThrow("--corrected-summary requires a value");
  });
});

describe("resume correction arguments", () => {
  it("extracts the correction or reports a missing value", () => {
    expect(parseCorrectedSummary(["--watch"])).toBeUndefined();
    expect(parseCorrectedSummary(["resume", "--corrected-summary", "Delivered."])).toBe("Delivered.");
    expect(() => parseCorrectedSummary(["--corrected-summary"])).toThrow("requires a value");
    expect(() => parseCorrectedSummary(["--corrected-summary", "--watch"])).toThrow("requires a value");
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
