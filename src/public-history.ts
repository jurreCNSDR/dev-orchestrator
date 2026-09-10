const INTERNAL_ATTRIBUTION_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bcodex\b/i, label: "Codex" },
  { pattern: /\bopencode\b/i, label: "OpenCode" },
  { pattern: /\bclaude\s+code\b/i, label: "Claude Code" },
  { pattern: /\bgpt-[a-z0-9.-]+\b/i, label: "model identifier" },
  { pattern: /\bgenerated\s+by\b/i, label: "generated-by attribution" },
  { pattern: /\bco-authored-by\b/i, label: "co-author attribution" },
  { pattern: /\b(ai|coding)\s+agent\b/i, label: "agent attribution" },
  { pattern: /\bautomation\s+(?:tool|system|runner|agent)\b/i, label: "automation attribution" }
];

export function assertPublicHistoryClean(parts: string[]): void {
  const text = parts.filter(Boolean).join("\n");
  for (const { pattern, label } of INTERNAL_ATTRIBUTION_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Public history contains forbidden internal attribution (${label}). Rewrite the completion text in product/implementation terms.`);
    }
  }
}
