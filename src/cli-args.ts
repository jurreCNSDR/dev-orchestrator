export function parseRunArguments(args: string[]): number | undefined {
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--backlog" || arg === "--watch") continue;
    if (arg === "--poll-seconds" || arg === "--corrected-summary") {
      if (!args[index + 1] || args[index + 1]!.startsWith("--")) throw new Error(`${arg} requires a value.`);
      index += 1;
      continue;
    }
    if (arg === "--config") {
      if (!args[index + 1] || args[index + 1]!.startsWith("--")) throw new Error("--config requires a path.");
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      if (arg.includes("=")) throw new Error(`Unexpected run option: ${arg} (use "--flag value" with a space, not "--flag=value").`);
      throw new Error(`Unexpected run option: ${arg}`);
    }
    positional.push(arg);
  }

  if (args.includes("--backlog") && positional.length) {
    throw new Error("--backlog cannot be combined with an explicit issue number.");
  }
  if (positional.length > 1) throw new Error("run accepts only one issue number.");
  if (!positional.length) return undefined;

  const target = positional[0]!;
  if (!/^\d+$/.test(target)) throw new Error("Issue number must be a positive decimal integer.");
  const issueNumber = Number(target);
  if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    throw new Error("Issue number must be a positive decimal integer.");
  }
  return issueNumber;
}

export function parseRefineArguments(args: string[]): number {
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--config") {
      if (!args[index + 1] || args[index + 1]!.startsWith("--")) throw new Error("--config requires a path.");
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`Unexpected refine option: ${arg}`);
    positional.push(arg);
  }
  if (positional.length !== 1) throw new Error("refine requires exactly one issue number.");
  if (!/^\d+$/.test(positional[0]!)) throw new Error("Issue number must be a positive decimal integer.");
  const issueNumber = Number(positional[0]);
  if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) throw new Error("Issue number must be a positive decimal integer.");
  return issueNumber;
}

/**
 * Extract the owner-supplied public-history correction for issue #24.
 * Returns undefined when the flag is absent. Throws locally on a
 * missing value so a truncated invocation cannot silently resume
 * without the intended correction.
 */
export function parseCorrectedSummary(args: string[]): string | undefined {
  const index = args.indexOf("--corrected-summary");
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--corrected-summary requires a value.");
  return value;
}
