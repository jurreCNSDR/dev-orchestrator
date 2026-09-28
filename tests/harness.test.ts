import { describe, expect, it } from "vitest";
import { strictOutputSchemaForStage, validateStageOutput, type HarnessStage } from "../src/harness.js";

const STAGES: HarnessStage[] = ["refine", "plan", "implement", "review", "remediate", "verify"];

function collectObjects(node: unknown, path: string, out: Array<{ node: Record<string, unknown>; path: string }>): void {
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      collectObjects(node[index], `${path}[${index}]`, out);
    }
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  if (record.type === "object" || (Array.isArray(record.type) && (record.type as unknown[]).includes("object"))) {
    out.push({ node: record, path });
  }
  for (const [key, value] of Object.entries(record)) {
    collectObjects(value, `${path}.${key}`, out);
  }
}

function assertStrictCompatible(stage: HarnessStage): void {
  const schema = strictOutputSchemaForStage(stage) as Record<string, unknown>;
  // Root must be a strict object: no permissive envelope.
  expect(schema.type).toBe("object");
  expect(schema.additionalProperties).toBe(false);
  expect(Array.isArray(schema.required)).toBe(true);
  expect(schema.properties).toBeTypeOf("object");

  const objects: Array<{ node: Record<string, unknown>; path: string }> = [];
  collectObjects(schema, stage, objects);
  expect(objects.length).toBeGreaterThan(0);
  for (const { node, path } of objects) {
    // Strict mode requires additionalProperties:false on every object.
    expect(node.additionalProperties, `${path} must set additionalProperties:false`).toBe(false);
    // Strict mode requires every properties key to appear in required.
    expect(node.properties, `${path} must define properties`).toBeTypeOf("object");
    expect(Array.isArray(node.required), `${path} must define required`).toBe(true);
    const properties = node.properties as Record<string, unknown>;
    const required = node.required as unknown[];
    for (const key of Object.keys(properties)) {
      expect(required, `${path} must require ${key}`).toContain(key);
    }
  }

  // No permissive envelope may survive anywhere in the emitted schema.
  expect(JSON.stringify(schema)).not.toContain('"additionalProperties":true');
}

describe("codex strict output schemas (issue #40)", () => {
  it.each(STAGES)("emits a strict-compatible schema for stage %s", (stage) => {
    assertStrictCompatible(stage);
  });

  it("uses per-stage shapes instead of one permissive envelope", () => {
    const plan = strictOutputSchemaForStage("plan") as Record<string, unknown>;
    const review = strictOutputSchemaForStage("review") as Record<string, unknown>;
    expect(Object.keys((plan.properties as Record<string, unknown>)).sort()).toEqual(
      ["affectedAreas", "decision", "plan", "risks", "status", "verificationPlan"].sort()
    );
    expect(Object.keys((review.properties as Record<string, unknown>)).sort()).toEqual(["findings", "verdict"].sort());
  });

  it("accepts strict wire nulls for optional fields without changing the validated contract", () => {
    const plan = validateStageOutput("plan", {
      status: "READY",
      plan: ["a"],
      affectedAreas: [],
      risks: [],
      verificationPlan: [],
      decision: null
    }) as Record<string, unknown>;
    expect(plan.decision).toBeUndefined();

    const review = validateStageOutput("review", {
      verdict: "PASS",
      findings: [{ severity: "DEFECT", title: "t", evidence: "e", requirement: "r", suggestedFix: null, material: null }]
    }) as { findings: Array<Record<string, unknown>> };
    expect(review.findings[0].suggestedFix).toBeUndefined();
    expect(review.findings[0].material).toBeUndefined();
    // Normalized wire nulls must not survive as null in validated output.
    expect(JSON.stringify(review)).not.toContain("null");

    const execution = validateStageOutput("implement", {
      status: "COMPLETED",
      summary: "done",
      validation: [],
      risks: [],
      decision: null,
      scopeChange: null
    }) as Record<string, unknown>;
    expect(execution.decision).toBeUndefined();
    expect(execution.scopeChange).toBeUndefined();
  });

  it("still rejects malformed stage output", () => {
    expect(() => validateStageOutput("plan", {
      status: "READY",
      plan: [],
      affectedAreas: [],
      risks: [],
      verificationPlan: [],
      decision: null
    })).not.toThrow();
    expect(() => validateStageOutput("plan", {
      status: "READY",
      plan: [],
      affectedAreas: [],
      risks: [],
      verificationPlan: []
      // decision omitted: strict wire always sends it, Zod keeps it optional
    })).not.toThrow();
    expect(() => validateStageOutput("review", { verdict: "PASS" })).toThrow();
    expect(() => validateStageOutput("review", { verdict: "MAYBE", findings: [] })).toThrow();
  });
});
