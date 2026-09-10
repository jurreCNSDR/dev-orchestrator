import { describe, expect, it } from "vitest";
import { parseIssueExecutionPolicy, parseWorkflowRequirements } from "../src/workflow-requirements.js";

describe("workflow requirements", () => {
  it("parses the real ROI Calculator workflow contract including emphasis and conditional wording", () => {
    const body = `## Dependencies / blocked by
- Blocked by #7

## Risk
High

## Workflow requirements
- Normal implementation flow: **Yes**
- Owner architecture decision first: **No**
- Fresh independent review: **Yes**
- Adversarial security review: **Yes**
- Browser verification: **No**
- Migration verification: **No unless the approved contract requires an additive change**
`;

    const policy = parseIssueExecutionPolicy(body);
    expect(policy.dependencies).toEqual([7]);
    expect(policy.risk).toBe("high");
    expect(policy.requirements).toMatchObject({
      normalImplementationFlow: true,
      ownerDecisionFirst: false,
      freshIndependentReview: true,
      adversarialSecurityReview: true,
      browserVerification: "no",
      migrationVerification: "conditional"
    });
  });

  it("routes explicit research/decision issues away from normal feature implementation", () => {
    const body = `## Workflow requirements
- Normal implementation flow: **No — research/decision flow**
- Owner architecture decision first: **Yes**
- Fresh independent review: **Yes**
- Adversarial security review: **Yes**
`;

    const policy = parseIssueExecutionPolicy(body);
    expect(policy.requirements.normalImplementationFlow).toBe(false);
    expect(policy.requirements.ownerDecisionFirst).toBe(true);
    expect(policy.requirements.freshIndependentReview).toBe(true);
    expect(policy.requirements.adversarialSecurityReview).toBe(true);
  });

  it("uses conservative workflow defaults when the section is absent", () => {
    expect(parseWorkflowRequirements("## Goal\nDo the thing.")).toEqual({
      normalImplementationFlow: true,
      ownerDecisionFirst: false,
      freshIndependentReview: true,
      adversarialSecurityReview: false,
      browserVerification: "no",
      migrationVerification: "no",
      externalServiceVerification: "no",
      productionCredentialsRequired: false,
      ownerMergeRequired: true
    });
  });
});
