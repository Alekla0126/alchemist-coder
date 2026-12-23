import { useEffect, useState } from 'react';
import { openBrowser, toggleBrowser, useLayout } from '../layout';
import { useStore, useT } from '../store';
import { emptyNotebook, readNotebook, researchPrompt, saveSource, sourceUrl, type ResearchNotebook } from '../research-model';
import { BrowserPane } from './BrowserPane';
import { Icon } from './Icon';

const copy = {
  en: { intro: 'Explore ideas, gather evidence and brief your agents.', noProject: 'Open a project to start a research notebook.', question: 'Research question', questionHint: 'What do you want to find out?', notes: 'Evidence and notes', notesHint: 'Record findings and assumptions…', sources: 'Sources', save: 'Save current page', open: 'Open browser', google: 'Search Google', ask: 'Prepare agent brief', remove: 'Remove source', noSources: 'Save a web page to build your source list.', saved: 'Source recorded if new.', error: 'Could not open or save the page.', storage: 'Local storage is unavailable; copy your brief before leaving.', local: 'Notebook stays on this device. Review the brief before sending.', copy: 'Copy brief', copied: 'Brief copied.', market: 'Market validation', seo: 'SEO research', science: 'Scientific research', marketPrompt: 'Identify a niche with paying customers. Compare alternatives, pricing, distribution costs and evidence of demand. Propose a validation experiment.', seoPrompt: 'Identify relevant search intents and competitors. Propose high-intent keywords and evidence-backed content ideas.', sciencePrompt: 'Review recent primary literature on the topic. Summarize methods, evidence, limitations and reproducibility.', templates: 'Start from' },
  es: { intro: 'Explora ideas, reúne evidencia y prepara instrucciones para tus agentes.', noProject: 'Abre un proyecto para iniciar un cuaderno de investigación.', question: 'Pregunta de investigación', questionHint: '¿Qué quieres descubrir?', notes: 'Evidencia y notas', notesHint: 'Registra hallazgos y supuestos…', sources: 'Fuentes', save: 'Guardar página actual', open: 'Abrir navegador', google: 'Buscar en Google', ask: 'Preparar instrucciones para el agente', remove: 'Eliminar fuente', noSources: 'Guarda una página web para construir tu lista de fuentes.', saved: 'Fuente registrada si es nueva.', error: 'No se pudo abrir o guardar la página.', storage: 'No hay almacenamiento local; copia tus instrucciones antes de salir.', local: 'El cuaderno permanece en este dispositivo. Revisa las instrucciones antes de enviarlas.', copy: 'Copiar instrucciones', copied: 'Instrucciones copiadas.', market: 'Validación de mercado', seo: 'Investigación SEO', science: 'Investigación científica', marketPrompt: 'Identifica un nicho con clientes dispuestos a pagar. Compara alternativas, precios, costes de distribución y evidencia de demanda. Propón un experimento de validación.', seoPrompt: 'Identifica intenciones de búsqueda y competidores. Propón palabras clave con intención comercial e ideas de contenido respaldadas por evidencia.', sciencePrompt: 'Revisa literatura primaria reciente sobre el tema. Resume métodos, evidencia, limitaciones y reproducibilidad.', templates: 'Empieza con' },
} as const;

/** A notebook per project: a question, notes and the pages it came from, turned into a brief for an agent. */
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
  const founder = () => {
    try { localStorage.setItem('alchemist.mkTab', 'founder'); } catch { /* marketing still opens */ }
    useStore.getState().setMode('marketing');
  };
  const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
  const templates = [[c.market, c.marketPrompt], [c.seo, c.seoPrompt], [c.science, c.sciencePrompt]] as const;
  return (
    <section className={'research-workspace' + (browserOpen ? ' has-browser' : '')} aria-label={t('mode.research')}>
      <div className="rs-notebook">
        <div className="rs-scroll">
          <header className="rs-head">
            <div className="rs-head-text">
              <h1>{t('mode.research')}</h1>
              <p>{c.intro}</p>
            </div>
            <span className="rs-project" title={project.cwd}><Icon name="folder" size={13} />{project.name}</span>
          </header>

          <section className="rs-card" aria-labelledby="rs-question">
            <div className="rs-card-head">
              <h2 id="rs-question"><span className="rs-step" aria-hidden>1</span>{c.question}</h2>
              <button className="btn-ghost small rs-btn" disabled={!book.question.trim()} onClick={() => void browse('https://www.google.com/search?q=' + encodeURIComponent(book.question.trim().slice(0, 500)))}><Icon name="search" size={14} />{c.google}</button>
            </div>
            <textarea className="rs-input rs-input-lg" value={book.question} maxLength={8000} rows={3} placeholder={c.questionHint} aria-labelledby="rs-question" onChange={(e) => setBook((b) => ({ ...b, question: e.target.value }))} />
            <div className="rs-row">
              <span className="rs-label">{c.templates}</span>
              {templates.map(([label, prompt]) => <button className="rs-chip" key={label} onClick={() => setBook((b) => ({ ...b, question: (b.question.trim() ? b.question + '\n\n' + prompt : prompt).slice(0, 8000) }))}>{label}</button>)}
            </div>
          </section>

          <section className="rs-card" aria-labelledby="rs-sources">
            <div className="rs-card-head">
              <h2 id="rs-sources"><span className="rs-step" aria-hidden>2</span>{c.sources}{book.sources.length > 0 && <span className="rs-count">{book.sources.length}</span>}</h2>
              {browserOpen
                ? <button className="btn-ghost small rs-btn" onClick={() => void capture()}><Icon name="plus" size={13} />{c.save}</button>
                : <button className="btn-ghost small rs-btn" onClick={openBrowser}><Icon name="globe" size={13} />{c.open}</button>}
            </div>
            {book.sources.length ? (
              <ul className="rs-sources">
                {book.sources.map((s) => (
                  <li key={s.url}>
                    <span className="rs-favicon" aria-hidden>{host(s.url).slice(0, 1).toUpperCase()}</span>
                    <button className="rs-link" title={s.url} onClick={() => void browse(s.url)}><b>{s.title}</b><small>{host(s.url)}</small></button>
                    <button className="icon-btn rs-remove" aria-label={c.remove + ': ' + s.title} title={c.remove} onClick={() => setBook((b) => ({ ...b, sources: b.sources.filter((x) => x.url !== s.url) }))}><Icon name="trash" size={14} /></button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rs-empty"><Icon name="globe" size={16} />{c.noSources}</p>
            )}
          </section>

          <section className="rs-card" aria-labelledby="rs-notes">
            <div className="rs-card-head">
              <h2 id="rs-notes"><span className="rs-step" aria-hidden>3</span>{c.notes}</h2>
            </div>
            <textarea className="rs-input" value={book.notes} maxLength={40000} rows={6} placeholder={c.notesHint} aria-labelledby="rs-notes" onChange={(e) => setBook((b) => ({ ...b, notes: e.target.value }))} />
          </section>

          <button className="rs-founder" onClick={founder}>Founder Studio<Icon name="chevronRight" size={13} /></button>
        </div>

        <footer className="rs-foot">
          <p className="rs-note" role="status"><Icon name="shieldCheck" size={14} />{storageError ? c.storage : notice || c.local}</p>
          <div className="rs-row">
            <button className="btn-ghost" onClick={() => void copyBrief()}>{c.copy}</button>
            <button className="btn-send rs-btn" disabled={!book.question.trim()} onClick={prepare}>{c.ask}<Icon name="chevronRight" size={14} /></button>
          </div>
        </footer>
      </div>
      {browserOpen && <div className="research-browser"><BrowserPane covered={covered} onClose={toggleBrowser} /></div>}
    </section>
  );
}
