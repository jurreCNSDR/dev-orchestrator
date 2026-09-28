import { mkdir, rename, unlink, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CommandSpecSchema } from "./command-runner.js";
import { readBoundedFile } from "./bounded-file.js";
import { assertRunning } from "./execution-scope.js";
import { truncateUtf8 } from "./process.js";
import type { RunState } from "./types.js";

export const STATE_LIMITS = { bytes: 1024 * 1024, string: 16_000, collection: 100, output: 256 * 1024 } as const;
const text = z.string().refine((value) => Buffer.byteLength(value) <= STATE_LIMITS.string, "String exceeds 16000 bytes");
const nonempty = text.pipe(z.string().min(1));
const timestamp = z.string().datetime({ offset: true });
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/, "Invalid Git object ID");
const strings = z.array(text).max(STATE_LIMITS.collection);
const mode = z.enum(["yes", "no", "conditional", "unspecified"]);
const specialKind = z.enum(["browser", "migration", "external-service"]);
const decision = z.object({
  category: z.enum(["product", "architecture", "security", "data", "billing", "infrastructure", "scope", "environment", "irreversible"]),
  question: nonempty, recommendation: text, options: z.array(text).max(20).optional(),
  durability: z.enum(["issue-only", "durable"]), recordIn: z.array(nonempty).max(20).optional()
}).strict();
const finding = z.object({ severity: z.enum(["BLOCKER", "DEFECT", "FOLLOW_UP"]), title: text, evidence: text, requirement: text, suggestedFix: text.optional(), material: z.boolean().optional() }).strict();
const findings = z.array(finding).max(STATE_LIMITS.collection);
const plan = z.object({ status: z.enum(["READY", "NEEDS_OWNER"]), plan: strings, affectedAreas: strings, risks: strings, verificationPlan: strings, decision: decision.optional() }).strict().refine((value) => value.status !== "NEEDS_OWNER" || value.decision !== undefined, "NEEDS_OWNER requires decision");
const execution = z.object({
  status: z.enum(["COMPLETED", "NEEDS_OWNER", "BLOCKED"]), summary: text, validation: strings, risks: strings, decision: decision.optional(),
  scopeChange: z.object({ reason: text, requiredChange: text, recommendation: text }).strict().optional()
}).strict().refine((value) => value.status !== "NEEDS_OWNER" || value.decision !== undefined, "NEEDS_OWNER requires decision");
const requirements = z.object({
  normalImplementationFlow: z.boolean(), ownerDecisionFirst: z.boolean(), freshIndependentReview: z.boolean(), adversarialSecurityReview: z.boolean(),
  browserVerification: mode, migrationVerification: mode, externalServiceVerification: mode, productionCredentialsRequired: z.boolean(), ownerMergeRequired: z.boolean()
}).strict();
const commandFailure = z.enum(["nonzero-exit", "timeout", "output-limit", "cancelled", "spawn-failure", "descendants", "termination-unconfirmed"]);
const check = z.object({
  command: nonempty, passed: z.boolean(), output: z.string().refine((value) => Buffer.byteLength(value) <= STATE_LIMITS.output, "Output exceeds 262144 bytes"),
  failure: commandFailure.optional(), exitCode: z.number().int().optional(), truncated: z.boolean().optional()
}).strict().refine((value) => !value.passed || (!value.failure && (value.exitCode === undefined || value.exitCode === 0)), "Passing check cannot have a failure");
const verification = z.object({ passed: z.boolean(), checks: z.array(check).max(100) }).strict().refine((value) => !value.passed || value.checks.every((item) => item.passed), "Passing verification contains a failed check");

const stateSchema = z.object({
  schemaVersion: z.literal(1), repository: nonempty, repositoryPath: nonempty, issueNumber: z.number().int().positive(), issueTitle: text,
  state: z.enum(["IDLE", "SELECTING", "PREFLIGHT", "PLANNING", "WAITING_FOR_OWNER", "IMPLEMENTING", "VERIFYING", "SPECIAL_VERIFYING", "REVIEWING", "SECURITY_REVIEWING", "FIXING", "FINAL_VERIFY", "FINALIZING", "READY_TO_MERGE", "COMPLETED", "BLOCKED", "FAILED", "CANCELLED"]),
  branch: nonempty, worktreePath: nonempty.optional(),
  resolvedPaths: z.object({ repositoryRoot: nonempty, backlogRel: nonempty, changelogRel: nonempty }).strict().optional(),
  policy: z.object({
    requirements, provenance: z.record(requirements.keyof(), z.enum(["repository-default", "issue-override", "inferred", "conservative-default"])).optional(),
    validation: z.array(CommandSpecSchema).max(100).optional(), risk: z.enum(["low", "normal", "high"]), dependencies: z.array(z.number().int().positive()).max(100)
  }).strict(),
  reviewCycle: z.number().int().nonnegative(), verificationRemediationCycle: z.number().int().nonnegative(),
  baseSha: sha.optional(), implementationSha: sha.optional(), verificationSha: sha.optional(), reviewedSha: sha.optional(), finalSha: sha.optional(),
  plan: plan.optional(), execution: execution.optional(), verification: verification.optional(),
  reviews: z.array(z.object({ kind: z.enum(["independent", "security"]), commitSha: sha, result: z.object({ verdict: z.enum(["PASS", "FAIL"]), findings }).strict(), createdAt: timestamp }).strict()).max(100),
  specialVerifications: z.array(z.object({ commitSha: sha, result: z.object({ kind: specialKind, passed: z.boolean(), evidence: strings, findings }).strict(), createdAt: timestamp }).strict()).max(100),
  requiredSpecialVerifications: z.array(specialKind).max(3).optional(),
  ownerDecisions: z.array(decision.extend({ answer: nonempty, answeredAt: timestamp })).max(100), pendingDecision: decision.optional(),
  pendingDecisionComment: z.object({ id: z.number().int().positive().safe(), createdAt: timestamp }).strict().optional(),
  lastDecisionNearMiss: z.object({
    reason: z.enum(["unrecognized-prefix", "wrong-account", "not-strictly-later"]),
    author: z.string().max(100).regex(/^[a-zA-Z0-9_.:@+?-]+$/),
    commentId: z.number().int().positive().safe().optional(),
    observedAt: timestamp
  }).strict().optional(),
  lastGitHubFailure: text.optional(),
  pendingRemediationFindings: findings.optional(), pendingRemediationSource: z.enum(["verification", "review"]).optional(),
  pendingRemediationOwnerContinuation: z.boolean().optional(),
  rejectedWrite: z.object({
    stage: z.enum(["implementation", "remediation"]),
    headBefore: sha.nullable(),
    headAfter: sha.nullable(),
  }).strict().optional(),
  blockedReason: text.optional(),
  correctedSummary: text.optional(),
  pullRequest: z.object({ number: z.number().int().positive(), url: nonempty.pipe(z.string().url()) }).strict().optional(), createdAt: timestamp, updatedAt: timestamp
}).strict().superRefine((state, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  if (state.state === "WAITING_FOR_OWNER" && !state.pendingDecision) fail("WAITING_FOR_OWNER requires a pending decision");
  if (state.state === "BLOCKED" && !state.blockedReason) fail("BLOCKED requires a recovery reason");
  if (state.pendingRemediationFindings?.length && !state.pendingRemediationSource) fail("Remediation findings require a source");
  if (state.pendingRemediationOwnerContinuation && !state.pendingRemediationFindings?.length) fail("Owner continuation requires pending remediation findings");
  if (!["FINALIZING", "READY_TO_MERGE", "COMPLETED"].includes(state.state)) return;
  if (state.rejectedWrite) fail("Unresolved rejected write must be recovered before publication");
  if (!state.worktreePath || !state.baseSha || !state.implementationSha || !state.plan || state.execution?.status !== "COMPLETED") fail("Publication requires worktree, SHAs, plan and completed execution");
  if (state.state !== "FINALIZING" && (!state.finalSha || !state.pullRequest)) fail("Completed state requires final SHA and PR");
  if (state.pendingDecision || state.pendingRemediationFindings?.length || state.blockedReason) fail("Completed state has unresolved work");
  if (!state.verification?.passed || state.verificationSha !== state.implementationSha || state.reviewedSha !== state.implementationSha) fail("Completed state requires passing verification and review on the implementation SHA");
  const commands = state.policy.validation ?? [];
  if (!state.verification || JSON.stringify(state.verification.checks.map((item) => item.command)) !== JSON.stringify(commands.map((item) => Array.isArray(item) ? item.join(" ") : item))) fail("Completed verification must cover the effective command policy");
  if (state.policy.requirements.productionCredentialsRequired) fail("Production credentials are prohibited");
  if (state.policy.requirements.ownerDecisionFirst && !state.ownerDecisions.length) fail("Required owner decision is missing");
  const planDecision = state.plan?.decision;
  if (state.plan?.status === "NEEDS_OWNER" && (!planDecision || !state.ownerDecisions.some((item) => item.category === planDecision.category && item.question === planDecision.question))) fail("Plan decision has no recorded owner answer");
  for (const [required, kind] of [[state.policy.requirements.freshIndependentReview, "independent"], [state.policy.requirements.adversarialSecurityReview, "security"]] as const) {
    const review = state.reviews.filter((item) => item.kind === kind && item.commitSha === state.reviewedSha).at(-1);
    if (required && (!review || review.result.verdict !== "PASS" || review.result.findings.some((item) => item.severity !== "FOLLOW_UP"))) fail(`Missing passing ${kind} review on implementation SHA`);
  }
  const specialModes = [state.policy.requirements.browserVerification, state.policy.requirements.migrationVerification, state.policy.requirements.externalServiceVerification];
  if (specialModes.includes("conditional") && !state.requiredSpecialVerifications) fail("Conditional verification requires a persisted gate selection");
  const kinds = new Set(state.requiredSpecialVerifications ?? []);
  for (const [index, kind] of (["browser", "migration", "external-service"] as const).entries()) if (specialModes[index] === "yes") kinds.add(kind);
  for (const kind of kinds) {
    const result = state.specialVerifications.filter((item) => item.commitSha === state.reviewedSha && item.result.kind === kind).at(-1)?.result;
    if (!result?.passed || result.findings.some((item) => item.severity !== "FOLLOW_UP")) fail(`Missing passing ${kind} verification on implementation SHA`);
  }
});

export class InvalidStateError extends Error {
  constructor(public readonly path: string, message: string) { super(`Saved workflow state is invalid at ${path}: ${message}. Inspect or move the file before running resume.`); }
}
export class StateStore {
  constructor(private readonly path = ".dev-orchestrator/run.json") {}
  get statePath(): string { return this.path; }
  get lockPath(): string { return `${this.path}.lock`; }
  async load(): Promise<RunState | null> {
    try {
      const { data } = await readBoundedFile(resolve(this.path), STATE_LIMITS.bytes);
      return this.validate(JSON.parse(data.toString("utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (error instanceof InvalidStateError) throw error;
      throw new InvalidStateError(resolve(this.path), error instanceof SyntaxError ? "malformed JSON" : error instanceof Error ? error.message : String(error));
    }
  }
  async save(state: RunState): Promise<void> {
    assertRunning();
    const parsed = this.validate(truncateEvidence(state));
    const contents = `${JSON.stringify(parsed, null, 2)}\n`;
    if (Buffer.byteLength(contents) > STATE_LIMITS.bytes) throw new InvalidStateError(resolve(this.path), `state exceeds ${STATE_LIMITS.bytes} bytes`);
    const target = resolve(this.path);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(contents, "utf8"); await handle.sync(); await handle.close();
      assertRunning();
      await rename(temp, target);
      const directory = await open(dirname(target), "r");
      try { await directory.sync(); }
      catch (error) { if (!["EINVAL", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
      finally { await directory.close(); }
    } catch (error) {
      await handle.close().catch(() => undefined); await unlink(temp).catch(() => undefined);
      throw new Error(`Could not durably save workflow state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  async transition(state: RunState, next: RunState["state"]): Promise<RunState> {
    const updated = { ...state, state: next, updatedAt: new Date().toISOString() }; await this.save(updated); return updated;
  }
  private validate(value: unknown): RunState {
    const result = stateSchema.safeParse(value);
    if (!result.success) throw new InvalidStateError(resolve(this.path), result.error.issues.map((item) => `${item.path.join(".")}: ${item.message}`).slice(0, 3).join("; "));
    return result.data as RunState;
  }
}
function truncateEvidence(state: RunState): RunState {
  const cut = (value: string, max: number = STATE_LIMITS.string) => truncateUtf8(value, max, "\n...[evidence truncated]...");
  const result = structuredClone(state);
  result.issueTitle = cut(result.issueTitle);
  if (result.blockedReason) result.blockedReason = cut(result.blockedReason);
  if (result.lastGitHubFailure) result.lastGitHubFailure = cut(result.lastGitHubFailure);
  if (result.plan) {
    result.plan.plan = result.plan.plan.map((item) => cut(item));
    result.plan.affectedAreas = result.plan.affectedAreas.map((item) => cut(item));
    result.plan.risks = result.plan.risks.map((item) => cut(item));
    result.plan.verificationPlan = result.plan.verificationPlan.map((item) => cut(item));
  }
  if (result.execution) {
    result.execution.summary = cut(result.execution.summary);
    result.execution.validation = result.execution.validation.map((item) => cut(item));
    result.execution.risks = result.execution.risks.map((item) => cut(item));
  }
  if (result.correctedSummary) result.correctedSummary = cut(result.correctedSummary);
  for (const check of result.verification?.checks ?? []) {
    if (Buffer.byteLength(check.output) > STATE_LIMITS.output) check.truncated = true;
    check.output = cut(check.output, STATE_LIMITS.output);
  }
  const findingGroups = [...result.reviews.map((item) => item.result.findings), ...result.specialVerifications.map((item) => item.result.findings), result.pendingRemediationFindings ?? []];
  for (const group of findingGroups) for (const finding of group) {
    finding.title = cut(finding.title); finding.evidence = cut(finding.evidence); finding.requirement = cut(finding.requirement);
    if (finding.suggestedFix) finding.suggestedFix = cut(finding.suggestedFix);
  }
  for (const item of result.specialVerifications) item.result.evidence = item.result.evidence.map((entry) => cut(entry));
  return result;
}
