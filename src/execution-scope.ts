import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";

export class RunCancelledError extends Error {
  constructor() { super("Workflow interrupted; inspect the last durable checkpoint before resuming."); }
}
export class ExecutionScope {
  readonly controller = new AbortController();
  readonly processes = new Set<Promise<unknown>>();
  terminationConfirmed = true;
  cancel(): void { this.controller.abort(); }
}
const scopes = new AsyncLocalStorage<ExecutionScope>();
export const currentExecution = () => scopes.getStore();
export function assertRunning(): void {
  if (currentExecution()?.controller.signal.aborted) throw new RunCancelledError();
}
export function assertSupportedPlatform(): void {
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("Workflow execution requires macOS or Linux process-group support.");
}
export function withinExecution<T>(scope: ExecutionScope, work: () => Promise<T>): Promise<T> { return scopes.run(scope, work); }
export async function interruptibleSleep(ms: number): Promise<void> {
  assertRunning();
  await delay(ms, undefined, { signal: currentExecution()?.controller.signal });
  assertRunning();
}
/** Check adapter boundaries, including injected dependencies, before and after await. */
export function guardOperations<T extends object>(target: T): T {
  return new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        assertRunning();
        const result: unknown = await Reflect.apply(value, object, args);
        assertRunning();
        return result;
      };
    }
  });
}
