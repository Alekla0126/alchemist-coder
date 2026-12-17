export type RemoteRunStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type RemoteStepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'cancelled';

export interface RemoteRun {
  id: string;
  title: string;
  team: string;
  status: RemoteRunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  result: string | null;
  steps: { label: string; status: RemoteStepStatus; detail: string | null }[];
}

export interface RemoteSnapshot {
  organization: string;
  workflow: { id: string; title: string; team: string };
  runs: RemoteRun[];
}

export type RemoteOrganizationState =
  | { status: 'unconfigured' }
  | { status: 'offline'; origin: string; snapshot: RemoteSnapshot | null }
  | { status: 'connected'; origin: string; snapshot: RemoteSnapshot };
