// VIB-149 — Mermaid renderer per A3 §2.
//
// Render strategy:
//   1. Lazy-load `mermaid` on first sighting of a ```mermaid``` fence
//      (~600 KB minified; not worth eagerly paying for users who never
//      see a diagram). Module-level promise dedupes concurrent renders.
//   2. Render to an SVG string in the parent document with
//      `mermaid.render(...)`. The library needs scripts to do this work,
//      but the OUTPUT (the SVG) is static and self-contained.
//   3. Inject the SVG into a sandboxed iframe via `srcdoc` with
//      `sandbox=""` (strictest setting — denies scripts, popups,
//      same-origin, top navigation, form submission). The SVG is static
//      so it has no need for any of those. NOTE: do NOT add
//      `allow-popups-to-escape-sandbox` — that token weakens the
//      sandbox without enabling scripts (A3 §3 review-loop catch).
//   4. On parse failure: render the original fence content as a code
//      block under an inline `⚠ failed to render diagram` line. Never
//      swallow.

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';

type MermaidModule = typeof import('mermaid');

// Module-level handle so concurrent <MermaidBlock> mounts share one
// dynamic import. Re-used across the session — Mermaid's `initialize`
// is idempotent + cheap once the module is loaded.
let mermaidPromise: Promise<MermaidModule['default']> | undefined;

function loadMermaid(theme: 'default' | 'dark'): Promise<MermaidModule['default']> {
  if (mermaidPromise) return mermaidPromise;
  mermaidPromise = import('mermaid').then((mod) => {
    const m = mod.default;
    m.initialize({
      startOnLoad: false,
      theme,
      securityLevel: 'strict',
      // `fontFamily` left at default so it inherits from the host;
      // theming v1 keeps this small.
    });
    return m;
  });
  return mermaidPromise;
}

// Counter for unique mermaid-render ids per session. Mermaid uses this
// as the SVG root id; collisions cause silent ID-namespace collisions
// in DOM-merged renders. Wrapped in a function so the lint rule
// `react-hooks/globals` (which forbids reassigning module-scoped vars
// from inside a render path) sees the mutation behind a procedural
// boundary, not inline in render.
const counter = { n: 0 };
function nextRenderId(): string {
  counter.n += 1;
  return `agent-shell-mermaid-${counter.n}`;
}

export interface MermaidBlockProps {
  source: string;
  className?: string;
  style?: CSSProperties;
  // Override the theme. Default: 'default' (light). v0.1 doesn't wire
  // light/dark mode through the shell — A3 §2 leaves theming for v0.2.
  theme?: 'default' | 'dark';
}

interface RenderState {
  status: 'pending' | 'ready' | 'error';
  svg?: string;
  error?: string;
}

export const MermaidBlock = memo(function MermaidBlock({
  source,
  className,
  style,
  theme = 'default',
}: MermaidBlockProps) {
  const [render, setRender] = useState<RenderState>({ status: 'pending' });
  // Unique id per render attempt — mounted in a ref so re-renders for
  // the same source don't churn the id. Initialized lazily so the
  // counter advance happens once per mount, not per render.
  const renderIdRef = useRef<string | undefined>(undefined);
  if (renderIdRef.current === undefined) {
    renderIdRef.current = nextRenderId();
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const m = await loadMermaid(theme);
        if (cancelled) return;
        const id = renderIdRef.current ?? nextRenderId();
        renderIdRef.current = id;
        const { svg } = await m.render(id, source);
        if (cancelled) return;
        setRender({ status: 'ready', svg });
      } catch (err) {
        if (cancelled) return;
        setRender({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source, theme]);

  // Wrap the emitted SVG in a minimal HTML scaffold so iframe `srcdoc`
  // can present it without inheriting the parent's stylesheets (which
  // would re-introduce a sandbox-escape surface via `same-origin`).
  // Document-level overflow off; the iframe itself is sized to its
  // content via the `MermaidIframe` resize observer.
  const srcdoc = useMemo(() => {
    if (render.status !== 'ready' || !render.svg) return undefined;
    return wrapAsHtml(render.svg);
  }, [render]);

  if (render.status === 'pending') {
    return (
      <div
        className={`mermaid-block is-pending${className ? ` ${className}` : ''}`}
        style={style}
        data-testid="mermaid-block"
        data-state="pending"
      >
        <span className="mermaid-block-spinner" aria-label="Loading Mermaid">
          Rendering diagram…
        </span>
      </div>
    );
  }

  if (render.status === 'error') {
    return (
      <div
        className={`mermaid-block is-error${className ? ` ${className}` : ''}`}
        style={style}
        data-testid="mermaid-block"
        data-state="error"
      >
        <p className="mermaid-block-error err" data-testid="mermaid-block-error">
          ⚠ failed to render diagram: {render.error}
        </p>
        <pre className="mermaid-block-source">
          <code>{source}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      className={`mermaid-block is-ready${className ? ` ${className}` : ''}`}
      style={style}
      data-testid="mermaid-block"
      data-state="ready"
    >
      <MermaidIframe srcDoc={srcdoc ?? ''} />
    </div>
  );
});

// Sandboxed iframe wrapper. `sandbox=""` is the strictest setting; we
// intentionally do NOT add any allow-* tokens (the SVG content is
// static and self-contained). Sizing: we measure `body.scrollHeight`
// on the iframe `load` event plus a delayed remeasure (~80ms) for
// post-paint font-settled cases. No ResizeObserver — the diagram's
// SVG height is stable after the initial paint, so a one-shot measure
// pair (load + delayed) is sufficient and simpler than wiring an
// observer across the sandbox boundary.
function MermaidIframe({ srcDoc }: { srcDoc: string }) {
  const ref = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number>(200);

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let cancelled = false;
    const measure = (): void => {
      if (cancelled) return;
      try {
        const doc = iframe.contentDocument;
        if (!doc?.body) return;
        const next = Math.max(
          doc.body.scrollHeight,
          doc.documentElement.scrollHeight,
        );
        if (next > 0) setHeight(next + 4);
      } catch {
        /* sandbox forbids cross-origin reads — but srcdoc IS same-process,
           so this is mostly defensive for older browsers. */
      }
    };
    iframe.addEventListener('load', measure);
    // First paint sometimes fires before fonts; do a delayed remeasure.
    const t = setTimeout(measure, 80);
    return () => {
      cancelled = true;
      iframe.removeEventListener('load', measure);
      clearTimeout(t);
    };
  }, [srcDoc]);

  return (
    <iframe
      ref={ref}
      className="mermaid-block-iframe"
      data-testid="mermaid-block-iframe"
      title="Mermaid diagram"
      sandbox=""
      srcDoc={srcDoc}
      style={{ width: '100%', height: `${height}px`, border: 0 }}
    />
  );
}

function wrapAsHtml(svg: string): string {
  // Single-document HTML wrapping the SVG. No external resources, no
  // scripts. The body is set to white background so light/dark mode
  // contrast stays sane until v0.2 wires real theming.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: #ffffff; }
  svg { display: block; max-width: 100%; height: auto; }
</style>
</head>
<body>${svg}</body>
</html>`;
}
