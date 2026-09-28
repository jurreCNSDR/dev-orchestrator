import type { CommandSpec } from "./command-runner.js";
import type { CommandFailure } from "./process.js";

export type WorkflowState =
  | "IDLE"
  | "SELECTING"
  | "PREFLIGHT"
  | "PLANNING"
  | "WAITING_FOR_OWNER"
  | "IMPLEMENTING"
  | "VERIFYING"
  | "SPECIAL_VERIFYING"
  | "REVIEWING"
  | "SECURITY_REVIEWING"
  | "FIXING"
  | "FINAL_VERIFY"
  | "FINALIZING"
  | "READY_TO_MERGE"
  | "COMPLETED"
  | "BLOCKED"
  | "FAILED"
  | "CANCELLED";

export type OwnerDecisionCategory =
  | "product"
  | "architecture"
  | "security"
  | "data"
  | "billing"
  | "infrastructure"
  | "scope"
  | "environment"
  | "irreversible";

export type DecisionDurability = "issue-only" | "durable";

export interface OwnerDecisionRequest {
  category: OwnerDecisionCategory;
  question: string;
  recommendation: string;
  options?: string[];
  durability: DecisionDurability;
  recordIn?: string[];
}

export interface OwnerDecisionRecord extends OwnerDecisionRequest {
  answer: string;
  answeredAt: string;
}

export type WorkflowRequirementMode = "yes" | "no" | "conditional" | "unspecified";

export interface WorkflowRequirements {
  normalImplementationFlow: boolean;
  ownerDecisionFirst: boolean;
  freshIndependentReview: boolean;
  adversarialSecurityReview: boolean;
  browserVerification: WorkflowRequirementMode;
  migrationVerification: WorkflowRequirementMode;
  externalServiceVerification: WorkflowRequirementMode;
  productionCredentialsRequired: boolean;
  ownerMergeRequired: boolean;
}

export type PolicyProvenance = "repository-default" | "issue-override" | "inferred" | "conservative-default";
export type WorkflowRequirementKey = keyof WorkflowRequirements;

export type IssueRisk = "low" | "normal" | "high";

export interface IssueExecutionPolicy {
  requirements: WorkflowRequirements;
  provenance?: Record<WorkflowRequirementKey, PolicyProvenance>;
  validation?: CommandSpec[];
  risk: IssueRisk;
  dependencies: number[];
}

export interface PlanResult {
  status: "READY" | "NEEDS_OWNER";
  plan: string[];
  affectedAreas: string[];
  risks: string[];
  verificationPlan: string[];
  decision?: OwnerDecisionRequest;
}

export type ExecutionStatus = "COMPLETED" | "NEEDS_OWNER" | "BLOCKED";

export interface ExecutionResult {
  status: ExecutionStatus;
  summary: string;
  validation: string[];
  risks: string[];
  decision?: OwnerDecisionRequest;
  scopeChange?: {
    reason: string;
    requiredChange: string;
    recommendation: string;
  };
}

export type FindingSeverity = "BLOCKER" | "DEFECT" | "FOLLOW_UP";

export interface ReviewFinding {
  severity: FindingSeverity;
  title: string;
  evidence: string;
  requirement: string;
  suggestedFix?: string;
  material?: boolean;
}

export interface ReviewResult {
  verdict: "PASS" | "FAIL";
  findings: ReviewFinding[];
}

export type ReviewKind = "independent" | "security";
export type SpecialVerificationKind = "browser" | "migration" | "external-service";

export interface SpecialVerificationResult {
  kind: SpecialVerificationKind;
  passed: boolean;
  evidence: string[];
  findings: ReviewFinding[];
}

export interface CommandCheck {
  command: string;
  passed: boolean;
  output: string;
  failure?: CommandFailure;
  exitCode?: number;
  truncated?: boolean;
}

export interface VerificationResult {
  passed: boolean;
  checks: CommandCheck[];
}

export interface ReviewRecord {
  kind: ReviewKind;
  commitSha: string;
  result: ReviewResult;
  createdAt: string;
}

export interface SpecialVerificationRecord {
  commitSha: string;
  result: SpecialVerificationResult;
  createdAt: string;
}

export type ModelRole =
  | "refine"
  | "plan"
  | "implement"
  | "remediate"
  | "independent-review"
  | "security-review"
  | "browser-verification"
  | "migration-verification"
  | "external-service-verification";

export type ModelBudgetClass = "economy" | "balanced" | "coding" | "premium" | "critical";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelInvocationProfile {
  budgetClass: ModelBudgetClass;
  model?: string;
  reasoningEffort: ReasoningEffort;
}

export interface RefinementQuestion {
  question: string;
  recommendation: string;
}

export interface RefinementSplitRecommendation {
  rationale: string;
  proposedSlices: string[];
  prerequisites?: string[];
}

export interface RefinementResult {
  status: "READY" | "NEEDS_OWNER" | "SPLIT_RECOMMENDED";
  proposedBody: string;
  questions: RefinementQuestion[];
  evidence: string[];
  splitRecommendation?: RefinementSplitRecommendation;
}

export interface RunState {
  /** Local persistence schema version. Older unversioned records are invalid. */
  schemaVersion: 1;
  repository: string;
  repositoryPath: string;
  /**
   * Canonical repository/record paths resolved when the run was created.
   * Resume blocks when the current configuration no longer matches these,
   * so a config edit cannot silently redirect a run at another repository.
   * Absent only on runs saved before path-boundary enforcement.
   */
  resolvedPaths?: {
    repositoryRoot: string;
    backlogRel: string;
    changelogRel: string;
  };
  issueNumber: number;
  issueTitle: string;
  state: WorkflowState;
  branch: string;
  worktreePath?: string;
  policy: IssueExecutionPolicy;
  reviewCycle: number;
  verificationRemediationCycle: number;
  baseSha?: string;
  implementationSha?: string;
  verificationSha?: string;
  reviewedSha?: string;
  finalSha?: string;
  plan?: PlanResult;
  execution?: ExecutionResult;
  verification?: VerificationResult;
  reviews: ReviewRecord[];
  specialVerifications: SpecialVerificationRecord[];
  requiredSpecialVerifications?: SpecialVerificationKind[];
  ownerDecisions: OwnerDecisionRecord[];
  pendingDecision?: OwnerDecisionRequest;
  /** GitHub's durable request identity, never an operational/poll timestamp. */
  pendingDecisionComment?: { id: number; createdAt: string };
  /**
   * Last observed near-miss owner-decision reply (issue #31). Operator
   * diagnostic only: records that a `/decision`-like reply was seen in
   * the request window but not accepted, with the reason. Never comment
   * body content. Cleared when the gate is answered. Lets `status` stay
   * pure while distinguishing "waiting, nothing seen" from "waiting, a
   * reply was seen but not accepted".
   */
  lastDecisionNearMiss?: {
    reason: "unrecognized-prefix" | "wrong-account" | "not-strictly-later";
    author: string;
    commentId?: number;
    observedAt: string;
  };
  pendingRemediationFindings?: ReviewFinding[];
  pendingRemediationSource?: "verification" | "review";
  /**
   * Durable owner-continuation token for remediation NEEDS_OWNER pauses.
   * Set only when an already-admitted remediation attempt pauses for an
   * owner answer that arrives on a later resume (not during watch). Grants
   * one continuation of that same attempt even when the charged counter
   * equals the budget. Consumed before the next harness call; rejected or
   * budget-blocked retries after consumption enforce the normal >= gate.
   * Never set at scheduling time, so interrupted (never-ran) reservations
   * keep blocking once exhausted.
   */
  pendingRemediationOwnerContinuation?: boolean;
  /**
   * Durable SHA boundary for a rejected write-capable harness result.
   * Persisted when implementation/remediation produced no trustworthy
   * structured output but left the worktree changed (dirty files or a new
   * commit). Resume must see both a clean tree and HEAD equal to headBefore
   * before another worker is invoked; a clean tree alone never clears a
   * worker-created commit. Cleared atomically with the transition out of
   * BLOCKED. `headBefore: null` means the pre-call SHA is unknown and
   * requires manual recovery.
   */
  rejectedWrite?: {
    stage: "implementation" | "remediation";
    headBefore: string | null;
    headAfter: string | null;
  };
  blockedReason?: string;
  lastGitHubFailure?: string;
  /**
   * Owner-supplied public-history correction for a run blocked on
   * forbidden internal attribution in the durable execution summary
   * (issue #24). Used only as the delivery-summary input to
   * changelog/PR-body builders; the original `execution.summary`
   * is retained for audit. Set via `resume --corrected-summary`.
   */
  correctedSummary?: string;
  pullRequest?: { number: number; url: string };
  createdAt: string;
  updatedAt: string;
}
