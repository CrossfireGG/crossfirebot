// Website integration for approved community stream requests.
//
// The bot only ever talks to a publisher object with one method:
//   publish(request, context) -> { ok, websiteId, error }
// Swap the implementation (HTTP, webhook, CMS SDK, Google Sheet...) without
// touching the Discord code. See README "Website contract" for the payload.

export const WEBSITE_PAYLOAD_VERSION = 1;

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function buildWebsitePayload(request, context = {}) {
  const scheduledAt = request.faceitScheduledAtIso || request.dateTimeIso || null;
  const [teamA, teamB] = splitMatchup(request.matchup);
  return {
    version: WEBSITE_PAYLOAD_VERSION,
    source: 'crossfirebot',
    request_id: request.id,
    status: context.status || websiteStatusFor(request),
    event: {
      title: request.matchup || null,
      starts_at: scheduledAt
    },
    match: {
      faceit_match_id: request.matchId || null,
      faceit_url: request.faceitUrl || null,
      faceit_verified: Boolean(request.faceitLinkValid),
      faceit_status: request.faceitStatus || null,
      team_a: teamA,
      team_b: teamB,
      scheduled_at: scheduledAt
    },
    stream: {
      url: request.streamUrl,
      platform: request.streamPlatform || null,
      caster: {
        discord_id: String(request.requesterId),
        discord_name: request.requesterTag || null,
        social_url: request.socialUrl
      }
    },
    approved_at: request.reviewedAt || null,
    approved_by_discord_id: request.reviewedBy ? String(request.reviewedBy) : null,
    sent_at: new Date().toISOString()
  };
}

export function websiteStatusFor(request) {
  const status = String(request?.status || '');
  if (['approved', 'approving', 'publish_failed'].includes(status)) return 'approved';
  if (['revoked', 'canceled'].includes(status)) return status;
  if (status === 'withdrawn') return 'canceled';
  return status || 'unknown';
}

export function createWebsitePublisher(config, { fetchImpl = globalThis.fetch, log = console, sleep = defaultSleep } = {}) {
  if (!config.websiteEndpoint) return new LogOnlyWebsitePublisher({ log });
  return new HttpWebsitePublisher({
    endpoint: config.websiteEndpoint,
    apiKey: config.websiteApiKey,
    timeoutMs: Math.max(1, Number(config.websiteTimeoutSeconds || 10)) * 1000,
    maxAttempts: Math.max(1, Number(config.websiteMaxAttempts || 3)),
    fetchImpl,
    log,
    sleep
  });
}

export class LogOnlyWebsitePublisher {
  constructor({ log = console } = {}) {
    this.log = log;
    this.mode = 'log-only';
  }

  async publish(request, context = {}) {
    this.log.info?.('[Website] log-only publish:', JSON.stringify(buildWebsitePayload(request, context)));
    return { ok: true, websiteId: `local-${request.id}`, error: null };
  }
}

export class HttpWebsitePublisher {
  constructor({ endpoint, apiKey, timeoutMs, maxAttempts, fetchImpl, log = console, sleep = defaultSleep }) {
    if (!fetchImpl) throw new Error('fetch is not available in this Node runtime');
    this.endpoint = endpoint;
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.maxAttempts = maxAttempts;
    this.fetchImpl = fetchImpl;
    this.log = log;
    this.sleep = sleep;
    this.mode = 'http';
  }

  async publish(request, context = {}) {
    const result = await postJsonWithRetries({
      endpoint: this.endpoint,
      payload: buildWebsitePayload(request, context),
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Idempotency-Key': `caster-request-${request.id}`,
        'User-Agent': 'crossfirebot-caster/1'
      },
      label: `request ${request.id}`,
      timeoutMs: this.timeoutMs,
      maxAttempts: this.maxAttempts,
      fetchImpl: this.fetchImpl,
      log: this.log,
      sleep: this.sleep
    });
    return { ok: result.ok, websiteId: result.ok ? extractWebsiteId(result.body) : null, error: result.error };
  }
}

// POSTs JSON to the site. 5xx, 429 and timeouts are tried again (after 2 s, 4 s, ...) up to
// maxAttempts times; any other 4xx is final. Returns { ok, status, body, error }. The veto
// publisher (src/vetoPublisher.js) uses it too.
export async function postJsonWithRetries({ endpoint, payload, headers = {}, label, timeoutMs, maxAttempts, fetchImpl, log = console, sleep = defaultSleep }) {
  let lastError = 'unknown error';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const body = String(await response.text().catch(() => '')).slice(0, 300);
      if (response.status >= 200 && response.status < 300) return { ok: true, status: response.status, body, error: null };
      lastError = `HTTP ${response.status}: ${body || '<empty body>'}`;
      if (!RETRYABLE_STATUSES.has(response.status)) {
        log.warn?.(`[Website] rejected ${label} (no retry): ${lastError}`);
        return { ok: false, status: response.status, body, error: lastError };
      }
    } catch (error) {
      lastError = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? `Timed out after ${timeoutMs}ms`
        : `${error?.name || 'Error'}: ${error?.message || error}`;
    }
    log.warn?.(`[Website] publish attempt ${attempt}/${maxAttempts} for ${label} failed: ${lastError}`);
    if (attempt < maxAttempts) await sleep(2 ** attempt * 1000);
  }
  return { ok: false, status: null, body: '', error: lastError };
}

function extractWebsiteId(body) {
  try {
    const data = JSON.parse(body);
    if (data && typeof data === 'object' && data.id !== undefined && data.id !== null) return String(data.id);
  } catch {
    // Non-JSON bodies are fine; the id is optional.
  }
  return null;
}

function splitMatchup(matchup) {
  const parts = String(matchup || '').split(/\s+vs\.?\s+/i);
  return parts.length === 2 ? [parts[0].trim(), parts[1].trim()] : [null, null];
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
