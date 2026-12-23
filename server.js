'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const WORDS = require('./words');

const MAX_PLAYERS = 12, MAX_ROOMS = 2000, ANSWER_SEC = 40;
const SEC = 1000, MIN = 60 * SEC;
const TIMERS = [0, 30, 60, 90];
const ANSWERS = ['yes', 'no', 'hmm'];
const rooms = new Map();
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

const pick = (a) => a[crypto.randomInt(a.length)];
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clean = (s, n) => [...String(s ?? '').normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, n).join('');
const norm = (s) => String(s).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
class Bad extends Error {}
const need = (ok, msg) => { if (!ok) throw new Bad(msg); };

function newRoom() {
  need(rooms.size < MAX_ROOMS, '지금은 방이 너무 많아요. 잠시 뒤에 다시 해 주세요.');
  let code; do code = String(crypto.randomInt(10000, 100000)); while (rooms.has(code));
  const r = { code, players: [], host: null, phase: 'lobby', topic: null, settings: { mode: 'auto', same: true, cats: Object.keys(WORDS), timer: 0 },
    order: [], turn: null, turnNo: 0, question: null, lastWrong: null, deadline: 0, writing: {}, log: [], logId: 0, used: new Set(), round: 0, touched: Date.now() };
  rooms.set(code, r); return r;
}
function addPlayer(r, name) {
  name = clean(name, 8);
  need(name, '닉네임을 입력해 주세요.');
  need(r.players.length < MAX_PLAYERS, `방이 꽉 찼어요. (최대 ${MAX_PLAYERS}명)`);
  need(!r.players.some((p) => p.name === name), '이미 있는 닉네임이에요. 다른 이름을 써 주세요.');
  const looks = new Set(r.players.map((p) => p.look));
  let look = 0; while (looks.has(look)) look++;
  const p = { id: crypto.randomBytes(5).toString('hex'), token: crypto.randomBytes(18).toString('hex'), name, look, streams: new Set(), seen: Date.now(), playing: false, word: null, rank: 0, gaveUp: false };
  r.players.push(p); r.host ??= p.id;
  log(r, 'sys', { text: `${name} 님이 들어왔어요` });
  return p;
}
const get = (r, id) => r.players.find((p) => p.id === id);
const online = (p) => p.streams.size > 0 || Date.now() - p.seen < 6 * SEC;
const active = (r) => r.order.map((id) => get(r, id)).filter((p) => p && p.playing && !p.rank && !p.gaveUp);
function log(r, type, o) { r.log.push({ id: ++r.logId, type, ...o }); if (r.log.length > 300) r.log.shift(); }

function randomWord(r) {
  const now = new Set(r.players.map((p) => p.word));
  const all = (r.topic ? [r.topic] : r.settings.cats).flatMap((c) => WORDS[c]).filter((x) => !now.has(x));
  let left = all.filter((x) => !r.used.has(x));
  if (!left.length) { all.forEach((x) => r.used.delete(x)); left = all; }
  const x = pick(left); r.used.add(x); return x;
}
function start(r) {
  const now = r.players.filter(online);
  need(now.length >= 2, '두 명 이상 모여야 시작할 수 있어요.');
  for (const p of r.players) Object.assign(p, { playing: now.includes(p), word: null, rank: 0, gaveUp: false });
  Object.assign(r, { order: shuffle(now.map((p) => p.id)), log: [], question: null, lastWrong: null, writing: {}, turn: null, deadline: 0 });
  r.round++;
  const cats = r.settings.cats, fresh = cats.filter((c) => c !== r.topic); // 같은 주제가 연달아 나오지 않게
  r.topic = r.settings.same ? pick(fresh.length ? fresh : cats) : null;
  if (r.settings.mode === 'write') {
    r.phase = 'writing';
    const c = shuffle(r.order); c.forEach((id, i) => { r.writing[id] = c[(i + 1) % c.length]; });
  } else { now.forEach((p) => { p.word = randomWord(r); }); play(r); }
}
function play(r) { r.phase = 'playing'; r.writing = {}; log(r, 'sys', { text: '게임 시작!' }); setTurn(r, r.order.find((id) => get(r, id))); }
function checkWriting(r) {
  const ps = r.order.map((id) => get(r, id)).filter(Boolean);
  if (ps.length < 2) return finish(r);
  if (ps.every((p) => p.word)) play(r);
}
function setTurn(r, id) { r.turn = id; r.turnNo++; r.question = null; r.deadline = r.settings.timer ? Date.now() + r.settings.timer * SEC : 0; r.turnAt = Date.now(); }
function advance(r) {
  const left = active(r);
  if (left.length < 2) return finish(r);
  const n = r.order.length, i = r.order.indexOf(r.turn);
  for (let k = 1; k <= n; k++) { const id = r.order[(i + k) % n]; if (left.some((p) => p.id === id)) return setTurn(r, id); }
}
function finish(r) { Object.assign(r, { phase: 'result', turn: null, question: null, lastWrong: null, deadline: 0, writing: {} }); }
function closeQuestion(r) {
  const q = r.question; if (!q) return;
  log(r, 'q', { by: q.by, name: get(r, q.by)?.name ?? '', text: q.text, answers: count(q),
    replies: Object.entries(q.answers).filter(([, x]) => x.text).map(([id, x]) => ({ name: get(r, id)?.name ?? '', text: x.text })) });
  r.question = null; advance(r);
}
const count = (q) => Object.fromEntries(ANSWERS.map((a) => [a, Object.values(q.answers).filter((x) => x.a === a).length]));
const voters = (r) => r.players.filter((p) => p.playing && p.id !== r.question?.by && online(p));
function checkVotes(r) { if (r.question && Object.keys(r.question.answers).length && voters(r).every((p) => r.question.answers[p.id])) closeQuestion(r); }
function solve(r, p) {
  p.rank = r.players.filter((x) => x.rank).length + 1;
  log(r, 'right', { by: p.id, name: p.name, text: p.word, rank: p.rank });
}
function remove(r, p, why) {
  const wasTurn = r.turn === p.id;
  r.players = r.players.filter((x) => x !== p);
  for (const s of p.streams) { s.write('event: gone\ndata: {}\n\n'); s.end(); }
  log(r, 'sys', { text: `${p.name} 님이 ${why}` });
  if (!r.players.length) { rooms.delete(r.code); return; }
  if (r.host === p.id) r.host = (r.players.find(online) ?? r.players[0]).id;
  if (r.lastWrong?.by === p.id) r.lastWrong = null;
  if (r.phase === 'writing') {
    const t = get(r, r.writing[p.id]); if (t && !t.word) t.word = randomWord(r);
    delete r.writing[p.id]; checkWriting(r);
  } else if (r.phase === 'playing') {
    if (wasTurn || active(r).length < 2) advance(r); else checkVotes(r);
  }
}

const actions = {
  settings(r, p, b) {
    need(p.id === r.host && ['lobby', 'result'].includes(r.phase), '방장만 바꿀 수 있어요.');
    const s = r.settings;
    if (['auto', 'write'].includes(b.mode)) s.mode = b.mode;
    if (typeof b.same === 'boolean') s.same = b.same;
    if (TIMERS.includes(b.timer)) s.timer = b.timer;
    if (Array.isArray(b.cats)) { const c = Object.keys(WORDS).filter((x) => b.cats.includes(x)); need(c.length, '주제를 하나 이상 골라 주세요.'); s.cats = c; }
  },
  start(r, p) { need(p.id === r.host, '방장만 시작할 수 있어요.'); need(['lobby', 'result'].includes(r.phase), '이미 게임 중이에요.'); start(r); },
  write(r, p, b) {
    const t = r.phase === 'writing' && get(r, r.writing[p.id]); need(t, '지금은 쓸 수 없어요.');
    const word = clean(b.text, 14); need(norm(word), '제시어를 입력해 주세요.');
    t.word = word; checkWriting(r);
  },
  fill(r, p) {
    need(p.id === r.host && r.phase === 'writing', '방장만 할 수 있어요.');
    for (const id of r.order) { const x = get(r, id); if (x && !x.word) x.word = randomWord(r); }
    checkWriting(r);
  },
  ask(r, p, b) {
    need(r.turn === p.id && !r.question, '내 차례에만 질문할 수 있어요.');
    const text = clean(b.text, 80); need(text, '질문을 입력해 주세요.');
    r.lastWrong = null; r.question = { by: p.id, text, answers: {} };
    if (r.settings.timer) r.deadline = Date.now() + ANSWER_SEC * SEC;
    r.turnAt = Date.now();
  },
  answer(r, p, b) {
    need(r.question && b.turnNo === r.turnNo && p.playing && r.question.by !== p.id, '이미 지나간 질문이에요.');
    if (ANSWERS.includes(b.a)) r.question.answers[p.id] = { a: b.a };
    else {
      const text = clean(b.text, 40), n = norm(text), secret = norm(get(r, r.question.by).word);
      need(text, '답을 입력해 주세요.');
      // 한 글자 제시어(소, 달 등)는 다른 말에 흔히 섞이므로 똑같을 때만 막는다.
      need(secret.length > 1 ? !n.includes(secret) : n !== secret, '답에 제시어가 들어 있어요! 다르게 써 주세요.');
      r.question.answers[p.id] = { text };
    }
     checkVotes(r);
  },
  guess(r, p, b) {
    need(r.turn === p.id && !r.question, '내 차례에만 정답을 말할 수 있어요.');
    const text = clean(b.text, 20); need(norm(text), '정답을 입력해 주세요.');
    if (norm(text) === norm(p.word)) { r.lastWrong = null; solve(r, p); }
    else { log(r, 'wrong', { by: p.id, name: p.name, text }); r.lastWrong = { by: p.id, text, logId: r.logId }; }
    advance(r);
  },
  accept(r, p, b) {
    const w = r.lastWrong; need(r.phase === 'playing' && w && w.logId === b.logId && w.by !== p.id && p.playing, '이미 지나간 답이에요.');
    const t = get(r, w.by); r.lastWrong = null; solve(r, t);
    if (r.turn === t.id || active(r).length < 2) advance(r);
  },
  next(r, p, b) {
    need(r.phase === 'playing' && b.turnNo === r.turnNo && (r.turn === p.id || r.host === p.id), '지금은 넘길 수 없어요.');
    if (r.question) closeQuestion(r); else { r.lastWrong = null; advance(r); }
  },
  giveup(r, p) {
    need(r.phase === 'playing' && p.playing && !p.rank && !p.gaveUp, '지금은 포기할 수 없어요.');
    p.gaveUp = true; log(r, 'sys', { text: `${p.name} 님이 포기했어요` });
    if (r.turn === p.id || active(r).length < 2) advance(r);
  },
  chat(r, p, b) { const text = clean(b.text, 100); need(text, '내용을 입력해 주세요.'); log(r, 'chat', { by: p.id, name: p.name, text }); },
  end(r, p) { need(p.id === r.host && ['playing', 'writing'].includes(r.phase), '방장만 끝낼 수 있어요.'); finish(r); },
  kick(r, p, b) { const t = get(r, b.id); need(p.id === r.host && t && t !== p, '방장만 내보낼 수 있어요.'); remove(r, t, '방에서 나갔어요'); },
  leave(r, p) { remove(r, p, '나갔어요'); },
};

// 자기 제시어는 맞히거나 포기하거나 게임이 끝나기 전에는 절대 보내지 않는다.
function view(r, me) {
  const over = r.phase === 'result';
  const q = r.question;
  const target = get(r, r.writing[me.id]);
  return {
    code: r.code, me: me.id, host: r.host, phase: r.phase, settings: r.settings, allCats: Object.keys(WORDS), round: r.round, topic: r.phase === 'lobby' ? null : r.topic,
    turn: r.turn, turnNo: r.turnNo, left: r.deadline ? Math.max(0, r.deadline - Date.now()) : null,
    players: r.players.map((p) => ({
      id: p.id, name: p.name, look: p.look, online: online(p), playing: p.playing, rank: p.rank, gaveUp: p.gaveUp, hasWord: !!p.word,
      word: over || p.rank || p.gaveUp || (r.phase === 'playing' && p.id !== me.id) ? p.word : null,
    })),
    write: target ? { id: target.id, name: target.name, word: target.word } : null,
    question: q ? { by: q.by, text: q.text, mine: q.answers[me.id] ?? null, answered: Object.keys(q.answers).length, total: voters(r).length } : null,
    lastWrong: r.lastWrong, log: r.log.slice(-120),
  };
}
function broadcast(r) {
  for (const p of r.players) if (p.streams.size) { const m = `data: ${JSON.stringify(view(r, p))}\n\n`; for (const s of p.streams) s.write(m); }
}

function tick() {
  const now = Date.now();
  for (const r of [...rooms.values()]) {
    let dirty = false;
    if (now - r.touched > 3 * 60 * MIN) { for (const p of r.players) for (const s of p.streams) s.end(); rooms.delete(r.code); continue; }
    for (const p of [...r.players]) {
      const on = online(p);
      if (on !== p.was) { p.was = on; dirty = true; }
      const limit = ['lobby', 'result'].includes(r.phase) ? 5 * MIN : 15 * MIN;
      if (!on && now - p.seen > limit) { remove(r, p, '연결이 끊겨 나갔어요'); dirty = true; }
    }
    if (!rooms.has(r.code)) continue;
    const h = get(r, r.host);
    if (!online(h) && now - h.seen > MIN) { const n = r.players.find(online); if (n) { r.host = n.id; log(r, 'sys', { text: `이제 ${n.name} 님이 방장이에요` }); dirty = true; } }
    if (r.phase === 'playing') {
      const t = r.turn;
      if (r.deadline && now >= r.deadline) {
        if (r.question) closeQuestion(r); else { log(r, 'sys', { text: `시간 초과! ${get(r, t).name} 님 차례가 넘어갔어요` }); r.lastWrong = null; advance(r); }
        dirty = true;
      } else if (r.question) { const no = r.turnNo; checkVotes(r); if (r.turnNo !== no || r.phase !== 'playing') dirty = true; }
      else if (!online(get(r, t)) && now - Math.max(get(r, t).seen, r.turnAt) > 20 * SEC && active(r).some((p) => p.id !== t && online(p))) {
        log(r, 'sys', { text: `${get(r, t).name} 님이 자리를 비워 차례를 넘겼어요` }); advance(r); dirty = true;
      }
    }
    if (dirty) broadcast(r);
  }
}

const readBody = (req) => new Promise((ok, no) => {
  let n = 0; const c = [];
  req.on('data', (d) => { n += d.length; if (n > 8192) { no(new Bad('내용이 너무 길어요.')); req.destroy(); } else c.push(d); });
  req.on('end', () => { try { const b = JSON.parse(Buffer.concat(c).toString() || '{}'); need(b && typeof b === 'object', '잘못된 요청이에요.'); ok(b); } catch { no(new Bad('잘못된 요청이에요.')); } });
  req.on('error', no);
});
function auth(code, token) {
  const r = rooms.get(String(code)), p = r?.players.find((x) => x.token === token);
  if (!p) { const e = new Bad('방이 없어졌거나 방에서 나왔어요.'); e.status = 410; throw e; }
  return [r, p];
}
const server = http.createServer(async (req, res) => {
  const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }); return res.end(PAGE); }
    if (req.method === 'GET' && u.pathname === '/healthz') return json(200, { ok: true });
    if (req.method === 'GET' && u.pathname === '/events') {
      const [r, p] = auth(u.searchParams.get('room'), u.searchParams.get('token'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
      p.streams.add(res); p.seen = Date.now(); p.was = true;
      const beat = setInterval(() => res.write('event: beat\ndata: {}\n\n'), 15 * SEC);
      res.on('close', () => { clearInterval(beat); p.streams.delete(res); p.seen = Date.now(); });
      return broadcast(r);
    }
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      const b = await readBody(req), name = u.pathname.slice(5);
      if (name === 'create' || name === 'join') {
        need(clean(b.name, 8), '닉네임을 입력해 주세요.');
        const r = name === 'create' ? newRoom() : rooms.get(String(b.room ?? '').trim());
        need(r, '그런 방이 없어요. 방 번호를 확인해 주세요.');
        const p = addPlayer(r, b.name); r.touched = Date.now(); broadcast(r);
        return json(200, { room: r.code, token: p.token });
      }
      const [r, p] = auth(b.room, b.token);
      if (name === 'ping') return json(200, {}); // 무료 호스팅이 게임 중에 잠들지 않게 하는 신호
      need(Object.hasOwn(actions, name), '없는 기능이에요.');
      actions[name](r, p, b); r.touched = Date.now(); broadcast(r);
      return json(200, {});
    }
    json(404, { error: '없는 주소예요.' });
  } catch (e) {
    if (!(e instanceof Bad)) console.error(e);
    if (!res.headersSent && !res.destroyed) json(e.status ?? (e instanceof Bad ? 400 : 500), { error: e instanceof Bad ? e.message : '서버에 문제가 생겼어요.' });
  }
});
setInterval(tick, SEC).unref();
if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log(`http://localhost:${server.address().port}`));
module.exports = { server, rooms };
