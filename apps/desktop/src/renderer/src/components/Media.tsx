import { useEffect, useState } from 'react';
import { MEDIA_SIZES, type MediaItem, type MediaJob, type MediaSize, type MediaStatus } from '@shared/api';
import { useStore, useT } from '../store';
import { toast } from '../ui';
import { errorText } from './Bots';
import { Icon } from './Icon';

const api = window.alchemist;
const WORKING: Array<MediaJob['state']> = ['checking', 'downloading', 'running'];
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** What a job is doing, in a line. */
function jobLine(job: MediaJob, t: ReturnType<typeof useT>, minFree: number): string {
  if (job.state === 'checking') return t('media.checking');
  if (job.state === 'downloading') return t('media.downloading');
  if (job.state === 'running') return job.step != null && job.steps ? t('media.step', { step: job.step, steps: job.steps }) : t('media.loading');
  if (job.state === 'done') return t('media.done', { name: baseName(job.output ?? '') });
  if (job.state === 'stopped') return t('media.stopped');
  const low = /^low-memory:(\d+)$/.exec(job.error ?? '');
  return low ? t('media.lowMemory', { free: low[1]!, min: minFree }) : t('media.failed', { error: job.error ?? '' });
}

/** Images made on this computer (Qwen-Image through mflux) for the open project, and what's been made. */
export function MediaView() {
  const t = useT();
  const project = useStore((s) => s.projects.find((p) => p.id === s.settings.activeProjectId));
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [job, setJob] = useState<MediaJob | null>(null);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [kind, setKind] = useState<'image' | 'edit'>('image');
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState<MediaSize>('small');
  const [source, setSource] = useState<string | null>(null);
  const cwd = project?.cwd ?? null;

  const refresh = () => {
    void api.mediaStatus().then((s) => {
      setStatus(s);
      setJob((j) => j ?? s.job);
    });
    if (cwd) void api.mediaList(cwd).then(setItems).catch(() => setItems([]));
  };
  useEffect(refresh, [cwd]);
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    const off = api.onMediaChanged((next) => {
      setJob(next);
      if (next.state === 'done') refresh();
    });
    return () => (window.removeEventListener('focus', onFocus), off());
  }, [cwd]);
  useEffect(() => {
    let live = true;
    for (const item of items.filter((i) => i.kind === 'image' && !urls[i.path]))
      void api.previewUrl(null, item.path).then((url) => live && setUrls((u) => ({ ...u, [item.path]: url }))).catch(() => {});
    return () => void (live = false);
  }, [items]);

  if (!project || !cwd) return <div className="panel-empty">{t('media.noProject')}</div>;
  const working = !!job && WORKING.includes(job.state) && job.cwd === cwd;
  const busyElsewhere = !!job && WORKING.includes(job.state) && job.cwd !== cwd;
  const generate = async () => {
    try {
      setJob(await api.mediaStart({ cwd, kind, prompt, size, ...(kind === 'edit' && source ? { image: source } : {}) }));
    } catch (e) {
      toast(errorText(e));
    }
  };
  const choose = async () => {
    const picked = (await api.pickFiles()).find((f) => /\.(png|jpe?g|webp)$/i.test(f.path));
    if (picked) setSource(picked.path);
  };
  const install = () => status?.install && void useStore.getState().openTerminalWith(project.id, status.install, 'mflux');
  const editThis = (item: MediaItem) => {
    setKind('edit');
    setSource(item.path);
    document.getElementById('media-prompt')?.focus();
  };

  return (
    <section className="media-workspace" aria-label={t('mode.media')}>
      <header className="rs-head">
        <div className="rs-head-text">
          <h1>{t('mode.media')}</h1>
          <p>{t('media.intro')}</p>
        </div>
        <span className="rs-project" title={project.cwd}><Icon name="folder" size={13} />{project.name}</span>
        {status && <span className={`rs-project media-memory${status.freePercent < status.minFree ? ' low' : ''}`}>{t('media.memory', { free: status.freePercent, total: status.totalGb })}</span>}
      </header>

      {status && !status.engine && status.install && (
        <div className="media-card">
          <p>{t('media.install')}</p>
          <code className="media-command">{status.install}</code>
          <div className="research-actions">
            <button className="btn-send" onClick={install}>
              {t('media.installRun')}
            </button>
            <button className="btn-ghost small" onClick={() => void api.copyText(status.install!)}>
              {t('menu.copy')}
            </button>
          </div>
        </div>
      )}

      <section className="rs-card media-form" aria-labelledby="media-prompt-label">
        <div className="rs-card-head">
          <div className="lv-view" role="group" aria-label={t('mode.media')}>
            {(['image', 'edit'] as const).map((k) => (
              <button key={k} aria-pressed={kind === k} className={kind === k ? 'on' : ''} disabled={k === 'edit' && status?.engine != null && !status.engine.edit} onClick={() => setKind(k)}>
                {kind === k && <span aria-hidden>✓ </span>}
                {t(k === 'image' ? 'media.new' : 'media.edit')}
              </button>
            ))}
          </div>
          <div className="lv-view" role="group" aria-label={t('media.size')}>
            {(Object.keys(MEDIA_SIZES) as MediaSize[]).map((s) => (
              <button key={s} aria-pressed={size === s} className={size === s ? 'on' : ''} onClick={() => setSize(s)}>
                {size === s && <span aria-hidden>✓ </span>}
                {t(`media.size.${s}`)}
              </button>
            ))}
          </div>
        </div>
        {kind === 'edit' && (
          <div className="media-source">
            <b>{t('media.source')}</b>
            {source && <span title={source}>{baseName(source)}</span>}
            <button className="btn-ghost small" onClick={() => void choose()}>
              {t('media.choose')}
            </button>
          </div>
        )}
        <h2 id="media-prompt-label">{t(kind === 'edit' ? 'media.editPrompt' : 'media.prompt')}</h2>
        <textarea id="media-prompt" className="rs-input rs-input-lg" value={prompt} maxLength={4000} rows={3} placeholder={t(kind === 'edit' ? 'media.editHint' : 'media.promptHint')} aria-labelledby="media-prompt-label" onChange={(e) => setPrompt(e.target.value)} />
        <div className="rs-row">
          {working ? (
            <button className="btn-ghost" onClick={() => void api.mediaStop().then(setJob)}>
              {t('run.stop')}
            </button>
          ) : (
            <button className="btn-send rs-btn" disabled={!status?.engine || !prompt.trim() || busyElsewhere || (kind === 'edit' && !source)} onClick={() => void generate()}>
              <Icon name="media" size={14} />
              {t('media.generate')}
            </button>
          )}
          {job && job.cwd === cwd && (
            <span className="composer-note" role="status">
              {jobLine(job, t, status?.minFree ?? 15)}
            </span>
          )}
        </div>
        {working && job?.step != null && job.steps ? <progress className="media-progress" max={job.steps} value={job.step} /> : null}
        {status && (status.totalGb <= 16 || !status.video) && (
          <div className="media-notes">
            {status.totalGb <= 16 && <p className="rs-note"><Icon name="gauge" size={14} />{t('media.slow')}</p>}
            {!status.video && <p className="rs-note"><Icon name="play" size={14} />{t('media.video', { total: status.totalGb })}</p>}
          </div>
        )}
      </section>

      <section className="rs-card media-gallery" aria-label={t('media.gallery', { n: items.length })}>
        <h2>{t('media.gallery', { n: items.length })}</h2>
        {items.length ? (
          <ul>
            {items.map((item) => (
              <li key={item.path}>
                {item.kind === 'image' && urls[item.path] ? <img src={urls[item.path]} alt={item.prompt ?? item.name} loading="lazy" /> : <div className="media-thumb">{item.name}</div>}
                {item.prompt && <p title={item.prompt}>{item.prompt}</p>}
                <div className="media-actions">
                  {item.kind === 'image' && (
                    <button className="btn-ghost small" disabled={!status?.engine?.edit} onClick={() => editThis(item)}>
                      {t('media.editThis')}
                    </button>
                  )}
                  {item.prompt && (
                    <button className="btn-ghost small" onClick={() => setPrompt(item.prompt!)}>
                      {t('media.reuse')}
                    </button>
                  )}
                  <button className="icon-btn" aria-label={t('menu.reveal')} title={t('menu.reveal')} onClick={() => void api.revealPath(item.path)}>
                    <Icon name="folder" size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rs-empty"><Icon name="media" size={16} />{t('media.empty')}</p>
        )}
      </section>
    </section>
  );
}
