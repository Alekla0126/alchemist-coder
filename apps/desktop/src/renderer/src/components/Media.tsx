import { useEffect, useRef, useState } from 'react';
import { MEDIA_SIZES, type MediaEngine, type MediaItem, type MediaJob, type MediaKind, type MediaRequest, type MediaSize, type MediaStatus } from '@shared/api';
import { CLOUD_CONSOLE_URL, CLOUD_DEFAULT_HOST, CLOUD_MODEL_LABELS, cloudCost, VIDEO_DURATIONS, VIDEO_LIMITS, VIDEO_RESOLUTIONS, type CloudVideoModel, type MediaVideoOptions, type VideoRatio } from '@shared/media-cloud';
import { duration as elapsed, money } from '../format';
import { useStore, useT } from '../store';
import { toast } from '../ui';
import { errorText } from './Bots';
import { Icon } from './Icon';

const api = window.alchemist;
const WORKING: Array<MediaJob['state']> = ['checking', 'downloading', 'queued', 'running'];
const RATIOS: VideoRatio[] = ['16:9', '9:16', '1:1'];
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const engineOf = (job: MediaJob): MediaEngine => job.engine ?? 'local';
const isWorking = (job: MediaJob | null | undefined): job is MediaJob => !!job && WORKING.includes(job.state);

/** What a job is doing, in a line. */
function jobLine(job: MediaJob, t: ReturnType<typeof useT>, minFree: number, now: number): string {
  const cloud = job.engine === 'cloud';
  const time = elapsed(Math.max(0, now - job.startedAt));
  if (job.state === 'checking') return t(cloud ? 'media.cloud.sending' : 'media.checking');
  if (job.state === 'queued') return t('media.cloud.queued', { time });
  if (job.state === 'downloading') return t('media.downloading');
  if (job.state === 'running') {
    if (cloud) return t('media.cloud.running', { time });
    return job.step != null && job.steps ? t('media.step', { step: job.step, steps: job.steps }) : t('media.loading');
  }
  if (job.state === 'done') return t('media.done', { name: baseName(job.output ?? '') });
  if (job.state === 'stopped') return t(cloud ? 'media.cloud.stopped' : 'media.stopped');
  if (job.error === 'cloud-key') return t('media.cloud.badKey');
  if (job.error === 'cloud-free-tier') return t('media.cloud.freeTier');
  if (job.error === 'cloud-timeout') return t('media.cloud.timeout');
  const low = /^low-memory:(\d+)$/.exec(job.error ?? '');
  return low ? t('media.lowMemory', { free: low[1]!, min: minFree }) : t('media.failed', { error: job.error ?? '' });
}

/** Where the Model Studio key goes: pasted here, kept in the system keychain. */
function CloudKey({ cloud, onSaved, onCancel }: { cloud: MediaStatus['cloud']; onSaved: (cloud: MediaStatus['cloud']) => void; onCancel?: () => void }) {
  const t = useT();
  const [key, setKey] = useState('');
  const [host, setHost] = useState(cloud.host ?? '');
  const [busy, setBusy] = useState(false);
  const ready = !busy && (!!key.trim() || cloud.configured);
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      onSaved(await api.mediaCloud({ key: key.trim(), host: host.trim() || null }));
      setKey('');
      toast(t('settings.keySet'));
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="media-card media-cloud" aria-labelledby="media-cloud-title">
      <h2 id="media-cloud-title">
        <Icon name="globe" size={14} />
        {t('media.cloud.title')}
      </h2>
      <p>{t('media.cloud.intro')}</p>
      <label className="media-field">
        <span>{t('media.cloud.key')}</span>
        <input type="password" autoComplete="off" spellCheck={false} value={key} placeholder={cloud.configured ? '••••••••' : 'sk-…'} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </label>
      <label className="media-field">
        <span>{t('media.cloud.host')}</span>
        <input spellCheck={false} value={host} placeholder={CLOUD_DEFAULT_HOST} onChange={(e) => setHost(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </label>
      <div className="research-actions">
        <button className="btn-send" disabled={!ready} onClick={() => void save()}>
          {t('run.saveKey')}
        </button>
        <a className="btn-ghost small" href={CLOUD_CONSOLE_URL} target="_blank" rel="noreferrer">
          {t('media.cloud.getKey')}
        </a>
        {onCancel && (
          <button className="btn-ghost small" onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
        )}
      </div>
      <p className="rs-note">
        <Icon name="shield" size={14} />
        {t('media.cloud.keychain')}
      </p>
    </section>
  );
}

/**
 * Images and videos for the open project's marketing: images on this computer (Qwen-Image through
 * mflux), or images and videos in Alibaba Cloud Model Studio, billed to the user's account.
 */
export function MediaView() {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const project = useStore((s) => s.projects.find((p) => p.id === s.settings.activeProjectId));
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [jobs, setJobs] = useState<Record<MediaEngine, MediaJob | null>>({ local: null, cloud: null });
  const [items, setItems] = useState<MediaItem[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [engine, setEngine] = useState<MediaEngine>('local');
  const [kind, setKind] = useState<MediaKind>('image');
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState<MediaSize>('small');
  const [video, setVideo] = useState<MediaVideoOptions>({ model: 'wan3.0-video', resolution: '720P', ratio: '16:9', duration: 5, audio: true });
  const [source, setSource] = useState<string | null>(null);
  const [changingKey, setChangingKey] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const picked = useRef(false);
  const cwd = project?.cwd ?? null;

  const refresh = () => {
    void api.mediaStatus().then((s) => {
      setStatus(s);
      setJobs((j) => ({ local: j.local ?? s.jobs?.local ?? null, cloud: j.cloud ?? s.jobs?.cloud ?? null }));
      // Without mflux but with a key, the cloud is where things get made.
      if (!picked.current) {
        picked.current = true;
        if (!s.engine && s.cloud?.configured) setEngine('cloud');
      }
    });
    if (cwd) void api.mediaList(cwd).then(setItems).catch(() => setItems([]));
  };
  useEffect(refresh, [cwd]);
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    const off = api.onMediaChanged((next) => {
      setJobs((j) => ({ ...j, [engineOf(next)]: next }));
      if (next.state === 'done') refresh();
    });
    return () => (window.removeEventListener('focus', onFocus), off());
  }, [cwd]);
  useEffect(() => {
    let live = true;
    for (const item of items.filter((i) => !urls[i.path]))
      void api.previewUrl(null, item.path).then((url) => live && setUrls((u) => ({ ...u, [item.path]: url }))).catch(() => {});
    return () => void (live = false);
  }, [items]);
  // A cloud job's clock: videos take minutes.
  const cloudWorking = isWorking(jobs.cloud);
  useEffect(() => {
    if (!cloudWorking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [cloudWorking]);

  if (!project || !cwd) return <div className="panel-empty">{t('media.noProject')}</div>;
  const cloud = engine === 'cloud';
  const job = jobs[engine];
  const other = jobs[cloud ? 'local' : 'cloud'];
  const working = isWorking(job) && job.cwd === cwd;
  const busyElsewhere = isWorking(job) && job.cwd !== cwd;
  const configured = !!status?.cloud?.configured;
  const canEdit = cloud ? configured : !!status?.engine?.edit;
  // What the video request will be: Wan 2.6 Flash only from a first frame, at 720P or more.
  const flash = kind === 'video' && !!source && video.model === 'wan2.6-i2v-flash';
  const videoRequest: MediaVideoOptions = {
    model: flash ? 'wan2.6-i2v-flash' : 'wan3.0-video',
    resolution: flash && !VIDEO_LIMITS['wan2.6-i2v-flash'].resolutions.includes(video.resolution) ? '720P' : video.resolution,
    ratio: !source && video.ratio === 'adaptive' ? '16:9' : video.ratio,
    duration: video.duration,
    audio: video.audio,
  };
  const withImage = kind !== 'image' && !!source;
  const cost = cloud ? cloudCost({ kind, video: kind === 'video' ? videoRequest : undefined, image: withImage }) : null;
  const price = cost ? money(cost.usd, locale) : '';

  const generate = async () => {
    try {
      const request: MediaRequest = { cwd, engine, kind, prompt, size, ...(withImage ? { image: source! } : {}), ...(kind === 'video' ? { video: videoRequest } : {}) };
      const started = await api.mediaStart(request);
      setJobs((j) => ({ ...j, [engineOf(started)]: started }));
    } catch (e) {
      toast(errorText(e));
    }
  };
  const stop = () =>
    void api.mediaStop(job?.id).then((stopped) => stopped && setJobs((j) => ({ ...j, [engineOf(stopped)]: stopped })));
  const choose = async () => {
    const pick = (await api.pickFiles()).find((f) => /\.(png|jpe?g|webp)$/i.test(f.path));
    if (pick) setFrame(pick.path);
  };
  const setFrame = (path: string | null) => {
    setSource(path);
    if (kind === 'video') setVideo((v) => ({ ...v, ratio: path ? 'adaptive' : v.ratio === 'adaptive' ? '16:9' : v.ratio }));
  };
  const pickEngine = (next: MediaEngine) => {
    setEngine(next);
    if (next === 'local' && kind === 'video') setKind('image');
    setChangingKey(false);
  };
  const pickKind = (next: MediaKind) => {
    setKind(next);
    if (next === 'video') {
      setEngine('cloud');
      setVideo((v) => ({ ...v, ratio: source ? 'adaptive' : v.ratio === 'adaptive' ? '16:9' : v.ratio }));
    }
  };
  const install = () => status?.install && void useStore.getState().openTerminalWith(project.id, status.install, 'mflux');
  const editThis = (item: MediaItem) => {
    if (!status?.engine?.edit && configured) setEngine('cloud');
    setKind('edit');
    setSource(item.path);
    document.getElementById('media-prompt')?.focus();
  };
  const videoFrom = (item: MediaItem) => {
    setEngine('cloud');
    setKind('video');
    setSource(item.path);
    setVideo((v) => ({ ...v, ratio: 'adaptive' }));
    document.getElementById('media-prompt')?.focus();
  };
  const forget = () =>
    void api
      .mediaCloud(null)
      .then((c) => setStatus((s) => (s ? { ...s, cloud: c } : s)))
      .catch((e: unknown) => toast(errorText(e)));
  const onSaved = (c: MediaStatus['cloud']) => {
    setStatus((s) => (s ? { ...s, cloud: c } : s));
    setChangingKey(false);
  };
  const promptKey = kind === 'edit' ? 'media.editPrompt' : kind === 'video' ? 'media.videoPrompt' : 'media.prompt';
  const hintKey = kind === 'edit' ? 'media.editHint' : kind === 'video' ? 'media.videoHint' : 'media.promptHint';
  const label = !cloud || !cost ? t('media.generate') : t(kind === 'video' ? 'media.generateVideo' : 'media.generateCost', { cost: price });
  const disabled = !prompt.trim() || busyElsewhere || (kind === 'edit' && !source) || (cloud ? !configured || !cost : !status?.engine);

  return (
    <section className="media-workspace" aria-label={t('mode.media')}>
      <header className="rs-head">
        <div className="rs-head-text">
          <h1>{t('mode.media')}</h1>
          <p>{t(cloud ? 'media.introCloud' : 'media.intro')}</p>
        </div>
        <span className="rs-project" title={project.cwd}><Icon name="folder" size={13} />{project.name}</span>
        {status && !cloud && <span className={`rs-project media-memory${status.freePercent < status.minFree ? ' low' : ''}`}>{t('media.memory', { free: status.freePercent, total: status.totalGb })}</span>}
      </header>

      <div className="lv-view media-engine" role="group" aria-label={t('media.engine')}>
        {(['local', 'cloud'] as const).map((e) => (
          <button key={e} aria-pressed={engine === e} className={engine === e ? 'on' : ''} onClick={() => pickEngine(e)}>
            {engine === e && <span aria-hidden>✓ </span>}
            {t(e === 'local' ? 'media.engine.local' : 'media.engine.cloud')}
          </button>
        ))}
      </div>

      {!cloud && status && !status.engine && status.install && (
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

      {cloud && status && (!configured || changingKey) && <CloudKey cloud={status.cloud} onSaved={onSaved} onCancel={configured ? () => setChangingKey(false) : undefined} />}
      {cloud && configured && !changingKey && (
        <div className="media-connected">
          <span className="set-dot ok">● {t('media.cloud.connected', { host: status?.cloud.host ?? CLOUD_DEFAULT_HOST })}</span>
          <button className="btn-ghost small" onClick={() => setChangingKey(true)}>
            {t('media.cloud.change')}
          </button>
          <button className="btn-ghost small danger" onClick={forget}>
            {t('settings.removeKey')}
          </button>
        </div>
      )}

      <section className="rs-card media-form" aria-labelledby="media-prompt-label">
        <div className="rs-card-head">
          <div className="lv-view" role="group" aria-label={t('mode.media')}>
            {(['image', 'edit', 'video'] as const).map((k) => (
              <button key={k} aria-pressed={kind === k} className={kind === k ? 'on' : ''} disabled={k === 'edit' && status != null && !canEdit} onClick={() => pickKind(k)}>
                {kind === k && <span aria-hidden>✓ </span>}
                {t(k === 'image' ? 'media.new' : k === 'edit' ? 'media.edit' : 'media.kind.video')}
              </button>
            ))}
          </div>
          {kind !== 'video' && (
            <div className="lv-view" role="group" aria-label={t('media.size')}>
              {(Object.keys(MEDIA_SIZES) as MediaSize[]).map((s) => (
                <button key={s} aria-pressed={size === s} className={size === s ? 'on' : ''} onClick={() => setSize(s)}>
                  {size === s && <span aria-hidden>✓ </span>}
                  {t(`media.size.${s}`)}
                </button>
              ))}
            </div>
          )}
        </div>
        {kind === 'video' && (
          <div className="media-options">
            <span className="rs-label">{t('media.duration')}</span>
            <div className="lv-view" role="group" aria-label={t('media.duration')}>
              {VIDEO_DURATIONS.map((d) => (
                <button key={d} aria-pressed={video.duration === d} className={video.duration === d ? 'on' : ''} onClick={() => setVideo((v) => ({ ...v, duration: d }))}>
                  {t('media.seconds', { s: d })}
                </button>
              ))}
            </div>
            <span className="rs-label">{t('media.resolution')}</span>
            <div className="lv-view" role="group" aria-label={t('media.resolution')}>
              {VIDEO_RESOLUTIONS.map((r) => (
                <button key={r} aria-pressed={videoRequest.resolution === r} className={videoRequest.resolution === r ? 'on' : ''} disabled={flash && !VIDEO_LIMITS['wan2.6-i2v-flash'].resolutions.includes(r)} onClick={() => setVideo((v) => ({ ...v, resolution: r }))}>
                  {r}
                </button>
              ))}
            </div>
            {!flash && (
              <>
                <span className="rs-label">{t('media.ratio')}</span>
                <div className="lv-view" role="group" aria-label={t('media.ratio')}>
                  {(source ? (['adaptive', ...RATIOS] as VideoRatio[]) : RATIOS).map((r) => (
                    <button key={r} aria-pressed={videoRequest.ratio === r} className={videoRequest.ratio === r ? 'on' : ''} onClick={() => setVideo((v) => ({ ...v, ratio: r }))}>
                      {r === 'adaptive' ? t('media.ratio.adaptive') : r}
                    </button>
                  ))}
                </div>
              </>
            )}
            {source && (
              <>
                <span className="rs-label">{t('media.model')}</span>
                <div className="lv-view" role="group" aria-label={t('media.model')}>
                  {(['wan3.0-video', 'wan2.6-i2v-flash'] as CloudVideoModel[]).map((m) => (
                    <button key={m} aria-pressed={videoRequest.model === m} className={videoRequest.model === m ? 'on' : ''} onClick={() => setVideo((v) => ({ ...v, model: m }))}>
                      {m === 'wan2.6-i2v-flash' ? t('media.model.flash') : CLOUD_MODEL_LABELS[m]}
                    </button>
                  ))}
                </div>
              </>
            )}
            <label className="media-audio">
              <input type="checkbox" checked={video.audio !== false} onChange={(e) => setVideo((v) => ({ ...v, audio: e.target.checked }))} />
              {t('media.audio')}
            </label>
          </div>
        )}
        {kind !== 'image' && (
          <div className="media-source">
            <b>{t(kind === 'edit' ? 'media.source' : 'media.firstFrame')}</b>
            {source ? <span title={source}>{baseName(source)}</span> : kind === 'video' && <span>{t('media.noFrame')}</span>}
            <button className="btn-ghost small" onClick={() => void choose()}>
              {t('media.choose')}
            </button>
            {kind === 'video' && source && (
              <button className="btn-ghost small" onClick={() => setFrame(null)}>
                {t('media.removeFrame')}
              </button>
            )}
          </div>
        )}
        <h2 id="media-prompt-label">{t(promptKey)}</h2>
        <textarea id="media-prompt" className="rs-input rs-input-lg" value={prompt} maxLength={4000} rows={3} placeholder={t(hintKey)} aria-labelledby="media-prompt-label" onChange={(e) => setPrompt(e.target.value)} />
        {cloud && cost && (
          <p className="media-cost">
            <Icon name="gauge" size={14} />
            {t('media.cost', { cost: price, model: CLOUD_MODEL_LABELS[cost.model] ?? cost.model })}
          </p>
        )}
        <div className="rs-row">
          {working ? (
            <button className="btn-ghost" onClick={stop}>
              {t('run.stop')}
            </button>
          ) : (
            <button className="btn-send rs-btn" disabled={disabled} onClick={() => void generate()}>
              <Icon name={kind === 'video' ? 'play' : 'media'} size={14} />
              {label}
            </button>
          )}
          {job && job.cwd === cwd && (
            <span className="composer-note" role="status">
              {jobLine(job, t, status?.minFree ?? 15, now)}
            </span>
          )}
        </div>
        {working && job?.step != null && job.steps ? <progress className="media-progress" max={job.steps} value={job.step} /> : null}
        {cloud && working && job?.kind === 'video' && <p className="rs-note"><Icon name="history" size={14} />{t('media.cloud.wait')}</p>}
        {isWorking(other) && other.cwd === cwd && (
          <p className="rs-note" role="status">
            <Icon name={cloud ? 'gauge' : 'globe'} size={14} />
            {t(cloud ? 'media.engine.local' : 'media.engine.cloud')} · {jobLine(other, t, status?.minFree ?? 15, now)}
          </p>
        )}
        {!cloud && status && (status.totalGb <= 16 || !status.video) && (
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
                {urls[item.path] && item.kind === 'image' ? (
                  <img src={urls[item.path]} alt={item.prompt ?? item.name} loading="lazy" />
                ) : urls[item.path] && item.kind === 'video' ? (
                  <video src={urls[item.path]} controls preload="metadata" aria-label={item.prompt ?? item.name} />
                ) : (
                  <div className="media-thumb">{item.name}</div>
                )}
                {item.prompt && <p title={item.prompt}>{item.prompt}</p>}
                {item.model && (
                  <small className="media-meta">
                    {CLOUD_MODEL_LABELS[item.model] ?? item.model}
                    {item.costUsd != null && ` · ≈ ${money(item.costUsd, locale)}`}
                  </small>
                )}
                <div className="media-actions">
                  {item.kind === 'image' && (
                    <button className="btn-ghost small" disabled={!status?.engine?.edit && !configured} onClick={() => editThis(item)}>
                      {t('media.editThis')}
                    </button>
                  )}
                  {item.kind === 'image' && (
                    <button className="btn-ghost small" disabled={!configured} onClick={() => videoFrom(item)}>
                      {t('media.videoFrom')}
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
