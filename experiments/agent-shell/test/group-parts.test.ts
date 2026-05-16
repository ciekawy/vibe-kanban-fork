// VIB-138 — grouping algorithm for tool-call parts.

import { describe, it, expect } from 'bun:test';
import { groupAssistantParts } from '../web/runtime/groupParts.ts';
import type { AssistantPart } from '../web/runtime/types.ts';

const tc = (id: string, name = 'Read', args = '{}'): AssistantPart => ({
  type: 'tool-call',
  toolCallId: id,
  toolCallName: name,
  argsJson: args,
});

const tx = (text: string): AssistantPart => ({ type: 'text', text });
const th = (thinking: string): AssistantPart => ({ type: 'thinking', thinking });

describe('groupAssistantParts', () => {
  it('returns empty array for empty input', () => {
    expect(groupAssistantParts([])).toEqual([]);
  });

  it('passes text/thinking parts through unchanged', () => {
    const g = groupAssistantParts([tx('hi'), th('pondering')]);
    expect(g).toEqual([
      { kind: 'text', text: 'hi' },
      { kind: 'thinking', thinking: 'pondering' },
    ]);
  });

  it('single tool-call stays flat (no outer wrapper)', () => {
    const g = groupAssistantParts([tc('a')]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ kind: 'tool-call' });
  });

  it('two back-to-back tool-calls form a tool-sequence group', () => {
    const g = groupAssistantParts([tc('a'), tc('b')]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ kind: 'tool-sequence' });
    if (g[0].kind !== 'tool-sequence') throw new Error('unreachable');
    expect(g[0].calls).toHaveLength(2);
    expect(g[0].calls.map((c) => c.toolCallId)).toEqual(['a', 'b']);
  });

  it('text between tool-calls splits into two sequences', () => {
    const g = groupAssistantParts([
      tc('a'),
      tc('b'),
      tx('done a/b, doing c'),
      tc('c'),
    ]);
    // [tool-sequence(a,b), text, tool-call(c)]  ← c is a singleton
    expect(g).toHaveLength(3);
    expect(g[0].kind).toBe('tool-sequence');
    expect(g[1].kind).toBe('text');
    expect(g[2].kind).toBe('tool-call');
  });

  it('thinking between tool-calls splits into two sequences', () => {
    const g = groupAssistantParts([tc('a'), th('hm'), tc('b'), tc('c')]);
    expect(g).toHaveLength(3);
    expect(g[0].kind).toBe('tool-call');
    expect(g[1].kind).toBe('thinking');
    expect(g[2].kind).toBe('tool-sequence');
  });

  it('preserves tool data fields (name, args, result)', () => {
    const parts: AssistantPart[] = [
      {
        type: 'tool-call',
        toolCallId: 't1',
        toolCallName: 'Edit',
        argsJson: '{"path":"x"}',
        result: 'ok',
      },
      tc('t2', 'Bash', '{"cmd":"ls"}'),
    ];
    const g = groupAssistantParts(parts);
    expect(g[0].kind).toBe('tool-sequence');
    if (g[0].kind !== 'tool-sequence') throw new Error('unreachable');
    expect(g[0].calls[0]).toEqual({
      toolCallId: 't1',
      toolCallName: 'Edit',
      argsJson: '{"path":"x"}',
      result: 'ok',
    });
    expect(g[0].calls[1].toolCallName).toBe('Bash');
  });

  it('flushes a trailing tool group at the end of parts', () => {
    const g = groupAssistantParts([tx('intro'), tc('a'), tc('b'), tc('c')]);
    expect(g).toHaveLength(2);
    expect(g[1].kind).toBe('tool-sequence');
    if (g[1].kind !== 'tool-sequence') throw new Error('unreachable');
    expect(g[1].calls).toHaveLength(3);
  });

  it('long burst (5+) collapses into one group', () => {
    const g = groupAssistantParts([
      tc('1', 'Read'),
      tc('2', 'Read'),
      tc('3', 'Bash'),
      tc('4', 'Edit'),
      tc('5', 'Write'),
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].kind).toBe('tool-sequence');
    if (g[0].kind !== 'tool-sequence') throw new Error('unreachable');
    expect(g[0].calls.map((c) => c.toolCallName)).toEqual([
      'Read',
      'Read',
      'Bash',
      'Edit',
      'Write',
    ]);
  });
});
