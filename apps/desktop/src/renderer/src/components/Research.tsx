import { useEffect, useState } from 'react';
import { openBrowser, toggleBrowser, useLayout } from '../layout';
import { useStore, useT } from '../store';
import { emptyNotebook, readNotebook, researchPrompt, saveSource, sourceUrl, type ResearchNotebook } from '../research-model';
import { BrowserPane } from './BrowserPane';
import { ArenaList, ArenaView } from './Arena';
import { Icon } from './Icon';

const copy = {
  en: { intro: 'Explore ideas, gather evidence and brief your agents.', noProject: 'Open a project to start a research notebook.', question: 'Research question', questionHint: 'What do you want to find out?', notes: 'Evidence and notes', notesHint: 'Record findings and assumptions…', sources: 'Sources', save: 'Save current page', open: 'Open browser', google: 'Search Google', ask: 'Prepare agent brief', legacy: 'Previous comparison tasks', back: 'Back to research', remove: 'Remove source', noSources: 'Save a web page to build your source list.', saved: 'Source recorded if new.', error: 'Could not open or save the page.', storage: 'Local storage is unavailable; copy your brief before leaving.', local: 'Notebook stays on this device. Review the brief before sending.', copy: 'Copy brief', copied: 'Brief copied.', market: 'Market validation', seo: 'SEO research', science: 'Scientific research', marketPrompt: 'Identify a niche with paying customers. Compare alternatives, pricing, distribution costs and evidence of demand. Propose a validation experiment.', seoPrompt: 'Identify relevant search intents and competitors. Propose high-intent keywords and evidence-backed content ideas.', sciencePrompt: 'Review recent primary literature on the topic. Summarize methods, evidence, limitations and reproducibility.' },
  es: { intro: 'Explora ideas, reúne evidencia y prepara instrucciones para tus agentes.', noProject: 'Abre un proyecto para iniciar un cuaderno de investigación.', question: 'Pregunta de investigación', questionHint: '¿Qué quieres descubrir?', notes: 'Evidencia y notas', notesHint: 'Registra hallazgos y supuestos…', sources: 'Fuentes', save: 'Guardar página actual', open: 'Abrir navegador', google: 'Buscar en Google', ask: 'Preparar instrucciones para el agente', legacy: 'Comparaciones anteriores', back: 'Volver a investigación', remove: 'Eliminar fuente', noSources: 'Guarda una página web para construir tu lista de fuentes.', saved: 'Fuente registrada si es nueva.', error: 'No se pudo abrir o guardar la página.', storage: 'No hay almacenamiento local; copia tus instrucciones antes de salir.', local: 'El cuaderno permanece en este dispositivo. Revisa las instrucciones antes de enviarlas.', copy: 'Copiar instrucciones', copied: 'Instrucciones copiadas.', market: 'Validación de mercado', seo: 'Investigación SEO', science: 'Investigación científica', marketPrompt: 'Identifica un nicho con clientes dispuestos a pagar. Compara alternativas, precios, costes de distribución y evidencia de demanda. Propón un experimento de validación.', seoPrompt: 'Identifica intenciones de búsqueda y competidores. Propón palabras clave con intención comercial e ideas de contenido respaldadas por evidencia.', sciencePrompt: 'Revisa literatura primaria reciente sobre el tema. Resume métodos, evidencia, limitaciones y reproducibilidad.' },
} as const;

/** Preserve the old mode ID, shortcuts and comparison history. */
export function ResearchView({ covered }: { covered: boolean }) {
  const t = useT();
  const spanish = useStore((s) => s.locale === 'es');
  const c = spanish ? copy.es : copy.en;
  const project = useStore((s) => s.projects.find((p) => p.id === s.settings.activeProjectId));
  const browserOpen = useLayout((s) => s.browserOpen);
  const key = project ? 'alchemist.research.v1:' + project.cwd : '';
  const [book, setBook] = useState<ResearchNotebook>(() => {
    try { return key ? readNotebook(localStorage.getItem(key)) : emptyNotebook(); } catch { return emptyNotebook(); }
  });
  const activeTaskId = useStore((s) => s.activeTaskId);
  const [legacy, setLegacy] = useState(() => activeTaskId != null);
  useEffect(() => { if (activeTaskId != null) setLegacy(true); }, [activeTaskId]);
  const [notice, setNotice] = useState('');
  const [storageError, setStorageError] = useState(false);
  useEffect(() => { openBrowser(); }, []);
  useEffect(() => {
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify(book)); } catch { setStorageError(true); }
  }, [key, book]);
  const capture = async () => {
    try {
      const page = await window.alchemist.browserState();
      if (!project || page.project !== project.cwd || page.loading || !sourceUrl(page.url)) { setNotice(c.error); return; }
      setBook((b) => saveSource(b, page.title, page.url, Date.now()));
      setNotice(c.saved);
    } catch { setNotice(c.error); }
  };
  const browse = async (url: string) => {
    openBrowser();
    try { await window.alchemist.browserOpen(url); } catch { setNotice(c.error); }
  };
  const prepare = () => {
    if (!project || !book.question.trim()) return;
    const state = useStore.getState();
    state.newConversation(project.id);
    state.setMode('agents');
    state.fillComposer(researchPrompt(book, spanish), false);
    openBrowser();
  };
  const copyBrief = async () => {
    try { await window.alchemist.copyText(researchPrompt(book, spanish)); setNotice(c.copied); } catch { setNotice(c.error); }
  };
  if (!project) return <div className="panel-empty">{c.noProject}</div>;
  if (legacy) return <div className="research-legacy"><header><button className="btn-ghost" onClick={() => { useStore.getState().setActiveTask(null); setLegacy(false); }}>← {c.back}</button></header><div className="research-legacy-body"><ArenaList /><ArenaView /></div></div>;
  return (
    <section className={'research-workspace' + (browserOpen ? ' has-browser' : '')} aria-label={t('mode.arena')}>
      <div className="research-notebook">
        <header className="research-header"><span className="research-eyebrow">ALCHEMIST LAB</span><h1>{t('mode.arena')}</h1><p>{c.intro}</p><span className="research-project">{project.name}</span></header>
        <div className="research-templates">
          {([[c.market, c.marketPrompt], [c.seo, c.seoPrompt], [c.science, c.sciencePrompt]] as const).map(([label, prompt]) => <button className="btn-ghost small" key={label} onClick={() => setBook((b) => ({ ...b, question: (b.question.trim() ? b.question + '\n\n' + prompt : prompt).slice(0, 8000) }))}>{label}</button>)}
        </div>
        <label className="research-field"><b>{c.question}</b><textarea value={book.question} maxLength={8000} rows={3} placeholder={c.questionHint} onChange={(e) => setBook((b) => ({ ...b, question: e.target.value }))} /></label>
        <div className="research-actions"><button className="btn-send" disabled={!book.question.trim()} onClick={() => void browse('https://www.google.com/search?q=' + encodeURIComponent(book.question.trim().slice(0, 500)))}><Icon name="search" size={14} /> {c.google}</button><button className="btn-ghost" disabled={!book.question.trim()} onClick={prepare}>{c.ask}</button></div>
        <label className="research-field"><b>{c.notes}</b><textarea value={book.notes} maxLength={40000} rows={5} placeholder={c.notesHint} onChange={(e) => setBook((b) => ({ ...b, notes: e.target.value }))} /></label>
        <section className="research-sources"><div className="research-source-head"><h2>{c.sources} · {book.sources.length}</h2><button className="btn-ghost small" disabled={!browserOpen} onClick={() => void capture()}><Icon name="plus" size={14} /> {c.save}</button></div>
          {book.sources.length ? <ul>{book.sources.map((s) => <li key={s.url}><button className="research-link" title={s.url} onClick={() => void browse(s.url)}><b>{s.title}</b><small>{s.url}</small></button><button className="icon-btn" aria-label={c.remove + ': ' + s.title} onClick={() => setBook((b) => ({ ...b, sources: b.sources.filter((x) => x.url !== s.url) }))}><Icon name="trash" size={14} /></button></li>)}</ul> : <p>{c.noSources}</p>}
        </section>
        <p className="research-notice" role="status">{storageError ? c.storage : notice || c.local}</p>
        <div className="research-actions"><button className="btn-ghost small" onClick={() => void copyBrief()}>{c.copy}</button><button className="btn-ghost small" onClick={() => setLegacy(true)}>{c.legacy}</button><button className="btn-ghost small" onClick={() => { try { localStorage.setItem('alchemist.mkTab', 'founder'); } catch { /* marketing still opens */ } useStore.getState().setMode('marketing'); }}>Founder Studio</button>{!browserOpen && <button className="btn-ghost small" onClick={openBrowser}>{c.open}</button>}</div>
      </div>
      {browserOpen && <div className="research-browser"><BrowserPane covered={covered} onClose={toggleBrowser} /></div>}
    </section>
  );
}
