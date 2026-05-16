// VIB-138 — collapsed-card summary string heuristic.

import { describe, it, expect } from 'bun:test';
import { summarizeToolArgs } from '../web/components/toolSummary.ts';

describe('summarizeToolArgs', () => {
  it('returns empty string for empty input', () => {
    expect(summarizeToolArgs('')).toBe('');
  });

  it('returns raw text when JSON parse fails', () => {
    expect(summarizeToolArgs('not json')).toBe('not json');
  });

  it('truncates long unparseable text with ellipsis', () => {
    const long = 'x'.repeat(120);
    const out = summarizeToolArgs(long);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBe(61);
  });

  it('returns the first string value of an object', () => {
    expect(summarizeToolArgs('{"path":"src/foo.ts","encoding":"utf8"}')).toBe(
      'src/foo.ts',
    );
  });

  it('returns parsed string directly', () => {
    expect(summarizeToolArgs('"a literal string arg"')).toBe(
      'a literal string arg',
    );
  });

  it('prefers VK action_type.path over other fields', () => {
    const args = JSON.stringify({
      action_type: { action: 'file_edit', path: 'a/b/c.tsx' },
      status: { status: 'success' },
    });
    expect(summarizeToolArgs(args)).toBe('a/b/c.tsx');
  });

  it('falls back to VK action_type.command when no path', () => {
    const args = JSON.stringify({
      action_type: { action: 'command_run', command: 'ls -la /tmp' },
    });
    expect(summarizeToolArgs(args)).toBe('ls -la /tmp');
  });

  it('uses first VK question header for ask_user_question', () => {
    const args = JSON.stringify({
      action_type: {
        action: 'ask_user_question',
        questions: [{ header: 'Confirm rebase?' }],
      },
    });
    expect(summarizeToolArgs(args)).toBe('Confirm rebase?');
  });

  it('returns empty string for an empty object', () => {
    expect(summarizeToolArgs('{}')).toBe('');
  });

  it('returns number/boolean values as strings', () => {
    expect(summarizeToolArgs('{"depth":3}')).toBe('3');
    expect(summarizeToolArgs('{"recursive":true}')).toBe('true');
  });
});
