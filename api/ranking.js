// GET /api/ranking?name=<optional>
// -> {ok, total, entries (lifetime overall TOP10), me:{rank,best,myRuns} | null}
const { redisCmd, redisConfig, presentEnvNames } = require('./_redis');

const RANK_KEY = 'zq:ranking';
const DETAIL_KEY = 'zq:details';
const RUNS_KEY = 'zq:runs';

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (!redisConfig()) {
    res.status(503).json({ ok: false, error: 'ranking_not_ready', envNames: presentEnvNames() });
    return;
  }
  try {
    const total = await redisCmd(['ZCARD', RANK_KEY]);
    const flat = await redisCmd(['ZREVRANGE', RANK_KEY, 0, 9, 'WITHSCORES']);
    const entries = [];
    for (let i = 0; i < flat.length; i += 2) {
      const name = flat[i];
      let detail = {};
      const raw = await redisCmd(['HGET', DETAIL_KEY, name]);
      if (raw) { try { detail = JSON.parse(raw); } catch (e) { detail = {}; } }
      entries.push({
        rank: entries.length + 1,
        name,
        correct: detail.correct ?? null,
        seconds: detail.seconds ?? null,
        title: detail.title || '',
        ts: detail.ts || null,
      });
    }
    let me = null;
    const myName = typeof req.query?.name === 'string' ? req.query.name.trim().slice(0, 24) : '';
    if (myName) {
      let myRuns = [];
      const rawRuns = await redisCmd(['HGET', RUNS_KEY, myName]);
      if (rawRuns) { try { myRuns = JSON.parse(rawRuns); } catch (e) { myRuns = []; } }
      if (!Array.isArray(myRuns)) myRuns = [];
      const myBest = await redisCmd(['ZSCORE', RANK_KEY, myName]);
      if (myBest !== null) {
        const rankIdx = await redisCmd(['ZREVRANK', RANK_KEY, myName]);
        me = { name: myName, rank: rankIdx === null ? null : rankIdx + 1, myRuns };
      } else if (myRuns.length) {
        me = { name: myName, rank: null, myRuns };
      }
    }
    res.status(200).json({ ok: true, total, entries, me });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
