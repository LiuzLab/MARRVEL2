const mongoose = require('mongoose');

// One document per API request (web UI, MCP, or direct API use).
// No raw IPs or query payloads are stored; see utils/usage-logger.js.
const RAW_TTL_SECONDS = 60 * 60 * 24 * 395; // ~13 months; rollups are kept forever

const usageEventSchema = mongoose.Schema({
  ts: { type: Date, default: Date.now, index: { expires: RAW_TTL_SECONDS } },
  client: { type: String, enum: ['web', 'mcp', 'api'], index: true },
  clientVersion: String,
  endpoint: { type: String, index: true },
  method: String,
  status: Number,
  latencyMs: Number,
  responseBytes: Number,
  ipHash: String,
  country: String,
  userAgent: String,
  operationName: String, // GraphQL operation name only
}, { collection: 'UsageEvents', versionKey: false });

module.exports = mongoose.model('UsageEvents', usageEventSchema);
