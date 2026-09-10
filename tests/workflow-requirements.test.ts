import { describe, expect, it } from "vitest";
import { parseIssueExecutionPolicy, parseWorkflowRequirements } from "../src/workflow-requirements.js";

describe("workflow requirements", () => {
  it("parses the ROI Calculator workflow contract including conditional wording", () => {
    const body = `## Dependencies / blocked by
- Blocked by #7

## Risk
High

## Workflow requirements
- Normal implementation flow: Yes
- Owner architecture decision first: No
- Fresh independent review: Yes
- Adversarial security review: Yes
- Browser verification: No
- Migration verification: No unless the approved contract requires an additive change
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
