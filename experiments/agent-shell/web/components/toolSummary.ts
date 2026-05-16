// VIB-138 — summarize a tool's argsJson into a single-line snippet for
// the collapsed inner card and the sequence header. Pure, testable.
//
// Heuristic:
//   • If args parses to an object: prefer VK live shape's
//     `action_type.path` / `command` / first question header. Otherwise
//     take the first non-empty string/number/boolean value.
//   • If args parses to a string: use that.
//   • If parsing fails: take the raw text.
// All outputs are truncated to MAX chars with an ellipsis. Returns
// an empty string when nothing useful is extractable.

const MAX = 60;

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

type VkArgsShape = {
  action_type?: {
    path?: string;
    command?: string;
    questions?: { header?: string }[];
  };
};

export function summarizeToolArgs(argsJson: string): string {
  if (!argsJson) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson);
  } catch {
    return truncate(argsJson.trim(), MAX);
  }
  if (typeof parsed === 'string') return truncate(parsed, MAX);
  if (parsed && typeof parsed === 'object') {
    const vk = parsed as VkArgsShape;
    const at = vk.action_type;
    if (at) {
      if (typeof at.path === 'string' && at.path) return truncate(at.path, MAX);
      if (typeof at.command === 'string' && at.command)
        return truncate(at.command, MAX);
      const firstQ = Array.isArray(at.questions) ? at.questions[0] : undefined;
      if (firstQ && typeof firstQ.header === 'string' && firstQ.header)
        return truncate(firstQ.header, MAX);
    }
    for (const v of Object.values(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) return truncate(v, MAX);
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    }
  }
  return '';
}
