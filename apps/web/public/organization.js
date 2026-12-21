const $ = (id) => document.getElementById(id);
const statusText = {
  queued: 'En cola', running: 'En curso', cancelling: 'Cancelación solicitada', completed: 'Terminada',
  cancelled: 'Cancelada', failed: 'Fallida', interrupted: 'Interrumpida',
};
const stepText = { pending: 'Pendiente', running: 'En curso', passed: 'Correcto', failed: 'Falló', cancelled: 'Cancelado' };
const active = (run) => ['queued', 'running', 'cancelling'].includes(run.status);
const timestamp = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });
let snapshot, selectedId, selectedTeam, signature, timer, pendingStart;
let busy = false;
let teamSignature;

function element(tag, label, className) {
  const node = document.createElement(tag);
  if (label) node.textContent = label;
  if (className) node.className = className;
  return node;
}

async function api(path, method = 'GET', data) {
  const response = await fetch(path, {
    method, cache: 'no-store',
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error), { status: response.status });
  return body;
}

function setConnection(live, message) {
  $('connection').dataset.live = String(live);
  if ($('connection').textContent !== message) $('connection').textContent = message;
}

function errorMessage(message) {
  $('error').textContent = message ?? '';
  $('error').hidden = !message;
}

function render() {
  selectedTeam ??= snapshot.workflows[0]?.id;
  const nextTeamSignature = snapshot.workflows.map((item) => item.id).join(',');
  if (nextTeamSignature !== teamSignature) {
    teamSignature = nextTeamSignature;
    $('team').replaceChildren(...snapshot.workflows.map((item) => {
      const option = element('option', item.team);
      option.value = item.id;
      return option;
    }));
  }
  $('team').value = selectedTeam;
  const runs = snapshot.runs.filter((run) => run.workflowId === selectedTeam);
  const selected = runs.find((run) => run.id === selectedId) ?? runs[0];
  selectedId = selected?.id;
  $('brand').textContent = snapshot.organization;
  $('team-title').textContent = snapshot.workflows.find((item) => item.id === selectedTeam)?.team ?? '';
  $('start').disabled = busy || runs.some(active);
  $('empty').hidden = !!selected;
  $('run-count').textContent = String(runs.length);
  $('runs').replaceChildren(...runs.map((run) => {
    const row = element('li');
    const button = element('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(run.id === selectedId));
    button.append(element('span', run.title), element('small', `${statusText[run.status]} · ${timestamp.format(new Date(run.createdAt))}`));
    button.addEventListener('click', () => { selectedId = run.id; render(); });
    row.append(button);
    return row;
  }));
  const panel = $('detail-content');
  panel.replaceChildren();
  if (!selected) {
    panel.append(element('p', 'Al iniciar una comprobación, sus pasos y su resultado aparecerán aquí.'));
    return;
  }
  panel.append(element('h3', selected.title));
  const state = element('p', statusText[selected.status]);
  state.dataset.runStatus = selected.status;
  state.dataset.runId = selected.id;
  state.setAttribute('role', 'status');
  panel.append(state, element('p', `Ejecución ${selected.id}`));
  const timeline = element('ol');
  for (const step of selected.steps) {
    const item = element('li');
    item.dataset.step = step.status;
    item.append(element('strong', step.label), element('p', step.detail ?? stepText[step.status]));
    timeline.append(item);
  }
  panel.append(timeline);
  if (selected.result) panel.append(element('p', selected.result, 'result'));
  if (active(selected)) {
    const cancel = element('button', 'Cancelar ejecución', 'quiet');
    cancel.disabled = busy || selected.status === 'cancelling';
    cancel.type = 'button';
    cancel.addEventListener('click', () => action(() => api(`/api/runs/${selected.id}/cancel`, 'POST')));
    panel.append(cancel);
  }
}

async function refresh() {
  clearTimeout(timer);
  try {
    const next = await api('/api/organization');
    $('signin').hidden = true;
    $('board').hidden = $('logout').hidden = false;
    setConnection(true, 'Servidor conectado');
    const serialized = JSON.stringify(next);
    if (serialized !== signature) {
      snapshot = next;
      signature = serialized;
      render();
    }
  } catch (error) {
    if (error.status === 401) {
      snapshot = signature = selectedId = pendingStart = selectedTeam = undefined;
      teamSignature = undefined;
      $('board').hidden = $('logout').hidden = true;
      $('signin').hidden = false;
      setConnection(false, 'Consola privada');
      return;
    }
    setConnection(false, 'Servidor sin conexión');
  }
  timer = setTimeout(refresh, 1000);
}

async function action(operation) {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  errorMessage();
  if (snapshot) render();
  try {
    await operation();
  } catch (error) {
    errorMessage(error.message || 'Revisa la conexión con el servidor.');
  } finally {
    busy = false;
    signature = undefined;
    await refresh();
  }
}

$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  void action(async () => {
    await api('/api/session', 'POST', { token: $('token').value });
    $('token').value = '';
  });
});
$('logout').addEventListener('click', () => action(() => api('/api/session', 'DELETE')));
$('team').addEventListener('change', () => {
  selectedTeam = $('team').value;
  selectedId = undefined;
  render();
});
$('start').addEventListener('click', () => action(async () => {
  pendingStart ??= crypto.randomUUID();
  const { id } = await api('/api/runs', 'POST', { workflowId: selectedTeam, requestId: pendingStart });
  selectedId = id;
  pendingStart = undefined;
}));
void refresh();
