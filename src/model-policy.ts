import type {
  IssueExecutionPolicy,
  ModelBudgetClass,
  ModelInvocationProfile,
  ModelRole,
  ReasoningEffort
} from "./types.js";

export interface ModelBudgetBinding {
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface ModelPolicyConfig {
  roleBudgets?: Partial<Record<ModelRole, ModelBudgetClass>>;
  budgets?: Partial<Record<ModelBudgetClass, ModelBudgetBinding>>;
}

const DEFAULT_ROLE_BUDGETS: Record<ModelRole, ModelBudgetClass> = {
  refine: "balanced",
  plan: "balanced",
  implement: "coding",
  remediate: "coding",
  "independent-review": "balanced",
  "security-review": "premium",
  "browser-verification": "economy",
  "migration-verification": "balanced",
  "external-service-verification": "economy"
};

// These are the current Codex-harness defaults. Budget classes are the durable
// policy; model IDs are replaceable harness bindings. OpenCode can later bind the
// same economy/balanced classes to cheaper models such as Luna/Terra or local
// models without changing workflow semantics.
const DEFAULT_BUDGETS: Record<ModelBudgetClass, Required<ModelBudgetBinding>> = {
  economy: { model: "gpt-5.3-codex", reasoningEffort: "low" },
  balanced: { model: "gpt-5.3-codex", reasoningEffort: "medium" },
  coding: { model: "gpt-5.3-codex", reasoningEffort: "high" },
  premium: { model: "gpt-5.6-sol", reasoningEffort: "high" },
  critical: { model: "gpt-5.6-sol", reasoningEffort: "xhigh" }
};

export function resolveModelProfile(
  role: ModelRole,
  issuePolicy: IssueExecutionPolicy,
  config: ModelPolicyConfig = {}
): ModelInvocationProfile {
  let budgetClass = config.roleBudgets?.[role] ?? DEFAULT_ROLE_BUDGETS[role];

  // Spend premium budget where a high-risk judgement mistake is expensive. A
  // research/decision issue still gets premium planning/review, but once the owner
  // has decided, merely recording the accepted ADR/docs/proof obligations does not
  // need to re-pay the premium implementation tier.
  if (issuePolicy.risk === "high") {
    const judgementHeavy = ["plan", "independent-review", "migration-verification"].includes(role);
    const highRiskFeatureWrite = issuePolicy.requirements.normalImplementationFlow &&
      ["implement", "remediate"].includes(role);

    if (judgementHeavy || highRiskFeatureWrite) budgetClass = "premium";
    if (role === "security-review") budgetClass = "critical";
  }

  if (issuePolicy.requirements.ownerDecisionFirst && role === "plan") {
    budgetClass = "premium";
  }

  const defaults = DEFAULT_BUDGETS[budgetClass];
  const override = config.budgets?.[budgetClass];

  return {
    budgetClass,
    model: override?.model ?? defaults.model,
    reasoningEffort: override?.reasoningEffort ?? defaults.reasoningEffort
  };
}

export function describeDefaultModelPolicy(): Record<ModelBudgetClass, Required<ModelBudgetBinding>> {
  return structuredClone(DEFAULT_BUDGETS);
}
