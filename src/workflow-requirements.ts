import type {
  IssueExecutionPolicy,
  IssueRisk,
  WorkflowRequirementMode,
  WorkflowRequirements
} from "./types.js";

const DEFAULTS: WorkflowRequirements = {
  normalImplementationFlow: true,
  ownerDecisionFirst: false,
  freshIndependentReview: true,
  adversarialSecurityReview: false,
  browserVerification: "no",
  migrationVerification: "no",
  externalServiceVerification: "no",
  productionCredentialsRequired: false,
  ownerMergeRequired: true
};

export function parseIssueExecutionPolicy(issueBody: string): IssueExecutionPolicy {
  return {
    requirements: parseWorkflowRequirements(issueBody),
    risk: parseRisk(issueBody),
    dependencies: parseDependencies(issueBody)
  };
}

/**
 * Refinement may clarify policy, but it must never make an existing safety gate
 * less strict. Callers should reject the refinement and require a separate
 * owner-authorized policy change when this returns any findings.
 */
export function findWorkflowPolicyWeakenings(originalBody: string, proposedBody: string): string[] {
  const original = parseWorkflowRequirements(originalBody);
  const proposed = parseWorkflowRequirements(proposedBody);
  const weakenings: string[] = [];

  const booleanRequirements: Array<keyof WorkflowRequirements> = [
    "ownerDecisionFirst",
    "freshIndependentReview",
    "adversarialSecurityReview",
    "productionCredentialsRequired",
    "ownerMergeRequired"
  ];
  for (const requirement of booleanRequirements) {
    if (original[requirement] && !proposed[requirement]) weakenings.push(requirement);
  }

  const modeRequirements: Array<keyof WorkflowRequirements> = [
    "browserVerification",
    "migrationVerification",
    "externalServiceVerification"
  ];
  for (const requirement of modeRequirements) {
    const originalMode = original[requirement] as WorkflowRequirementMode;
    const proposedMode = proposed[requirement] as WorkflowRequirementMode;
    if (modeStrength(proposedMode) < modeStrength(originalMode)) {
      weakenings.push(requirement);
    }
  }
  return weakenings;
}

export function parseWorkflowRequirements(issueBody: string): WorkflowRequirements {
  const section = getSection(issueBody, /^workflow requirements$/i);
  if (!section) return { ...DEFAULTS };

  const values = new Map<string, string>();
  for (const line of section.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+(.+?):\s*(.+?)\s*$/);
    if (!match) continue;
    values.set(normalizeLabel(match[1]), normalizeValue(match[2]));
  }

  return {
    normalImplementationFlow: booleanValue(values, ["normal implementation flow"], DEFAULTS.normalImplementationFlow),
    ownerDecisionFirst: booleanValue(
      values,
      ["owner decision first", "owner architecture decision first"],
      DEFAULTS.ownerDecisionFirst
    ),
    freshIndependentReview: booleanValue(values, ["fresh independent review"], DEFAULTS.freshIndependentReview),
    adversarialSecurityReview: booleanValue(
      values,
      ["adversarial security review", "security review"],
      DEFAULTS.adversarialSecurityReview
    ),
    browserVerification: modeValue(values, ["browser verification"], DEFAULTS.browserVerification),
    migrationVerification: modeValue(values, ["migration verification"], DEFAULTS.migrationVerification),
    externalServiceVerification: modeValue(
      values,
      ["external service verification"],
      DEFAULTS.externalServiceVerification
    ),
    productionCredentialsRequired: booleanValue(
      values,
      ["production credentials required"],
      DEFAULTS.productionCredentialsRequired
    ),
    ownerMergeRequired: booleanValue(values, ["owner merge required"], DEFAULTS.ownerMergeRequired)
  };
}

export function parseDependencies(issueBody: string): number[] {
  const section = getSection(issueBody, /^(dependencies(?:\s*\/\s*blocked by)?|blocked by)$/i);
  if (!section) return [];
  return [...new Set([...section.matchAll(/#(\d+)/g)].map((match) => Number(match[1])))];
}

export function parseRisk(issueBody: string): IssueRisk {
  const section = getSection(issueBody, /^risk$/i);
  const value = normalizeValue(section ?? "").toLowerCase();
  if (/\bhigh\b/.test(value)) return "high";
  if (/\blow\b/.test(value)) return "low";
  return "normal";
}

function getSection(markdown: string, heading: RegExp): string | null {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => {
    const match = line.match(/^#{1,6}\s+(.+?)\s*$/);
    return match ? heading.test(match[1].trim()) : false;
  });
  if (start < 0) return null;

  const body: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,6}\s+/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body.join("\n").trim();
}

function modeStrength(value: WorkflowRequirementMode): number {
  if (value === "yes") return 2;
  if (value === "conditional") return 1;
  return 0;
}

function normalizeLabel(value: string): string {
  return normalizeValue(value).toLowerCase().replace(/\s+/g, " ");
}

function normalizeValue(value: string): string {
  return value
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/`/g, "")
    .trim();
}

function findValue(values: Map<string, string>, labels: string[]): string | undefined {
  for (const label of labels) {
    const value = values.get(label);
    if (value !== undefined) return value;
  }
  return undefined;
}

function booleanValue(values: Map<string, string>, labels: string[], fallback: boolean): boolean {
  const value = findValue(values, labels);
  if (value === undefined) return fallback;
  return /^yes\b/i.test(value);
}

function modeValue(
  values: Map<string, string>,
  labels: string[],
  fallback: WorkflowRequirementMode
): WorkflowRequirementMode {
  const value = findValue(values, labels);
  if (value === undefined) return fallback;
  const normalized = value.toLowerCase();
  if (/conditional|unless|if\b/.test(normalized)) return "conditional";
  if (/^yes\b/.test(normalized)) return "yes";
  if (/^no\b/.test(normalized)) return "no";
  return "unspecified";
}
