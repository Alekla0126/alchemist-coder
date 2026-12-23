import { useEffect, useMemo, useState } from 'react';
import type { MarketingCampaign, MarketingChannel, MarketingData, MarketingPiece } from '@shared/api';
import { CHANNEL_ORDER, CHANNEL_SPECS, STATUS_ORDER, campaignBrief } from '../marketing-model';
import { useStore, useT } from '../store';
import { confirmAction, openMenu, toast } from '../ui';
import { errorText } from './Bots';
import { Icon } from './Icon';

type T = ReturnType<typeof useT>;
const today = () => new Date().toISOString().slice(0, 10);
const ACTIVE_KEY = 'alchemist.cmpActive';
const VIDEO = /\.(mp4|mov|webm)$/i;

/** A file of the project as the preview server serves it (images in the window come only from there). */
export function useThumb(cwd: string, rel: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!VIDEO.test(rel)) void window.alchemist.previewUrl(null, `${cwd}/${rel}`).then((u) => live && setUrl(u)).catch(() => {});
    return () => void (live = false);
  }, [cwd, rel]);
  return url;
}

export function MediaThumb({ cwd, path, onRemove, t }: { cwd: string; path: string; onRemove?: () => void; t: T }) {
  const url = useThumb(cwd, path);
  const name = path.split('/').pop() ?? path;
  return (
    <span className="cmp-thumb" title={path}>
      {url ? <img src={url} alt={name} /> : <span className="cmp-thumb-file"><Icon name={VIDEO.test(path) ? 'play' : 'media'} size={16} /></span>}
      <button className="cmp-thumb-open" aria-label={t('menu.reveal')} onClick={() => void window.alchemist.revealPath(`${cwd}/${path}`)} />
      {onRemove && (
        <button className="cmp-thumb-x" aria-label={`${t('mk.removeMedia')}: ${name}`} title={t('mk.removeMedia')} onClick={onRemove}>
          <Icon name="close" size={10} />
        </button>
      )}
    </span>
  );
}

/**
 * The company's campaigns: each groups the copies, images and videos the organization makes for one push.
 * Departments are asked from here and file their pieces in it; scheduled pieces can go out on their own.
 */
export function Campaigns({
  data,
  cwd,
  update,
  open,
  newPiece,
}: {
  data: MarketingData;
  cwd: string;
  update: (fn: (d: MarketingData) => MarketingData) => void;
  open: (id: string) => void;
  newPiece: (channel: MarketingChannel, fields: Partial<MarketingPiece>) => void;
}) {
  const t = useT();
  const [active, setActive] = useState<string | null>(() => localStorage.getItem(ACTIVE_KEY));
  const campaign = data.campaigns.find((c) => c.id === active) ?? data.campaigns[0] ?? null;
  const select = (id: string) => {
    setActive(id);
    localStorage.setItem(ACTIVE_KEY, id);
  };
  const create = () => {
    const now = Date.now();
    const c: MarketingCampaign = { id: `cmp-${now.toString(36)}`, name: t('cmp.untitled'), goal: '', channels: [], start: today(), end: null, autoPublish: false, publisher: null, createdAt: now, updatedAt: now };
    update((d) => ({ ...d, campaigns: [c, ...d.campaigns] }));
    select(c.id);
  };
  if (!campaign) {
    return (
      <div className="cmp-empty">
        <div className="rs-card">
          <h2>{t('cmp.empty.title')}</h2>
          <p className="rs-note-text">{t('cmp.empty.text')}</p>
          <div className="rs-row">
            <button className="btn-send rs-btn" onClick={create}>
              <Icon name="plus" size={14} />
              {t('cmp.new')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="cmp">
      <aside className="cmp-list" aria-label={t('mk.tab.campaigns')}>
        <button className="btn-ghost small rs-btn cmp-new" onClick={create}>
          <Icon name="plus" size={13} />
          {t('cmp.new')}
        </button>
        <ul>
          {data.campaigns.map((c) => {
            const n = data.pieces.filter((p) => p.campaign === c.id).length;
            return (
              <li key={c.id}>
                <button className={c.id === campaign.id ? 'on' : ''} aria-current={c.id === campaign.id} onClick={() => select(c.id)}>
                  <b>{c.name}</b>
                  <small>
                    {[c.start, c.end].filter(Boolean).join(' → ') || '—'} · {t('cmp.count', { n })}
                    {c.autoPublish && ' · ⟳'}
                  </small>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
      <CampaignDetail key={campaign.id} campaign={campaign} data={data} cwd={cwd} update={update} open={open} newPiece={newPiece} t={t} />
    </div>
  );
}

function CampaignDetail({
  campaign,
  data,
  cwd,
  update,
  open,
  newPiece,
  t,
}: {
  campaign: MarketingCampaign;
  data: MarketingData;
  cwd: string;
  update: (fn: (d: MarketingData) => MarketingData) => void;
  open: (id: string) => void;
  newPiece: (channel: MarketingChannel, fields: Partial<MarketingPiece>) => void;
  t: T;
}) {
  const configs = useStore((s) => s.botConfigs);
  useEffect(() => {
    if (!configs.length) void useStore.getState().loadBots();
  }, [configs.length]);
  const agents = configs.filter((c) => !c.proposed);
  const coordinator = agents.find((c) => c.kind === 'coordinator');
  const publisher = agents.find((c) => c.id === campaign.publisher) ?? coordinator;
  const [who, setWho] = useState<string>('');
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const asked = agents.find((c) => c.id === who) ?? coordinator;
  const pieces = data.pieces.filter((p) => p.campaign === campaign.id);
  const media = useMemo(() => [...new Set(pieces.flatMap((p) => p.media ?? []))], [pieces]);
  const set = (patch: Partial<MarketingCampaign>) => update((d) => ({ ...d, campaigns: d.campaigns.map((c) => (c.id === campaign.id ? { ...c, ...patch, updatedAt: Date.now() } : c)) }));
  const label = (id: string) => {
    const c = agents.find((x) => x.id === id);
    return c ? (c.kind === 'coordinator' ? t('cmp.coordinator', { name: c.name }) : c.name) : '';
  };
  const ask = async () => {
    if (!asked || !request.trim()) return;
    setBusy(true);
    try {
      const team = await window.alchemist.startAgentTask({ configId: asked.id, cwd, task: campaignBrief(campaign, request) });
      useStore.getState().upsertTeam(team);
      setRequest('');
      toast(t('cmp.ask.sent', { agent: asked.name }), { label: t('cmp.openOrg'), run: () => (useStore.setState({ activeTeamId: team.id, activeBotId: team.bots[0]?.id ?? null, activeMemberId: null }), useStore.getState().setMode('bots')) }, 8000);
    } catch (e) {
      toast(errorText(e), undefined, 10_000);
    } finally {
      setBusy(false);
    }
  };
  const addPiece = async () => {
    const choices = campaign.channels.length ? campaign.channels : CHANNEL_ORDER;
    const id = await openMenu(choices.map((c) => ({ id: c, label: `${CHANNEL_SPECS[c].icon}  ${t(`mk.channel.${c}` as never)}` })));
    if (id) newPiece(id as MarketingChannel, { campaign: campaign.id, date: campaign.start && campaign.start >= today() ? campaign.start : null });
  };
  const remove = async () => {
    if (!(await confirmAction({ title: t('cmp.deleteConfirm'), message: campaign.name, confirmLabel: t('cmp.delete'), cancelLabel: t('dialog.cancel'), danger: true }))) return;
    update((d) => ({ ...d, campaigns: d.campaigns.filter((c) => c.id !== campaign.id), pieces: d.pieces.map((p) => (p.campaign === campaign.id ? { ...p, campaign: null, updatedAt: Date.now() } : p)) }));
  };

  return (
    <div className="cmp-detail">
      <section className="rs-card cmp-head">
        <div className="rs-card-head">
          <input className="cmp-name" value={campaign.name} aria-label={t('cmp.name')} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
          <button className="icon-btn" aria-label={t('cmp.delete')} title={t('cmp.delete')} onClick={() => void remove()}>
            <Icon name="trash" size={14} />
          </button>
        </div>
        <textarea className="rs-input rs-input-sm" rows={2} value={campaign.goal} maxLength={8000} placeholder={t('cmp.goalPh')} aria-label={t('cmp.goal')} onChange={(e) => set({ goal: e.target.value })} />
        <div className="rs-row">
          <label className="cmp-date">
            {t('cmp.start')} <input type="date" value={campaign.start ?? ''} onChange={(e) => set({ start: e.target.value || null })} />
          </label>
          <label className="cmp-date">
            {t('cmp.end')} <input type="date" value={campaign.end ?? ''} onChange={(e) => set({ end: e.target.value || null })} />
          </label>
        </div>
        <div className="rs-row" role="group" aria-label={t('cmp.channels')}>
          <span className="rs-label">{t('cmp.channels')}</span>
          {CHANNEL_ORDER.map((c) => {
            const on = campaign.channels.includes(c);
            return (
              <button key={c} className={`rs-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => set({ channels: on ? campaign.channels.filter((x) => x !== c) : [...campaign.channels, c] })}>
                {CHANNEL_SPECS[c].icon} {t(`mk.channel.${c}` as never)}
              </button>
            );
          })}
        </div>
      </section>

      <section className="rs-card">
        <div className="rs-card-head">
          <h2>
            {t('cmp.content')} <span className="rs-count">{pieces.length}</span>
          </h2>
          <button className="btn-ghost small rs-btn" onClick={() => void addPiece()}>
            <Icon name="plus" size={13} />
            {t('cmp.addPiece')}
          </button>
        </div>
        <div className="cmp-board">
          {STATUS_ORDER.map((st) => {
            const list = pieces.filter((p) => p.status === st);
            return (
              <div key={st} className="cmp-col">
                <h3>
                  {t(`mk.status.${st}` as never)} <span>{list.length}</span>
                </h3>
                {list.map((p) => (
                  <button key={p.id} className={`cmp-card ${p.publishError ? 'err' : ''}`} onClick={() => open(p.id)}>
                    <span className="cmp-card-top">
                      <span className="cmp-ch">{CHANNEL_SPECS[p.channel].icon}</span>
                      <b>{p.title || t(`mk.channel.${p.channel}` as never)}</b>
                    </span>
                    <small>
                      {[p.date && `${p.date}${p.time ? ` ${p.time}` : ''}`, p.by && t('cmp.by', { name: p.by }), p.media?.length ? `▣ ${p.media.length}` : ''].filter(Boolean).join(' · ')}
                    </small>
                    {p.publishing && <small className="cmp-state live">{t('cmp.publishing')}</small>}
                    {p.publishError && <small className="cmp-state err">{t('cmp.failed')}</small>}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </section>

      <section className="rs-card">
        <div className="rs-card-head">
          <h2>
            {t('cmp.media')} <span className="rs-count">{media.length}</span>
          </h2>
          <button className="btn-ghost small rs-btn" onClick={() => useStore.getState().setMode('media')}>
            <Icon name="media" size={13} />
            {t('cmp.makeMedia')}
          </button>
        </div>
        {media.length ? (
          <div className="cmp-media">
            {media.map((m) => (
              <MediaThumb key={m} cwd={cwd} path={m} t={t} />
            ))}
          </div>
        ) : (
          <p className="rs-empty">
            <Icon name="media" size={16} />
            {t('cmp.mediaEmpty')}
          </p>
        )}
      </section>

      <section className="rs-card">
        <div className="rs-card-head">
          <h2>{t('cmp.ask.title')}</h2>
          {agents.length > 0 && (
            <label className="cmp-who">
              {t('cmp.ask.who')}
              <select value={asked?.id ?? ''} onChange={(e) => setWho(e.target.value)}>
                {agents.map((c) => (
                  <option key={c.id} value={c.id}>
                    {label(c.id)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {asked ? (
          <>
            <textarea className="rs-input rs-input-sm" rows={2} value={request} maxLength={4000} placeholder={t('cmp.ask.ph')} aria-label={t('cmp.ask.title')} onChange={(e) => setRequest(e.target.value)} />
            <div className="rs-row">
              <button className="btn-send rs-btn" disabled={busy || !request.trim()} onClick={() => void ask()}>
                {t('cmp.ask.send', { agent: asked.name })}
              </button>
            </div>
          </>
        ) : (
          <p className="rs-note-text">{t('cmp.autoNoOrg')}</p>
        )}
      </section>

      <section className="rs-card">
        <div className="rs-card-head">
          <h2>{t('cmp.auto')}</h2>
          <label className="cmp-switch">
            <input type="checkbox" checked={campaign.autoPublish} disabled={!coordinator} onChange={(e) => set({ autoPublish: e.target.checked })} />
            <span aria-hidden />
          </label>
        </div>
        {coordinator ? (
          <>
            <div className="rs-row">
              <label className="cmp-who">
                {t('cmp.publisher')}
                <select value={publisher?.id ?? ''} onChange={(e) => set({ publisher: e.target.value === coordinator.id ? null : e.target.value })}>
                  {agents.map((c) => (
                    <option key={c.id} value={c.id}>
                      {label(c.id)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="rs-note-text">{t('cmp.autoHint', { agent: publisher?.name ?? '' })}</p>
          </>
        ) : (
          <p className="rs-note-text">{t('cmp.autoNoOrg')}</p>
        )}
      </section>
    </div>
  );
}
