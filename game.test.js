const test = require('node:test'), assert = require('node:assert');
const { server, rooms } = require('./server');
let base;
test.before(() => new Promise((ok) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; ok(); })));
test.after(() => { server.closeAllConnections(); server.close(); });
const api = async (n, b) => { const r = await fetch(`${base}/api/${n}`, { method: 'POST', body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
async function client(cred) {
  const c = { cred, s: null }, r = await fetch(`${base}/events?room=${cred.room}&token=${cred.token}`);
  (async () => { let buf = ''; const d = new TextDecoder(); try { for await (const x of r.body) { buf += d.decode(x, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = buf.slice(0, i); buf = buf.slice(i + 2); if (m.startsWith('data:')) c.s = JSON.parse(m.slice(5)); } } } catch {} })();
  c.do = async (n, b) => { const x = await api(n, { ...cred, ...b }); await new Promise((k) => setTimeout(k, 30)); return x; };
  return c;
}
async function setup(n) {
  const a = await api('create', { name: 'P0' }), cs = [await client(a)];
  for (let i = 1; i < n; i++) cs.push(await client(await api('join', { room: a.room, name: 'P' + i })));
  return { cs, r: rooms.get(a.room) };
}
const cur = (cs, r) => cs.find((c) => c.s.me === r.turn);
const word = (r, c) => r.players.find((p) => p.id === c.s.me).word;

test('자기 제시어는 숨기고, 질문·오답·인정·정답으로 끝까지 진행된다', async () => {
  const { cs, r } = await setup(3);
  assert.equal((await cs[1].do('start')).status, 400);
  await cs[0].do('start');
  for (const c of cs) { for (const p of c.s.players) assert.equal(p.word === null, p.id === c.s.me); assert(!JSON.stringify(c.s).includes(JSON.stringify(word(r, c)))); }
  let c = cur(cs, r); const others = cs.filter((x) => x !== c), first = c;
  assert.equal((await others[0].do('ask', { text: 'x' })).status, 400);
  await c.do('ask', { text: '사람인가요?' });
  await others[0].do('answer', { a: 'yes', turnNo: r.turnNo }); assert.equal(cur(cs, r), first);
  await others[1].do('answer', { a: 'no', turnNo: r.turnNo }); assert.notEqual(cur(cs, r), first);
  assert.deepEqual(r.log.at(-1).answers, { yes: 1, no: 1, hmm: 0 });
  c = cur(cs, r); await c.do('guess', { text: '땡땡땡' });
  const id = r.lastWrong.logId; assert.equal((await c.do('accept', { logId: id })).status, 400);
  await first.do('accept', { logId: id }); assert.equal(r.players.find((p) => p.id === c.s.me).rank, 1);
  c = cur(cs, r); await c.do('guess', { text: ' ' + word(r, c) + '!' });
  assert.equal(r.phase, 'result'); assert(cs[0].s.players.every((p) => p.word));
  await cs[0].do('start'); assert.equal(r.phase, 'playing'); assert(r.players.every((p) => !p.rank));
});
test('서로 정해 주기: 받는 사람에게는 안 보인다', async () => {
  const { cs, r } = await setup(3);
  await cs[0].do('settings', { mode: 'write' }); await cs[0].do('start');
  for (const c of cs) { assert.notEqual(c.s.write.id, c.s.me); await c.do('write', { text: '비밀' + c.s.me }); }
  assert.equal(r.phase, 'playing');
  for (const c of cs) assert(!JSON.stringify(c.s).includes(word(r, c)));
});
test('차례인 사람·방장이 나가도 게임이 이어진다', async () => {
  const { cs, r } = await setup(4);
  await cs[0].do('start'); await cur(cs, r).do('leave');
  assert.equal(r.phase, 'playing'); assert(r.players.some((p) => p.id === r.turn));
  if (r.players.some((p) => p.name === 'P0')) await cs[0].do('leave');
  assert(r.players.some((p) => p.id === r.host));
  while (r.players.length > 1) await cs.find((c) => c.s.me === r.players[0].id).do('leave');
  assert.equal(r.phase, 'result');
});
test('질문 중 답할 사람이 나가면 남은 답으로 마감, 시간 초과도 넘어간다', async () => {
  const { cs, r } = await setup(3);
  await cs[0].do('settings', { timer: 30 }); await cs[0].do('start');
  const c = cur(cs, r), o = cs.filter((x) => x !== c), no = r.turnNo;
  await c.do('ask', { text: '음식?' }); await o[0].do('answer', { a: 'hmm', turnNo: no }); await o[1].do('leave');
  assert.equal(r.turnNo, no + 1);
  r.deadline = 1; await new Promise((k) => setTimeout(k, 1200)); assert.equal(r.turnNo, no + 2);
});
test('주관식 답변: 기록에 남고, 제시어가 든 답은 막는다', async () => {
  const { cs, r } = await setup(3);
  await cs[0].do('start');
  const c = cur(cs, r), o = cs.filter((x) => x !== c), turnNo = r.turnNo;
  r.players.find((p) => p.id === c.s.me).word = '호랑이';
  await c.do('ask', { text: '어디 살아요?' });
  assert.equal((await o[0].do('answer', { text: '호 랑이잖아', turnNo })).status, 400);
  assert.equal((await o[0].do('answer', { text: ' ', turnNo })).status, 400);
  await o[0].do('answer', { text: '산에 살아요', turnNo }); assert.equal(o[0].s.question.mine.text, '산에 살아요');
  await o[1].do('answer', { a: 'hmm', turnNo });
  const q = c.s.log.find((l) => l.type === 'q');
  assert.deepEqual(q.answers, { yes: 0, no: 0, hmm: 1 }); assert.deepEqual(q.replies.map((x) => x.text), ['산에 살아요']);
});
test('모두 같은 주제: 전원이 한 주제에서 겹치지 않게 받고, 다음 판은 다른 주제가 나온다', async () => {
  const WORDS = require('./words');
  const { cs, r } = await setup(4);
  let last = null;
  for (let i = 0; i < 40; i++) {
    await cs[0].do('start');
    assert(r.topic && r.topic !== last); last = r.topic;
    assert.equal(cs[1].s.topic, r.topic);
    assert(r.players.every((p) => WORDS[r.topic].includes(p.word)));
    assert.equal(new Set(r.players.map((p) => p.word)).size, 4);
    await cs[0].do('end');
  }
  await cs[0].do('settings', { cats: ['음식'] }); await cs[0].do('start'); assert.equal(r.topic, '음식'); await cs[0].do('end');
  await cs[0].do('start'); assert.equal(r.topic, '음식'); await cs[0].do('end');
  await cs[0].do('settings', { same: false }); await cs[0].do('start'); assert.equal(r.topic, null);
});
test('잘못된 입력을 막는다', async () => {
  assert.equal((await api('join', { room: '1', name: 'a' })).status, 400);
  assert.equal((await api('create', { name: ' ' })).status, 400);
  const a = await api('create', { name: 'a' });
  assert.equal((await api('join', { room: a.room, name: 'a' })).status, 400);
  assert.equal((await api('start', { room: a.room, token: 'no' })).status, 410);
  assert.equal((await api('constructor', a)).status, 400);
});
