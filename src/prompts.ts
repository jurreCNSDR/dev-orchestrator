import type { ReviewFinding } from "./types.js";

export function planPrompt(issueNumber: number, issueTitle: string, issueBody: string): string {
  return `Plan GitHub issue #${issueNumber}: ${issueTitle}.

Read AGENTS.md and only the repository docs/code relevant to this issue before deciding anything.

Issue contract:\n${issueBody}

Return JSON only matching the requested schema.

Rules:
- Use READY when the issue can proceed using normal reversible implementation choices.
- Use NEEDS_OWNER only when implementation truly requires a material product, architecture, security, data, billing, infrastructure, or irreversible decision reserved for the owner.
- A plan is not an approval request.
- Resolve minor reversible ambiguity using the smallest repository-consistent interpretation.
- Do not expand issue scope.
- Do not implement anything in this stage.`;
}

export function implementPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  ownerDecision?: string;
}): string {
  return `Implement GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md and the repository documentation/code relevant to the issue. Stay strictly within scope.

Issue contract:\n${input.issueBody}
${input.ownerDecision ? `\nOwner decision that must be followed:\n${input.ownerDecision}\n` : ""}
Work through research → implementation → tests → self-verification.

Do not commit, push, create/close issues, create a PR, edit public workflow history, or merge. The orchestrator owns publication.

Return JSON only matching the requested completion schema with concrete validation evidence and unresolved risks.`;
}

export function reviewPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  diff: string;
  validation: string[];
}): string {
  return `Perform a fresh independent adversarial review of GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Read AGENTS.md and the relevant durable docs/code. Assume the implementation may be wrong. Do not edit files.

Issue contract:\n${input.issueBody}

Validation already executed:\n${input.validation.join("\n") || "None supplied"}

Diff against base branch:\n${input.diff}

Classify every finding:
- BLOCKER: security/data correctness, failed acceptance criterion, or validation failure preventing completion.
- DEFECT: demonstrable implementation error within issue scope.
- FOLLOW_UP: improvement/refactor/speculative concern/adjacent work outside scope.

FOLLOW_UP findings do not make the verdict FAIL. Reviewers do not create new scope.
Return PASS only when there are no unresolved BLOCKER or DEFECT findings.
Return JSON only matching the requested review schema.`;
}

export function remediationPrompt(input: {
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  findings: ReviewFinding[];
}): string {
  const authorized = input.findings.filter((finding) => finding.severity !== "FOLLOW_UP");
  return `Remediate only the authorized review findings for GitHub issue #${input.issueNumber}: ${input.issueTitle}.

Issue contract:\n${input.issueBody}

Authorized findings:\n${JSON.stringify(authorized, null, 2)}

Fix only BLOCKER/DEFECT findings. Do not implement FOLLOW_UP suggestions or adjacent scope. Re-run focused verification. Do not commit, push, open/close issues, create PRs, or merge.

Return JSON only matching the requested completion schema.`;
}
