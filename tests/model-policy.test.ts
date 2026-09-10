import { describe, expect, it } from "vitest";
import { resolveModelProfile } from "../src/model-policy.js";
import type { IssueExecutionPolicy } from "../src/types.js";

const normalPolicy: IssueExecutionPolicy = {
  risk: "normal",
  dependencies: [],
  requirements: {
    normalImplementationFlow: true,
    ownerDecisionFirst: false,
    freshIndependentReview: true,
    adversarialSecurityReview: false,
    browserVerification: "no",
    migrationVerification: "no",
    externalServiceVerification: "no",
    productionCredentialsRequired: false,
    ownerMergeRequired: true
  }
};

describe("model policy", () => {
  it("uses a coding-focused budget for normal implementation", () => {
    expect(resolveModelProfile("implement", normalPolicy)).toEqual({
      budgetClass: "coding",
      model: "gpt-5.3-codex",
      reasoningEffort: "high"
    });
  });

  it("escalates high-risk implementation and security review deterministically", () => {
    const highRisk = {
      ...normalPolicy,
      risk: "high" as const,
      requirements: { ...normalPolicy.requirements, adversarialSecurityReview: true }
    };

    expect(resolveModelProfile("implement", highRisk).budgetClass).toBe("premium");
    expect(resolveModelProfile("security-review", highRisk)).toEqual({
      budgetClass: "critical",
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh"
    });
  });

  it("allows harness bindings to be replaced without changing routing", () => {
    const profile = resolveModelProfile("independent-review", normalPolicy, {
      budgets: {
        balanced: { model: "custom-review-model", reasoningEffort: "high" }
      }
    });
    expect(profile.budgetClass).toBe("balanced");
    expect(profile.model).toBe("custom-review-model");
    expect(profile.reasoningEffort).toBe("high");
  });
});
