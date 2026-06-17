/**
 * lib/parse-ndjson.mjs
 * Download and parse NDJSON files from signed GitHub download links.
 *
 * NDJSON (Newline-Delimited JSON) is a sequence of JSON objects, one per line.
 * The GitHub Copilot usage metrics API returns bulk exports in this format.
 */

/**
 * Download an NDJSON file from a signed URL and parse each line into an object.
 *
 * @param {string} downloadUrl - Signed URL returned by the API
 * @param {(client: ReturnType<import('./github-client.mjs').createGitHubClient>) => Promise<Response>} downloader
 *   - A function that performs the download. Defaults to a plain fetch.
 * @returns {Promise<object[]>}
 */
export async function downloadAndParseNdjson(downloadUrl, downloader = null) {
  const res = downloader
    ? await downloader(downloadUrl)
    : await fetch(downloadUrl, { headers: { 'User-Agent': 'copilot-observability/0.1.0' } });

  if (!res.ok) {
    throw new Error(`Failed to download NDJSON from ${downloadUrl}: HTTP ${res.status}`);
  }

  const text = await res.text();
  return parseNdjson(text);
}

/**
 * Parse a raw NDJSON string into an array of objects.
 * Skips blank lines and lines that fail to parse (logs warnings).
 *
 * @param {string} text - Raw NDJSON content
 * @returns {object[]}
 */
export function parseNdjson(text) {
  const lines = text.split('\n');
  const results = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    try {
      results.push(JSON.parse(line));
    } catch (err) {
      console.warn(`[parse-ndjson] Skipping unparseable line ${i + 1}: ${line.slice(0, 80)}`);
    }
  }

  return results;
}

/**
 * Normalise a raw record from the enterprise-1-day (or org-equivalent) report
 * into a flat object that maps to the usage_enterprise_daily table.
 *
 * The GitHub Copilot Metrics API (2024-12-17+) returns nested objects for each
 * feature area. We flatten the most important counters and keep the full raw JSON.
 *
 * @param {object} raw - Raw NDJSON record
 * @param {string} scopeType - 'enterprise' | 'org'
 * @param {string} scopeName - Enterprise slug or org login
 * @returns {object}
 */
export function normaliseEnterpriseRecord(raw, scopeType, scopeName) {
  const ide   = raw.copilot_ide_code_completions ?? {};
  const chat  = raw.copilot_ide_chat ?? {};
  const dotChat = raw.copilot_dotcom_chat ?? {};
  const dotPR   = raw.copilot_dotcom_pull_requests ?? {};

  return {
    day:                       raw.date ?? raw.day,
    scope_type:                scopeType,
    scope_name:                scopeName,
    total_active_users:        raw.total_active_users        ?? null,
    total_engaged_users:       raw.total_engaged_users       ?? null,
    ide_completions_engaged:   ide.total_engaged_users       ?? null,
    ide_completions_accepts:   sumLanguageField(ide, 'total_acceptances') ?? ide.total_acceptances ?? null,
    ide_completions_turns:     sumLanguageField(ide, 'total_code_suggestions') ?? null,
    ide_chat_engaged:          chat.total_engaged_users      ?? null,
    ide_chat_turns:            chat.total_chats              ?? null,
    dotcom_chat_engaged:       dotChat.total_engaged_users   ?? null,
    dotcom_chat_turns:         dotChat.total_chats           ?? null,
    dotcom_pr_engaged:         dotPR.total_engaged_users     ?? null,
    dotcom_pr_summaries:       dotPR.total_pr_summaries_created ?? null,
    raw_json:                  JSON.stringify(raw),
  };
}

/**
 * Normalise a raw record from the users-1-day report.
 *
 * @param {object} raw
 * @param {string} scopeType
 * @param {string} scopeName
 * @returns {object}
 */
export function normaliseUserRecord(raw, scopeType, scopeName) {
  const ide   = raw.copilot_ide_code_completions ?? {};
  const chat  = raw.copilot_ide_chat ?? {};
  const dotChat = raw.copilot_dotcom_chat ?? {};

  return {
    day:                       raw.date ?? raw.day,
    scope_type:                scopeType,
    scope_name:                scopeName,
    user_id:                   String(raw.user_id ?? raw.login ?? raw.id ?? ''),
    total_active_repositories: raw.total_active_repositories ?? null,
    total_engaged_users:       raw.total_engaged_users       ?? null,
    ide_completions_accepts:   ide.total_acceptances         ?? null,
    ide_completions_turns:     ide.total_code_suggestions    ?? null,
    ide_chat_turns:            chat.total_chats              ?? null,
    dotcom_chat_turns:         dotChat.total_chats           ?? null,
    raw_json:                  JSON.stringify(raw),
  };
}

/**
 * Normalise a raw record from the user-teams-1-day report.
 *
 * @param {object} raw
 * @param {string} scopeName - Org login
 * @returns {object}
 */
export function normaliseUserTeamRecord(raw, scopeName) {
  return {
    day:        raw.date ?? raw.day,
    scope_name: scopeName,
    user_id:    String(raw.user_id ?? raw.login ?? ''),
    team_id:    raw.team_id ? String(raw.team_id) : null,
    team_slug:  raw.team_slug ?? raw.team ?? '',
    raw_json:   JSON.stringify(raw),
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Some Copilot metrics nest counts inside a `languages` array.
 * This helper sums a field across all language entries.
 */
function sumLanguageField(container, field) {
  if (!Array.isArray(container?.languages)) return null;
  return container.languages.reduce((acc, lang) => acc + (lang[field] ?? 0), 0);
}
