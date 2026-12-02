export const STAGES = ['discover', 'validate', 'build', 'launch', 'grow', 'monetize'] as const;
export type FounderStage = typeof STAGES[number];
export const CANVAS = ['customer', 'problem', 'solution', 'evidence', 'channels', 'nextExperiment'] as const;
export type CanvasField = typeof CANVAS[number];
export const METRICS = ['customers', 'monthlyPrice', 'variableCost', 'fixedCost', 'marketingCost', 'targetMrr'] as const;
export type Metric = typeof METRICS[number];
export interface FounderPlan {
  canvas: Record<CanvasField, string>;
  metrics: Record<Metric, number>;
  stage: FounderStage;
  complete: FounderStage[];
}
export const emptyPlan = (): FounderPlan => ({
  canvas: { customer: '', problem: '', solution: '', evidence: '', channels: '', nextExperiment: '' },
  metrics: { customers: 0, monthlyPrice: 0, variableCost: 0, fixedCost: 0, marketingCost: 0, targetMrr: 0 },
  stage: 'discover', complete: [],
});
export function cleanMetric(field: Metric, n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const bounded = Math.max(0, Math.min(1e9, n));
  return field === 'customers' ? Math.floor(bounded) : Math.round(bounded * 100) / 100;
}
export function readPlan(raw: string | null): FounderPlan {
  const plan = emptyPlan();
  try {
    const p = JSON.parse(raw ?? '{}');
    if (!p || typeof p !== 'object') return plan;
    for (const field of CANVAS) if (typeof p.canvas?.[field] === 'string') plan.canvas[field] = p.canvas[field].slice(0, 8000);
    for (const field of METRICS) plan.metrics[field] = cleanMetric(field, p.metrics?.[field]);
    if (STAGES.includes(p.stage)) plan.stage = p.stage;
    plan.complete = STAGES.filter((s) => Array.isArray(p.complete) && p.complete.includes(s));
    return plan;
  } catch { return plan; }
}
const round = (n: number) => Math.round(n * 100) / 100;
export function calculateFounder(m: FounderPlan['metrics']) {
  const mrr = round(m.customers * m.monthlyPrice);
  const contribution = round(m.monthlyPrice - m.variableCost);
  const operatingCost = round(m.customers * m.variableCost + m.fixedCost + m.marketingCost);
  const profit = round(mrr - operatingCost);
  return {
    mrr, operatingCost, profit, annualized: round(mrr * 12),
    breakEvenCustomers: contribution > 0 ? Math.ceil((m.fixedCost + m.marketingCost) / contribution) : null,
    customersToTarget: m.monthlyPrice > 0 ? Math.max(0, Math.ceil(m.targetMrr / m.monthlyPrice) - m.customers) : null,
  };
}
export function founderBrief(plan: FounderPlan, spanish: boolean): string {
  const prompt = spanish
    ? 'Revisa este plan de negocio y sus supuestos manuales en USD. No son ingresos verificados. Identifica la hipótesis más arriesgada, propone un experimento económico, métricas de éxito y tres acciones para conseguir clientes pagadores. No publiques, compres ni cambies archivos sin autorización.'
    : 'Review this business plan and its manual USD assumptions, not verified revenue. Identify the riskiest assumption, propose an inexpensive experiment, success metrics and three actions to acquire paying customers. Do not publish, purchase or modify files without authorization.';
  return prompt + '\n\n' + JSON.stringify({ ...plan, estimates: calculateFounder(plan.metrics) }, null, 2);
}
