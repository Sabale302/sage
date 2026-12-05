'use strict';
/**
 * Fake fetch that records every request and answers from a route table. Never touches the network.
 * routes: [{ method?, match: RegExp|string, status?, json?, text?, headers? } | function(req) -> response]
 */
function createFakeFetch(routes = []) {
  const calls = [];
  async function fetch(url, init = {}) {
    const req = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body === undefined ? undefined : init.body };
    try {
      req.json = req.body ? JSON.parse(req.body) : undefined;
    } catch {
      req.json = undefined;
    }
    calls.push(req);
    let res = null;
    for (const r of routes) {
      if (typeof r === 'function') {
        res = r(req);
        if (res) break;
        continue;
      }
      const methodOk = !r.method || r.method === req.method;
      const urlOk = r.match instanceof RegExp ? r.match.test(req.url) : req.url.includes(r.match);
      if (methodOk && urlOk) {
        res = r;
        break;
      }
    }
    if (!res) res = { status: 404, json: { message: `no fake route for ${req.method} ${req.url}` } };
    const status = res.status || 200;
    const text = res.text !== undefined ? res.text : res.json !== undefined ? JSON.stringify(res.json) : '';
    const headers = new Map(Object.entries(res.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      headers: { forEach: (fn) => headers.forEach((v, k) => fn(v, k)), get: (k) => headers.get(k.toLowerCase()) || null },
    };
  }
  fetch.calls = calls;
  return fetch;
}

module.exports = { createFakeFetch };
