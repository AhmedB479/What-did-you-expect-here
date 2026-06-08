'use strict';

const crypto = require('crypto');
const defaultMessages = require('./messages');
const { renderPage } = require('./html');
const fileStorage = require('./storage/file');
const expressAdapter = require('./adapters/express');
const {
  hashIp,
  createRateLimiter,
  createTokenStore,
  sanitizeMessage,
  isHoneypotTripped,
  isPayloadTooLarge,
  MAX_PAYLOAD_BYTES
} = require('./security');

function pickMessage(messages) {
  return messages[Math.floor(Math.random() * messages.length)];
}

function wantsJson(req) {
  const accept = req.headers && req.headers.accept;
  return typeof accept === 'string' && accept.includes('application/json');
}

function getClientIp(req) {
  return (req.ip) || (req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || '';
}

async function readJsonBody(req) {
  if (req.body !== undefined) return req.body;

  return new Promise((resolve, reject) => {
    let data = '';
    let tooLarge = false;

    req.on('data', (chunk) => {
      data += chunk;
      if (isPayloadTooLarge(data)) {
        tooLarge = true;
        reject(Object.assign(new Error('payload too large'), { code: 'PAYLOAD_TOO_LARGE' }));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(Object.assign(new Error('invalid json'), { code: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Builds the core wdye instance: shared state (security primitives, resolved
 * config) plus the two request handlers a framework adapter needs to wire up —
 * one for serving the 404 page, one for accepting submissions.
 */
function createWdye(options = {}) {
  const config = {
    messages: options.messages || defaultMessages,
    submitEndpoint: options.submitEndpoint || '/_wdye/submit',
    maxLength: options.maxLength || 500,
    storage: options.storage || fileStorage(),
    onSubmit: options.onSubmit,
    theme: options.theme || 'auto',
    tokenTTL: options.tokenTTL || 30 * 60 * 1000,
    rateLimit: {
      max: (options.rateLimit && options.rateLimit.max) || 3,
      windowMs: (options.rateLimit && options.rateLimit.windowMs) || 10 * 60 * 1000
    }
  };

  const ipSalt = crypto.randomBytes(16).toString('hex');
  const tokens = createTokenStore({ tokenTTL: config.tokenTTL });
  const rateLimiter = createRateLimiter(config.rateLimit);

  // Renders the 404 page HTML and issues its CSRF token. Split out from
  // handleNotFound so non-Node-response contexts (e.g. React components in
  // the Next.js adapter) can produce the same page without a res to write to.
  function renderNotFoundPage(url) {
    const message = pickMessage(config.messages);
    const csrfToken = tokens.issue(url);
    return renderPage({
      message,
      url,
      csrfToken,
      theme: config.theme,
      submitEndpoint: config.submitEndpoint,
      maxLength: config.maxLength
    });
  }

  function handleNotFound(req, res) {
    const url = (req.originalUrl || req.url || '');

    if (wantsJson(req)) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, reason: 'not found', url }));
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(renderNotFoundPage(url));
  }

  function sendJson(res, status, body, headers) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (headers) {
      for (const key of Object.keys(headers)) res.setHeader(key, headers[key]);
    }
    res.end(JSON.stringify(body));
  }

  async function handleSubmit(req, res) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err && err.code === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { ok: false, reason: 'payload too large' });
      }
      return sendJson(res, 400, { ok: false, reason: 'invalid request body' });
    }

    if (!body || typeof body !== 'object') {
      return sendJson(res, 400, { ok: false, reason: 'invalid request body' });
    }

    const { message, token, hp } = body;

    // Honeypot trip: respond as if successful so bots can't distinguish
    // a dropped submission from a real one.
    if (isHoneypotTripped(hp)) {
      return sendJson(res, 200, { ok: true });
    }

    const consumedToken = tokens.consume(token);
    if (!consumedToken) {
      return sendJson(res, 400, { ok: false, reason: 'invalid or expired token' });
    }

    const ipHash = hashIp(getClientIp(req), ipSalt);
    const { limited, retryAfter } = rateLimiter.check(ipHash);
    if (limited) {
      return sendJson(res, 429, { ok: false, reason: 'too many submissions' }, { 'Retry-After': String(retryAfter) });
    }

    const sanitized = sanitizeMessage(message, config.maxLength);
    if (!sanitized) {
      return sendJson(res, 400, { ok: false, reason: 'message is empty' });
    }

    const entry = {
      message: sanitized,
      url: consumedToken.url || '',
      timestamp: Date.now(),
      ipHash
    };

    try {
      await config.storage.save(entry);
    } catch (err) {
      return sendJson(res, 500, { ok: false, reason: 'failed to save submission' });
    }

    if (typeof config.onSubmit === 'function') {
      Promise.resolve(config.onSubmit(entry)).catch(() => {});
    }

    return sendJson(res, 200, { ok: true });
  }

  return { config, handleNotFound, handleSubmit, renderNotFoundPage };
}

/**
 * Express middleware factory. Register it last, after all routes — any
 * request that reaches it is treated as a 404.
 */
function wdye(options = {}) {
  return expressAdapter(createWdye(options));
}

wdye.fileStorage = fileStorage;
wdye.createWdye = createWdye;

module.exports = wdye;
