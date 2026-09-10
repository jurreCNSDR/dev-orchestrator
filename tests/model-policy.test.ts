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

  it("uses lower reasoning effort for economy and balanced Codex roles", () => {
    expect(resolveModelProfile("browser-verification", normalPolicy)).toMatchObject({
      budgetClass: "economy",
      model: "gpt-5.3-codex",
      reasoningEffort: "low"
    });
    expect(resolveModelProfile("plan", normalPolicy)).toMatchObject({
      budgetClass: "balanced",
      model: "gpt-5.3-codex",
      reasoningEffort: "medium"
    });
  });

  it("escalates high-risk feature implementation and security review deterministically", () => {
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

  it("spends premium on a high-risk decision but not again to record the approved decision", () => {
    const decisionPolicy: IssueExecutionPolicy = {
      ...normalPolicy,
      risk: "high",
      requirements: {
        ...normalPolicy.requirements,
        normalImplementationFlow: false,
        ownerDecisionFirst: true,
        adversarialSecurityReview: true
      }
    };

    expect(resolveModelProfile("plan", decisionPolicy).budgetClass).toBe("premium");
    expect(resolveModelProfile("implement", decisionPolicy).budgetClass).toBe("coding");
    expect(resolveModelProfile("independent-review", decisionPolicy).budgetClass).toBe("premium");
    expect(resolveModelProfile("security-review", decisionPolicy).budgetClass).toBe("critical");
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
