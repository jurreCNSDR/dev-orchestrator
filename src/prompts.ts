import type {
  IssueExecutionPolicy,
  OwnerDecisionRecord,
  PlanResult,
  ReviewFinding,
  ReviewKind,
  SpecialVerificationKind
} from "./types.js";

export function refinementPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
}): string {
  return `Refine GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Inspect the target repository before asking questions. Read AGENTS.md, relevant product/architecture/security/design docs, docs/BACKLOG.md, current implementation and relevant tests. Do not edit files, create issues, change backlog ordering, or implement work.

Current issue body:
${input.issueBody || "(empty)"}

Produce an implementation-ready replacement body and concise repository-grounded evidence. Ask only unresolved material questions; include a recommendation for each. Recommend SPLIT_RECOMMENDED when the issue contains multiple independently valuable outcomes, an unapproved prerequisite, or cannot be safely bounded as one issue. NEEDS_OWNER is for material unresolved decisions that must be answered before this issue is ready. READY is allowed only when no material questions remain and no split is needed.

The proposedBody must contain these Markdown sections exactly by heading name:
Phase
Goal
Why now
Relevant repo docs
Acceptance criteria
Out of scope
Dependencies / blocked by
Risk
Verification requirements
Workflow requirements

Preserve the issue's intent, title-independent scope, and repository conventions. Do not invent roadmap changes. Return JSON only matching the requested schema.`;
}

export function planPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  policy: IssueExecutionPolicy;
}): string {
  const flowInstruction = input.policy.requirements.normalImplementationFlow
    ? "This is a normal implementation flow."
    : "This is NOT a normal implementation flow. Treat it as a research/decision issue: investigate the options and decision evidence first; after owner approval, only the issue's explicit documentation/ADR/proof obligations become writable work. Do not turn the decision issue into production feature implementation.";

  return `Plan GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md, relevant durable repository docs (including accepted/open decisions), current code and tests before proposing work.

Issue contract:\n${input.issueBody}

Parsed workflow policy (authoritative routing metadata):\n${JSON.stringify(input.policy, null, 2)}

${flowInstruction}

Return JSON only matching the requested schema.

Rules:
- The issue's Workflow requirements are the primary execution contract.
- If ownerDecisionFirst=true, investigate enough to formulate the concrete owner decision, recommend an option, return NEEDS_OWNER, and do not implement.
- If ownerDecisionFirst=false, return READY unless you discover a genuinely unresolved material product, architecture, security, data, billing, infrastructure, scope or irreversible decision.
- Do not ask the owner about ordinary reversible engineering ambiguity. Resolve it using the smallest repository-consistent interpretation.
- Check existing durable decisions before asking a question; never re-ask a decision already recorded by the repository.
- Mark decisions durable when they must constrain later issues and identify the source-of-truth files that should record them.
- Produce a concise verificationPlan derived from acceptance criteria, issue Verification requirements and Workflow requirements. Baseline commands are handled separately by the orchestrator.
- Do not expand issue scope and do not implement anything in this stage.`;
}

export function implementPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  policy: IssueExecutionPolicy;
  plan: PlanResult;
  ownerDecisions: OwnerDecisionRecord[];
}): string {
  const flowInstruction = input.policy.requirements.normalImplementationFlow
    ? "Execute the bounded implementation required by the issue."
    : "This is a research/decision flow, not a normal feature build. The research/decision itself happened during planning/owner approval. Now write only the accepted decision, required ADR/durable-doc changes, proof/research tests, or other explicit post-decision acceptance criteria. Do NOT implement the production feature that the decision is meant to guide unless the issue explicitly requires that implementation.";

  return `Implement GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md and the relevant repository docs/code. Stay strictly inside the issue contract.

Issue contract:\n${input.issueBody}

Workflow policy:\n${JSON.stringify(input.policy, null, 2)}

Approved plan:\n${JSON.stringify(input.plan.plan, null, 2)}

Owner decisions that are authoritative for this run:\n${JSON.stringify(input.ownerDecisions, null, 2)}

${flowInstruction}

Work through the issue's authorized writable obligations → focused tests/proofs → self-verification.

Important gates:
- Return COMPLETED only when the authorized work is ready for deterministic verification.
- If you discover a material owner-level decision that was not known during planning, stop before making that decision and return NEEDS_OWNER with one concrete question and recommendation.
- If satisfying the issue requires a material scope change, do not silently broaden the issue. Return NEEDS_OWNER with category=scope and describe the required change.
- If an external prerequisite prevents progress, return BLOCKED and explain it in summary/risks rather than pretending completion.
- Ordinary reversible implementation choices remain autonomous.
- When an owner decision is marked durable, update the indicated durable source-of-truth documentation as part of this issue where applicable.
- Do not commit, push, create/close issues, create a PR, edit backlog/changelog completion history, or merge. The orchestrator owns publication.

Return JSON only matching the requested completion schema with concrete validation evidence and unresolved risks.`;
}

export function reviewPrompt(input: {
  kind: ReviewKind;
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  policy: IssueExecutionPolicy;
  diff: string;
  validation: string[];
}): string {
  const focus = input.kind === "security"
    ? `This is the required adversarial security review. Follow the actual trust boundaries and attack surfaces touched by the diff. Prioritize authentication/authorization confusion, tenant isolation, secret/PII exposure, untrusted external inputs, state-transition integrity, public/private boundaries and failure behavior where relevant.`
    : `This is the fresh independent implementation review. Verify the issue contract against actual code and behavior, not the implementer's narrative.`;
  const flowInstruction = input.policy.requirements.normalImplementationFlow
    ? "Judge the bounded implementation against the issue."
    : "This is a research/decision issue. In addition to correctness, verify that the change records the approved decision and required proof/docs without leaking into the production implementation that the issue explicitly deferred.";

  return `Perform a fresh ${input.kind} review of GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md and relevant durable docs/code. Assume the implementation may be wrong. Do not edit files.

${focus}
${flowInstruction}

Issue contract:\n${input.issueBody}

Workflow policy:\n${JSON.stringify(input.policy, null, 2)}

Validation already executed:\n${input.validation.join("\n") || "None supplied"}

Exact diff under review:\n${input.diff}

Also inspect scope hygiene: every changed implementation file must be plausibly required by the issue. Unrelated refactors, dependency churn or speculative abstractions are defects when they materially broaden the diff.

Classify every finding:
- BLOCKER: security/data correctness, failed acceptance criterion, broken required verification, or another issue that prevents completion.
- DEFECT: demonstrable implementation error within issue scope.
- FOLLOW_UP: improvement/refactor/speculative concern/adjacent work outside scope. Set material=true only when the discovery is important enough to preserve for later work.

FOLLOW_UP findings never authorize implementation inside this issue and do not make the verdict FAIL. Reviewers do not create new product scope.
Return PASS only when there are no unresolved BLOCKER or DEFECT findings.
Return JSON only matching the requested review schema.`;
}

export function remediationPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  policy: IssueExecutionPolicy;
  ownerDecisions: OwnerDecisionRecord[];
  findings: ReviewFinding[];
}): string {
  const authorized = input.findings.filter((finding) => finding.severity !== "FOLLOW_UP");
  const flowInstruction = input.policy.requirements.normalImplementationFlow
    ? "Keep the fix within the current implementation scope."
    : "This remains a research/decision issue. Remediation may correct the accepted ADR/docs/proof obligations but must not implement the deferred production feature.";

  return `Remediate only the authorized findings for GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Issue contract:\n${input.issueBody}

Workflow policy:\n${JSON.stringify(input.policy, null, 2)}

Owner decisions:\n${JSON.stringify(input.ownerDecisions, null, 2)}

Authorized findings:\n${JSON.stringify(authorized, null, 2)}

${flowInstruction}

Fix only BLOCKER/DEFECT findings. Do not implement FOLLOW_UP suggestions or adjacent scope. If remediation itself reveals a material new owner decision or scope expansion, return NEEDS_OWNER instead of silently deciding. Re-run focused verification. Do not commit, push, open/close issues, create PRs, or merge.

Return JSON only matching the requested completion schema.`;
}

export function specialVerificationPrompt(input: {
  kind: SpecialVerificationKind;
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  policy: IssueExecutionPolicy;
  plannedVerification: string[];
}): string {
  const instructions: Record<SpecialVerificationKind, string> = {
    browser: "Exercise the real user-facing acceptance criteria in an actual browser where the environment supports it. Check relevant happy/error/loading/validation states, responsive behavior, console errors and failed network requests. Code inspection alone is not browser verification.",
    migration: "Verify migration behavior against appropriate disposable/local databases where available. Check fresh application, repeated application, existing-data/backward-compatibility implications, constraints and schema drift relevant to the issue. Never touch production data.",
    "external-service": "Verify the relevant external integration using the safest approved non-production mechanism available. Do not use production credentials or perform production mutations unless the issue explicitly requires them and the owner has separately authorized that boundary."
  };

  return `Perform ${input.kind} verification for GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md, the issue and relevant docs/code. This is verification only: do not modify tracked implementation files or broaden scope.

Issue contract:\n${input.issueBody}

Workflow policy:\n${JSON.stringify(input.policy, null, 2)}

Planned issue-specific verification:\n${JSON.stringify(input.plannedVerification, null, 2)}

${instructions[input.kind]}

Return passed=true only with concrete executed evidence. If a required check cannot run, return passed=false with a BLOCKER explaining why. Return JSON only matching the requested verification schema.`;
}
