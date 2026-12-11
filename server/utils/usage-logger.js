/**
 * Express middleware that records one usage event per API request.
 *
 * Privacy: raw IPs, query strings, request bodies and path parameters (gene
 * symbols, variants) are never stored. The IP is HMAC-hashed with a secret
 * salt that rotates monthly, so unique users can be counted within a month
 * but not tracked across months.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const UsageEvent = require('../models/usage-event.model');

let geo = null;
try {
  geo = require('geoip-lite'); // optional: `npm i geoip-lite` to record country
} catch {
  geo = null;
}

const enabled = process.env.USAGE_LOGGING !== 'false';
let salt = process.env.USAGE_LOG_SALT;
if (!salt) {
  salt = crypto.randomBytes(32).toString('hex');
  console.warn('USAGE_LOG_SALT not set: using a random salt, so unique-user counts reset on restart');
}

const monthKey = () => new Date().toISOString().slice(0, 7);
const hashIp = (ip) => crypto.createHmac('sha256', salt).update(`${monthKey()}|${ip}`).digest('hex').slice(0, 24);

function classify(req) {
  const ua = req.get('user-agent') || '';
  const header = (req.get('x-marrvel-client') || '').toLowerCase();
  const mcp = /marrvel-mcp\/?([\w.-]*)/i.exec(ua);
  if (header === 'mcp' || mcp) return { client: 'mcp', clientVersion: mcp ? mcp[1] : undefined };
  if (header === 'web') return { client: 'web' };
  const origin = req.get('origin') || req.get('referer') || '';
  if (/^https?:\/\/([\w-]+\.)*marrvel\.org/i.test(origin) && /mozilla/i.test(ua)) return { client: 'web' };
  return { client: 'api' };
}

function endpointOf(req) {
  if (req.baseUrl.startsWith('/graphql') || req.originalUrl.startsWith('/graphql')) return '/graphql';
  // Route template (e.g. /data/gene/entrezId/:entrezId), never the concrete values
  return req.route ? `${req.baseUrl}${req.route.path}` : '(unmatched)';
}

module.exports = function usageLogger(req, res, next) {
  const tracked = req.originalUrl.startsWith('/data') || req.originalUrl.startsWith('/graphql');
  if (!enabled || !tracked || req.method === 'OPTIONS') return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (mongoose.connection.readyState !== 1) return;
    try {
      const ip = req.ip || req.socket.remoteAddress || '';
      const event = {
        ts: new Date(),
        ...classify(req),
        endpoint: endpointOf(req),
        method: req.method,
        status: res.statusCode,
        latencyMs: Number((process.hrtime.bigint() - start) / 1000000n),
        responseBytes: Number(res.get('content-length')) || undefined,
        ipHash: ip ? hashIp(ip) : undefined,
        country: (geo && geo.lookup(ip) && geo.lookup(ip).country) || undefined,
        userAgent: (req.get('user-agent') || '').slice(0, 200),
      };
      if (event.endpoint === '/graphql' && req.body && typeof req.body.operationName === 'string') {
        event.operationName = req.body.operationName.slice(0, 100);
      }
      UsageEvent.create(event).catch((err) => console.error('usage log failed:', err.message));
    } catch (err) {
      console.error('usage log failed:', err.message);
    }
  });
  return next();
};
