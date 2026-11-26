// POST /api/score {name, correct, seconds}
// ずごマニアクイズ: 1 game = 10 questions drawn at random from 30.
// Score for ranking = correct * 100000 - seconds (faster wins ties).
// Storage (all keys prefixed "zq:" so they never mix with zt:/zc:):
//  - zq:ranking (zset) + zq:details (hash): lifetime best run per player
//  - zq:runs (hash name -> JSON list): the player's best-5 runs
const { redisCmd, redisConfig } = require('./_redis');

const RANK_KEY = 'zq:ranking';
const DETAIL_KEY = 'zq:details';
const RUNS_KEY = 'zq:runs';
const BOARD_CAP = 250; // keep at most the top 250 players on the board

function cleanName(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
}
function titleFor(correct) {
  if (correct >= 10) return 'ずごマスター';
  if (correct >= 8) return 'ずご博士';
  if (correct >= 6) return 'よくない大人';
  if (correct >= 4) return 'ずご見習い';
  return 'ずごに遊ばれた';
}

async function trimBoard() {
  const total = Number(await redisCmd(['ZCARD', RANK_KEY]));
  if (!Number.isFinite(total) || total <= BOARD_CAP) return;
  const excess = total - BOARD_CAP;
  const dropped = await redisCmd(['ZRANGE', RANK_KEY, 0, excess - 1]);
  await redisCmd(['ZREMRANGEBYRANK', RANK_KEY, 0, excess - 1]);
  for (const nm of dropped || []) {
    await redisCmd(['HDEL', DETAIL_KEY, nm]);
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }
  if (!redisConfig()) {
    res.status(503).json({ ok: false, error: 'ranking_not_ready' });
    return;
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  body = body || {};
  const name = cleanName(body.name);
  const correct = Number(body.correct);
  const seconds = Number(body.seconds);
  if (!name || !Number.isInteger(correct) || correct < 0 || correct > 10
      || !Number.isFinite(seconds) || seconds < 0 || seconds > 3600) {
    res.status(400).json({ ok: false, error: 'bad_request' });
    return;
  }
  try {
    const now = Date.now();
    const sec = Math.round(seconds);
    const score = correct * 100000 - Math.min(sec, 99999);
    const run = { correct, seconds: sec, title: titleFor(correct), score, ts: now };
    // personal best-5 runs
    let runs = [];
    const raw = await redisCmd(['HGET', RUNS_KEY, name]);
    if (raw) { try { runs = JSON.parse(raw); } catch (e) { runs = []; } }
    if (!Array.isArray(runs)) runs = [];
    runs.push(run);
    runs.sort((a, b) => b.score - a.score);
    runs = runs.slice(0, 5);
    await redisCmd(['HSET', RUNS_KEY, name, JSON.stringify(runs)]);
    // lifetime board = best run only
    const best = runs[0];
    const prev = await redisCmd(['ZSCORE', RANK_KEY, name]);
    const prevScore = prev === null ? -1 : Number(prev);
    const updated = best.score > prevScore;
    if (updated) {
      await redisCmd(['ZADD', RANK_KEY, best.score, name]);
      await redisCmd(['HSET', DETAIL_KEY, name, JSON.stringify(best)]);
      await trimBoard();
    }
    const rankIdx = await redisCmd(['ZREVRANK', RANK_KEY, name]);
    const total = await redisCmd(['ZCARD', RANK_KEY]);
    res.status(200).json({
      ok: true,
      updated,
      rank: rankIdx === null ? null : rankIdx + 1,
      total,
      myRuns: runs,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
