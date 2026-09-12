import { chmod, mkdir, readFile, rename, unlink, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RunState } from "./types.js";

const DEFAULT_STATE_PATH = ".dev-orchestrator/run.json";
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_STRING = 16_000;
const MAX_COLLECTION = 100;
const MAX_OUTPUT = 256 * 1024;
const workflowStates = ["IDLE", "SELECTING", "PREFLIGHT", "PLANNING", "WAITING_FOR_OWNER", "IMPLEMENTING", "VERIFYING", "SPECIAL_VERIFYING", "REVIEWING", "SECURITY_REVIEWING", "FIXING", "FINAL_VERIFY", "FINALIZING", "READY_TO_MERGE", "COMPLETED", "BLOCKED", "FAILED", "CANCELLED"] as const;
const decision = z.object({ category: z.string(), question: z.string(), recommendation: z.string(), options: z.array(z.string()).max(20).optional(), durability: z.string(), recordIn: z.array(z.string()).max(20).optional(), answer: z.string().optional(), answeredAt: z.string().optional() }).strict();
const finding = z.object({ severity: z.enum(["BLOCKER", "DEFECT", "FOLLOW_UP"]), title: z.string(), evidence: z.string(), requirement: z.string(), suggestedFix: z.string().optional(), material: z.boolean().optional() }).strict();
const plan = z.object({ status: z.enum(["READY", "NEEDS_OWNER"]), plan: z.array(z.string()).max(MAX_COLLECTION), affectedAreas: z.array(z.string()).max(MAX_COLLECTION), risks: z.array(z.string()).max(MAX_COLLECTION), verificationPlan: z.array(z.string()).max(MAX_COLLECTION), decision: decision.omit({ answer: true, answeredAt: true }).optional() }).strict();
const execution = z.object({ status: z.enum(["COMPLETED", "NEEDS_OWNER", "BLOCKED"]), summary: z.string(), validation: z.array(z.string()).max(MAX_COLLECTION), risks: z.array(z.string()).max(MAX_COLLECTION), decision: decision.omit({ answer: true, answeredAt: true }).optional(), scopeChange: z.object({ reason: z.string(), requiredChange: z.string(), recommendation: z.string() }).strict().optional() }).strict();
const findingList = z.array(finding).max(MAX_COLLECTION);
const stateSchema = z.object({ schemaVersion: z.literal(1), repository: z.string(), repositoryPath: z.string(), issueNumber: z.number().int().positive(), issueTitle: z.string(), state: z.enum(workflowStates), branch: z.string(), worktreePath: z.string().optional(), policy: z.object({ requirements: z.object({ normalImplementationFlow: z.boolean(), ownerDecisionFirst: z.boolean(), freshIndependentReview: z.boolean(), adversarialSecurityReview: z.boolean(), browserVerification: z.enum(["yes", "no", "conditional", "unspecified"]), migrationVerification: z.enum(["yes", "no", "conditional", "unspecified"]), externalServiceVerification: z.enum(["yes", "no", "conditional", "unspecified"]), productionCredentialsRequired: z.boolean(), ownerMergeRequired: z.boolean() }).strict(), provenance: z.record(z.string()).optional(), validation: z.array(z.string()).max(MAX_COLLECTION).optional(), risk: z.enum(["low", "normal", "high"]), dependencies: z.array(z.number().int().positive()).max(MAX_COLLECTION) }).strict(), reviewCycle: z.number().int().nonnegative(), verificationRemediationCycle: z.number().int().nonnegative(), baseSha: z.string().optional(), implementationSha: z.string().optional(), verificationSha: z.string().optional(), reviewedSha: z.string().optional(), finalSha: z.string().optional(), plan: plan.optional(), execution: execution.optional(), verification: z.object({ passed: z.boolean(), checks: z.array(z.object({ command: z.string(), passed: z.boolean(), output: z.string() }).strict()).max(MAX_COLLECTION) }).strict().optional(), reviews: z.array(z.object({ kind: z.string(), commitSha: z.string(), result: z.object({ verdict: z.enum(["PASS", "FAIL"]), findings: findingList }).strict(), createdAt: z.string() }).strict()).max(MAX_COLLECTION), specialVerifications: z.array(z.object({ commitSha: z.string(), result: z.object({ kind: z.string(), passed: z.boolean(), evidence: z.array(z.string()).max(MAX_COLLECTION), findings: findingList }).strict(), createdAt: z.string() }).strict()).max(MAX_COLLECTION), ownerDecisions: z.array(decision).max(MAX_COLLECTION), pendingDecision: decision.omit({ answer: true, answeredAt: true }).optional(), pendingRemediationFindings: findingList.optional(), pendingRemediationSource: z.enum(["verification", "review"]).optional(), blockedReason: z.string().optional(), pullRequest: z.object({ number: z.number().int().positive(), url: z.string() }).strict().optional(), createdAt: z.string(), updatedAt: z.string() }).strict();

export class InvalidStateError extends Error { constructor(public readonly path: string, message: string) { super(`Saved workflow state is invalid at ${path}: ${message}. Inspect or move the file before running resume.`); } }
export class StateStore {
  constructor(private readonly path = DEFAULT_STATE_PATH) {}
  get statePath(): string { return this.path; }
  get lockPath(): string { return `${this.path}.lock`; }
  async load(): Promise<RunState | null> {
    try {
      const raw = await readFile(resolve(this.path));
      if (raw.byteLength > MAX_STATE_BYTES) throw new InvalidStateError(resolve(this.path), `file exceeds ${MAX_STATE_BYTES} bytes`);
      let parsed: unknown; try { parsed = JSON.parse(raw.toString("utf8")); } catch { throw new InvalidStateError(resolve(this.path), "malformed JSON"); }
      const result = stateSchema.safeParse(parsed); if (!result.success) throw new InvalidStateError(resolve(this.path), result.error.issues[0]?.message ?? "schema validation failed");
      return result.data as unknown as RunState;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async save(state: RunState): Promise<void> {
    const normalized = truncateEvidence({ ...state, schemaVersion: 1 }); const parsed = stateSchema.safeParse(normalized);
    if (!parsed.success) throw new InvalidStateError(resolve(this.path), parsed.error.issues[0]?.message ?? "schema validation failed");
    const contents = `${JSON.stringify(parsed.data, null, 2)}\n`; if (Buffer.byteLength(contents) > MAX_STATE_BYTES) throw new InvalidStateError(resolve(this.path), `state exceeds ${MAX_STATE_BYTES} bytes`);
    const target = resolve(this.path); await mkdir(dirname(target), { recursive: true }); const temp = `${target}.${process.pid}.${randomUUID()}.tmp`; const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(contents, "utf8"); await handle.sync(); await handle.close(); await chmod(temp, 0o600); await rename(temp, target); }
    catch (error) { await handle.close().catch(() => undefined); await unlink(temp).catch(() => undefined); throw new Error(`Could not durably save workflow state: ${error instanceof Error ? error.message : String(error)}`); }
  }
  async transition(state: RunState, next: RunState["state"]): Promise<RunState> { const updated = { ...state, state: next, updatedAt: new Date().toISOString() }; await this.save(updated); return updated; }
}
function truncateEvidence(state: RunState): RunState { const cut = (v: string | undefined, max = MAX_STRING) => v && v.length > max ? `${v.slice(0, max - 38)}\n...[evidence truncated]...` : v; const result = structuredClone(state) as RunState; result.issueTitle = cut(result.issueTitle)!; result.blockedReason = cut(result.blockedReason); for (const c of result.verification?.checks ?? []) c.output = cut(c.output, MAX_OUTPUT)!; for (const r of result.reviews) for (const f of r.result.findings) { f.evidence = cut(f.evidence)!; f.title = cut(f.title)!; f.requirement = cut(f.requirement)!; } for (const r of result.specialVerifications) for (const f of r.result.findings) f.evidence = cut(f.evidence)!; return result; }
