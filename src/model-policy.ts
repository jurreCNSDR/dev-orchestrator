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
  plan: "balanced",
  implement: "coding",
  remediate: "coding",
  "independent-review": "balanced",
  "security-review": "premium",
  "browser-verification": "economy",
  "migration-verification": "balanced",
  "external-service-verification": "economy"
};

// These are deliberately current, replaceable bindings. The workflow routes to a
// budget class; a harness/provider adapter is responsible for mapping the class to
// a concrete model. OpenCode can therefore use different providers without changing
// workflow semantics.
const DEFAULT_BUDGETS: Record<ModelBudgetClass, Required<ModelBudgetBinding>> = {
  economy: { model: "gpt-5.6-luna", reasoningEffort: "low" },
  balanced: { model: "gpt-5.6-terra", reasoningEffort: "medium" },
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

  // Risk escalation is deterministic. High-risk work is allowed to spend more on
  // the stages where judgement errors are most expensive, while mechanical
  // verification stays cheap.
  if (issuePolicy.risk === "high") {
    if (["plan", "implement", "remediate", "independent-review", "migration-verification"].includes(role)) {
      budgetClass = "premium";
    }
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
