'use strict';

/**
 * Wraps a core wdye instance as an Express middleware. Express request/response
 * objects are a superset of Node's http.IncomingMessage/ServerResponse, so the
 * core handlers work as-is — this just routes between the submission endpoint
 * and the 404 page based on method + path.
 */
function expressAdapter(instance) {
  return function wdyeMiddleware(req, res, next) {
    if (req.method === 'POST' && req.path === instance.config.submitEndpoint) {
      instance.handleSubmit(req, res).catch(next);
      return;
    }
    instance.handleNotFound(req, res);
  };
}

module.exports = expressAdapter;
