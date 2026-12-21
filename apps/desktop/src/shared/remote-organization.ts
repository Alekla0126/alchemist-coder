export type RemoteRunStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type RemoteStepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'cancelled';

export interface RemoteRun {
  id: string;
  title: string;
  team: string;
  /** Which workflow produced this run (one of RemoteSnapshot.workflows' ids). */
  workflowId?: string;
  status: RemoteRunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  result: string | null;
  steps: { label: string; status: RemoteStepStatus; detail: string | null }[];
}

export interface RemoteWorkflow {
  id: string;
  title: string;
  team: string;
}

export interface RemoteSnapshot {
  organization: string;
  /** One entry per team (Calidad, Marketing, Finanzas, Ventas, Desarrollo…). */
  workflows: RemoteWorkflow[];
  runs: RemoteRun[];
}

export type RemoteOrganizationState =
  | { status: 'unconfigured' }
  | { status: 'offline'; origin: string; snapshot: RemoteSnapshot | null }
  | { status: 'connected'; origin: string; snapshot: RemoteSnapshot };
