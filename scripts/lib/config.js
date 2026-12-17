'use strict';
const fs = require('fs');
const path = require('path');
const yaml = require('./yaml');
const { deepMerge } = require('./util');
const { validateBodyTemplates } = require('./body-template');

const SKILL_ROOT = path.resolve(__dirname, '..', '..');

/** Built-in defaults. Every value here is generic — nothing organization-specific. */
const DEFAULT_CONFIG = {
  azureDevOps: {
    organization: null,
    project: null,
    team: null,
    repository: null,
    apiVersion: '7.1',
    // pageMap: repo-relative JSON {"<path prefix>": ["/Wiki/Page"]}; ignore: regexes of changed files to skip;
    // branch: the wiki's git branch (git-wiki path); delegateSkill: a project skill that owns wiki sync (e.g. "/wiki").
    // pageTemplate: markdown skeleton for a NEW page ({title} = last part of the page path, {page} = full path).
    wiki: { name: null, type: 'project', localPath: null, rootPath: '/', maxPages: 60, pageMap: null, ignore: [], branch: null, delegateSkill: null, pageTemplate: null },
    // Azure Pipelines (CI). definitions: names or ids to include ([] = all); lookbackDays null = git.lookbackDays.
    pipelines: { enabled: true, definitions: [], lookbackDays: null, maxRuns: 200, maxTimelines: 10, maxDefinitions: 100 },
  },
  auth: { method: 'auto', patEnvVar: 'AZURE_DEVOPS_EXT_PAT' },
  git: {
    repoPath: '.',
    defaultBranch: null,
    lookbackDays: 14,
    maxCommits: 400,
    workItemPatterns: { commit: [], branch: [] },
    ignoreBranches: null,
  },
  sprint: { current: 'auto', historyCount: 3 },
  workItems: {
    types: {
      requirement: ['Product Backlog Item', 'User Story', 'Requirement', 'Issue'],
      task: ['Task'],
      bug: ['Bug'],
      feature: ['Feature'],
      epic: ['Epic'],
    },
    hierarchy: {
      Feature: ['Epic'],
      'Product Backlog Item': ['Feature'],
      'User Story': ['Feature'],
      Requirement: ['Feature'],
      Issue: ['Epic'],
      Bug: ['Feature', 'Product Backlog Item', 'User Story', 'Requirement'],
      Task: ['Product Backlog Item', 'User Story', 'Requirement', 'Bug', 'Issue'],
    },
    requireParent: ['Product Backlog Item', 'User Story', 'Requirement'],
    parentRule: 'warn', // warn | refuse: what a missing parent, or a parent of the wrong type, does at create
    states: { categories: {} },
    transitions: { workStarted: null, workCompleted: null, workDone: null, qaSignOff: null, preferResolved: true, byType: {} },
    fields: {
      storyPoints: 'Microsoft.VSTS.Scheduling.StoryPoints',
      effort: 'Microsoft.VSTS.Scheduling.Effort',
      size: 'Microsoft.VSTS.Scheduling.Size',
      remainingWork: 'Microsoft.VSTS.Scheduling.RemainingWork',
      originalEstimate: 'Microsoft.VSTS.Scheduling.OriginalEstimate',
      acceptanceCriteria: 'Microsoft.VSTS.Common.AcceptanceCriteria',
      priority: 'Microsoft.VSTS.Common.Priority',
      backlogPriority: 'Microsoft.VSTS.Common.BacklogPriority',
      stackRank: 'Microsoft.VSTS.Common.StackRank',
      blocked: 'Microsoft.VSTS.CMMI.Blocked',
      targetDate: 'Microsoft.VSTS.Scheduling.TargetDate',
      dueDate: 'Microsoft.VSTS.Scheduling.DueDate',
      activatedDate: 'Microsoft.VSTS.Common.ActivatedDate',
      resolvedDate: 'Microsoft.VSTS.Common.ResolvedDate',
      closedDate: 'Microsoft.VSTS.Common.ClosedDate',
      reproSteps: 'Microsoft.VSTS.TCM.ReproSteps',
    },
    blockedTags: ['Blocked', 'blocked', 'BLOCKED'],
    evidenceRequiredTypes: ['Product Backlog Item', 'User Story', 'Requirement', 'Bug'],
  },
  team: { members: [] },
  collect: { maxWorkItems: 500, maxComments: 50, maxUpdates: 80, maxPullRequests: 100 },
  reports: { outputDir: '.sage/reports' },
  startWork: {
    // {dev} = startWork.devName, else first word of your Azure DevOps display name, lowercased.
    branchTemplate: '{dev}/{type}/{id}-{slug}',
    devName: null,
    slugMaxLength: 40,
    typeByWorkItemType: { Bug: 'fix' },
    defaultType: 'feat',
    createBranch: true,
    fetchBase: true,
    comment: false, // the ticket's branch link already shows that work started
    moveToCurrentSprint: true,
    startParents: true, // starting an item also starts its parents that are still New / To Do
  },
  // Optional team quality rules. definitionOfDone: repo-relative markdown checklist; acceptanceCriteriaFormat: free | gherkin.
  quality: { definitionOfDone: null, acceptanceCriteriaFormat: 'free' },
  // Optional local backlog file (markdown) linked to Azure DevOps tickets. Regexes: heading → (slug, local id); status line → (status).
  localBacklog: {
    path: null,
    itemHeading: '^##\\s+(.+?)\\s*<!--\\s*id:\\s*([^\\s]+)\\s*-->',
    statusLine: '^-\\s+\\*\\*status:\\*\\*\\s*(\\S+)',
    linkLabel: 'ado',
    doneStatuses: ['done', 'closed', 'shipped', 'dropped'],
    // Used by `local-backlog --sync` (file → board). Dropped wins over done.
    inProgressStatuses: ['in-progress', 'active', 'doing'],
    droppedStatuses: ['dropped'],
    // Optional command that marks a local item done (e.g. "/backlog done {id}"); finish offers it instead of editing the file.
    doneCommand: null,
    // `local-backlog --migrate`: the item's tag line (group: tag list; the first word is used).
    tagLine: '^-\\s+\\*\\*tags?:\\*\\*\\s*(.+)',
    // `local-backlog --migrate`: an optional human title line (group: title). Without it the title comes from the slug.
    titleLine: '^-\\s+\\*\\*title:\\*\\*\\s*(.+)',
    // Ticket tags that identify an item's ticket, e.g. ['{id}', 'bnk:{slug}']. The first one is required; the
    // others only narrow a match when 2+ tickets carry the first. The default matches migrateTags, so a re-run
    // finds the tickets an earlier run created. [] = migrate creates a ticket for every unlinked item.
    ticketTags: ['{id}'],
    // Tags put on tickets that migrate creates ({id}, {slug}, {tag}), e.g. ['{id}', 'imported', 'tag:{tag}'].
    migrateTags: ['{id}'],
  },
  // Backlog capture on the board (`sage item add|done|drop|merge|find`). The board is the backlog.
  capture: {
    typeByTag: {},              // e.g. { feature: 'User Story', bug: 'Bug', chore: 'Task' }
    defaultType: null,          // type for a tag that is not in typeByTag; null = the tag must be mapped or --wi-type given
    tags: ['{tag}'],            // tags on a new ticket; {tag} = the capture tag
    iterationPath: null,        // null = the project root (the backlog, not a sprint)
    areaPath: null,             // null = the project default
    findLimit: 10,              // how many candidates `item find` lists
    findMinSimilarity: 0.15,    // 0..1 word overlap below which a ticket is not a candidate
    // Fixed body sections for each work item type: { 'Bug': { sections: ['Steps', ...], field: 'Microsoft.VSTS.TCM.ReproSteps' } }.
    // `item add` / `start --new` take --section-<slug> per section; field (optional) also gets the body. See lib/body-template.js.
    bodyTemplates: {},
  },
  // Optional folders of work notes (markdown) whose outcome sections feed the closing comment on a ticket.
  notes: { dirs: [], maxFiles: 500 },
  policiesFile: null,
};

const DEFAULT_POLICIES = {
  mode: 'propose',
  approval: {
    default: 'required',
    actions: {
      add_comment: 'required',
      update_state: 'required',
      update_fields: 'required',
      create_work_item: 'required',
      add_link: 'required',
      update_wiki: 'required',
      queue_pipeline_run: 'required',
    },
    autoApproveMinConfidence: 0.95,
  },
  limits: { maxActionsPerRun: 25, maxCommentLength: 4000, maxCreatesPerRun: 5 },
  thresholds: {
    staleDays: 5,
    prStaleDays: 3,
    wipPerPerson: 3,
    overloadFactor: 1.5,
    duplicateTitleSimilarity: 0.8,
    minTitleLength: 10,
    maxTitleLength: 128,
    minDescriptionLength: 30,
    notStartedAfterSprintFraction: 0.5,
    commentDedupeSimilarity: 0.85,
    commentDedupeDays: 14,
    deadlineWindowDays: 14,
    pipelineFailStreak: 3,
    pipelineStuckHours: 6,
    pipelineSlowdownFactor: 1.5,
  },
  evidence: { minConfidenceToPropose: 0.7, contextualMaxConfidence: 0.6, contextualMinSimilarity: 0.3 },
  protected: {
    neverModifyFields: ['System.Id', 'System.CreatedBy', 'System.CreatedDate', 'System.Rev'],
    neverTransitionTo: ['Removed'],
    // Exceptions per plan module. Each one still needs approval. A dropped backlog item is "Removed" by meaning.
    allowTransitionTo: { 'backlog-drop': ['Removed'], 'backlog-merge': ['Removed'] },
    neverDelete: true,
  },
  startWork: {
    // Starting work on your own ticket is low-risk, so board updates go through without a prompt.
    // Creating a brand-new ticket still needs an explicit approval.
    approval: { update_state: 'auto', update_fields: 'auto', add_comment: 'auto', create_work_item: 'required' },
    duplicateCheck: true,
  },
};

const VALID_MODES = ['read-only', 'propose', 'apply'];
const VALID_APPROVAL = ['required', 'auto', 'never'];
const VALID_AUTH = ['auto', 'azure-cli', 'pat', 'mcp', 'mock'];
const VALID_AC_FORMATS = ['free', 'gherkin'];

function readYamlFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return yaml.parse(text) || {};
  } catch (e) {
    e.message = `${file}: ${e.message}`;
    throw e;
  }
}

/**
 * Lookup order: --config, then <repo>/.sage/config.yaml and <repo>/sage.config.yaml (when --repo is given),
 * then $SAGE_CONFIG, then the same two files in cwd, then the skill's own config/config.yaml. A --repo
 * without a config of its own falls back to the cwd lookup (a worktree has no untracked .sage/).
 */
function resolveConfigPath(explicit, cwd = process.cwd(), repo = null) {
  const candidates = [
    explicit,
    repo && path.join(repo, '.sage', 'config.yaml'),
    repo && path.join(repo, 'sage.config.yaml'),
    process.env.SAGE_CONFIG,
    path.join(cwd, '.sage', 'config.yaml'),
    path.join(cwd, 'sage.config.yaml'),
    path.join(SKILL_ROOT, 'config', 'config.yaml'),
  ].filter(Boolean);
  for (const c of candidates) {
    const abs = path.resolve(cwd, c);
    if (fs.existsSync(abs)) return abs;
  }
  if (explicit) throw new Error(`Config file not found: ${explicit}`);
  return null;
}

function resolvePoliciesPath(config, configPath) {
  const candidates = [];
  if (config.policiesFile) candidates.push(path.resolve(configPath ? path.dirname(configPath) : process.cwd(), config.policiesFile));
  if (configPath) candidates.push(path.join(path.dirname(configPath), 'policies.yaml'));
  candidates.push(path.join(SKILL_ROOT, 'config', 'policies.yaml'));
  return candidates.find((c) => fs.existsSync(c)) || null;
}

const isPlaceholder = (v) => typeof v === 'string' && /<[^>]+>/.test(v);

function validate(config, policies) {
  const errors = [];
  const warnings = [];
  const ado = config.azureDevOps || {};
  const live = {};
  for (const key of ['organization', 'project', 'team', 'repository']) {
    const v = ado[key];
    if (!v) warnings.push(`azureDevOps.${key} is not set`);
    else if (isPlaceholder(v)) warnings.push(`azureDevOps.${key} still contains a placeholder (${v})`);
    else live[key] = true;
  }
  if (ado.organization && !isPlaceholder(ado.organization) && !/^https:\/\//.test(ado.organization)) {
    errors.push('azureDevOps.organization must be a URL such as https://dev.azure.com/<org>');
  }
  if (!VALID_AUTH.includes(config.auth.method)) errors.push(`auth.method must be one of ${VALID_AUTH.join(', ')}`);
  if (!VALID_MODES.includes(policies.mode)) errors.push(`policies.mode must be one of ${VALID_MODES.join(', ')}`);
  for (const [action, v] of Object.entries(policies.approval.actions || {})) {
    if (!VALID_APPROVAL.includes(v)) errors.push(`policies.approval.actions.${action} must be one of ${VALID_APPROVAL.join(', ')}`);
  }
  if (!VALID_APPROVAL.includes(policies.approval.default)) errors.push('policies.approval.default is invalid');
  for (const [action, v] of Object.entries((policies.startWork && policies.startWork.approval) || {})) {
    if (!VALID_APPROVAL.includes(v)) errors.push(`policies.startWork.approval.${action} must be one of ${VALID_APPROVAL.join(', ')}`);
  }
  const qa = config.workItems && config.workItems.transitions && config.workItems.transitions.qaSignOff;
  if (qa !== null && qa !== undefined && typeof qa !== 'boolean') {
    errors.push('workItems.transitions.qaSignOff must be true (QA moves tickets to done), false (no QA: the dev may) or null');
  }
  const sw = config.startWork || {};
  if (sw.branchTemplate && !/\{id\}/.test(sw.branchTemplate)) errors.push('startWork.branchTemplate must contain {id}');
  for (const [k, v] of Object.entries(policies.thresholds)) {
    if (typeof v !== 'number' || v < 0) errors.push(`policies.thresholds.${k} must be a non-negative number`);
  }
  const pats = config.git.workItemPatterns || {};
  for (const p of [...(pats.commit || []), ...(pats.branch || [])]) {
    try {
      new RegExp(p);
      if (!/\((?!\?)/.test(p)) errors.push(`work-item pattern "${p}" needs one capture group for the ID`);
    } catch (e) {
      errors.push(`invalid work-item pattern "${p}": ${e.message}`);
    }
  }
  const regexList = (label, list) => {
    if (list === null || list === undefined) return;
    if (!Array.isArray(list)) return errors.push(`${label} must be a list of regular expressions`);
    for (const p of list) {
      try {
        new RegExp(p);
      } catch (e) {
        errors.push(`invalid regex in ${label} "${p}": ${e.message}`);
      }
    }
  };
  const wiki = ado.wiki || {};
  regexList('azureDevOps.wiki.ignore', wiki.ignore);
  if (wiki.pageTemplate !== null && wiki.pageTemplate !== undefined && (typeof wiki.pageTemplate !== 'string' || !wiki.pageTemplate.trim())) {
    errors.push('azureDevOps.wiki.pageTemplate must be markdown text (use a YAML block "|") or null');
  }
  const pl = ado.pipelines || {};
  if (pl.definitions !== undefined && pl.definitions !== null && !Array.isArray(pl.definitions)) {
    errors.push('azureDevOps.pipelines.definitions must be a list of pipeline names or ids ([] = all)');
  }
  for (const k of ['maxRuns', 'maxTimelines', 'maxDefinitions']) {
    if (pl[k] !== undefined && (!Number.isInteger(pl[k]) || pl[k] < 0)) errors.push(`azureDevOps.pipelines.${k} must be a non-negative whole number`);
  }
  const q = config.quality || {};
  if (q.acceptanceCriteriaFormat && !VALID_AC_FORMATS.includes(q.acceptanceCriteriaFormat)) {
    errors.push(`quality.acceptanceCriteriaFormat must be one of ${VALID_AC_FORMATS.join(', ')}`);
  }
  const pr = (config.workItems || {}).parentRule;
  if (pr !== undefined && pr !== null && !['warn', 'refuse'].includes(pr)) errors.push('workItems.parentRule must be one of warn, refuse');
  const lb = config.localBacklog || {};
  for (const [key, groups] of [['itemHeading', 2], ['statusLine', 1]]) {
    if (!lb[key]) continue;
    try {
      const n = new RegExp(`${lb[key]}|`).exec('').length - 1;
      if (n < groups) errors.push(`localBacklog.${key} needs ${groups} capture group(s)`);
    } catch (e) {
      errors.push(`invalid regex localBacklog.${key}: ${e.message}`);
    }
  }
  if (lb.linkLabel && !/^[\w -]+$/.test(lb.linkLabel)) errors.push('localBacklog.linkLabel may only contain letters, digits, spaces, "_" and "-"');
  if (lb.doneCommand != null && (typeof lb.doneCommand !== 'string' || !lb.doneCommand.trim())) {
    errors.push('localBacklog.doneCommand must be a command text (e.g. "/backlog done {id}") or null');
  }
  for (const key of ['ticketTags', 'migrateTags']) {
    if (lb[key] !== undefined && lb[key] !== null && !Array.isArray(lb[key])) errors.push(`localBacklog.${key} must be a list of tag templates`);
  }
  for (const key of ['tagLine', 'titleLine']) {
    if (!lb[key]) continue;
    try {
      if (new RegExp(`${lb[key]}|`).exec('').length - 1 < 1) errors.push(`localBacklog.${key} needs 1 capture group(s)`);
    } catch (e) {
      errors.push(`invalid regex localBacklog.${key}: ${e.message}`);
    }
  }
  const cap = config.capture || {};
  if (cap.typeByTag && (typeof cap.typeByTag !== 'object' || Array.isArray(cap.typeByTag))) errors.push('capture.typeByTag must be a map of tag → work item type');
  if (cap.tags && !Array.isArray(cap.tags)) errors.push('capture.tags must be a list of tag templates');
  errors.push(...validateBodyTemplates(cap.bodyTemplates));
  const allow = (policies.protected || {}).allowTransitionTo;
  if (allow !== undefined && allow !== null && (typeof allow !== 'object' || Array.isArray(allow) || Object.values(allow).some((v) => !Array.isArray(v)))) {
    errors.push('protected.allowTransitionTo must be a map of plan module → list of states');
  }
  const notes = config.notes || {};
  if (notes.dirs && !Array.isArray(notes.dirs)) errors.push('notes.dirs must be a list of folders');
  return {
    errors,
    warnings,
    liveReady: Boolean(live.organization && live.project),
    teamReady: Boolean(live.team),
    repoReady: Boolean(live.repository),
  };
}

/**
 * Load config + policies. Missing files fall back to defaults (so mock/snapshot analysis works offline).
 * @returns {{config, policies, configPath, policiesPath, validation}}
 */
function loadConfig({ configPath: explicit, cwd, repo } = {}) {
  const configPath = resolveConfigPath(explicit, cwd, repo);
  const userConfig = configPath ? readYamlFile(configPath) : {};
  const config = deepMerge(DEFAULT_CONFIG, userConfig);
  const policiesPath = resolvePoliciesPath(config, configPath);
  const userPolicies = policiesPath ? readYamlFile(policiesPath) : {};
  const policies = deepMerge(DEFAULT_POLICIES, userPolicies);
  // Exceptions to neverTransitionTo are a whole list: a policies file that sets allowTransitionTo replaces the
  // defaults (a deep merge would keep backlog-drop/merge after the user removed them).
  const userAllow = userPolicies && userPolicies.protected && userPolicies.protected.allowTransitionTo;
  if (userAllow !== undefined) policies.protected.allowTransitionTo = userAllow || {};
  if (config.azureDevOps.organization) {
    config.azureDevOps.organization = String(config.azureDevOps.organization).replace(/\/+$/, '');
  }
  return { config, policies, configPath, policiesPath, validation: validate(config, policies) };
}

module.exports = { loadConfig, validate, DEFAULT_CONFIG, DEFAULT_POLICIES, SKILL_ROOT, isPlaceholder };
