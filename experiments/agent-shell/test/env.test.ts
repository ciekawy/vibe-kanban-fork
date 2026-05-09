import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { __claudeEffortTestOnly, env } from '../server/env.ts';

// VIB-114: `CLAUDE_EFFORT` is the only env knob with non-trivial validation
// today (the rest are pass-through getters). The validation is fail-soft:
// known enum value → forwarded as-is; unknown / empty / unset → undefined
// (CLI default applies); unknown values warn once per process per value.

describe('env.claudeEffort', () => {
  let originalValue: string | undefined;
  let warnSpy: ReturnType<typeof mock>;
  let originalWarn: typeof console.warn;

  beforeEach(() => {
    originalValue = process.env.CLAUDE_EFFORT;
    delete process.env.CLAUDE_EFFORT;
    __claudeEffortTestOnly.resetWarnings();
    originalWarn = console.warn;
    warnSpy = mock(() => undefined);
    console.warn = warnSpy as unknown as typeof console.warn;
  });

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.CLAUDE_EFFORT;
    } else {
      process.env.CLAUDE_EFFORT = originalValue;
    }
    console.warn = originalWarn;
    __claudeEffortTestOnly.resetWarnings();
  });

  it('returns undefined when unset', () => {
    expect(env.claudeEffort).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns undefined for empty string', () => {
    process.env.CLAUDE_EFFORT = '';
    expect(env.claudeEffort).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each(['low', 'medium', 'high', 'xhigh', 'max'])(
    'forwards known value %s as-is',
    (value) => {
      process.env.CLAUDE_EFFORT = value;
      expect(env.claudeEffort).toBe(value);
      expect(warnSpy).not.toHaveBeenCalled();
    },
  );

  it('drops unknown value (typo) and warns once per process', () => {
    process.env.CLAUDE_EFFORT = 'hgh';
    expect(env.claudeEffort).toBeUndefined();
    expect(env.claudeEffort).toBeUndefined(); // second read — same value
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0]?.[0] ?? '');
    expect(msg).toContain('CLAUDE_EFFORT');
    expect(msg).toContain('hgh');
  });

  it('warns separately for distinct invalid values', () => {
    process.env.CLAUDE_EFFORT = 'hgh';
    expect(env.claudeEffort).toBeUndefined();
    process.env.CLAUDE_EFFORT = 'HIGH'; // case-sensitive enum
    expect(env.claudeEffort).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
