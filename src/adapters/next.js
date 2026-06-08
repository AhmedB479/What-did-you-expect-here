'use strict';

const React = require('react');
const wdye = require('../index');
const { createWdye } = wdye;
const { isPayloadTooLarge, MAX_PAYLOAD_BYTES } = require('../security');

// Next.js can load this module independently for the not-found/404 page and
// for the submission route. They must share one instance so the CSRF token
// store and rate limiter stay consistent — hence a process-wide singleton,
// built from whatever options are passed on first use.
let instance = null;
function getInstance(options) {
  if (!instance) instance = createWdye(options);
  return instance;
}

// Renders the self-contained page inside an iframe. The page is a full HTML
// document (its own <html>/<head>/<body> with inlined styles and scripts), so
// embedding it directly in the React tree would conflict with React's own
// document. An isolated iframe document keeps it self-contained with zero
// hydration concerns, exactly as it behaves under Express.
function PageFrame({ html }) {
  return React.createElement('iframe', {
    title: '404',
    srcDoc: html,
    style: { border: 0, width: '100vw', height: '100vh', display: 'block' }
  });
}

// App Router's not-found page isn't given the request URL directly. Next sets
// an internal `x-invoke-path` header on the underlying request that — while
// undocumented — reflects the path that triggered the not-found render. We
// fall back to an empty URL (the page renders fine without one) if it's
// absent. For a guaranteed-accurate URL, set a custom header in middleware
// and read it here instead.
async function resolveAppRouterUrl() {
  try {
    const { headers } = require('next/headers');
    const list = await headers();
    return list.get('x-invoke-path') || '';
  } catch {
    return '';
  }
}

/**
 * Default export for `app/not-found.js` (App Router).
 */
function nextHandler(options = {}) {
  const wdyeInstance = getInstance(options);

  return async function NotFound() {
    const url = await resolveAppRouterUrl();
    const html = wdyeInstance.renderNotFoundPage(url);
    return React.createElement(PageFrame, { html });
  };
}

/**
 * Default export for `pages/404.js` (Pages Router). Receives the request URL
 * via getServerSideProps so the page reflects the actual path that 404'd.
 */
function pagesHandler(options = {}) {
  const wdyeInstance = getInstance(options);

  function NotFoundPage({ html }) {
    return React.createElement(PageFrame, { html });
  }

  NotFoundPage.getInitialProps = async (ctx) => {
    const url = (ctx.asPath || (ctx.req && ctx.req.url) || '');
    return { html: wdyeInstance.renderNotFoundPage(url) };
  };

  return NotFoundPage;
}

/**
 * Converts a Fetch API Request (App Router route handlers) into the
 * minimal Node-request-like shape `handleSubmit` expects, pre-reading and
 * parsing the JSON body so no streaming is needed.
 */
async function toNodeLikeRequest(request) {
  const headerEntries = {};
  request.headers.forEach((value, key) => { headerEntries[key] = value; });

  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_PAYLOAD_BYTES) {
    return { headers: headerEntries, url: request.url, body: { __wdyeTooLarge: true } };
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return { headers: headerEntries, url: request.url, body: null };
  }

  if (isPayloadTooLarge(raw)) {
    return { headers: headerEntries, url: request.url, body: { __wdyeTooLarge: true } };
  }

  let body = null;
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }

  return { headers: headerEntries, url: request.url, body };
}

function createResponseCollector() {
  const state = { status: 200, headers: {} };
  let chunk = '';
  const res = {
    get statusCode() { return state.status; },
    set statusCode(value) { state.status = value; },
    setHeader(key, value) { state.headers[key] = value; },
    end(data) { chunk = data || ''; }
  };
  return {
    res,
    toResponse: () => new Response(chunk, { status: state.status, headers: state.headers })
  };
}

/**
 * POST handler for the submission route in App Router. Wire it up at the
 * configured `submitEndpoint` path, e.g. `app/_wdye/submit/route.js`:
 *
 *   export const POST = nextHandler.submitRoute(options);
 */
function createSubmitRoute(options = {}) {
  const wdyeInstance = getInstance(options);

  return async function POST(request) {
    const nodeLikeReq = await toNodeLikeRequest(request);
    if (nodeLikeReq.body && nodeLikeReq.body.__wdyeTooLarge) {
      return new Response(JSON.stringify({ ok: false, reason: 'payload too large' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    const { res, toResponse } = createResponseCollector();
    await wdyeInstance.handleSubmit(nodeLikeReq, res);
    return toResponse();
  };
}

/**
 * Handler for the submission route in Pages Router. Wire it up at the
 * configured `submitEndpoint` path under `pages/api`, e.g.
 * `pages/api/_wdye/submit.js`:
 *
 *   export default pagesHandler.submitRoute(options);
 *
 * Pages API routes already provide Node-compatible req/res objects, so this
 * delegates straight to the core handler.
 */
function createSubmitApiRoute(options = {}) {
  const wdyeInstance = getInstance(options);
  return function handler(req, res) {
    return wdyeInstance.handleSubmit(req, res);
  };
}

nextHandler.submitRoute = createSubmitRoute;
pagesHandler.submitRoute = createSubmitApiRoute;

module.exports = { nextHandler, pagesHandler };
