'use strict';
// @stage tested
// @stage-note Makes a rejected async handler reach the final error handler (cb-api, 6 Dec 2026).
/*
 * lib/async-routes.js — an async handler that rejects reaches the one final error handler instead of hanging the request
 * OWNER     cb-api
 * RISK      security
 * OWNS      the one wrapper of Express 4's Layer.handle_request: a handler (route or middleware) that returns a rejected promise calls next(err), so the answer is the
 *           problem+json 500 INTERNAL with a request id and the real error in the log only. Express 4 ignores a returned promise, so before this the request hung.
 * CALLED BY server.js (once, before the routers are built)
 * FLOW      Layer.handle_request ──▶ handler(req, res, next) ──▶ returned promise rejects ──▶ answered already? log only : next(err) ──▶ server.js final handler ──▶ fromError
 * CARD      28-platform-and-operations/api-standard
 */
const Layer = require('express/lib/router/layer');
const log = require('./logger');

/** the replacement of Layer.prototype.handle_request: same as Express 4's, plus the rejection of a returned promise */
function handleRequest(req, res, next) {
  const handler = this.handle;
  if (handler.length > 3) return next(); /* an error handler is not a request handler */
  try {
    const returned = handler(req, res, next);
    if (returned && typeof returned.then === 'function') {
      returned.then(undefined, (failure) => {
        if (res.headersSent) return log.warn('async handler rejected after it answered', { err: failure && failure.message, id: req.id, path: req.path });
        return next(failure);
      });
    }
  } catch (failure) {
    next(failure);
  }
}

/** install once; true when it installed now */
function install() {
  if (Layer.prototype.handle_request === handleRequest) return false;
  Layer.prototype.handle_request = handleRequest;
  return true;
}

module.exports = { install, handleRequest };
