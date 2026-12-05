'use strict';
/**
 * SAGE adapter interface + factory.
 *
 * An adapter is any object implementing (all async, all returning normalized objects):
 *
 *   READ
 *     getWorkItem(id)                          -> WorkItem
 *     getWorkItems(ids)                        -> WorkItem[]
 *     getComments(id)                          -> Comment[]   (newest first)
 *     getWikiPage(path)                        -> {path, content, eTag}
 *   READ — Azure Pipelines (CI). YAML and classic pipelines are both "build definitions".
 *     listPipelines({top})                     -> [{id, name, path, queueStatus}]
 *     listBuilds({minTime, top, definitionIds, branchName})  -> PipelineRun[]  (newest first; branchName = full ref)
 *     getBuild(id)                             -> PipelineRun  (404 when missing)
 *     getBuildTimeline(id)                     -> failed records only: [{name, type, result, errorCount, issues: [<=3 msgs]}]
 *     getBuildWorkItemIds(id)                  -> number[]
 *       PipelineRun = {id, buildNumber, definitionId, definitionName, status, result, reason, sourceBranch (full ref),
 *                      branch (refs/heads/ stripped), sourceVersion, prId, requestedFor (display name), queueTime,
 *                      startTime, finishTime, durationMinutes, url, workItemIds: [], failedSteps: []}
 *   WRITE (only ever called by lib/execute.js after policy + approval checks)
 *     addComment(id, html)                     -> Comment
 *     updateWorkItem(id, [{field, value}], {expectedRev}) -> WorkItem
 *     createWorkItem(type, fields, {parentId}) -> WorkItem
 *     addRelation(id, kind, targetId)          -> WorkItem
 *     setParent(id, parentId, expectedFrom?)   -> WorkItem  (replaces the old parent link in one update; throws if the parent is not expectedFrom)
 *     addPullRequestLink(id, {projectId, repositoryId, prId}) -> WorkItem
 *     updateWikiPage(path, content, eTag)      -> {path, content, eTag}
 *     queueBuild({definitionId, sourceBranch, sourceVersion}) -> PipelineRun  (queue only: never cancel/delete/edit)
 *
 * The live AzureDevOpsAdapter additionally implements the discovery/collection methods used by
 * lib/collect/snapshot.js (listIterations, queryIds, listPullRequests, ...).
 *
 * Integrations that cannot run inside Node (e.g. Azure DevOps MCP tools available to Claude) feed
 * SAGE through a snapshot file instead — see references/integrations.md. To add a new backend,
 * implement this interface and register it in createAdapter().
 */
const { AzureDevOpsAdapter } = require('./azure-devops');
const { MockAdapter } = require('./mock');
const { createTransport } = require('./transports');

async function createAdapter(config, validation, { snapshot, env, fetchImpl, azToken } = {}) {
  const method = (config.auth && config.auth.method) || 'auto';
  if (method === 'mock') return { adapter: new MockAdapter(snapshot || {}), method: 'mock', live: false };
  if (!validation.liveReady) {
    return { adapter: null, method, live: false, reason: 'azureDevOps.organization and azureDevOps.project must be configured' };
  }
  const { transport, method: used, reason } = await createTransport(config, { env, fetchImpl, azToken });
  if (!transport) return { adapter: null, method: used, live: false, reason };
  return { adapter: new AzureDevOpsAdapter({ transport, config }), method: used, live: true };
}

module.exports = { createAdapter, AzureDevOpsAdapter, MockAdapter };
