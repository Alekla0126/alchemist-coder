import { useEffect, useRef, useState } from 'react';
import { ABOUT_MAX, type AgentChoice, type BotConfig, type BotMember, type BotTeam, type OrgSettings, type PermissionMode } from '@shared/api';
import type { LiveQuestion } from '../live-turns';
import { money, modelLabel as rawModelLabel, relativeTime } from '../format';
import { sourceOf } from '../sources';
import { ORG_LIVE_KEY, ORG_MAP_KEY, ORG_OFFICE_KEY, useOpenProjects, useStore, useT, type PendingPermission } from '../store';
import { confirmAction, contextMenu, toast } from '../ui';
import { Icon } from './Icon';
import { baseName } from '../paths';
import { AgentPicker, defaultChoice } from './AgentPicker';
import { confirmDeleteTeam, doingText, errorText, teamActive, teamCost, teamState, TeamView } from './Bots';
import { aboutOf, activityOf, inFolder, inProject, resultIn, type Focus, type Need } from '../org-model';
import { AgentAvatar } from './AgentAvatar';
import { addToTeam, approvePlan, saveConfig, askPlanChanges, changeAvatar, dismissMember, giveTask, keepMember, openAssignment, removeMember, renameMember, setLead, showOnChart, openOrgSettings } from '../actions/org';
import { OrgChart } from './OrgChart';
import { LivePick, OrgLive } from './OrgLive';
import { OrgComposer } from './OrgComposer';
import { OrgMap } from './OrgMap';
import { OrgOffice } from './OrgOffice';
import { OrgChat } from './OrgChat';
import { OrgGroupEmpty, OrgGroupPicker, OrgGroupSettings } from './OrgGroups';
import { folderInGroup, groupOf, hiddenWhere, memberInGroup, needsYouText, teamInGroup } from '../org-groups';
import { ROSTER, ROSTER_DEPARTMENTS, rosterOf, tierModels } from '../org-roster';
import { AutomationList, AutomationView, NewAutomationDialog } from './Automations';
import { PermissionCard } from './LiveRun';
import { QuestionForm } from './QuestionForm';
import { closeDrawer, openOrgNavigation, toggleSidebar, useViewport, type OrgSection } from '../layout';
import { organizationTasks } from '../org-navigation';
import { botState } from '../org-model';
import { orgEngineOf, orgEngines, type OrgEngine } from '../org-engine';
import { openMember } from '../actions/org';

type T = ReturnType<typeof useT>;
const MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const modelName = (t: T, model: string) => (model === 'default' ? t('run.defaultModel') : rawModelLabel(model));
const DEFAULT_NAME = 'My organization';
/** With more agents than this, available ones drop their role line so the chart stays short. */
const COMPACT_AT = 8;

/** Roles to start a new agent from; the ones that only read ask before acting. */
const PRESETS = ['coder', 'tester', 'reviewer', 'uijudge', 'researcher', 'planner'];
const READ_ONLY = ['reviewer', 'uijudge', 'researcher', 'planner'];

const folderName = baseName;

/** A need in words: "Plan to review" or what the agent asked. */
const needText = (n: Need, t: T) => (n.kind === 'plan' ? t('bots.planWaiting') : n.detail || t('org.needAsk'));

/** One thing the organization needs from you, answered right where it shows. */
type InboxItem =
  | { kind: 'plan'; team: BotTeam }
  | { kind: 'permission'; team: BotTeam; bot: BotMember; runId: string; request: PendingPermission }
  | { kind: 'question'; team: BotTeam; bot: BotMember; runId: string; request: LiveQuestion }
  | { kind: 'waiting'; team: BotTeam; bot: BotMember }
  | { kind: 'proposed'; member: BotConfig };

/** Plans to review, agents' permissions and questions (from their live runs), and proposed agents. */
function useInbox(teams: BotTeam[], proposed: BotConfig[]): InboxItem[] {
  const runs = useStore((s) => s.runs);
  const items: InboxItem[] = [];
  for (const team of teams) {
    if (team.plan?.status === 'pending') items.push({ kind: 'plan', team });
    for (const bot of team.bots) {
      if (bot.status !== 'waiting') continue;
      const run = bot.runId ? runs[bot.runId] : undefined;
      const asks = [...(run?.permissions ?? []).map((request) => ({ kind: 'permission' as const, team, bot, runId: bot.runId!, request })), ...(run?.questions ?? []).map((request) => ({ kind: 'question' as const, team, bot, runId: bot.runId!, request }))];
      if (asks.length) items.push(...asks);
      else if (!(bot.depth === 0 && team.plan?.status === 'pending')) items.push({ kind: 'waiting', team, bot });
    }
  }
  for (const member of proposed) items.push({ kind: 'proposed', member });
  return items;
}

/** The inbox split by urgency: agents blocked on you now, plans to review, and suggested (proposed) agents. */
function inboxGroups(items: InboxItem[]) {
  const blocking = items.filter((x) => x.kind === 'permission' || x.kind === 'question' || x.kind === 'waiting');
  const plans = items.filter((x): x is Extract<InboxItem, { kind: 'plan' }> => x.kind === 'plan');
  const suggested = items.filter((x): x is Extract<InboxItem, { kind: 'proposed' }> => x.kind === 'proposed');
  // What counts as "needs you" everywhere (title bar, callout, inbox); suggestions can wait.
  return { blocking, plans, suggested, urgent: blocking.length + plans.length };
}

/**
 * What needs you, from every assignment whatever the filters (it's never hidden), in words: "1 needs
 * you (in Mobile)" when it's in an organization or project out of sight. `skipPlan`: a plan
 * answered elsewhere on screen.
 */
function useNeedsYou(proposed: BotConfig[], skipPlan?: string) {
  const t = useT();
  const allTeams = useStore((s) => s.botTeams);
  const org = useStore((s) => s.orgSettings);
  const chosen = useStore((s) => s.orgGroup);
  const project = useStore((s) => s.orgProject);
  const items = useInbox(allTeams, proposed).filter((x) => !(x.kind === 'plan' && x.team.id === skipPlan));
  const groups = inboxGroups(items);
  const group = groupOf(org, chosen);
  const placeOf = (team: BotTeam) => {
    return hiddenWhere(team, group, project, org?.groups ?? []);
  };
  const hidden = [...groups.blocking, ...groups.plans].map((x) => placeOf(x.team)).filter((x): x is string => x !== null);
  return { items, ...groups, placeOf, text: needsYouText(t, groups.urgent, hidden) };
}

/**
 * The "needs you" inbox, most urgent first: agents blocked on you now (answered right here, without
 * number-key shortcuts so no stray key answers another agent), plans to review, then suggested agents.
 */
function Inbox({ items, title, placeOf }: { items: InboxItem[]; title: string; placeOf: (team: BotTeam) => string | null }) {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const { blocking, plans, suggested, urgent } = inboxGroups(items);
  if (!items.length) return null;
  // One out of sight says where it is.
  const where = (team: BotTeam) => [team.title || team.goal, placeOf(team)].filter(Boolean).join(' · ');
  return (
    <section className={`org-inbox ${urgent ? '' : 'calm'}`} id="org-inbox" aria-label={t('org.inbox')}>
      {urgent > 0 && (
        <h3 aria-live="polite">
          <span className="org-dot st-waiting" aria-hidden /> {title}
        </h3>
      )}
      {blocking.length > 0 && <h4>{t('org.groupBlocking')}</h4>}
      {blocking.map((item) => (
        <div key={`${item.kind}:${item.team.id}:${item.bot.id}:${'request' in item ? item.request.requestId : ''}`} className="org-inbox-item">
          <div className="org-inbox-head">
            <b>{item.bot.name}</b>
            <span className="org-inbox-where">{where(item.team)}</span>
            <button className="link small" onClick={() => openAssignment(item.team, item.bot.id)}>
              {item.kind === 'waiting' ? t('org.answer') : t('org.openAssignment')} →
            </button>
          </div>
          {item.kind === 'permission' && <PermissionCard runId={item.runId} request={item.request} shortcuts={false} />}
          {item.kind === 'question' && <QuestionForm runId={item.runId} request={item.request} shortcuts={false} />}
        </div>
      ))}
      {plans.length > 0 && <h4>{t('org.groupPlans', { n: plans.length })}</h4>}
      {plans.map(({ team }) => (
        <div key={`plan:${team.id}`} className="org-inbox-item">
          <div className="org-inbox-head">
            <span className="org-inbox-main">
              <b>{where(team)}</b>
              <small>
                {[team.plan?.estimateUsd != null ? `≈ ${money(team.plan.estimateUsd, locale)}` : '', t('bots.count', { n: team.plan?.bots.length ?? 0 }), relativeTime(team.updatedAt, locale)].filter(Boolean).join(' · ')}
              </small>
            </span>
            <button className="btn-ghost small" onClick={() => showOnChart(team.id)}>
              {t('org.review')}
            </button>
            <button className="btn-ghost small" onClick={() => void approvePlan(team)}>
              ✓ {t('org.approve')}
            </button>
          </div>
        </div>
      ))}
      {suggested.length > 0 && <h4>{t('org.groupSuggested', { n: suggested.length })}</h4>}
      {suggested.map(({ member }) => (
        <div key={`proposed:${member.id}`} className="org-inbox-item compact">
          <div className="org-inbox-head">
            <span className="org-inbox-main">
              <b>{member.name}</b>
              <small>{member.role.replace(/\s+/g, ' ').slice(0, 160)}</small>
            </span>
            <button className="btn-ghost small" onClick={() => void dismissMember(member)}>
              {t('org.dismiss')}
            </button>
            <button className="btn-ghost small" onClick={() => void keepMember(member)}>
              {t('org.keep')}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

const orgNameOf = (name: string | undefined, t: T) => (!name || name === DEFAULT_NAME ? t('org.defaultName') : name);

interface Draft {
  name: string;
  role: string;
  /** Empty: the opening of its role shows instead. */
  about: string;
  agent: AgentChoice | null;
  permissionMode: PermissionMode;
  canSpawn: boolean;
  ownWorktree: boolean;
  projects: string[];
}

const draftOf = (c: Partial<BotConfig>, fallback: AgentChoice | null): Draft => ({
  name: c.name ?? '',
  role: c.role ?? '',
  about: c.about ?? '',
  agent: c.agent ?? fallback,
  permissionMode: c.permissionMode ?? 'acceptEdits',
  canSpawn: c.canSpawn ?? false,
  ownWorktree: c.ownWorktree ?? false,
  projects: c.projects ?? [],
});

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

/** An agent's profile edits, kept in the store until saved: looking at another agent doesn't lose them. */
function useDraft(member: BotConfig) {
  const saved = draftOf(member, null);
  const kept = useStore((s) => s.orgDrafts[member.id]) as Draft | undefined;
  const draft = kept ?? saved;
  const set = (patch: Partial<Draft>) =>
    useStore.setState((s) => {
      const next = { ...((s.orgDrafts[member.id] as Draft | undefined) ?? saved), ...patch };
      const drafts = { ...s.orgDrafts };
      if (sameDraft(next, saved)) delete drafts[member.id];
      else drafts[member.id] = next as unknown as Record<string, unknown>;
      return { orgDrafts: drafts };
    });
  const clear = () =>
    useStore.setState((s) => {
      const drafts = { ...s.orgDrafts };
      delete drafts[member.id];
      return { orgDrafts: drafts };
    });
  return { draft, set, clear, dirty: !!kept && !sameDraft(kept, saved) };
}

/** Name, instructions, agent and model, permissions, and where it works. */
function MemberForm({ draft, set, coordinator, autoFocus = false }: { draft: Draft; set: (patch: Partial<Draft>) => void; coordinator: boolean; autoFocus?: boolean }) {
  const t = useT();
  const catalog = useStore((s) => s.catalog);
  const open = useOpenProjects();
  const [only, setOnly] = useState(draft.projects.length > 0);
  // Projects it's assigned to that aren't open right now still show (by folder name).
  const extra = draft.projects.filter((p) => !open.some((o) => o.cwd === p)).map((p) => ({ cwd: p, name: folderName(p) }));
  const choices = [...open.map((p) => ({ cwd: p.cwd, name: p.name })), ...extra];
  return (
    <>
      <label className="bot-field">
        <span>{t('bots.name')}</span>
        <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('bots.namePlaceholder')} autoFocus={autoFocus} />
      </label>
      <label className="bot-field">
        <span>{t('bots.role')}</span>
        <textarea value={draft.role} rows={6} onChange={(e) => set({ role: e.target.value })} placeholder={coordinator ? t('bots.coordinatorRolePlaceholder') : t('bots.rolePlaceholder')} />
      </label>
      <label className="bot-field">
        <span>{t('bots.about')}</span>
        {/* Empty, it shows the one written from its role, so you see what the office will say. */}
        <textarea value={draft.about} rows={2} maxLength={ABOUT_MAX} onChange={(e) => set({ about: e.target.value })} placeholder={aboutOf({ role: draft.role })} />
        <small className="composer-note">{t('bots.aboutHint')}</small>
      </label>
      <div className="bot-field">
        <span>{t('bots.agent')}</span>
        {draft.agent ? <AgentPicker value={draft.agent} onChange={(agent) => set({ agent })} /> : catalog ? <span className="composer-note">{t('bots.noAgent')}</span> : <span className="spin" />}
      </div>
      <label className="bot-field">
        <span>{t('run.permissions')}</span>
        <select value={draft.permissionMode} onChange={(e) => set({ permissionMode: e.target.value as PermissionMode })}>
          {MODES.map((m) => (
            <option key={m} value={m}>
              {t(`perm.${m}`)}
            </option>
          ))}
        </select>
      </label>
      {!coordinator && (
        <>
          <label className="bot-check">
            <input type="checkbox" checked={draft.canSpawn} onChange={(e) => set({ canSpawn: e.target.checked })} />
            <span>
              <b>{t('bots.canSpawn')}</b>
              <small>{t('bots.canSpawnHint')}</small>
            </span>
          </label>
          <label className="bot-check">
            <input type="checkbox" checked={draft.ownWorktree} onChange={(e) => set({ ownWorktree: e.target.checked })} />
            <span>
              <b>{t('bots.ownWorktree')}</b>
              <small>{t('bots.ownWorktreeHint')}</small>
            </span>
          </label>
          <div className="bot-field">
            <span>{t('org.projects')}</span>
            <div className="org-projects">
              <div className="lang" role="radiogroup" aria-label={t('org.projects')}>
                <button
                  role="radio"
                  aria-checked={!only}
                  className={!only ? 'on' : ''}
                  onClick={() => {
                    setOnly(false);
                    set({ projects: [] });
                  }}
                >
                  {t('org.allProjects')}
                </button>
                <button role="radio" aria-checked={only} className={only ? 'on' : ''} onClick={() => setOnly(true)}>
                  {t('org.scopeOnly')}
                </button>
              </div>
              {only &&
                choices.map((p) => (
                  <label key={p.cwd} className="org-project" title={p.cwd}>
                    <input
                      type="checkbox"
                      checked={draft.projects.includes(p.cwd)}
                      onChange={(e) => set({ projects: e.target.checked ? [...draft.projects, p.cwd] : draft.projects.filter((x) => x !== p.cwd) })}
                    />
                    {p.name}
                  </label>
                ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** A new agent for the organization, blank or from a role. */
function AddAgentDialog({ leadId, onClose }: { leadId: string | null; onClose: () => void }) {
  const t = useT();
  const catalog = useStore((s) => s.catalog);
  const leadName = useStore((s) => (leadId ? s.botConfigs.find((c) => c.id === leadId)?.name : undefined));
  const orgProject = useStore((s) => s.orgProject);
  const [draft, setDraft] = useState<Draft>(() => ({ ...draftOf({}, defaultChoice(catalog)), projects: orgProject ? [orgProject] : [] }));
  const [preset, setPreset] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  useEffect(() => {
    if (!draft.agent && catalog) set({ agent: defaultChoice(catalog) });
  }, [catalog]);
  // Escape closes it wherever the focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const save = async () => {
    if (!draft.agent) return;
    try {
      const saved = await saveConfig({ ...draft, agent: draft.agent, kind: 'member', leadId });
      await useStore.getState().loadBots();
      useStore.setState({ orgPage: 'work', activeMemberId: saved.id, activeTeamId: null, activeBotId: null });
      toast(leadName ? t('org.joinedTeam', { name: saved.name, lead: leadName }) : t('org.joined', { name: saved.name }), undefined, 3000);
      onClose();
    } catch (e) {
      toast(errorText(e));
    }
  };
  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="commit-dialog bot-dialog" role="dialog" aria-modal="true" aria-label={leadName ? t('org.addToTeamOf', { name: leadName }) : t('org.addAgent')}>
        <h3>{leadName ? t('org.addToTeamOf', { name: leadName }) : t('org.addAgent')}</h3>
        {leadName && <p className="composer-note">{t('org.teamHint', { name: leadName })}</p>}
        <div className="bot-field">
          <span>{t('org.presets')}</span>
          <div className="bots-examples">
            {PRESETS.map((k) => (
              <button
                key={k}
                className={`f tpl-chip ${preset === k ? 'on' : ''}`}
                aria-pressed={preset === k}
                onClick={() => {
                  setPreset(k);
                  set({ name: t(`bots.starter.${k}.name` as never), role: t(`bots.starter.${k}.role` as never), permissionMode: READ_ONLY.includes(k) ? 'default' : 'acceptEdits', canSpawn: k === 'planner' });
                }}
              >
                {t(`bots.starter.${k}.name` as never)}
              </button>
            ))}
          </div>
        </div>
        <MemberForm draft={draft} set={set} coordinator={false} autoFocus />
        <div className="commit-foot">
          <span className="composer-sp" />
          <button className="btn-ghost" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button className="btn-send" disabled={!draft.name.trim() || !draft.agent} onClick={() => void save()}>
            {leadName ? t('org.addToTeam') : t('org.addAgent')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Arrow keys move between the rows of a list (org chart, assignments); Enter opens one. */
function rowKeys(e: React.KeyboardEvent<HTMLElement>, open: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    open();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const rows = [...(e.currentTarget.closest('.org-side')?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].filter((row) => !row.closest('[hidden]'));
  const i = rows.indexOf(e.currentTarget);
  rows[e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

/** One agent in the organization's list: its state, what it needs or is doing, and its model. */
function MemberRow({ member, depth, teams, compact, focus }: { member: BotConfig; depth: number; teams: BotTeam[]; compact: boolean; focus: Focus }) {
  const t = useT();
  const configs = useStore((s) => s.botConfigs);
  const teamLead = !member.proposed && member.kind !== 'coordinator' && !member.leadId;
  const onTeamOf = member.leadId ? configs.find((c) => c.id === member.leadId) : undefined;
  const selected = useStore((s) => !s.activeTeamId && (s.activeMemberId === member.id || (s.orgPage === 'settings' && s.orgSettingsMemberId === member.id)));
  const unsaved = useStore((s) => !!s.orgDrafts[member.id]);
  const a = activityOf(member, teams);
  const doing = a.doing ? doingText(a.doing, t) : null;
  const lead = member.kind === 'coordinator';
  const orgAutopilot = useStore((s) => s.orgSettings?.autopilot === true);
  const role = aboutOf(member).slice(0, 90);
  const scope = member.projects?.length ? `${folderName(member.projects[0]!)}${member.projects.length > 1 ? ` +${member.projects.length - 1}` : ''}` : '';
  const select = () => openMember(member);
  const need = a.needs[0];
  const status = t(`org.status.${a.status}`);
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={selected}
      aria-label={[member.name, status, focus?.kind === 'in' ? t('org.inAssignment') : focus?.kind === 'planned' ? t('org.plannedFor') : ''].filter(Boolean).join(' · ')}
      tabIndex={0}
      data-row
      className={`row org-member ${lead ? 'lead' : ''} ${selected ? 'sel' : ''} ${focus?.kind ?? ''}`}
      style={{ paddingLeft: 10 + depth * 16 }}
      onClick={select}
      onKeyDown={(e) => rowKeys(e, select)}
      onContextMenu={contextMenu(
        () => [
          { id: 'rename', label: `${t('org.renameAgent')}…` },
          { id: 'avatar', label: `${t('avatar.change')}…` },
          ...(lead ? [{ id: 'add-org', label: `${t('org.addAgent')}…` }] : teamLead ? [{ id: 'add-team', label: `${t('org.addToTeam')}…` }] : []),
          ...(onTeamOf ? [{ id: 'leave', label: t('org.leaveTeam', { name: onTeamOf.name }) }] : []),
          ...(lead ? [] : [{ type: 'separator' as const }, { id: 'delete', label: t('org.deleteAgent') }]),
        ],
        (id) => {
          if (id === 'rename') void renameMember(member);
          if (id === 'avatar') void changeAvatar(member);
          if (id === 'add-org') useStore.setState({ botConfigDialog: true });
          if (id === 'add-team') void addToTeam(member, configs);
          if (id === 'leave') void setLead(member, null);
          if (id === 'delete') void removeMember(member);
        },
      )}
      title={member.role || undefined}
    >
      <AgentAvatar name={member.name} avatar={member.avatar} size={24} state={a.status === 'idle' ? null : a.status} label={status} />
      <span className="tt">
        <span className="org-member-name" onDoubleClick={(e) => (e.stopPropagation(), void renameMember(member))} title={t('org.renameHint2')}>
          {lead && <span className="org-lead-mark">⚗ </span>}
          {/* Before the name, so a long one never cuts it off. */}
          {lead && orgAutopilot && (
            <span className="org-ap-mark" title={t('org.autopilotPill')} aria-label={t('org.autopilotPill')}>
              <Icon name="plane" size={12} />{' '}
            </span>
          )}
          {member.name}
          {unsaved && (
            <span className="org-unsaved" title={t('org.unsaved')} aria-label={t('org.unsaved')}>
              {' '}
              •
            </span>
          )}
        </span>
        {focus?.kind === 'in' ? (
          // With an assignment open: what this agent did in it.
          <small className={`org-here st-${resultIn(focus.team, focus.bots)}`}>{t(`org.here.${resultIn(focus.team, focus.bots)}`)}</small>
        ) : focus?.kind === 'planned' ? (
          <small className="org-here planned">{t('org.plannedFor')}</small>
        ) : need ? (
          <small className="org-need" title={need.team.title || need.team.goal}>
            {a.needs.length > 1 && `+${a.needs.length - 1} · `}
            {needText(need, t)} · {need.team.title || need.team.goal}
          </small>
        ) : a.status === 'working' && doing ? (
          <small className={`bot-doing ${doing.words ? 'words' : ''}`}>{doing.text}</small>
        ) : (
          !compact && role && <small className="org-role">{role}</small>
        )}
      </span>
      <span className="r">
        {member.proposed ? (
          <span className="bot-badge proposed">{t('org.proposed')}</span>
        ) : (
          <>
            {scope && (
              <span className="org-scope" title={member.projects!.join('\n')}>
                {scope}
              </span>
            )}
            <span className="org-model" title={`${sourceOf(member.agent.harnessId).label} · ${modelName(t, member.agent.model)}`}>
              {sourceOf(member.agent.harnessId).glyph}
              {member.agent.model !== 'default' && ` ${modelName(t, member.agent.model)}`}
            </span>
          </>
        )}
      </span>
      {(lead || teamLead) && (
        <span className="row-acts">
          <button
            className="row-act add"
            onClick={(e) => {
              e.stopPropagation();
              if (lead) useStore.setState({ botConfigDialog: true });
              else void addToTeam(member, configs);
            }}
            title={lead ? t('org.addAgent') : t('org.addToTeamOf', { name: member.name })}
            aria-label={lead ? t('org.addAgent') : t('org.addToTeamOf', { name: member.name })}
          >
            <Icon name="plus" size={13} />
          </button>
        </span>
      )}
    </div>
  );
}

/** The organization's name; click it to rename. */
function OrgName() {
  const t = useT();
  const org = useStore((s) => s.orgSettings);
  const name = orgNameOf(org?.name, t);
  const [editing, setEditing] = useState<string | null>(null);
  const save = async () => {
    const next = (editing ?? '').trim();
    setEditing(null);
    if (!next || next === name) return;
    const saved = await window.alchemist.saveOrgSettings({ name: next });
    useStore.setState({ orgSettings: saved });
  };
  if (editing !== null)
    return (
      <input
        className="org-name-input"
        value={editing}
        autoFocus
        aria-label={t('org.rename')}
        onChange={(e) => setEditing(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') setEditing(null);
        }}
      />
    );
  return (
    <button className="org-name" title={`${name} · ${t('org.renameHint')}`} onClick={() => setEditing(name)}>
      {name}
    </button>
  );
}

/** Every section keeps its heading in sight; long rosters and history scroll independently. */
function NavigationSection({ section, title, count, action, children }: { section: OrgSection; title: string; count: number; action?: React.ReactNode; children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(true);
  const requested = useViewport((v) => v.orgSection);
  useEffect(() => { if (requested === section) setExpanded(true); }, [requested, section]);
  return <section className={`org-nav-section ${expanded ? 'expanded' : ''}`} aria-labelledby={`org-nav-${section}`}>
    <div className="sec arena-sec">
      <button id={`org-nav-${section}`} className="org-section-toggle" aria-expanded={expanded} aria-controls={`org-nav-${section}-list`} onClick={() => setExpanded(!expanded)}>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} /><span>{title}</span><small>{count}</small>
      </button>
      {action}
    </div>
    <div id={`org-nav-${section}-list`} className="org-nav-scroll" hidden={!expanded}>{children}</div>
  </section>;
}

/** Named destinations remain on the left when the full sidebar is folded or floats. */
export function OrgNavigationRail() {
  const t = useT();
  return <nav className="org-navigation-rail" aria-label={t('org.navigation')}>
    {(['agents', 'tasks', 'assignments'] as const).map((section) => <button key={section} onClick={() => openOrgNavigation(section)} aria-controls={`org-nav-${section}-list`} aria-label={t('org.navigation.open', { section: t(section === 'agents' ? 'org.agents' : section === 'tasks' ? 'arena.tasks' : 'bots.teams') })}>
      <Icon name={section === 'agents' ? 'agents' : section === 'tasks' ? 'board' : 'bots'} size={18} />
      <span>{t(section === 'agents' ? 'org.agents' : section === 'tasks' ? 'arena.tasks' : 'bots.teams')}</span>
    </button>)}
  </nav>;
}

/** Stable organization navigation, shared by work, assignment detail and configuration. */
export function OrgSidebar() {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const catalog = useStore((s) => s.catalog);
  const configs = useStore((s) => s.botConfigs);
  const allTeams = useStore((s) => s.botTeams);
  const orgProject = useStore((s) => s.orgProject);
  const orgName = useStore((s) => s.orgSettings?.name);
  const activeTeamId = useStore((s) => s.activeTeamId);
  const activeBotId = useStore((s) => s.activeBotId);
  const activeMemberId = useStore((s) => s.activeMemberId);
  const activeAutomationId = useStore((s) => s.activeAutomationId);
  const orgPage = useStore((s) => s.orgPage);
  const narrow = useViewport((v) => v.narrow);
  const drawer = useViewport((v) => v.drawer);
  useEffect(() => {
    document.querySelector<HTMLElement>('.org-side [aria-selected="true"], .org-side [aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeTeamId, activeBotId, activeMemberId, orgPage]);
  const open = useOpenProjects();
  const [loaded, setLoaded] = useState(false);
  const ensuring = useRef(false);
  useEffect(() => {
    void useStore
      .getState()
      .loadBots()
      .finally(() => setLoaded(true));
  }, []);
  // The first time: a coordinator (with the default agent) and the starter agents.
  useEffect(() => {
    if (!catalog) {
      void useStore.getState().loadCatalog();
      return;
    }
    if (!loaded || ensuring.current || configs.some((c) => c.kind === 'coordinator')) return;
    const agent = defaultChoice(catalog);
    if (!agent) return;
    ensuring.current = true;
    void window.alchemist
      .ensureOrg(agent, rosterOf(t, tierModels(catalog, agent)))
      .then(() => useStore.getState().loadBots())
      .catch((e: unknown) => toast(errorText(e)))
      .finally(() => (ensuring.current = false));
  }, [catalog, configs, loaded]);
  // The organization you look at (one business, client or side project) only chooses what shows here.
  const group = useStore((s) => groupOf(s.orgSettings, s.orgGroup));
  const coordinator = configs.find((c) => c.kind === 'coordinator');
  const settingsMemberId = useStore((s) => s.orgSettingsMemberId);
  const members = configs.filter((c) => c.kind !== 'coordinator' && (((!orgProject || inProject(c, orgProject)) && memberInGroup(c, group)) || c.id === activeMemberId || (orgPage === 'settings' && c.id === settingsMemberId)));
  const kept = members.filter((c) => !c.proposed);
  const proposed = members.filter((c) => c.proposed);
  const compact = members.length > COMPACT_AT;
  const teams = allTeams.filter((x) => (!orgProject || inFolder(x, orgProject)) && teamInGroup(x, group));
  // On the office an assignment focuses it (its room and agents, live); elsewhere it opens in detail.
  const onOffice = useStore((s) => s.orgPage === 'work' && s.orgOffice && !s.activeTeamId && !s.activeMemberId && !s.activeAutomationId);
  const officeTeamId = useStore((s) => s.officeTeamId);
  const current = onOffice ? officeTeamId : activeTeamId;
  // An assignment open from elsewhere (e.g. from "needs you") still shows in the list.
  const elsewhere = allTeams.filter((x) => x.id === current && !teams.includes(x));
  const shownTeams = [...teams, ...elsewhere];
  const tasks = organizationTasks(shownTeams);
  const projectName = orgProject ? (open.find((p) => p.cwd === orgProject)?.name ?? folderName(orgProject)) : '';
  const inGroup = open.filter((p) => folderInGroup(p.cwd, group));
  // Both filters on and no assignment left: say so, with the way back to the organization's projects.
  const filteredEmpty = !!(group?.projects.length && orgProject) && !teams.length && !elsewhere.length;
  const { items: inbox, urgent, suggested, text: needsYou } = useNeedsYou(proposed);
  // With an assignment open, its agents stand out in the chart: those in it, and those its pending plan names.
  const activeTeam = allTeams.find((x) => x.id === current);
  const planned = new Set(
    activeTeam?.plan?.status === 'pending' ? activeTeam.plan.bots.map((b) => (b.config || b.name).trim().toLowerCase()) : [],
  );
  const focusOf = (m: BotConfig): Focus => {
    if (!activeTeam) return null;
    const bots = activeTeam.bots.filter((b) => b.configId === m.id);
    if (bots.length) return { kind: 'in', team: activeTeam, bots };
    if (planned.has(m.name.trim().toLowerCase())) return { kind: 'planned', team: activeTeam };
    return { kind: 'out' };
  };
  const showInbox = () => {
    showOnChart();
    setTimeout(() => document.getElementById('org-inbox')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  };
  const openTeam = (team: BotTeam) => {
    if (onOffice) useStore.setState({ officeTeamId: team.id });
    else openAssignment(team);
    closeDrawer();
  };
  const teamMenu = (team: BotTeam) =>
    contextMenu(
      () => [...(teamActive(team) ? [{ id: 'stop', label: t('bots.stopTeam') }] : []), { id: 'delete', label: t('bots.deleteTeam') }],
      async (id) => {
        if (id === 'stop') await window.alchemist.stopBot(team.id);
        if (id === 'delete' && (await confirmDeleteTeam(team, t))) {
          await window.alchemist.deleteTeam(team.id);
          if (useStore.getState().activeTeamId === team.id) useStore.setState({ activeTeamId: null });
          await useStore.getState().loadBots();
        }
      },
    );
  return (
    <aside className="side bots-list org-side" aria-label={t('org.navigation')} role={narrow && drawer ? 'dialog' : undefined} aria-modal={narrow && drawer ? true : undefined}>
      <div className="org-top">
        <div className="org-top-row">
          <span className="org-name">{orgNameOf(orgName, t)}</span>
          <button className="icon-btn org-nav-close" aria-label={t('layout.hideSidebar')} onClick={() => toggleSidebar(true)}><Icon name="close" size={14} /></button>
          <OrgGroupPicker />
          <button className="btn-ghost small org-home-entry" aria-current={orgPage === 'work' && !activeTeamId && !activeMemberId && !activeAutomationId ? 'page' : undefined} onClick={() => showOnChart()}><Icon name="bots" size={14} /> {t('org.config.back')}</button>
          <button className="btn-ghost small org-config-entry" aria-current={orgPage === 'settings' ? 'page' : undefined} onClick={() => openOrgSettings()}><Icon name="settings" size={14} /> {t('org.config.short')}</button>
        </div>
        {/* On the office it says so on the floor, once. */}
        {group && !group.projects.length && !onOffice && <OrgGroupEmpty group={group} />}

        {/* The projects of the organization you look at. */}
        {inGroup.length > 1 && (
          <select className="org-filter" value={orgProject} aria-label={t('org.project')} onChange={(e) => useStore.setState({ orgProject: e.target.value })}>
            <option value="">{t('org.allProjects')}</option>
            {inGroup.map((p) => (
              <option key={p.id} value={p.cwd}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {inbox.length > 0 && (
        <button className={`org-callout ${urgent ? '' : 'calm'}`} onClick={showInbox}>
          {urgent > 0 && <span className="org-dot st-waiting" aria-hidden />}
          <span className="org-callout-text">{[needsYou, suggested.length ? t('org.suggestionsN', { n: suggested.length }) : ''].filter(Boolean).join(' · ')}</span>
          <span className="org-callout-go">{t('org.review')} →</span>
        </button>
      )}
      {activeTeam && <p className="org-focus-caption">{t('org.focusCaption', { title: activeTeam.title || activeTeam.goal })}</p>}
      <NavigationSection section="agents" title={t('org.agents')} count={members.length + (coordinator ? 1 : 0)} action={coordinator && <button className="new-btn" onClick={() => useStore.setState({ botConfigDialog: true })}>+ {t('org.addAgent')}</button>}>
      <div className="tree org-chart" role="tree" aria-label={t('org.agents')}>
        {coordinator ? <MemberRow member={coordinator} depth={0} teams={teams} compact={compact} focus={focusOf(coordinator)} /> : <p className="empty">{t('org.setup')}</p>}
        {/* Each lead with its team right under it. */}
        {kept
          .filter((m) => !m.leadId || !kept.some((k) => k.id === m.leadId))
          .flatMap((m) => [m, ...kept.filter((x) => x.leadId === m.id)])
          .map((m) => (
            <MemberRow key={m.id} member={m} depth={m.leadId && kept.some((k) => k.id === m.leadId) ? 2 : 1} teams={teams} compact={compact} focus={focusOf(m)} />
          ))}
        {proposed.length > 0 && (
          <div className="org-sub" role="presentation">
            {t('org.proposedSection')}
          </div>
        )}
        {proposed.map((m) => (
          <MemberRow key={m.id} member={m} depth={1} teams={teams} compact={compact} focus={focusOf(m)} />
        ))}
      </div>
      </NavigationSection>
      <NavigationSection section="tasks" title={t('arena.tasks')} count={tasks.length}>
        <div className="tree org-task-list" role="list" aria-label={t('arena.tasks')}>
          {!tasks.length && <p className="empty">{t('org.navigation.noTasks')}</p>}
          {tasks.map(({ team, bot }) => <div key={`${team.id}/${bot.id}`} role="listitem">
            <button className={`org-task-row ${activeTeamId === team.id && activeBotId === bot.id ? 'sel' : ''}`} data-row aria-current={activeTeamId === team.id && activeBotId === bot.id} onClick={() => openAssignment(team, bot.id)} onKeyDown={(e) => rowKeys(e, () => openAssignment(team, bot.id))} title={`${bot.task}\n${bot.name} · ${team.title || team.goal}`}>
              <span className="org-task-title">{bot.task}</span>
              <span className="org-task-owner">{bot.name} · {team.title || team.goal}</span>
              <span className={`team-state ts-${botState(team, bot)}`}>{t(`bots.status.${botState(team, bot)}`)}</span>
            </button>
          </div>)}
        </div>
      </NavigationSection>
      <NavigationSection section="assignments" title={t('bots.teams')} count={shownTeams.length} action={<button className="new-btn" onClick={() => showOnChart()}>+ {t('bots.newTeam')}</button>}>
      <div className="tree bots-teams" role="list">
        {filteredEmpty ? (
          <div className="org-filter-empty" role="status">
            <span>{t('org.groups.nothingHere', { org: group!.name, project: projectName })}</span>
            <button className="link small" onClick={() => useStore.setState({ orgProject: '' })}>
              {t('org.allProjects')}
            </button>
          </div>
        ) : (
          teams.length === 0 && !elsewhere.length && <p className="empty">{orgProject ? t('org.noAssignmentsIn', { project: projectName }) : t('bots.noTeams')}</p>
        )}
        {shownTeams.map((team) => (
          <div
            key={team.id}
            role="listitem"
            tabIndex={0}
            data-row
            aria-current={team.id === current}
            className={`task-row${team.id === current ? ' sel' : ''}${elsewhere.includes(team) ? ' elsewhere' : ''}`}
            onClick={() => openTeam(team)}
            onKeyDown={(e) => rowKeys(e, () => openTeam(team))}
            onContextMenu={teamMenu(team)}
          >
            <div className="task-row-top">
              <span className={`team-state ts-${teamState(team)}`}>{t(`bots.team.${teamState(team)}`)}</span>
              {team.plan?.status === 'pending' && <span className="task-row-plan">{t('bots.planWaiting')}</span>}
              <span className="r">{relativeTime(team.updatedAt, locale)}</span>
            </div>
            <div className="task-row-title" title={team.goal}>
              {team.title || team.goal}
            </div>
            <div className="task-row-meta">
              <span title={team.cwd}>
                {team.origin && <span className="task-row-auto">⚡ {team.origin.label} · </span>}
                📁 {folderName(team.cwd)} · {t('bots.count', { n: team.bots.length })}
                {teamCost(team) > 0 && ` · ${money(teamCost(team), locale)}`}
              </span>
            </div>
          </div>
        ))}
      </div>
      </NavigationSection>
      <div className="org-nav-automations"><AutomationList /></div>
    </aside>
  );
}

/**
 * The coordinator's switch: it decides everything (its agents' permissions bar what can't be undone,
 * their questions, its plans, the automations' steps), and the lessons it learned from its mistakes.
 */
function CoordinatorAutopilot() {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const org = useStore((s) => s.orgSettings);
  const everyone = useStore((s) => s.settings.autopilot);
  // A lesson saved during an assignment shows up here as soon as it's logged.
  const learned = useStore((s) => s.botTeams.reduce((n, team) => n + (team.activity ?? []).filter((e) => e.kind === 'learned').length, 0));
  useEffect(() => {
    void window.alchemist.orgSettings().then((o) => useStore.setState({ orgSettings: o }));
  }, [learned]);
  const save = async (patch: Partial<OrgSettings>) => {
    try {
      useStore.setState({ orgSettings: await window.alchemist.saveOrgSettings(patch) });
    } catch (e) {
      toast(errorText(e));
    }
  };
  const on = org?.autopilot === true;
  const lessons = org?.lessons ?? [];
  return (
    <section className={`org-autopilot ${on ? 'on' : ''}`} aria-label={t('org.autopilot')}>
      <div className="org-autopilot-head">
        <Icon name="plane" size={16} />
        <span>
          <b>{t('org.autopilot')}</b>
          <small>{t('org.autopilotHint')}</small>
          {everyone && !on && <small>{t('org.autopilotEveryone')}</small>}
        </span>
        {/* Says its state in words, not only in a color the theme might hide. */}
        <button role="switch" aria-checked={on} aria-label={t('org.autopilot')} className={`org-ap-switch ${on ? 'on' : ''}`} onClick={() => void save({ autopilot: !on })}>
          <span className="org-ap-knob" aria-hidden />
          {on ? t('org.autopilotOn') : t('org.autopilotOff')}
        </button>
      </div>
      <div className="org-lessons">
        <h4>
          {t('org.lessons')} {lessons.length > 0 && <small>{lessons.length}</small>}
        </h4>
        <p className="composer-note">{t('org.lessonsHint')}</p>
        {lessons.length ? (
          <ul>
            {lessons.map((l) => (
              <li key={l.id}>
                <span className="org-lesson-text">
                  {l.text}
                  <small>{[l.pinned ? `📌 ${t('org.pinned')}` : '', l.by, l.from, l.at ? relativeTime(l.at, locale) : ''].filter(Boolean).join(' · ')}</small>
                </span>
                {/* Pinned: every agent is told it, whatever its task (the ones about safety always are). */}
                <button
                  className={`icon-btn ic-btn org-lesson-pin ${l.pinned ? 'on' : ''}`}
                  aria-pressed={l.pinned === true}
                  title={l.pinned ? t('org.unpin') : t('org.pin')}
                  aria-label={l.pinned ? t('org.unpin') : t('org.pin')}
                  onClick={() => void save({ lessons: lessons.map((x) => (x.id === l.id ? { ...x, pinned: !l.pinned } : x)) })}
                >
                  <Icon name="pin" size={15} />
                </button>
                <button className="icon-btn ic-btn" title={t('org.forget')} aria-label={t('org.forget')} onClick={() => void save({ lessons: lessons.filter((x) => x.id !== l.id) })}>
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">{t('org.noLessons')}</p>
        )}
      </div>
    </section>
  );
}

/** The instructions the coordinator and every agent get; saved as you type. */
function OrgInstructions() {
  const t = useT();
  const org = useStore((s) => s.orgSettings);
  const saved = org?.instructions ?? '';
  const [text, setText] = useState(saved);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const touched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!touched.current) setText(saved);
  }, [saved]);
  const save = async (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (value.trim() === (useStore.getState().orgSettings?.instructions ?? '').trim()) return;
    setState('saving');
    try {
      const next = await window.alchemist.saveOrgSettings({ instructions: value });
      useStore.setState({ orgSettings: next });
      touched.current = false;
      setState('saved');
    } catch (e) {
      setState('idle');
      toast(errorText(e));
    }
  };
  // Leaving the screen saves what was typed.
  useEffect(
    () => () => {
      if (timer.current && touched.current) void save(textRef.current);
    },
    [],
  );
  const textRef = useRef(text);
  textRef.current = text;
  return (
    <section className="org-instructions" aria-label={t('org.instructions')}>
      <div className="org-instructions-head">
        <h3>{t('org.instructions')}</h3>
        <span className="composer-note" aria-live="polite">
          {state === 'saving' ? t('org.saving') : state === 'saved' ? t('org.savedCheck') : ''}
        </span>
      </div>
      <p className="composer-note">{t('org.instructionsHint')}</p>
      <textarea
        rows={5}
        value={text}
        placeholder={t('org.instructionsPlaceholder')}
        onChange={(e) => {
          touched.current = true;
          setText(e.target.value);
          setState('idle');
          if (timer.current) clearTimeout(timer.current);
          const value = e.target.value;
          timer.current = setTimeout(() => void save(value), 800);
        }}
        onBlur={() => void save(text)}
      />
    </section>
  );
}

/** Assignments worth watching on the chart: the ones needing you, working, or ready for your review. */
const WATCH = ['waiting', 'working', 'yourTurn'];

/**
 * Which assignment the chart shows: the ones in progress as tabs, and what the chosen one needs from
 * you. A plan waiting for you is approved right here, with its tasks showing on the agents' cards.
 */
function ChartFocus({ teams, focus }: { teams: BotTeam[]; focus: BotTeam | undefined }) {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const live = useStore((s) => s.orgLive);
  const watching = teams.filter((x) => WATCH.includes(teamState(x)) || x.id === focus?.id).slice(0, 8);
  if (!watching.length) return null;
  const state = focus ? teamState(focus) : null;
  const plan = focus?.plan?.status === 'pending' ? focus.plan : null;
  const summary = (focus?.finished?.summary ?? '').replace(/\s+/g, ' ').trim();
  return (
    <div className="oc-focus">
      <div className="oc-tabs" role="tablist" aria-label={t('org.onChart')}>
        <button role="tab" aria-selected={!focus} className={`f ${focus ? '' : 'on'}`} onClick={() => showOnChart(null)}>
          {t('org.wholeOrg')}
        </button>
        {watching.map((x) => (
          <button key={x.id} role="tab" aria-selected={x.id === focus?.id} className={`f oc-tab ${x.id === focus?.id ? 'on' : ''}`} onClick={() => showOnChart(x.id)} title={x.goal}>
            {['waiting', 'working'].includes(teamState(x)) && <span className={`org-dot st-${teamState(x)}`} aria-hidden />}
            <span className="oc-tab-title">{x.title || x.goal}</span>
          </button>
        ))}
      </div>
      {focus && state && (
        <div className={`oc-focus-card ${plan ? 'needs' : ''}`}>
          <div className="oc-focus-head">
            <span className={`team-state ts-${state}`}>{t(`bots.team.${state}`)}</span>
            <b title={focus.goal}>
              {focus.title || focus.goal}
              {/* Live, an assignment not in progress says since when nothing happens in it. */}
              {live && !['working', 'waiting'].includes(state) && <span className="lv-since"> · {t('org.live.lastActivity', { when: relativeTime(focus.updatedAt, locale) })}</span>}
            </b>
            <span className="ah-stats">
              {[t('bots.count', { n: plan ? plan.bots.length : focus.bots.length }), plan?.estimateUsd != null ? `≈ ${money(plan.estimateUsd, locale)}` : teamCost(focus) > 0 ? money(teamCost(focus), locale) : ''].filter(Boolean).join(' · ')}
            </span>
            <button className="link small" onClick={() => openAssignment(focus)}>
              {t('org.openAssignment')} →
            </button>
          </div>
          {plan ? (
            <>
              {plan.summary && <p className="oc-focus-text">{plan.summary}</p>}
              <div className="oc-focus-actions">
                <span className="composer-note">{t('org.planOnChart')}</span>
                <span className="composer-sp" />
                <button className="btn-ghost small" onClick={() => openAssignment(focus)}>
                  {t('org.planEdit')}
                </button>
                <button className="btn-ghost small" onClick={() => void askPlanChanges(focus)}>
                  {t('bots.planChanges')}…
                </button>
                <button className="btn-send" disabled={!plan.bots.length} onClick={() => void approvePlan(focus)}>
                  ✓ {t('bots.planApprove', { n: plan.bots.length })}
                </button>
              </div>
            </>
          ) : summary ? (
            <p className="oc-focus-text">{summary}</p>
          ) : (
            state === 'working' && focus.bots.length === 1 && <p className="composer-note">{t('org.structuring', { name: focus.bots[0]!.name })}</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Nothing selected: the organization at work. One box to write what you need (the coordinator hands it
 * out), what needs you, and the chart of who does what.
 */
function OrgHome() {
  const t = useT();
  const configs = useStore((s) => s.botConfigs);
  const org = useStore((s) => s.orgSettings);
  const orgProject = useStore((s) => s.orgProject);
  const coordinator = configs.find((c) => c.kind === 'coordinator');
  const allTeams = useStore((s) => s.botTeams);
  const focus = useStore((s) => s.botTeams.find((x) => x.id === s.orgFocusTeamId));
  const teams = orgProject ? allTeams.filter((x) => inFolder(x, orgProject)) : allTeams;
  // The plan of the assignment on the chart is answered there, not twice. What needs you comes from every assignment.
  const { items: inbox, text: needsYou, placeOf } = useNeedsYou(
    configs.filter((c) => c.proposed && (!orgProject || inProject(c, orgProject))),
    focus?.id,
  );
  const agents = configs.filter((c) => c.kind !== 'coordinator' && !c.proposed && (!orgProject || inProject(c, orgProject))).length;
  const { urgent } = inboxGroups(inbox);
  // The chart, the company's map of tokens, or the chosen assignment live; only your click switches.
  const live = useStore((s) => s.orgLive);
  const onMap = useStore((s) => s.orgMap);
  const office = useStore((s) => s.orgOffice);
  const shown: 'chart' | 'map' | 'live' = onMap ? 'map' : live ? 'live' : 'chart';
  const view = (to: OrgShown) => {
    useStore.setState({ orgOffice: to === 'office', ...(to === 'office' ? {} : { orgLive: to === 'live', orgMap: to === 'map' }) });
    localStorage.setItem(ORG_OFFICE_KEY, to === 'office' ? '1' : '0');
    if (to === 'office') return;
    localStorage.setItem(ORG_LIVE_KEY, to === 'live' ? '1' : '0');
    localStorage.setItem(ORG_MAP_KEY, to === 'map' ? '1' : '0');
  };
  const views = <div className="org-view-nav"><ViewSwitch shown={office ? 'office' : shown} onView={view} /><EngineSwitch /><button className="btn-ghost small org-config-entry" aria-label={t('org.config.title')} onClick={() => openOrgSettings()}><Icon name="settings" size={14} />{t('org.config.short')}</button></div>;
  // What needs you, from the office: the chart for now (your saved view stays the office), scrolled to
  // the inbox once it's drawn.
  const toInbox = useRef(false);
  useEffect(() => {
    if (office || !toInbox.current) return;
    toInbox.current = false;
    document.getElementById('org-inbox')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [office]);
  const showInbox = () => {
    toInbox.current = true;
    useStore.setState({ orgOffice: false, orgLive: false, orgMap: false });
  };
  if (office)
    return (
      <OrgOffice
        title={orgNameOf(org?.name, t)}
        views={views}
        callout={
          urgent > 0 && (
            <button className="org-callout ofc-callout" onClick={showInbox}>
              <span className="org-dot st-waiting" aria-hidden />
              <span className="org-callout-text">{needsYou}</span>
              <span className="org-callout-go">{t('org.review')} →</span>
            </button>
          )
        }
      />
    );
  return (
    <div className="org-home">
      <header className="org-home-head">
        <h2>{orgNameOf(org?.name, t)}</h2>
        {views}
        {coordinator && (
          <p className="composer-note">
            ⚗ {coordinator.name} · {sourceOf(coordinator.agent.harnessId).label} · {modelName(t, coordinator.agent.model)} · {t('org.agentsN', { n: agents })}
          </p>
        )}
      </header>
      {/* What blocks an agent goes first; suggestions can wait under the chart. */}
      {urgent > 0 && <Inbox items={inbox} title={needsYou} placeOf={placeOf} />}
      <section className="oc-wrap" aria-label={t('org.chart')}>
        <div className="oc-top">
          <h3>{shown === 'live' ? t('org.live.title') : shown === 'map' ? t('org.map.title') : t('org.chart')}</h3>
          <span className="composer-note">{shown === 'live' ? t('org.live.hint') : shown === 'map' ? t('org.map.hint') : t('org.chartHint')}</span>
          <span className="composer-sp" />
          {coordinator && (
            <button className="btn-ghost small" onClick={() => useStore.setState({ botConfigDialog: true })}>
              + {t('org.addAgent')}
            </button>
          )}
        </div>
        {shown !== 'map' && <ChartFocus teams={teams} focus={focus} />}
        {shown === 'map' ? (
          <OrgMap cwd={orgProject} editor={(member) => <button className="btn-ghost small" onClick={() => openOrgSettings(member.id)}>{t('org.config.agent')} →</button>} />
        ) : shown === 'chart' ? (
          <OrgChart cwd={orgProject} focus={focus} />
        ) : focus ? (
          <OrgLive team={focus} cwd={orgProject} />
        ) : (
          <LivePick teams={teams} tabs={teams.some((x) => WATCH.includes(teamState(x)))} />
        )}
      </section>
      {urgent === 0 && <Inbox items={inbox} title={needsYou} placeOf={placeOf} />}
      <OrgComposer coordinator={coordinator} examples={!allTeams.length} />
      <details className="org-chat-fold">
        <summary>{t('org.chat.title')} · {(focus ?? latestOf(teams))?.title || t('org.wholeOrg')}</summary>
        <OrgChat team={focus ?? latestOf(teams)} />
      </details>
    </div>
  );
}

type OrgShown = 'office' | 'chart' | 'map' | 'live';

/** How the organization shows: the one-screen office, or one of the detailed views (chart, map, live). */
/** The agent CLI the whole organization runs on (Claude Code, Kimi Code…), switched in one click. */
function EngineSwitch() {
  const t = useT();
  const configs = useStore((s) => s.botConfigs);
  const catalog = useStore((s) => s.catalog);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!catalog) void useStore.getState().loadCatalog();
  }, [catalog]);
  const engines = orgEngines(catalog, configs);
  const current = orgEngineOf(configs);
  if (!configs.length || engines.length < 2) return null;
  const pick = async (engine: OrgEngine) => {
    setBusy(true);
    try {
      const botConfigs = await window.alchemist.setOrgEngine({ harnessId: engine.harnessId, providerId: engine.providerId, models: engine.models });
      useStore.setState({ botConfigs });
      toast(t('org.engineMoved', { n: botConfigs.length, name: engine.label }), undefined, 5000);
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="org-engine">
      <span className="composer-note">{t('org.engine')}</span>
      <div className="lv-view" role="group" aria-label={t('org.engine')}>
        {engines.map((e) => (
          <button key={e.harnessId} aria-pressed={current === e.harnessId} className={current === e.harnessId ? 'on' : ''} disabled={busy} onClick={() => current !== e.harnessId && void pick(e)}>
            {current === e.harnessId && <span aria-hidden>✓ </span>}
            {e.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ViewSwitch({ shown, onView }: { shown: OrgShown; onView: (to: OrgShown) => void }) {
  const t = useT();
  return (
    <div className="lv-view" role="group" aria-label={t('org.live.view')}>
      {(['office', 'chart', 'map', 'live'] as const).map((v) => (
        <button key={v} aria-pressed={shown === v} className={shown === v ? 'on' : ''} onClick={() => onView(v)}>
          {/* Chosen says so with a mark too, not only with a color. */}
          {shown === v && <span aria-hidden>✓ </span>}
          {v === 'office' ? t('org.office.view') : v === 'live' ? t('org.live.title') : v === 'map' ? t('org.map.title') : t('org.live.chart')}
        </button>
      ))}
    </div>
  );
}

/** The assignment the home's conversation shows when none is on the chart: the one that moved last. */
const latestOf = (teams: BotTeam[]) => teams.reduce<BotTeam | undefined>((a, x) => (!a || x.updatedAt > a.updatedAt ? x : a), undefined);

/** An agent's settings beside the map: the same form as its profile, saved right there. */
function MapEditor({ member }: { member: BotConfig }) {
  const t = useT();
  const { draft, set, clear, dirty } = useDraft(member);
  // "Saved ✓" beside the button for a moment, where you're looking.
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(savedTimer.current ?? undefined), []);
  const save = async () => {
    if (!draft.agent) return;
    try {
      await saveConfig({ ...member, ...draft, agent: draft.agent });
      clear();
      await useStore.getState().loadBots();
      toast(t('org.saved'), undefined, 2500);
      setSaved(true);
      clearTimeout(savedTimer.current ?? undefined);
      savedTimer.current = setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      toast(errorText(e));
    }
  };
  const open = () => { showOnChart(); useStore.setState({ activeMemberId: member.id }); };
  return (
    <div className="om-editor">
      <MemberForm draft={draft} set={set} coordinator={member.kind === 'coordinator'} />
      <div className="bots-actions">
        <button className="link small" onClick={open}>
          {t('org.map.openProfile')} →
        </button>
        <span className="composer-sp" />
        <span className="composer-note" aria-live="polite">
          {dirty ? t('org.unsaved') : saved ? t('org.savedCheck') : ''}
        </span>
        {dirty && (
          <button className="btn-ghost small" onClick={clear}>
            {t('dialog.cancel')}
          </button>
        )}
        <button className="btn-send" disabled={!dirty || !draft.name.trim() || !draft.agent} onClick={() => void save()}>
          {t('org.save')}
        </button>
      </div>
    </div>
  );
}

/**
 * The house staff, The Alchemist Code's departments: renewing brings the organization to it, after
 * saying what it adds, changes and removes.
 */
function StaffTemplate() {
  const t = useT();
  const catalog = useStore((s) => s.catalog);
  const coordinator = useStore((s) => s.botConfigs.find((c) => c.kind === 'coordinator'));
  const [busy, setBusy] = useState(false);
  const renew = async () => {
    const agent = coordinator?.agent ?? defaultChoice(catalog);
    if (!agent) return toast(t('bots.noAgent'));
    setBusy(true);
    try {
      const staff = rosterOf(t, tierModels(catalog, agent));
      const house = t('org.house.instructions');
      const plan = await window.alchemist.renewStaff(agent, staff, house, false);
      const n = plan.added.length + plan.updated.length + plan.removed.length + (plan.instructions ? 1 : 0);
      if (!n) return void toast(t('org.staff.upToDate'), undefined, 4000);
      const message = [
        plan.added.length ? t('org.staff.adds', { n: plan.added.length, names: plan.added.join(', ') }) : '',
        plan.updated.length ? t('org.staff.updates', { n: plan.updated.length, names: plan.updated.join(', ') }) : '',
        plan.removed.length ? t('org.staff.removes', { n: plan.removed.length, names: plan.removed.join(', ') }) : '',
        plan.instructions ? t('org.staff.instructions') : '',
        t('org.staff.keeps'),
      ]
        .filter(Boolean)
        .join('\n\n');
      if (!(await confirmAction({ title: t('org.staff.confirmTitle'), message, confirmLabel: t('org.staff.apply'), cancelLabel: t('dialog.cancel') }))) return;
      await window.alchemist.renewStaff(agent, staff, house, true);
      await useStore.getState().loadBots();
      toast(t('org.staff.done', { n }), undefined, 4000);
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="org-staff" aria-label={t('org.staff.title')}>
      <div>
        <h3>{t('org.staff.title')}</h3>
        <p className="composer-note">{t('org.staff.hint', { n: ROSTER.length, d: ROSTER_DEPARTMENTS })}</p>
      </div>
      <button className="btn-ghost small" disabled={busy} onClick={() => void renew()}>
        {busy ? <span className="spin" /> : '⟳'} {t('org.staff.renew')}
      </button>
    </section>
  );
}

/** An agent's profile: what it needs from you, what it is and does (editable), and its assignments. */
function MemberPanel({ member }: { member: BotConfig }) {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const teams = useStore((s) => s.botTeams);
  const org = useStore((s) => s.orgSettings);
  const coordinator = useStore((s) => s.botConfigs.find((c) => c.kind === 'coordinator'));
  const { draft, set, clear, dirty } = useDraft(member);
  const back = useStore((s) => (s.orgOffice ? t('org.office.back') : t('org.backToChart')));
  const lead = member.kind === 'coordinator';
  const a = activityOf(member, teams);
  const openTeam = (team: BotTeam) => useStore.setState({ activeTeamId: team.id, activeBotId: team.bots.find((b) => b.configId === member.id)?.id ?? team.bots[0]?.id ?? null, activeMemberId: null });
  const save = async (extra: Partial<BotConfig> = {}, message = t('org.saved')) => {
    if (!draft.agent) return;
    try {
      await saveConfig({ ...member, ...draft, agent: draft.agent, ...extra });
      clear();
      await useStore.getState().loadBots();
      toast(message, undefined, 2500);
    } catch (e) {
      toast(errorText(e));
    }
  };
  const remove = async () => {
    clear();
    if (member.proposed) return void dismissMember(member);
    await removeMember(member);
  };
  // Its track record, from the assignments it took part in.
  let done = 0;
  let failed = 0;
  let last = 0;
  for (const team of a.involved) {
    last = Math.max(last, team.updatedAt);
    for (const b of team.bots.filter((x) => x.configId === member.id)) {
      if (b.status === 'error') failed++;
      else if (b.status === 'done' || b.status === 'idle') done++;
    }
  }
  // In the header: what it's busy with, in words (waiting on you vs working), not a bare count.
  const stats = [a.waiting ? t('org.waitingN', { n: a.waiting }) : '', a.working ? t('org.workingN', { n: a.working }) : ''].filter(Boolean).join(' · ');
  const pill = member.proposed ? 'proposed' : a.status;
  const instructions = (org?.instructions ?? '').trim();
  const kind = lead ? t('org.kindCoordinator') : t('org.kindAgent');
  const tiles = [
    { label: t('org.statAssignments'), value: String(a.involved.length) },
    { label: t('org.statDone'), value: String(done), tone: done ? 'ok' : '' },
    { label: t('org.statFailed'), value: String(failed), tone: failed ? 'bad' : '' },
    { label: t('org.statCost'), value: a.cost > 0 ? money(a.cost, locale) : '—' },
    { label: t('org.statLast'), value: last ? relativeTime(last, locale) : '—' },
  ];
  return (
    <section className="team-view org-member-panel">
      <header className="team-head">
        <button className="icon-btn ic-btn" onClick={() => showOnChart()} title={back} aria-label={back}>
          <Icon name="chevronLeft" size={16} />
        </button>
        <button className="av-edit" onClick={() => void changeAvatar(member)} title={t('avatar.change')} aria-label={t('avatar.change')}>
          <AgentAvatar name={member.name} avatar={member.avatar} size={36} />
        </button>
        <div className="team-title">
          <span className={`team-state ts-${pill === 'idle' ? 'idle' : pill}`}>{member.proposed ? t('org.proposed') : t(`org.status.${a.status}`)}</span>
          <h1>{member.name}</h1>
        </div>
        {/* The kind says nothing new when the agent is called the same ("Coordinator"). */}
        {kind.toLowerCase() !== member.name.trim().toLowerCase() && <span className="ac">{kind}</span>}
        {stats && <span className="ah-stats">{stats}</span>}
        {!member.proposed && (
          <button className="btn-send" onClick={() => giveTask(member)}>
            ⚗ {lead ? t('bots.newTeam') : t('org.giveTask', { name: member.name })}
          </button>
        )}
      </header>
      <div className="org-member-body">
        {a.needs.map((n) => (
          <div key={n.team.id} className="org-need-card" role="status">
            <span className="org-dot st-waiting" aria-hidden />
            <span className="org-need-text">
              <b>{needText(n, t)}</b>
              <small>{n.team.title || n.team.goal}</small>
            </span>
            <button className="btn-send" onClick={() => openTeam(n.team)}>
              {n.kind === 'plan' ? t('org.review') : t('org.answer')}
            </button>
          </div>
        ))}
        {member.proposed && (
          <div className="org-proposed">
            <span>{t('org.proposedHint')}</span>
            <span className="composer-sp" />
            <button className="btn-ghost small" onClick={() => void remove()}>
              {t('org.dismiss')}
            </button>
            <button className="btn-send" onClick={() => void save({ proposed: false }, t('org.joined', { name: draft.name || member.name }))}>
              {t('org.keep')}
            </button>
          </div>
        )}
        {lead ? (
          <>
            <p className="composer-note">{t('org.coordinatorHint')}</p>
            <button className="btn-ghost small" onClick={() => openOrgSettings(member.id)}>{t('org.config.agent')} →</button>
          </>
        ) : (
          <button className="btn-ghost small" onClick={() => openOrgSettings(member.id)}>{t('org.config.agent')} →</button>
        )}
        {a.status === 'working' && a.doing && <p className="org-doing">◐ {doingText(a.doing, t).text}</p>}
        <div className="org-stats" role="list" aria-label={t('org.record')}>
          {tiles.map((x) => (
            <div key={x.label} className={`org-stat ${x.tone ?? ''}`} role="listitem">
              <b>{x.value}</b>
              <span>{x.label}</span>
            </div>
          ))}
        </div>
        <section className="org-assignments" aria-label={t('org.assignmentsOf')}>
          <h4>{t('org.assignmentsOf')}</h4>
          {a.involved.length ? (
            <ul>
              {a.involved.map((team) => {
                // Its own result first: the assignment can be finished while this agent failed in it.
                const res = resultIn(team, team.bots.filter((b) => b.configId === member.id));
                return (
                  <li key={team.id}>
                    <button className="org-assignment" onClick={() => openTeam(team)}>
                      <span className={`org-result st-${res}`}>{t(`org.here.${res}`)}</span>
                      <span className="org-assignment-title">{team.title || team.goal}</span>
                      <small className="org-assignment-state">{t(`bots.team.${teamState(team)}`)}</small>
                      <span className="r">{relativeTime(team.updatedAt, locale)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="empty">{t('org.noMemberAssignments')}</p>
          )}
        </section>
        {!lead && (
          <details className="org-also">
            <summary>
              <span>{t('org.receives', { name: draft.name || member.name })}</span>
              <small className="org-also-preview">{t('org.receivesPreview')}</small>
            </summary>
            <div className="org-receives">
              <h5>
                {t('org.instructions')}
                <button className="link small" onClick={() => openOrgSettings()}>
                  {t('org.edit')}
                </button>
              </h5>
              <p>{instructions || t('org.noInstructions')}</p>
              <h5>{t('org.receivesRole')}</h5>
              <p>{draft.role.trim() || '—'}</p>
              <p className="composer-note">{t('org.receivesTask')}</p>
            </div>
          </details>
        )}
      </div>
    </section>
  );
}

/** The organization view: an assignment, an agent's profile, or the home screen. */
/** Who an agent reports to, and its own team (a top-level agent can lead one). */
function TeamSection({ member, coordinatorName }: { member: BotConfig; coordinatorName: string }) {
  const t = useT();
  const configs = useStore((s) => s.botConfigs);
  const lead = member.leadId ? configs.find((c) => c.id === member.leadId) : undefined;
  const team = configs.filter((c) => c.leadId === member.id && !c.proposed);
  const open = (c: BotConfig) => openOrgSettings(c.id);
  if (member.proposed) return coordinatorName ? <p className="composer-note">{t('org.reportsTo', { name: coordinatorName })}</p> : null;
  if (lead)
    return (
      <div className="org-team">
        <span className="composer-note">
          {t('org.onTeamLong', { name: lead.name })}{' '}
          <button className="link small" onClick={() => open(lead)}>
            {t('org.openLead', { name: lead.name })}
          </button>
        </span>
        <button className="btn-ghost small" onClick={() => void setLead(member, null)}>
          {t('org.leaveTeam', { name: lead.name })}
        </button>
      </div>
    );
  return (
    <section className="org-team-sec" aria-label={t('org.team')}>
      <h4>
        {t('org.team')} <small>{coordinatorName && t('org.reportsTo', { name: coordinatorName })}</small>
      </h4>
      <div className="org-team-list">
        {team.map((c) => (
          <span key={c.id} className="org-team-chip">
            <button className="link" onClick={() => open(c)} title={c.role || undefined}>
              {c.name}
            </button>
            <button className="org-team-x" onClick={() => void setLead(c, null)} title={t('org.removeFromTeam', { name: c.name })} aria-label={t('org.removeFromTeam', { name: c.name })}>
              <Icon name="close" size={11} />
            </button>
          </span>
        ))}
        <button className="btn-ghost small" onClick={() => void addToTeam(member, configs)}>
          <Icon name="plus" size={12} /> {t('org.addToTeam')}
        </button>
      </div>
      {!team.length && <p className="composer-note">{t('org.teamEmpty', { name: member.name })}</p>}
    </section>
  );
}

/** The only home for organization-wide instructions, staff and agent configuration. */
function OrganizationSettings() {
  const t = useT();
  const configs = useStore((s) => s.botConfigs);
  const selected = useStore((s) => s.orgSettingsMemberId);
  const member = configs.find((c) => c.id === selected);
  return (
    <section className="org-config-page" aria-label={t('org.config.title')}>
      <header className="org-config-head">
        <button className="btn-ghost small" onClick={() => showOnChart()}>← {t('org.config.back')}</button>
        <h2>{t('org.config.title')}</h2>
        <p className="composer-note">{t('org.config.hint')}</p>
      </header>
      <div className="org-config-layout">
        <nav className="org-config-nav" aria-label={t('org.config.title')}>
          <button className={`f ${!member ? 'on' : ''}`} aria-current={!member ? 'page' : undefined} onClick={() => useStore.setState({ orgSettingsMemberId: null })}>{t('settings.general')}</button>
          <h3>{t('org.agents')}</h3>
          {configs.map((c) => <button key={c.id} className={`f ${c.id === selected ? 'on' : ''}`} aria-current={c.id === selected ? 'page' : undefined} onClick={() => useStore.setState({ orgSettingsMemberId: c.id })}><AgentAvatar name={c.name} avatar={c.avatar} size={24} /><span>{c.name}</span></button>)}
          <button className="btn-ghost small" onClick={() => useStore.setState({ botConfigDialog: true })}>+ {t('org.addAgent')}</button>
        </nav>
        <div className="org-config-body">
          {member ? <section key={member.id} className="org-form">
            <header className="org-config-agent"><button className="av-edit" onClick={() => void changeAvatar(member)} aria-label={t('avatar.change')}><AgentAvatar name={member.name} avatar={member.avatar} size={40} /></button><h3>{member.name}</h3></header>
            <MapEditor member={member} />
            {member.kind !== 'coordinator' && <><TeamSection member={member} coordinatorName={configs.find((c) => c.kind === 'coordinator')?.name ?? ''} /><button className="btn-ghost small danger" onClick={() => void removeMember(member)}>{t('org.deleteAgent')}</button></>}
          </section> : <>
            <section className="org-config-name"><h3>{t('org.rename')}</h3><OrgName /></section>
            <OrgGroupSettings />
            <OrgInstructions />
            <CoordinatorAutopilot />
            <StaffTemplate />
          </>}
        </div>
      </div>
    </section>
  );
}

export function OrgView() {
  const team = useStore((s) => s.botTeams.find((x) => x.id === s.activeTeamId));
  const member = useStore((s) => s.botConfigs.find((c) => c.id === s.activeMemberId));
  const automation = useStore((s) => s.automations.find((x) => x.automation.id === s.activeAutomationId));
  const newAutomation = useStore((s) => s.automationDialog);
  const configuration = useStore((s) => s.orgPage === 'settings');
  // Opened from the sidebar or from the chart; with a lead, the new agent goes on that lead's team.
  const adding = useStore((s) => s.botConfigDialog);
  return (
    <>
      {configuration && !team && !member && !automation ? <OrganizationSettings /> : team ? <TeamView team={team} /> : member ? <MemberPanel key={member.id} member={member} /> : automation ? <AutomationView state={automation} /> : <OrgHome />}
      {newAutomation && <NewAutomationDialog />}
      {adding && <AddAgentDialog leadId={typeof adding === 'object' ? adding.leadId : null} onClose={() => useStore.setState({ botConfigDialog: false })} />}
    </>
  );
}
