import { useEffect, useState } from 'react';
import { CANVAS, METRICS, STAGES, calculateFounder, cleanMetric, founderBrief, readPlan, type FounderPlan } from '../founder-model';
import { useStore } from '../store';
import { openBrowser } from '../layout';

const labels = {
  en: {
    intro: 'Turn ideas into experiments, products and paying customers.',
    stages: ['Discover', 'Validate', 'Build', 'Launch', 'Grow', 'Monetize'],
    canvas: ['Target customer', 'Problem worth paying for', 'Solution and value proposition', 'Evidence and competitors', 'Acquisition channels', 'Next validation experiment'],
    metrics: ['Paying customers', 'Monthly price per customer', 'Variable cost per customer', 'Fixed monthly costs', 'Monthly marketing costs', 'Target MRR'],
    numbers: ['Estimated MRR', 'Operating profit estimate', 'Annualized revenue', 'Break-even customers', 'Additional customers to target'],
    canvasTitle: 'Business canvas', finance: 'Unit economics · USD', stage: 'Milestones', done: 'Mark complete', undo: 'Mark incomplete', copy: 'Copy business brief', agent: 'Prepare agent review', research: 'Open Research', local: 'Saved locally per project. Manual scenario, not connected revenue. Excludes tax and unentered costs.', saved: 'Brief copied.', error: 'Storage or clipboard unavailable.',
  },
  es: {
    intro: 'Convierte ideas en experimentos, productos y clientes pagadores.',
    stages: ['Descubrir', 'Validar', 'Construir', 'Lanzar', 'Crecer', 'Monetizar'],
    canvas: ['Cliente objetivo', 'Problema por el que pagarían', 'Solución y propuesta de valor', 'Evidencia y competidores', 'Canales de adquisición', 'Próximo experimento de validación'],
    metrics: ['Clientes pagadores', 'Precio mensual por cliente', 'Costo variable por cliente', 'Costos fijos mensuales', 'Gasto mensual en marketing', 'MRR objetivo'],
    numbers: ['MRR estimado', 'Beneficio operativo estimado', 'Ingresos anualizados', 'Clientes de equilibrio', 'Clientes adicionales para la meta'],
    canvasTitle: 'Modelo de negocio', finance: 'Economía unitaria · USD', stage: 'Etapas', done: 'Marcar completada', undo: 'Marcar pendiente', copy: 'Copiar plan de negocio', agent: 'Preparar revisión con agente', research: 'Abrir Investigación', local: 'Guardado local por proyecto. Simulación manual, no ingresos conectados. Excluye impuestos y costos no registrados.', saved: 'Plan copiado.', error: 'Almacenamiento o portapapeles no disponible.',
  },
} as const;

export function FounderStudio({ projectId, cwd, projectName }: { projectId: number; cwd: string; projectName: string }) {
  const spanish = useStore((s) => s.locale === 'es');
  const c = spanish ? labels.es : labels.en;
  const storageKey = 'alchemist.founder.v1:' + cwd;
  const [plan, setPlan] = useState<FounderPlan>(() => {
    try { return readPlan(localStorage.getItem(storageKey)); } catch { return readPlan(null); }
  });
  const [notice, setNotice] = useState('');
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(plan)); } catch { setNotice(c.error); }
  }, [storageKey, plan, c.error]);
  const estimate = calculateFounder(plan.metrics);
  const money = (n: number) => new Intl.NumberFormat(spanish ? 'es-MX' : 'en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n);
  const review = () => {
    const s = useStore.getState();
    s.newConversation(projectId);
    s.setMode('agents');
    s.fillComposer(founderBrief(plan, spanish), false);
  };
  return (
    <section className="founder-studio" aria-label="Founder Studio">
      <header className="research-header"><span className="research-eyebrow">ALCHEMIST LAB · {projectName}</span><h1>Founder Studio</h1><p>{c.intro}</p></header>
      <section><h2>{c.stage} · {plan.complete.length}/{STAGES.length}</h2>
        <div className="founder-stages">{STAGES.map((stage, i) => <button className={'founder-step' + (stage === plan.stage ? ' on' : '')} aria-pressed={stage === plan.stage} key={stage} onClick={() => setPlan((p) => ({ ...p, stage }))}><span>{plan.complete.includes(stage) ? '✓' : i + 1}</span>{c.stages[i]}</button>)}</div>
        <button className="btn-ghost small" onClick={() => setPlan((p) => ({ ...p, complete: p.complete.includes(p.stage) ? p.complete.filter((s) => s !== p.stage) : [...p.complete, p.stage] }))}>{plan.complete.includes(plan.stage) ? c.undo : c.done}</button>
      </section>
      <section><h2>{c.finance}</h2>
        <div className="founder-kpis">{[money(estimate.mrr), money(estimate.profit), money(estimate.annualized), estimate.breakEvenCustomers ?? '—', estimate.customersToTarget ?? '—'].map((value, i) => <div key={c.numbers[i]}><small>{c.numbers[i]}</small><strong>{value}</strong></div>)}</div>
        <div className="founder-grid">{METRICS.map((field, i) => <label className="research-field" key={field}><b>{c.metrics[i]}</b><input type="number" min={0} max={1e9} step={field === 'customers' ? 1 : 0.01} value={plan.metrics[field]} onChange={(e) => setPlan((p) => ({ ...p, metrics: { ...p.metrics, [field]: cleanMetric(field, Number(e.target.value)) } }))} /></label>)}</div>
      </section>
      <section><h2>{c.canvasTitle}</h2><div className="founder-grid">{CANVAS.map((field, i) => <label className="research-field" key={field}><b>{c.canvas[i]}</b><textarea rows={3} maxLength={8000} value={plan.canvas[field]} onChange={(e) => setPlan((p) => ({ ...p, canvas: { ...p.canvas, [field]: e.target.value } }))} /></label>)}</div></section>
      <div className="research-actions"><button className="btn-send" onClick={review}>{c.agent}</button><button className="btn-ghost" onClick={() => void window.alchemist.copyText(founderBrief(plan, spanish)).then(() => setNotice(c.saved), () => setNotice(c.error))}>{c.copy}</button><button className="btn-ghost" onClick={() => { useStore.getState().setActiveTask(null); useStore.getState().setMode('arena'); openBrowser(); }}>{c.research}</button></div>
      <p className="research-notice" role="status">{c.local} {notice}</p>
    </section>
  );
}
