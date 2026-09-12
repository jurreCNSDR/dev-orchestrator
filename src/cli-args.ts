export function parseRunArguments(args: string[]): number | undefined {
  const positional = args.filter((arg, index) => {
    if (arg === "--backlog" || arg === "--watch" || arg === "--poll-seconds" || arg === "--config") return false;
    if (index > 0 && (args[index - 1] === "--poll-seconds" || args[index - 1] === "--config")) return false;
    return true;
  });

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
