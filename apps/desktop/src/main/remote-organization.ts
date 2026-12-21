import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';
import type { RemoteOrganizationState, RemoteSnapshot } from '../shared/remote-organization';

interface Connection { origin: string; token: string }

function originOf(input: string): string {
  const url = new URL(input.trim());
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use the HTTPS address of the server, or a local HTTP tunnel.');
  }
  return url.origin;
}

const runStates = new Set(['queued', 'running', 'cancelling', 'completed', 'cancelled', 'failed', 'interrupted']);
const stepStates = new Set(['pending', 'running', 'passed', 'failed', 'cancelled']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const optionalText = (value: unknown) => value === null || typeof value === 'string';

function readSnapshot(value: unknown): RemoteSnapshot {
  if (!isRecord(value) || typeof value.organization !== 'string' || !Array.isArray(value.workflows) || value.workflows.length === 0
    || !value.workflows.every((w) => isRecord(w) && typeof w.id === 'string' && typeof w.title === 'string' && typeof w.team === 'string')
    || !Array.isArray(value.runs) || value.runs.length > 30) {
    throw new Error('Invalid organization response');
  }
  for (const run of value.runs) {
    if (!isRecord(run) || typeof run.id !== 'string' || typeof run.title !== 'string' || typeof run.team !== 'string'
      || typeof run.createdAt !== 'string' || !Number.isFinite(Date.parse(run.createdAt)) || !runStates.has(String(run.status))
      || !optionalText(run.result) || !optionalText(run.startedAt) || !optionalText(run.finishedAt) || !Array.isArray(run.steps)
      || run.steps.length > 100 || !run.steps.every((step) => isRecord(step) && typeof step.label === 'string'
        && stepStates.has(String(step.status)) && optionalText(step.detail))) throw new Error('Invalid run response');
  }
  return value as unknown as RemoteSnapshot;
}

async function load({ origin, token }: Connection): Promise<RemoteSnapshot> {
  const response = await fetch(`${origin}/api/organization`, {
    headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('The server refused the connection. Check the URL and the IDE token.');
  return readSnapshot(await response.json());
}

function canEncrypt(): boolean {
  return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

export class RemoteOrganization {
  private connection?: Connection;
  private last: RemoteSnapshot | null = null;
  private readonly file: string;

  constructor(directory: string) {
    this.file = join(directory, 'remote-organization.json');
    try {
      if (process.env.ALCHEMIST_ORG_URL && process.env.ALCHEMIST_ORG_TOKEN) {
        this.connection = { origin: originOf(process.env.ALCHEMIST_ORG_URL), token: process.env.ALCHEMIST_ORG_TOKEN };
      } else if (canEncrypt()) {
        const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { origin: string; encryptedToken: string };
        this.connection = { origin: originOf(saved.origin), token: safeStorage.decryptString(Buffer.from(saved.encryptedToken, 'base64')) };
      }
    } catch {
      // A moved profile or a missing keyring can be reconnected with its IDE token.
    }
  }

  async connect(url: unknown, input: unknown): Promise<{ stored: boolean }> {
    if (typeof url !== 'string' || url.length > 300 || typeof input !== 'string' || input.trim().length < 24 || input.length > 512) {
      throw new Error('Enter a server address and its IDE token.');
    }
    const connection = { origin: originOf(url), token: input.trim() };
    const snapshot = await load(connection);
    const stored = canEncrypt();
    if (stored) {
      const temp = `${this.file}.tmp`;
      const saved = { origin: connection.origin, encryptedToken: safeStorage.encryptString(connection.token).toString('base64') };
      writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 });
      renameSync(temp, this.file);
    }
    this.connection = connection;
    this.last = snapshot;
    return { stored };
  }

  disconnect(): void {
    rmSync(this.file, { force: true });
    this.connection = undefined;
    this.last = null;
  }

  async state(): Promise<RemoteOrganizationState> {
    const connection = this.connection;
    if (!connection) return { status: 'unconfigured' };
    let snapshot: RemoteSnapshot | null;
    try { snapshot = await load(connection); } catch { snapshot = null; }
    if (connection !== this.connection) return { status: 'unconfigured' };
    if (!snapshot) return { status: 'offline', origin: connection.origin, snapshot: this.last };
    this.last = snapshot;
    return { status: 'connected', origin: connection.origin, snapshot };
  }
}
