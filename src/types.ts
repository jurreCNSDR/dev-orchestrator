export type WorkflowState =
  | "IDLE"
  | "SELECTING"
  | "PLANNING"
  | "WAITING_FOR_OWNER"
  | "IMPLEMENTING"
  | "VERIFYING"
  | "REVIEWING"
  | "FIXING"
  | "FINAL_VERIFY"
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
  | "irreversible";

export interface PlanResult {
  status: "READY" | "NEEDS_OWNER";
  plan: string[];
  affectedAreas: string[];
  risks: string[];
  decision?: {
    category: OwnerDecisionCategory;
    question: string;
    recommendation: string;
    options?: string[];
  };
}

export type FindingSeverity = "BLOCKER" | "DEFECT" | "FOLLOW_UP";

export interface ReviewFinding {
  severity: FindingSeverity;
  title: string;
  evidence: string;
  requirement: string;
  suggestedFix?: string;
}

export interface ReviewResult {
  verdict: "PASS" | "FAIL";
  findings: ReviewFinding[];
}

export interface ExecutionResult {
  summary: string;
  validation: string[];
  risks: string[];
}

export interface RunState {
  repository: string;
  repositoryPath: string;
  issueNumber: number;
  issueTitle: string;
  state: WorkflowState;
  branch: string;
  worktreePath?: string;
  reviewCycle: number;
  ownerDecision?: string;
  createdAt: string;
  updatedAt: string;
}
