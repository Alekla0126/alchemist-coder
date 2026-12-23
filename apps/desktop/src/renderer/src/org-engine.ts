import { MODEL_TIERS, type AgentChoice, type BotConfig, type OrgEngineChoice, type RunnerCatalog } from '@shared/api';
import { matchModel } from './format';

/** An agent CLI the whole organization can move to: installed, with a provider that runs it. */
export interface OrgEngine extends OrgEngineChoice {
  label: string;
}

/** Local model servers also drive Claude Code and Codex, but "Claude" for the organization means Claude's own models. */
const LOCAL_MODELS = new Set(['ollama', 'lmstudio']);

/**
 * Each installed agent CLI with the provider the organization would run it on: the one its agents
 * already use (or used) with it, else the first that can run, local model servers last.
 */
export function orgEngines(catalog: RunnerCatalog | null, configs: BotConfig[]): OrgEngine[] {
  if (!catalog) return [];
  const runnable = (harnessId: string, providerId: string) => {
    const p = catalog.providers.find((x) => x.id === providerId);
    return !!p?.available && !!p.models[0] && p.harnesses.includes(harnessId) && (!p.credential || p.credential.isSet || p.credential.optional);
  };
  const coordinator = configs.find((c) => c.kind === 'coordinator');
  const used = (harnessId: string): string[] =>
    [coordinator, ...configs]
      .flatMap((c) => (c ? [c.agent, ...Object.values(c.engines ?? {})] : []))
      .filter((a: AgentChoice) => a.harnessId === harnessId)
      .map((a) => a.providerId);
  return catalog.harnesses
    .filter((h) => h.installed)
    .flatMap((h) => {
      const fresh = catalog.providers.filter((p) => p.harnesses.includes(h.id)).sort((a, b) => Number(LOCAL_MODELS.has(a.id)) - Number(LOCAL_MODELS.has(b.id)));
      const providerId = [...used(h.id), ...fresh.map((p) => p.id)].find((id) => runnable(h.id, id));
      const provider = catalog.providers.find((p) => p.id === providerId);
      if (!provider) return [];
      const tiers = Object.fromEntries(MODEL_TIERS.flatMap((tier) => (matchModel(provider.models, tier) ? [[tier, matchModel(provider.models, tier)!]] : [])));
      return [{ harnessId: h.id, label: h.label, providerId: provider.id, models: { ...tiers, default: provider.models[0]!.id } }];
    });
}

/** The agent CLI every agent of the organization runs on, or null when they differ (or there are none). */
export function orgEngineOf(configs: BotConfig[]): string | null {
  const first = configs[0]?.agent.harnessId;
  return first && configs.every((c) => c.agent.harnessId === first) ? first : null;
}
