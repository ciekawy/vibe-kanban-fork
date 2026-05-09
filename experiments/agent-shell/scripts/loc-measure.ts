#!/usr/bin/env bun
// loc-measure.ts — report TypeScript + TSX SLOC for agent-shell, broken
// down per top-level dir. **Comparison metric, not a quality gate** —
// always exits 0. See `.holicode/specs/agent-shell/02-technical-design.md`
// §11 and `docs/side-by-side.md` for the LOC posture rationale.
//
// SLOC definition (close to `cloc`'s default for TypeScript):
//   - Skip blank lines.
//   - Skip lines that are entirely a `//` comment after trimming.
//   - Strip `/* … */` block comments before counting; if the resulting
//     line is empty/whitespace-only, drop it.
// String literals containing comment-like sequences are NOT specially
// handled — this is a simple counter, not a parser; that's acceptable
// for a comparison metric.
//
// Excluded: `node_modules`, `dist`, `.sessions`, `test/fixtures`,
// `playwright-report`, `test-results`, `scripts/loc-measure.ts` itself
// (avoids self-counting noise), `*.d.ts` generated declarations.

import { readdir, stat, readFile } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');

const TOP_DIRS = ['server', 'web', 'shared', 'test', 'scripts'] as const;
type TopDir = (typeof TOP_DIRS)[number];

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.sessions',
  'playwright-report',
  'test-results',
  'fixtures', // test/fixtures
]);

const SKIP_FILES = new Set([
  // Don't count this script in its own report.
  resolve(ROOT, 'scripts/loc-measure.ts'),
]);

interface Counts {
  files: number;
  sloc: number;
}

async function* walk(dir: string): AsyncGenerator<string> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      yield* walk(full);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(full)) continue;
      if (!(entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) continue;
      if (entry.name.endsWith('.d.ts')) continue;
      yield full;
    }
  }
}

function countSloc(source: string): number {
  let inBlock = false;
  let sloc = 0;
  for (const rawLine of source.split('\n')) {
    const line = rawLine;
    let stripped = '';
    let i = 0;
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          i = line.length;
        } else {
          inBlock = false;
          i = end + 2;
        }
      } else {
        const blockStart = line.indexOf('/*', i);
        const lineStart = line.indexOf('//', i);
        const next =
          blockStart === -1
            ? lineStart
            : lineStart === -1
              ? blockStart
              : Math.min(blockStart, lineStart);
        if (next === -1) {
          stripped += line.slice(i);
          break;
        }
        stripped += line.slice(i, next);
        if (next === lineStart) {
          break; // rest of line is a `//` comment
        }
        inBlock = true;
        i = next + 2;
      }
    }
    if (stripped.trim().length > 0) sloc++;
  }
  return sloc;
}

function topDirOf(absPath: string): TopDir | undefined {
  const rel = relative(ROOT, absPath);
  if (rel.startsWith('..')) return undefined;
  const head = rel.split(sep)[0] as TopDir;
  return TOP_DIRS.includes(head) ? head : undefined;
}

async function main(): Promise<void> {
  const buckets = new Map<TopDir, Counts>();
  for (const d of TOP_DIRS) buckets.set(d, { files: 0, sloc: 0 });

  for (const dir of TOP_DIRS) {
    const start = resolve(ROOT, dir);
    try {
      await stat(start);
    } catch {
      continue;
    }
    for await (const file of walk(start)) {
      const top = topDirOf(file);
      if (!top) continue;
      const text = await readFile(file, 'utf8');
      const sloc = countSloc(text);
      const bucket = buckets.get(top)!;
      bucket.files += 1;
      bucket.sloc += sloc;
    }
  }

  let totalFiles = 0;
  let totalSloc = 0;
  for (const c of buckets.values()) {
    totalFiles += c.files;
    totalSloc += c.sloc;
  }

  // Output: aligned table; suitable for paste into docs/side-by-side.md.
  const rows: Array<[string, string, string]> = [];
  rows.push(['Dir', 'Files', 'SLOC (TS+TSX)']);
  rows.push(['---', '---', '---']);
  for (const d of TOP_DIRS) {
    const c = buckets.get(d)!;
    if (c.files === 0) continue;
    rows.push([d + '/', String(c.files), String(c.sloc)]);
  }
  rows.push(['---', '---', '---']);
  rows.push(['total', String(totalFiles), String(totalSloc)]);

  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => r[i].length)),
  );
  for (const r of rows) {
    const padded = r.map((cell, i) => cell.padEnd(widths[i])).join('  ');
    process.stdout.write(padded + '\n');
  }
  process.stdout.write(
    '\nNote: TypeScript + TSX SLOC, excluding blank lines and comment-only ' +
      'lines.\nReported for VK side-by-side comparison; not a quality gate.\n',
  );
}

await main();
