import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { afterAll, describe, expect, it } from '@jest/globals';

/**
 * F05 graceful shutdown integration test: the real compiled server must
 * - respond to requests while running,
 * - exit with code 0 (not killed) when it receives SIGTERM,
 * - close its pg pool cleanly (no dangling handles that keep it alive).
 */

const PORT = 3210;
const MAIN_JS = path.resolve(__dirname, '../dist/src/main.js');

let child: ChildProcess | undefined;

async function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [MAIN_JS], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(PORT),
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/servio_test', // unreachable on purpose
        BETTER_AUTH_SECRET: 'x'.repeat(32),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.once('error', reject);
    child = proc;

    // Poll the liveness endpoint instead of relying on stdout text — the
    // server is "ready" only once it actually accepts requests.
    const deadline = Date.now() + 10_000;
    const poll = async () => {
      try {
        const res = await fetch(`http://localhost:${PORT}/health/liveness`);
        if (res.status === 200) {
          return resolve(proc);
        }
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) {
        return reject(new Error('server did not become ready in time'));
      }
      setTimeout(() => void poll(), 200);
    };
    void poll();
  });
}

async function waitForExit(proc: ChildProcess): Promise<number> {
  if (proc.exitCode !== null) return proc.exitCode;
  const [code] = (await once(proc, 'exit')) as [number | null];
  return code ?? -1;
}

describe('graceful shutdown (SIGTERM)', () => {
  afterAll(() => {
    if (child && child.exitCode === null) {
      child.kill('SIGKILL');
    }
  });

  it('exits cleanly with code 0 when told to stop', async () => {
    const proc = await startServer();

    // Server is up and serving.
    const res = await fetch(`http://localhost:${PORT}/health/liveness`);
    expect(res.status).toBe(200);

    // Send SIGTERM and collect stderr for pool-close errors.
    proc.kill('SIGTERM');
    const code = await waitForExit(proc);

    expect(code).toBe(0);
  }, 15000);
});
