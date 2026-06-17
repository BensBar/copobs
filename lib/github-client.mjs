/**
 * lib/github-client.mjs
 * Thin wrapper around the GitHub REST API.
 * Handles auth headers, API version, pagination, and basic rate-limit back-off.
 */

const DEFAULT_API_URL = 'https://api.github.com';
const DEFAULT_API_VERSION = '2022-11-28';
const RETRY_AFTER_MS = 60_000;

/**
 * Build a configured GitHub API client.
 * Config is read from environment variables by default; individual fields can be overridden.
 *
 * @param {object} [opts]
 * @param {string} [opts.token]       - GitHub PAT (default: GITHUB_TOKEN env var)
 * @param {string} [opts.apiUrl]      - API base URL (default: GITHUB_API_URL env var)
 * @param {string} [opts.apiVersion]  - GitHub API version header
 */
export function createGitHubClient(opts = {}) {
  const token      = opts.token      ?? process.env.GITHUB_TOKEN;
  const apiUrl     = (opts.apiUrl    ?? process.env.GITHUB_API_URL ?? DEFAULT_API_URL).replace(/\/$/, '');
  const apiVersion = opts.apiVersion ?? process.env.GITHUB_API_VERSION ?? DEFAULT_API_VERSION;

  if (!token) throw new Error('GITHUB_TOKEN is required. Set it in .env or pass opts.token.');

  const baseHeaders = {
    Authorization:        `Bearer ${token}`,
    Accept:               'application/vnd.github+json',
    'X-GitHub-Api-Version': apiVersion,
    'User-Agent':          'copilot-observability/0.1.0',
  };

  /**
   * Fetch a single page from the GitHub API.
   * @param {string} path  - e.g. '/enterprises/my-ent/copilot/metrics'
   * @param {Record<string,string>} [query] - query-string params
   * @returns {Promise<any>}
   */
  async function get(path, query = {}) {
    const url = new URL(apiUrl + path);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }

    let attempts = 0;
    while (true) {
      const res = await fetch(url.toString(), { headers: baseHeaders });

      if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
        const retryAfter = parseInt(res.headers.get('retry-after') ?? '60', 10) * 1000;
        if (attempts < 3) {
          console.warn(`Rate limited. Waiting ${retryAfter / 1000}s …`);
          await sleep(retryAfter || RETRY_AFTER_MS);
          attempts++;
          continue;
        }
      }

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new GitHubApiError(res.status, path, body);
      }

      return res.json();
    }
  }

  /**
   * Paginate through all pages of a list endpoint, collecting all items.
   * Uses GitHub's `Link` header for cursor-based pagination (page param).
   *
   * @param {string} path
   * @param {Record<string,string>} [query]
   * @param {string} [itemsKey] - key in the response object that holds the array (e.g. 'seats')
   * @returns {Promise<any[]>}
   */
  async function paginate(path, query = {}, itemsKey = null) {
    const results = [];
    let page = 1;

    while (true) {
      const data = await get(path, { ...query, per_page: 100, page });

      // Handle both array responses and object-with-items responses
      if (Array.isArray(data)) {
        results.push(...data);
        if (data.length < 100) break;
      } else if (itemsKey && Array.isArray(data[itemsKey])) {
        results.push(...data[itemsKey]);
        if (data[itemsKey].length < 100) break;
      } else {
        // Single-page object response (e.g. billing summary)
        return data;
      }

      page++;
    }

    return results;
  }

  /**
   * Download a binary/text URL (e.g. a signed NDJSON download link).
   * Returns the raw Response so callers can stream the body.
   *
   * @param {string} url - Absolute URL
   * @returns {Promise<Response>}
   */
  async function download(url) {
    const res = await fetch(url, {
      // Signed download URLs typically don't need auth headers
      headers: { 'User-Agent': 'copilot-observability/0.1.0' },
    });
    if (!res.ok) throw new GitHubApiError(res.status, url, await res.text().catch(() => ''));
    return res;
  }

  return { get, paginate, download };
}

export class GitHubApiError extends Error {
  constructor(status, path, body) {
    super(`GitHub API error ${status} for ${path}: ${body}`);
    this.status = status;
    this.path   = path;
    this.body   = body;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
