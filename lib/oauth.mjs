/**
 * lib/oauth.mjs
 * GitHub OAuth Device Flow authentication.
 *
 * Allows users to log in with their browser instead of managing a PAT.
 * The obtained token is cached in ~/.copobs/token so subsequent runs
 * don't require re-authentication.
 *
 * Usage:
 *   node lib/oauth.mjs          # interactive login
 *   node lib/oauth.mjs --logout # clear cached token
 *
 * Or from code:
 *   import { getToken } from './lib/oauth.mjs';
 *   const token = await getToken();
 *
 * Required OAuth App scopes: read:enterprise, read:org, read:user
 * Create an OAuth App at: https://github.com/settings/developers
 * Set COPOBS_CLIENT_ID (and optionally COPOBS_CLIENT_SECRET) in .env.
 *
 * Note: For a public client (no server), only client_id is needed.
 * The device flow does not require client_secret for public apps.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TOKEN_DIR   = join(homedir(), '.copobs');
const TOKEN_PATH  = join(TOKEN_DIR, 'token');
const DEVICE_CODE_URL = 'https://github.com/login/device/code';
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';

// Default public client ID for copobs — users can override with their own app
const DEFAULT_CLIENT_ID = process.env.COPOBS_CLIENT_ID ?? '';

const SCOPES = 'read:enterprise read:org read:user';

/**
 * Return a valid GitHub token, using the cache if available,
 * or running the Device Flow to obtain a new one.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.forceRefresh] - Ignore cache and re-authenticate
 * @returns {Promise<string>}
 */
export async function getToken(opts = {}) {
  // 1. Static env var takes priority (CI / PAT workflow)
  if (process.env.GITHUB_TOKEN && !opts.forceRefresh) {
    return process.env.GITHUB_TOKEN;
  }

  // 2. Check cached token
  if (!opts.forceRefresh && existsSync(TOKEN_PATH)) {
    const cached = readFileSync(TOKEN_PATH, 'utf8').trim();
    if (cached) return cached;
  }

  // 3. Run Device Flow
  const clientId = DEFAULT_CLIENT_ID;
  if (!clientId) {
    throw new Error(
      'No COPOBS_CLIENT_ID set and no GITHUB_TOKEN found.\n' +
      'Create a GitHub OAuth App at https://github.com/settings/developers\n' +
      'and set COPOBS_CLIENT_ID=<your-client-id> in .env'
    );
  }

  const token = await runDeviceFlow(clientId);
  cacheToken(token);
  return token;
}

/**
 * Clear the cached token.
 */
export function logout() {
  if (existsSync(TOKEN_PATH)) {
    unlinkSync(TOKEN_PATH);
    console.log('Logged out — cached token removed.');
  } else {
    console.log('No cached token found.');
  }
}

/**
 * Check whether a token is cached (without validating it).
 */
export function isLoggedIn() {
  return existsSync(TOKEN_PATH) || !!process.env.GITHUB_TOKEN;
}

// ─── Device Flow implementation ───────────────────────────────────────────────

async function runDeviceFlow(clientId) {
  // Step 1: Request device code
  const codeRes = await fetch(DEVICE_CODE_URL, {
    method: 'POST',
    headers: {
      Accept:         'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ client_id: clientId, scope: SCOPES }),
  });

  if (!codeRes.ok) {
    throw new Error(`Device code request failed: HTTP ${codeRes.status}`);
  }

  const codeData = await codeRes.json();
  const { device_code, user_code, verification_uri, expires_in, interval } = codeData;

  // Step 2: Prompt user
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║      Copilot Observability — Login       ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log(`\n  1. Open: ${verification_uri}`);
  console.log(`  2. Enter code: ${user_code}\n`);

  // Try to open the browser automatically
  const { execSync } = await import('node:child_process');
  try {
    const open = process.platform === 'darwin' ? 'open' :
                 process.platform === 'win32'  ? 'start' : 'xdg-open';
    execSync(`${open} "${verification_uri}"`, { stdio: 'ignore' });
  } catch { /* ignore — user will open manually */ }

  // Step 3: Poll for token
  const pollInterval = (interval ?? 5) * 1000;
  const deadline     = Date.now() + (expires_in ?? 900) * 1000;

  process.stdout.write('  Waiting for authorization');

  while (Date.now() < deadline) {
    await sleep(pollInterval);
    process.stdout.write('.');

    const pollRes = await fetch(ACCESS_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept:         'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id:   clientId,
        device_code,
        grant_type:  'urn:ietf:params:oauth:grant-type:device_code',
      }),
    });

    const pollData = await pollRes.json();

    if (pollData.access_token) {
      console.log('\n  ✓ Authorized!\n');
      return pollData.access_token;
    }

    if (pollData.error === 'authorization_pending') continue;
    if (pollData.error === 'slow_down') { await sleep(5000); continue; }
    if (pollData.error === 'expired_token') throw new Error('Device code expired. Please try again.');
    if (pollData.error === 'access_denied')  throw new Error('Access denied by user.');
    throw new Error(`OAuth error: ${pollData.error} — ${pollData.error_description}`);
  }

  throw new Error('Device code expired waiting for user authorization.');
}

function cacheToken(token) {
  mkdirSync(TOKEN_DIR, { recursive: true });
  writeFileSync(TOKEN_PATH, token, { mode: 0o600 });
  console.log(`  Token cached at ${TOKEN_PATH}`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── CLI entrypoint ───────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('oauth.mjs')) {
  const args = process.argv.slice(2);
  if (args.includes('--logout')) {
    logout();
  } else if (args.includes('--status')) {
    console.log(isLoggedIn() ? 'Logged in (token cached or GITHUB_TOKEN set).' : 'Not logged in.');
  } else {
    getToken({ forceRefresh: args.includes('--refresh') })
      .then(token => {
        // Verify token works
        return fetch('https://api.github.com/user', {
          headers: { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
        }).then(r => r.json()).then(u => {
          console.log(`Logged in as: ${u.login} (${u.name ?? ''})`);
        });
      })
      .catch(err => { console.error(err.message); process.exit(1); });
  }
}
