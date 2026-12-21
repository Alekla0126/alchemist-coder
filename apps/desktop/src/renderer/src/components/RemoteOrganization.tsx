import { useEffect, useState, type FormEvent } from 'react';
import type { RemoteOrganizationState } from '@shared/remote-organization';
import { useStore } from '../store';

const labels = {
  en: {
    name: 'Server organization', back: 'Back to Organization', connect: 'Connect', disconnect: 'Disconnect', origin: 'Server URL', token: 'IDE token',
    loading: 'Checking the server…', online: 'Server connected', offline: 'Server offline. Showing the last received data.',
    unavailable: 'Could not connect. Check the server URL and its IDE token.', temporary: 'Connected for this session. A system keyring is required to save the token.',
    empty: 'Runs started from the web will appear here.', progress: 'Progress and result', runId: 'Run',
    status: { queued: 'Queued', running: 'Running', cancelling: 'Cancellation requested', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed', interrupted: 'Interrupted', pending: 'Pending', passed: 'Passed' },
  },
  es: {
    name: 'Organización del servidor', back: 'Volver a Organización', connect: 'Conectar', disconnect: 'Desconectar', origin: 'Dirección del servidor', token: 'Clave del IDE',
    loading: 'Consultando el servidor…', online: 'Servidor conectado', offline: 'Servidor desconectado. Se muestran los últimos datos recibidos.',
    unavailable: 'No se pudo conectar. Revisa la dirección del servidor y la clave del IDE.', temporary: 'Conexión activa en esta sesión. Para guardar la clave se necesita el llavero del sistema.',
    empty: 'Las ejecuciones iniciadas desde la web aparecerán aquí.', progress: 'Avance y resultado', runId: 'Ejecución',
    status: { queued: 'En cola', running: 'En curso', cancelling: 'Cancelación solicitada', completed: 'Terminada', cancelled: 'Cancelada', failed: 'Fallida', interrupted: 'Interrumpida', pending: 'Pendiente', passed: 'Correcto' },
  },
};

export function RemoteOrganizationPanel({ onBack }: { onBack: () => void }) {
  const language = useStore((state) => state.locale === 'es' ? 'es' : 'en');
  const copy = labels[language];
  const [state, setState] = useState<RemoteOrganizationState>();
  const [revision, sync] = useState(0);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedId, select] = useState<string>();

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const next = await window.alchemist.remoteOrganization().catch(() => undefined);
      if (stopped) return;
      if (next) setState(next);
      if (next?.status !== 'unconfigured') timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [revision]);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setNotice('');
    setBusy(true);
    try {
      const result = await window.alchemist.connectRemoteOrganization(String(data.get('origin')), String(data.get('token')));
      if (!result.stored) setNotice(copy.temporary);
      form.reset();
      sync((value) => value + 1);
    } catch {
      setNotice(copy.unavailable);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setNotice('');
    try {
      await window.alchemist.disconnectRemoteOrganization();
      setState({ status: 'unconfigured' });
      select(undefined);
      sync((value) => value + 1);
    } catch {
      setNotice(copy.unavailable);
    }
  }

  const snapshot = state && state.status !== 'unconfigured' ? state.snapshot : null;
  const run = snapshot?.runs.find((item) => item.id === selectedId) ?? snapshot?.runs[0];
  return (
    <section className="org-remote-panel" aria-labelledby="server-organization-title">
      <button className="btn-ghost small org-remote-back" onClick={onBack}>{copy.back}</button>
      <h2 id="server-organization-title">{snapshot?.organization ?? copy.name}</h2>
      {!state ? <p role="status">{copy.loading}</p> : state.status === 'unconfigured' ? (
        <form className="org-remote-connect" onSubmit={connect}>
          <label>{copy.origin}<input name="origin" type="url" placeholder="https://your-server.example" required maxLength={300} /></label>
          <label>{copy.token}<input name="token" type="password" autoComplete="off" required minLength={24} maxLength={512} /></label>
          <button className="btn-primary" type="submit" disabled={busy}>{copy.connect}</button>
        </form>
      ) : (
        <>
          <div className="org-remote-connection">
            <p role="status">{state.status === 'connected' ? copy.online : copy.offline} · {state.origin}</p>
            <button className="btn-ghost" onClick={() => void disconnect()}>{copy.disconnect}</button>
          </div>
          {snapshot?.runs.length ? (
            <div className="org-remote-workspace">
              <div className="org-remote-list">
                <h3>{snapshot.workflows.map((item) => item.team).join(' · ')}</h3>
                {snapshot.runs.map((item) => <button key={item.id} className="btn-ghost" aria-pressed={run?.id === item.id} onClick={() => select(item.id)}>
                  <span>{item.title}</span><small>{item.team} · {copy.status[item.status]}</small>
                </button>)}
              </div>
              {run && <div className="org-remote-receipt" data-testid="remote-run" data-run-id={run.id} data-run-status={run.status}>
                <h3>{copy.progress}</h3>
                <p>{copy.status[run.status]}</p>
                <p>{copy.runId} <code>{run.id}</code></p>
                <ol>{run.steps.map((step, index) => <li key={`${index}-${step.label}`}><strong>{step.label}</strong><p>{step.detail ?? copy.status[step.status]}</p></li>)}</ol>
                {run.result && <p data-testid="remote-run-result">{run.result}</p>}
              </div>}
            </div>
          ) : <p>{copy.empty}</p>}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
