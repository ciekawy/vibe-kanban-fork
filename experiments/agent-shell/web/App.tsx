import { useEffect, useState } from 'react';

type Health = { ok: boolean; version: string };
type HealthState =
  | { status: 'loading' }
  | { status: 'ok'; data: Health }
  | { status: 'error'; message: string };

export function App() {
  const [health, setHealth] = useState<HealthState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as Health;
      })
      .then((data) => {
        if (!cancelled) setHealth({ status: 'ok', data });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setHealth({
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="shell">
      <h1>Hello, agent-shell</h1>
      <p className="tag">Minimal TS PoC — VK-alternative experiment.</p>
      <section className="card">
        <h2>Backend health</h2>
        {health.status === 'loading' && <p>Checking…</p>}
        {health.status === 'ok' && (
          <p data-testid="health-ok">
            ok=<code>{String(health.data.ok)}</code>{' '}
            version=<code>{health.data.version}</code>
          </p>
        )}
        {health.status === 'error' && (
          <p data-testid="health-err" className="err">
            {health.message}
          </p>
        )}
      </section>
    </main>
  );
}
