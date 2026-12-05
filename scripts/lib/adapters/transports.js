'use strict';
/**
 * HTTP transports for the Azure DevOps REST API.
 *
 *  - azure-cli: obtains a short-lived Entra ID access token from an already signed-in Azure CLI
 *               (`az account get-access-token`). The token lives only in memory.
 *  - pat:       reads a Personal Access Token from an environment variable (never from files).
 *
 * Secrets are never logged, written to disk, or included in error messages.
 */
const { exec } = require('child_process');

// Well-known application ID of Azure DevOps — the token audience for Entra ID tokens.
const AZURE_DEVOPS_RESOURCE_ID = '499b84ac-1321-427f-aa17-267ca6975798';

class AdoError extends Error {
  constructor(message, { status, url, method } = {}) {
    super(message);
    this.name = 'AdoError';
    this.status = status;
    this.url = url;
    this.method = method;
  }
}

function sanitizeUrl(url) {
  return String(url).replace(/([?&](?:access_token|token|code)=)[^&]+/gi, '$1***');
}

class HttpTransport {
  constructor({ kind, authHeader, fetchImpl, timeoutMs = 30000 }) {
    this.kind = kind;
    Object.defineProperty(this, '_auth', { value: authHeader, enumerable: false });
    this.fetch = fetchImpl || globalThis.fetch;
    this.timeoutMs = timeoutMs;
    if (typeof this.fetch !== 'function') throw new Error('global fetch is unavailable; Node >= 18 is required');
  }

  async request(method, url, { body, contentType = 'application/json', headers = {} } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res;
    try {
      res = await this.fetch(url, {
        method,
        headers: {
          Authorization: this._auth,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': contentType } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (e) {
      throw new AdoError(`network error calling ${method} ${sanitizeUrl(url)}: ${e.message}`, { url: sanitizeUrl(url), method });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) {
      let detail = (json && (json.message || (json.value && json.value.Message))) || '';
      if (!detail && text && text.length < 300 && !/<html/i.test(text)) detail = text;
      throw new AdoError(`${method} ${sanitizeUrl(url)} failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}`, {
        status: res.status,
        url: sanitizeUrl(url),
        method,
      });
    }
    // Azure DevOps answers 203 with an HTML sign-in page when credentials are not accepted.
    if (res.status === 203 || (text && json === null && /<html/i.test(text))) {
      throw new AdoError(`${method} ${sanitizeUrl(url)}: authentication was not accepted`, { status: 401, url: sanitizeUrl(url), method });
    }
    const hdrs = {};
    if (res.headers && typeof res.headers.forEach === 'function') res.headers.forEach((v, k) => (hdrs[k.toLowerCase()] = v));
    return { status: res.status, headers: hdrs, json };
  }
}

function runAzToken() {
  return new Promise((resolve) => {
    exec(
      `az account get-access-token --resource ${AZURE_DEVOPS_RESOURCE_ID} --query accessToken -o tsv`,
      { timeout: 60000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve({ ok: false, reason: 'Azure CLI could not issue an Azure DevOps token (run `az login`)' });
        const token = String(stdout || '').trim();
        if (!token || /\s/.test(token)) return resolve({ ok: false, reason: 'Azure CLI returned no token' });
        resolve({ ok: true, token });
      }
    );
  });
}

/**
 * Create a transport following the configured auth method.
 * @returns {Promise<{transport: HttpTransport|null, method: string|null, reason?: string}>}
 */
async function createTransport(config, { env = process.env, fetchImpl, azToken = runAzToken } = {}) {
  const method = (config.auth && config.auth.method) || 'auto';
  const patVar = (config.auth && config.auth.patEnvVar) || 'AZURE_DEVOPS_EXT_PAT';
  if (method === 'mock') return { transport: null, method: 'mock', reason: 'auth.method is mock' };
  if (method === 'mcp') {
    return { transport: null, method: 'mcp', reason: 'auth.method is mcp: collect data with MCP tools and pass --snapshot' };
  }
  if (method === 'pat' || method === 'auto') {
    const pat = env[patVar];
    if (pat) {
      const authHeader = 'Basic ' + Buffer.from(':' + pat).toString('base64');
      return { transport: new HttpTransport({ kind: 'pat', authHeader, fetchImpl }), method: 'pat' };
    }
    if (method === 'pat') return { transport: null, method: 'pat', reason: `environment variable ${patVar} is not set` };
  }
  const r = await azToken();
  if (r.ok) return { transport: new HttpTransport({ kind: 'azure-cli', authHeader: 'Bearer ' + r.token, fetchImpl }), method: 'azure-cli' };
  return { transport: null, method, reason: method === 'auto' ? `no ${patVar} set and ${r.reason}` : r.reason };
}

module.exports = { HttpTransport, AdoError, createTransport, runAzToken, AZURE_DEVOPS_RESOURCE_ID, sanitizeUrl };
