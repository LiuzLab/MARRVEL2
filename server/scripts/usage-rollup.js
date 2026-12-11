/**
 * Builds permanent rollups from raw UsageEvents and optionally prints a CSV.
 *
 *   node --env-file=.env scripts/usage-rollup.js                 # roll up last 3 days + this/last month
 *   node --env-file=.env scripts/usage-rollup.js --days 400      # backfill
 *   node --env-file=.env scripts/usage-rollup.js --csv monthly   # print UsageMonthly as CSV
 *   node --env-file=.env scripts/usage-rollup.js --csv daily
 *
 * Collections written: UsageDaily (day, client, endpoint) and
 * UsageMonthly (month, client) incl. unique users and country counts.
 */
const mongoose = require('mongoose');
const config = require('../config');
require('../models/usage-event.model');

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(name) ? args[args.indexOf(name) + 1] : def);
const events = () => mongoose.connection.collection('UsageEvents');
const daily = () => mongoose.connection.collection('UsageDaily');
const monthly = () => mongoose.connection.collection('UsageMonthly');

async function rollupDaily(days) {
  const since = new Date(Date.now() - days * 86400000);
  since.setUTCHours(0, 0, 0, 0);
  const rows = await events().aggregate([
    { $match: { ts: { $gte: since } } },
    { $group: {
      _id: {
        day: { $dateToString: { format: '%Y-%m-%d', date: '$ts' } },
        client: '$client', endpoint: '$endpoint',
      },
      requests: { $sum: 1 },
      errors: { $sum: { $cond: [{ $gte: ['$status', 400] }, 1, 0] } },
      latencyMsSum: { $sum: '$latencyMs' },
      bytes: { $sum: { $ifNull: ['$responseBytes', 0] } },
      users: { $addToSet: '$ipHash' },
    } },
  ]).toArray();
  for (const r of rows) {
    await daily().updateOne({ _id: r._id }, { $set: {
      requests: r.requests, errors: r.errors, latencyMsSum: r.latencyMsSum,
      bytes: r.bytes, uniqueUsers: r.users.filter(Boolean).length,
    } }, { upsert: true });
  }
  return rows.length;
}

async function rollupMonthly(days) {
  const since = new Date(Date.now() - days * 86400000);
  since.setUTCDate(1);
  since.setUTCHours(0, 0, 0, 0);
  const rows = await events().aggregate([
    { $match: { ts: { $gte: since } } },
    { $group: {
      _id: { month: { $dateToString: { format: '%Y-%m', date: '$ts' } }, client: '$client' },
      requests: { $sum: 1 },
      users: { $addToSet: '$ipHash' },
      countries: { $addToSet: '$country' },
    } },
  ]).toArray();
  for (const r of rows) {
    await monthly().updateOne({ _id: r._id }, { $set: {
      requests: r.requests,
      uniqueUsers: r.users.filter(Boolean).length,
      countries: r.countries.filter(Boolean).sort(),
      countryCount: r.countries.filter(Boolean).length,
    } }, { upsert: true });
  }
  return rows.length;
}

async function csv(kind) {
  const rows = await (kind === 'daily' ? daily() : monthly()).find().sort({ _id: 1 }).toArray();
  const cols = kind === 'daily'
    ? ['day', 'client', 'endpoint', 'requests', 'errors', 'uniqueUsers', 'latencyMsSum', 'bytes']
    : ['month', 'client', 'requests', 'uniqueUsers', 'countryCount'];
  console.log(cols.join(','));
  rows.forEach((r) => console.log(cols.map((c) => JSON.stringify(r._id[c] ?? r[c] ?? '')).join(',')));
}

(async () => {
  await mongoose.connect(`${config.mongo.url}?authSource=admin`, {
    dbName: config.mongo.database, user: config.mongo.username, pass: config.mongo.password,
    useNewUrlParser: true, useUnifiedTopology: true,
  });
  if (opt('--csv')) await csv(opt('--csv'));
  else {
    const days = Number(opt('--days', 3));
    console.error(`daily rows: ${await rollupDaily(days)}, monthly rows: ${await rollupMonthly(Math.max(days, 62))}`);
  }
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exitCode = 1; });
