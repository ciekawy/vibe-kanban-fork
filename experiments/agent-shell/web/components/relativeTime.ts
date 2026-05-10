// Compact relative-time formatter ("just now", "2m ago", "3h ago",
// "5d ago", "2026-04-12"). Lives in its own module so SessionPicker.tsx
// only exports React components — `react-refresh/only-export-components`
// is enforced project-wide.
//
// Avoids `Intl.RelativeTimeFormat` because we want a fixed compact
// vocabulary regardless of locale; the dependency surface stays at zero.
// Inputs are milliseconds since epoch (matching the JSONL `t` field).
export function formatRelativeTime(
  timestampMs: number,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '—';
  const deltaSec = Math.max(0, Math.round((now - timestampMs) / 1000));
  if (deltaSec < 45) return 'just now';
  const deltaMin = Math.round(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const deltaHr = Math.round(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h ago`;
  const deltaDay = Math.round(deltaHr / 24);
  if (deltaDay < 14) return `${deltaDay}d ago`;
  // Older than 2 weeks — fall back to a calendar date so the unit ladder
  // doesn't have to express months/years as round-trips of round-trips.
  try {
    return new Date(timestampMs).toISOString().slice(0, 10);
  } catch {
    return '—';
  }
}
