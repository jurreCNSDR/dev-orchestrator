import { describe, expect, it } from "vitest";
import { compileIssueExecutionPolicy, findWorkflowPolicyWeakenings, mergePolicyFloor, parseIssueExecutionPolicy, parseWorkflowRequirements } from "../src/workflow-requirements.js";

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

  it("compiles repository defaults, issue overrides, validation, and provenance", () => {
    const policy = compileIssueExecutionPolicy(`## Workflow requirements
- Fresh independent review: No
- Browser verification: Yes
- Owner merge required: No
`, {
      validation: ["pnpm test"],
      workflowDefaults: {
        freshIndependentReview: true,
        adversarialSecurityReview: true,
        browserVerification: "conditional",
        ownerMergeRequired: true
      }
    });

    expect(policy.requirements).toMatchObject({
      freshIndependentReview: true,
      adversarialSecurityReview: true,
      browserVerification: "yes",
      ownerMergeRequired: true
    });
    expect(policy.provenance!).toMatchObject({
      freshIndependentReview: "repository-default",
      adversarialSecurityReview: "repository-default",
      browserVerification: "issue-override",
      ownerMergeRequired: "repository-default"
    });
    expect(policy.validation).toEqual(["pnpm test"]);
  });

  it("uses conservative fallbacks for malformed defaults and values", () => {
    const policy = compileIssueExecutionPolicy(`## Workflow requirements
- Fresh independent review: maybe
- Migration verification: ???
`, {
      validation: [],
      workflowDefaults: { freshIndependentReview: "maybe", migrationVerification: "unexpected" }
    });

    expect(policy.requirements.freshIndependentReview).toBe(true);
    expect(policy.requirements.migrationVerification).toBe("no");
    expect(policy.provenance!.freshIndependentReview).toBe("conservative-default");
    expect(policy.provenance!.migrationVerification).toBe("conservative-default");
  });

  it("infers stricter review and special verification from risk and changed files", () => {
    const policy = compileIssueExecutionPolicy(`## Risk
High
`, { validation: [], workflowDefaults: {} }, {
      changedFiles: ["app/page.tsx", "db/migrations/001.sql"]
    });

    expect(policy.requirements.adversarialSecurityReview).toBe(true);
    expect(policy.provenance!.adversarialSecurityReview).toBe("inferred");
    expect(policy.requirements.browserVerification).toBe("conditional");
    expect(policy.requirements.migrationVerification).toBe("conditional");
    expect(policy.provenance!.browserVerification).toBe("inferred");
  });

  it("treats the saved policy as a floor across resume", () => {
    const floor = compileIssueExecutionPolicy(`## Workflow requirements
- Fresh independent review: Yes
`, { validation: ["pnpm test"], workflowDefaults: { freshIndependentReview: false } });
    const weakenedCandidate = compileIssueExecutionPolicy("", { validation: ["pnpm test"], workflowDefaults: { freshIndependentReview: false } });
    const preserved = mergePolicyFloor(floor, weakenedCandidate);

    expect(preserved.policy.requirements.freshIndependentReview).toBe(true);
    expect(preserved.policy.provenance!.freshIndependentReview).toBe("issue-override");
    expect(preserved.strengthened).toBe(false);
  });

  it("accepts a newly added owner gate only as a strengthening change", () => {
    const floor = compileIssueExecutionPolicy("", { validation: [], workflowDefaults: {} });
    const candidate = compileIssueExecutionPolicy(`## Workflow requirements
- Owner decision first: Yes
`, { validation: [], workflowDefaults: {} });
    const merged = mergePolicyFloor(floor, candidate);

    expect(merged.policy.requirements.ownerDecisionFirst).toBe(true);
    expect(merged.strengthened).toBe(true);
  });

  it("allows an issue body to override normalImplementationFlow in both directions (issue #29)", () => {
    const toResearch = compileIssueExecutionPolicy(`## Workflow requirements
- Normal implementation flow: No
`, { validation: [], workflowDefaults: { normalImplementationFlow: true } });
    expect(toResearch.requirements.normalImplementationFlow).toBe(false);
    expect(toResearch.provenance!.normalImplementationFlow).toBe("issue-override");

    const toNormal = compileIssueExecutionPolicy(`## Workflow requirements
- Normal implementation flow: Yes
`, { validation: [], workflowDefaults: { normalImplementationFlow: false } });
    expect(toNormal.requirements.normalImplementationFlow).toBe(true);
    expect(toNormal.provenance!.normalImplementationFlow).toBe("issue-override");

    const staysResearch = compileIssueExecutionPolicy("", { validation: [], workflowDefaults: { normalImplementationFlow: false } });
    expect(staysResearch.requirements.normalImplementationFlow).toBe(false);
    expect(staysResearch.provenance!.normalImplementationFlow).toBe("repository-default");
  });

  it("adopts the latest normalImplementationFlow value across resume (issue #29)", () => {
    const floorNormal = compileIssueExecutionPolicy("", { validation: [], workflowDefaults: { normalImplementationFlow: true } });
    const candidateResearch = compileIssueExecutionPolicy(`## Workflow requirements
- Normal implementation flow: No
`, { validation: [], workflowDefaults: { normalImplementationFlow: true } });
    const toResearch = mergePolicyFloor(floorNormal, candidateResearch);
    expect(toResearch.policy.requirements.normalImplementationFlow).toBe(false);
    expect(toResearch.policy.provenance!.normalImplementationFlow).toBe("issue-override");
    expect(toResearch.strengthened).toBe(true);

    const floorResearch = compileIssueExecutionPolicy("", { validation: [], workflowDefaults: { normalImplementationFlow: false } });
    const candidateNormal = compileIssueExecutionPolicy(`## Workflow requirements
- Normal implementation flow: Yes
`, { validation: [], workflowDefaults: { normalImplementationFlow: false } });
    const toNormal = mergePolicyFloor(floorResearch, candidateNormal);
    expect(toNormal.policy.requirements.normalImplementationFlow).toBe(true);
    expect(toNormal.policy.provenance!.normalImplementationFlow).toBe("issue-override");
    expect(toNormal.strengthened).toBe(true);
  });

  it("never reports normalImplementationFlow as a refinement weakening (issue #29)", () => {
    const original = `## Workflow requirements
- Normal implementation flow: Yes
- Fresh independent review: Yes
`;
    const toResearch = `## Workflow requirements
- Normal implementation flow: No
- Fresh independent review: Yes
`;
    expect(findWorkflowPolicyWeakenings(original, toResearch)).toEqual([]);

    const backToNormal = findWorkflowPolicyWeakenings(toResearch, original);
    expect(backToNormal).toEqual([]);

    const withWeakening = `## Workflow requirements
- Normal implementation flow: No
- Fresh independent review: No
`;
    expect(findWorkflowPolicyWeakenings(original, withWeakening)).toEqual(["freshIndependentReview"]);
  });
});
