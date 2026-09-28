import type { OrchestratorConfig } from "./config.js";
import type { IssueExecutionPolicy, IssueRisk, PolicyProvenance, WorkflowRequirementKey, WorkflowRequirementMode, WorkflowRequirements } from "./types.js";

const DEFAULTS: WorkflowRequirements = {
  normalImplementationFlow: true, ownerDecisionFirst: false, freshIndependentReview: true,
  adversarialSecurityReview: false, browserVerification: "no", migrationVerification: "no",
  externalServiceVerification: "no", productionCredentialsRequired: false, ownerMergeRequired: true
};
const BOOLEAN_KEYS: Array<keyof WorkflowRequirements> = ["normalImplementationFlow", "ownerDecisionFirst", "freshIndependentReview", "adversarialSecurityReview", "productionCredentialsRequired", "ownerMergeRequired"];
const MODE_KEYS: Array<keyof WorkflowRequirements> = ["browserVerification", "migrationVerification", "externalServiceVerification"];
const ALL_KEYS = [...BOOLEAN_KEYS, ...MODE_KEYS] as Array<keyof WorkflowRequirements>;

export function parseIssueExecutionPolicy(issueBody: string): IssueExecutionPolicy { return compileIssueExecutionPolicy(issueBody); }

export function compileIssueExecutionPolicy(issueBody: string, config?: Pick<OrchestratorConfig, "validation" | "workflowDefaults">, context: { changedFiles?: string[] } = {}): IssueExecutionPolicy {
  const issueValues = parseRequirementValues(issueBody);
  const requirements = { ...DEFAULTS };
  const provenance = {} as Record<WorkflowRequirementKey, PolicyProvenance>;
  for (const key of ALL_KEYS) {
    const repositoryValue = config?.workflowDefaults?.[key];
    const parsedRepository = parseValue(key, repositoryValue);
    if (parsedRepository === undefined) {
      requirements[key] = DEFAULTS[key] as never; provenance[key] = "conservative-default";
    } else {
      requirements[key] = parsedRepository as never; provenance[key] = "repository-default";
    }
    const issueValue = issueValues.get(key);
    if (issueValue === undefined) continue;
    const parsedIssue = parseValue(key, issueValue);
    if (parsedIssue === undefined) { provenance[key] = "conservative-default"; continue; }
    // Exception documented in docs/ARCHITECTURE.md (issue #29): normalImplementationFlow
    // is a work-type selector, not a safety gate, so the issue body may override the
    // repository default in both directions.
    if (key === "normalImplementationFlow" || isAtLeastAsStrict(key, parsedIssue, requirements[key])) {
      requirements[key] = parsedIssue as never; provenance[key] = "issue-override";
    }
  }
  const risk = parseRisk(issueBody);
  const inferred = inferRequirements(requirements, provenance, risk, issueBody, context.changedFiles ?? []);
  return { requirements: inferred.requirements, provenance: inferred.provenance, validation: config?.validation ?? [], risk, dependencies: parseDependencies(issueBody) };
}

export function strengthenPolicy(policy: IssueExecutionPolicy, issueBody: string, changedFiles: string[]): IssueExecutionPolicy {
  const inferred = inferRequirements({ ...policy.requirements }, { ...policy.provenance ?? conservativeProvenance() }, policy.risk, issueBody, changedFiles);
  return { ...policy, requirements: inferred.requirements, provenance: inferred.provenance };
}

export function mergePolicyFloor(floor: IssueExecutionPolicy, candidate: IssueExecutionPolicy): { policy: IssueExecutionPolicy; strengthened: boolean } {
  const requirements = { ...floor.requirements };
  const provenance = { ...floor.provenance ?? conservativeProvenance() };
  let strengthened = false;
  for (const key of ALL_KEYS) {
    // Same exception as compileIssueExecutionPolicy (issue #29): resume adopts the
    // latest issue value for normalImplementationFlow instead of holding the floor.
    if (key === "normalImplementationFlow" || isAtLeastAsStrict(key, candidate.requirements[key], floor.requirements[key])) {
      if (candidate.requirements[key] !== floor.requirements[key]) strengthened = true;
      requirements[key] = candidate.requirements[key] as never;
      provenance[key] = candidate.provenance?.[key] ?? provenance[key]!;
    }
  }
  const validation = [...new Map([...(floor.validation ?? []), ...(candidate.validation ?? [])].map((command) => [JSON.stringify(command), command])).values()];
  const dependencies = [...new Set([...floor.dependencies, ...candidate.dependencies])];
  const risk = riskStrength(candidate.risk) >= riskStrength(floor.risk) ? candidate.risk : floor.risk;
  if (risk !== floor.risk || dependencies.length !== floor.dependencies.length || validation.length !== (floor.validation ?? []).length) strengthened = true;
  return {
    policy: { ...candidate, requirements, provenance, validation, dependencies, risk },
    strengthened
  };
}

function conservativeProvenance(): Record<WorkflowRequirementKey, PolicyProvenance> {
  return Object.fromEntries(ALL_KEYS.map((key) => [key, "conservative-default"])) as Record<WorkflowRequirementKey, PolicyProvenance>;
}

export function formatEffectivePolicy(policy: IssueExecutionPolicy): string { return JSON.stringify(policy, null, 2); }

export function findWorkflowPolicyWeakenings(originalBody: string, proposedBody: string): string[] {
  const original = parseWorkflowRequirements(originalBody), proposed = parseWorkflowRequirements(proposedBody), weakenings: string[] = [];
  // normalImplementationFlow excluded by design (issue #29): bidirectional issue
  // override is allowed because it selects work type, not safety-gate strength.
  for (const key of [...BOOLEAN_KEYS.filter((item) => item !== "normalImplementationFlow"), ...MODE_KEYS]) {
    if (!isAtLeastAsStrict(key, proposed[key], original[key])) weakenings.push(key);
  }
  return weakenings;
}

export function parseWorkflowRequirements(issueBody: string): WorkflowRequirements {
  const values = parseRequirementValues(issueBody), result = { ...DEFAULTS };
  for (const key of ALL_KEYS) { const parsed = parseValue(key, values.get(key)); if (parsed !== undefined) result[key] = parsed as never; }
  return result;
}

function inferRequirements(requirements: WorkflowRequirements, provenance: Record<WorkflowRequirementKey, PolicyProvenance>, risk: IssueRisk, issueBody: string, changedFiles: string[]) {
  const result = { requirements: { ...requirements }, provenance: { ...provenance } };
  if (risk === "high") { setStricter(result, "adversarialSecurityReview", true); setStricter(result, "freshIndependentReview", true); }
  if (changedFiles.some((file) => /(^|\/)(app|pages|components)(\/|$)|\.(tsx|jsx|css|scss)$/i.test(file))) setStricter(result, "browserVerification", "conditional");
  if (changedFiles.some((file) => /(^|\/)(migrations?|drizzle)(\/|$)|\.sql$/i.test(file))) setStricter(result, "migrationVerification", "conditional");
  if (/\b(provider|integration|webhook|external service|api)\b/i.test(issueBody) && changedFiles.some((file) => /provider|adapter|integration|webhook|client/i.test(file))) setStricter(result, "externalServiceVerification", "conditional");
  return result;
}

function setStricter(result: { requirements: WorkflowRequirements; provenance: Record<WorkflowRequirementKey, PolicyProvenance> }, key: keyof WorkflowRequirements, value: WorkflowRequirements[keyof WorkflowRequirements]): void {
  if (isAtLeastAsStrict(key, value, result.requirements[key]) && !isAtLeastAsStrict(key, result.requirements[key], value)) { result.requirements[key] = value as never; result.provenance[key] = "inferred"; }
}

function isAtLeastAsStrict(key: keyof WorkflowRequirements, candidate: unknown, current: unknown): boolean {
  if (key === "normalImplementationFlow") return normalFlowStrength(candidate as boolean) >= normalFlowStrength(current as boolean);
  if (typeof current === "boolean" && typeof candidate === "boolean") return !current || candidate;
  return modeStrength(candidate as WorkflowRequirementMode) >= modeStrength(current as WorkflowRequirementMode);
}

function normalFlowStrength(value: boolean): number { return value ? 0 : 1; }
function riskStrength(value: IssueRisk): number { return value === "high" ? 2 : value === "normal" ? 1 : 0; }

function parseRequirementValues(issueBody: string): Map<WorkflowRequirementKey, string> {
  const section = getSection(issueBody, /^workflow requirements$/i), values = new Map<WorkflowRequirementKey, string>();
  for (const line of (section ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+(.+?):\s*(.+?)\s*$/); if (!match) continue;
    const key = labelToKey(normalizeLabel(match[1])); if (key) values.set(key, normalizeValue(match[2]));
  }
  return values;
}

function labelToKey(label: string): WorkflowRequirementKey | undefined {
  return ({ "normal implementation flow": "normalImplementationFlow", "owner decision first": "ownerDecisionFirst", "owner architecture decision first": "ownerDecisionFirst", "fresh independent review": "freshIndependentReview", "adversarial security review": "adversarialSecurityReview", "security review": "adversarialSecurityReview", "browser verification": "browserVerification", "migration verification": "migrationVerification", "external service verification": "externalServiceVerification", "production credentials required": "productionCredentialsRequired", "owner merge required": "ownerMergeRequired" } as Record<string, WorkflowRequirementKey>)[label];
}

function parseValue(key: keyof WorkflowRequirements, value: unknown): boolean | WorkflowRequirementMode | undefined {
  if (BOOLEAN_KEYS.includes(key)) {
    if (typeof value === "boolean") return value;
    if (typeof value !== "string") return undefined;
    if (/^yes\b/i.test(value) || /^true\b/i.test(value)) return true;
    if (/^no\b/i.test(value) || /^false\b/i.test(value)) return false;
    return undefined;
  }
  if (typeof value !== "string") return undefined;
  const normalized = value.toLowerCase();
  if (/^conditional\b|\bunless\b|\bif\b/.test(normalized)) return "conditional";
  if (/^yes\b/.test(normalized)) return "yes"; if (/^no\b/.test(normalized)) return "no"; if (/^unspecified\b/.test(normalized)) return "unspecified";
  return undefined;
}

function parseDependencies(issueBody: string): number[] { const section = getSection(issueBody, /^(dependencies(?:\s*\/\s*blocked by)?|blocked by)$/i); return section ? [...new Set([...section.matchAll(/#(\d+)/g)].map((match) => Number(match[1])))] : []; }
function parseRisk(issueBody: string): IssueRisk { const value = normalizeValue(getSection(issueBody, /^risk$/i) ?? "").toLowerCase(); if (/\bhigh\b/.test(value)) return "high"; if (/\blow\b/.test(value)) return "low"; return "normal"; }
function getSection(markdown: string, heading: RegExp): string | null { const lines = markdown.split(/\r?\n/), start = lines.findIndex((line) => { const match = line.match(/^#{1,6}\s+(.+?)\s*$/); return match ? heading.test(match[1].trim()) : false; }); if (start < 0) return null; const body: string[] = []; for (let index = start + 1; index < lines.length; index += 1) { if (/^#{1,6}\s+/.test(lines[index])) break; body.push(lines[index]); } return body.join("\n").trim(); }
function modeStrength(value: WorkflowRequirementMode): number { if (value === "yes") return 2; if (value === "conditional") return 1; return 0; }
function normalizeLabel(value: string): string { return normalizeValue(value).toLowerCase().replace(/\s+/g, " "); }
function normalizeValue(value: string): string { return value.replace(/\*\*/g, "").replace(/__/g, "").replace(/`/g, "").trim(); }
