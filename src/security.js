'use strict';

const crypto = require('crypto');

const MAX_PAYLOAD_BYTES = 10 * 1024;

/**
 * One-way hash of an IP address so raw IPs are never stored or compared in
 * plaintext. The salt is generated per middleware instance so hashes can't be
 * correlated across deployments.
 */
function hashIp(ip, salt) {
  return crypto.createHash('sha256').update(salt).update(String(ip || '')).digest('hex');
}

/**
 * Simple in-memory sliding-window rate limiter keyed by hashed IP.
 * Returns { limited, retryAfter } where retryAfter is in seconds.
 */
function createRateLimiter({ max = 3, windowMs = 10 * 60 * 1000 } = {}) {
  const hits = new Map();

  function check(key) {
    const now = Date.now();
    const windowStart = now - windowMs;

    let timestamps = hits.get(key);
    if (timestamps) {
      timestamps = timestamps.filter((t) => t > windowStart);
    } else {
      timestamps = [];
    }

    if (timestamps.length >= max) {
      const retryAfter = Math.ceil((timestamps[0] + windowMs - now) / 1000);
      hits.set(key, timestamps);
      return { limited: true, retryAfter: Math.max(retryAfter, 1) };
    }

    timestamps.push(now);
    hits.set(key, timestamps);
    return { limited: false, retryAfter: 0 };
  }

  return { check };
}

/**
 * Issues and validates single-use, expiring CSRF tokens. Tokens are 32
 * cryptographically random bytes, hex-encoded, and tracked in memory until
 * they're consumed or expire.
 */
function createTokenStore({ tokenTTL = 30 * 60 * 1000 } = {}) {
  const tokens = new Map();

  function prune() {
    const now = Date.now();
    for (const [token, entry] of tokens) {
      if (entry.expiresAt <= now) tokens.delete(token);
    }
  }

  // `url` is the page the token was issued for, so a successful submission
  // can be attributed to the 404 the visitor actually landed on (rather than
  // the submission endpoint's own URL).
  function issue(url) {
    prune();
    const token = crypto.randomBytes(32).toString('hex');
    tokens.set(token, { expiresAt: Date.now() + tokenTTL, url });
    return token;
  }

  function consume(token) {
    if (typeof token !== 'string') return null;
    const entry = tokens.get(token);
    if (!entry) return null;
    tokens.delete(token);
    return entry.expiresAt > Date.now() ? entry : null;
  }

  return { issue, consume };
}

/**
 * Strips HTML tags, rejects null bytes, trims, and truncates to maxLength.
 * Returns null if the sanitized message is empty.
 */
function sanitizeMessage(raw, maxLength = 500) {
  if (typeof raw !== 'string') return null;
  if (raw.indexOf('\u0000') !== -1) return null;

  const stripped = raw.replace(/<[^>]*>/g, '');
  const trimmed = stripped.trim();
  if (!trimmed) return null;

  return trimmed.slice(0, maxLength);
}

/**
 * Honeypot field should always arrive empty. Any non-empty value marks the
 * submission as spam so the caller can silently drop it.
 */
function isHoneypotTripped(hp) {
  return typeof hp === 'string' && hp.trim().length > 0;
}

function isPayloadTooLarge(raw) {
  return Buffer.byteLength(raw, 'utf8') > MAX_PAYLOAD_BYTES;
}

module.exports = {
  MAX_PAYLOAD_BYTES,
  hashIp,
  createRateLimiter,
  createTokenStore,
  sanitizeMessage,
  isHoneypotTripped,
  isPayloadTooLarge
};
