// 番外「周波数割当方式 比較シミュレータ」の計算部分と根拠台帳を node で確かめる。
//   node tests/harness/tfa.js                  テスト（リポジトリのいちばん上で実行）
//   node tests/harness/tfa.js --write-readme   台帳の対応表を docs/freq-assign-viewer/README.md に書き出す
// HTML の <script id="fa-model">・<script id="fa-ledger"> を取り出して動かす（画面の部分 fa-ui は構文だけを見る）。
const fs = require('fs'), vm = require('vm');
const HTML = 'docs/freq-assign-viewer/index.html', README = 'docs/freq-assign-viewer/README.md';
const html = fs.readFileSync(HTML, 'utf8');
function script(id) { const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>')); if (!m) throw new Error('script ' + id + ' がない'); return m[1]; }
function load(id, name) { const ctx = {}; vm.createContext(ctx); vm.runInContext(script(id), ctx, {filename: id}); return ctx[name]; }
const FA = load('fa-model', 'FA'), LEDGER = load('fa-ledger', 'LEDGER');

// ---- 台帳から README の対応表を作る ----
function ledgerMd() {
  const c = s => String(s).replace(/\|/g, '｜').replace(/\n/g, ' ');
  let o = '### 規則と根拠の対応表\n\n| 規則 ID | 規則の内容 | 根拠区分 | 出典と位置（裏づけの確認） | 原典が支持する主張 | 今回の適用 | 原典にない部分 | 実装箇所 | テスト名 |\n|---|---|---|---|---|---|---|---|---|\n';
  for (const r of LEDGER.rules) {
    const src = r.src.length ? r.src.map(s => `${s.id}：${s.loc}（${s.verified ? '読んで確かめた' : '確かめられていない'}）`).join('<br>') : 'なし';
    o += `| ${r.id} | ${c(r.text)} | ${r.kind} | ${c(src)} | ${c(r.claim)} | ${c(r.apply)} | ${c(r.notin)} | ${r.impl.map(x => '`FA.' + x + '`').join('、')} | ${r.tests.map(c).join('<br>')} |\n`;
  }
  o += '\n### 出典と確認の状況\n\n| 出典 ID | 書誌 | 原典の URL | 確認の状況 | 確認の記録 |\n|---|---|---|---|---|\n';
  for (const s of LEDGER.sources) o += `| ${s.id} | ${c(s.bib)} | ${s.url ? s.url : 'なし（書籍）'} | ${s.status} | ${c(s.record)} |\n`;
  return o;
}
const B = '<!-- LEDGER:BEGIN（node tests/harness/tfa.js --write-readme が書き出す。手で直さない） -->', E = '<!-- LEDGER:END -->';
if (process.argv.includes('--write-readme')) {
  const t = fs.readFileSync(README, 'utf8'), a = t.indexOf(B), b = t.indexOf(E);
  if (a < 0 || b < 0) throw new Error('README に印がない');
  fs.writeFileSync(README, t.slice(0, a + B.length) + '\n' + ledgerMd() + t.slice(b));
  console.log('README の対応表を書き出した'); process.exit(0);
}

// ---- テストの道具 ----
const tests = [];
function test(name, fn) { tests.push({name, fn}); }
function eq(a, b, msg) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((msg || '') + ' 期待 ' + y + ' 実際 ' + x); }
function ok(v, msg) { if (!v) throw new Error(msg || '条件を満たさない'); }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const scn = id => FA.scenarios().find(s => s.id === id);
const chs = row => row.map(r => r.ch), why = row => row.map(r => FA.REASON[r.reason]), ju = row => row.map(r => r.jammed);
const R = (wish, len, on) => ({on: on !== false, wish, len: len || 1});
const range = (a, b) => { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; };

// 乱数のシナリオ（種は固定）。保持、不参加、いろいろな濃さの妨害を混ぜる
function randomScenario(rnd) {
  const n = 2 + Math.floor(rnd() * 4), slots = [];
  for (let s = 0; s < n; s++) {
    const req = [], jam = [];
    for (let f = 0; f < 4; f++) {
      const own = rnd() < 0.5 ? f * 5 + 1 + Math.floor(rnd() * 5) : 1 + Math.floor(rnd() * (rnd() < 0.5 ? 6 : 20));
      req.push(R(own, 1 + Math.floor(rnd() * 3 * rnd()), rnd() < 0.88));
      const mode = rnd(), dens = mode < 0.3 ? 0 : mode < 0.55 ? 0.15 : mode < 0.75 ? 0.6 : mode < 0.9 ? 0.93 : 1;
      jam.push(range(1, 20).filter(() => rnd() < dens));
    }
    slots.push({req, jam});
  }
  return {slots};
}
const RAND = (() => { const rnd = mulberry32(20261204), a = []; for (let i = 0; i < 400; i++) a.push(randomScenario(rnd)); return a; })();
function eachRandom(fn) { let n = 0; for (const sc of RAND) for (const scheme of ['A', 'B']) { const res = FA.resolve(sc, scheme); res.forEach((row, s) => { fn(row, s, sc, scheme, res); n++; }); } return n; }

// 総当たりとは別の検算：希望どおりにする面の集合を全部試し、残りの面を「妨害のないチャネル」に最大マッチング（増加路）で対応させる
function maxMatching(left, adj) {
  const matchR = new Map(); let m = 0;
  const tryF = (u, seen) => { for (const c of adj[u]) { if (seen.has(c)) continue; seen.add(c); if (!matchR.has(c) || tryF(matchR.get(c), seen)) { matchR.set(c, u); return true; } } return false; };
  for (const u of left) if (tryF(u, new Set())) m++;
  return m;
}
function independentBest(st) { // st: [{wish, options, jam}] → {J: 妨害下の面の数の最小, W: そのなかでの希望どおりの面の数の最大}
  const n = st.length; let best = null;
  for (let mask = 0; mask < (1 << n); mask++) {
    const used = new Set(); let okW = true, J = 0, W = 0;
    for (let i = 0; i < n; i++) if (mask >> i & 1) { const w = st[i].wish; if (!st[i].options.includes(w) || used.has(w)) { okW = false; break; } used.add(w); W++; if (st[i].jam.includes(w)) J++; }
    if (!okW) continue;
    const rest = range(0, n - 1).filter(i => !(mask >> i & 1));
    const all = {}, clean = {};
    for (const i of rest) { all[i] = st[i].options.filter(c => !used.has(c)); clean[i] = all[i].filter(c => !st[i].jam.includes(c)); }
    if (maxMatching(rest, all) < rest.length) continue;
    J += rest.length - maxMatching(rest, clean);
    if (!best || J < best.J || (J === best.J && W > best.W)) best = {J, W};
  }
  return best;
}
const starters = row => row.filter(r => r.state === 'start');

// ---- 完成条件 1：組み込みシナリオの期待値 ----
test('基本シナリオ：期待値と理由（スロット 1・2）', () => {
  const a = FA.resolve(scn('basic'), 'A'), b = FA.resolve(scn('basic'), 'B');
  eq(chs(a[0]), [3, 7, 11, 18], 'A スロット1'); eq(chs(b[0]), [3, 7, 1, 18], 'B スロット1');
  eq(chs(a[1]), [1, 7, 11, 18], 'A スロット2'); eq(chs(b[1]), [1, 7, 3, 18], 'B スロット2');
  eq(why(a[0]), ['希望どおり', '希望どおり', '面の専用候補外', '希望どおり'], 'A スロット1 理由');
  eq(why(b[0]), ['希望どおり', '希望どおり', '同じスロットで希望が競合', '希望どおり'], 'B スロット1 理由');
  eq(why(a[1]), ['面の専用候補外', '保持区間を継続中', '面の専用候補外', '希望どおり'], 'A スロット2 理由');
  eq(why(b[1]), ['他面が保持中のチャネルと競合', '保持区間を継続中', '希望どおり', '希望どおり'], 'B スロット2 理由');
  for (const r of [a, b]) for (const s of [0, 1]) eq(ju(r[s]), [false, false, false, false], '印');
});
test('基本シナリオ：スロット 3・4（こちらで決めた希望）の確認事項', () => {
  const a = FA.resolve(scn('basic'), 'A'), b = FA.resolve(scn('basic'), 'B');
  eq(b[2][1].reason, 'HOLD'); eq(b[2][1].ch, 7); ok(b[2][2].wish === 7 && b[2][2].ch !== 7 && b[2][2].reason === 'HELD', 'スロット 3・3 面は、保持中の f7 を使えない');
  ok(b[3][0].wish === 7 && b[3][0].ch === 7 && b[3][0].reason === 'OK', 'スロット 4・1 面は、方式B で f7 を使える');
  ok(a[3][0].ch !== 7 && a[3][0].reason === 'OUT', '方式A の 1 面は f7 を使えない');
  eq(chs(a[2]), [2, 7, 11, 18]); eq(chs(b[2]), [2, 7, 1, 18]); eq(chs(a[3]), [1, 9, 12, 18]); eq(chs(b[3]), [7, 9, 12, 18]);
});
test('妨害シナリオ：期待値・理由・「妨害下で使用」の印（スロット 1～3）', () => {
  const a = FA.resolve(scn('jam'), 'A'), b = FA.resolve(scn('jam'), 'B');
  eq(chs(a[0]), [2, 7, 11, 18]); eq(chs(b[0]), [2, 7, 1, 18]);
  eq(chs(a[1]), [3, 7, 12, 18]); eq(chs(b[1]), [6, 7, 12, 18]);
  eq(chs(a[2]), [1, 7, 12, 18]); eq(chs(b[2]), [8, 7, 12, 18]);
  eq(ju(a[0]), [false, false, false, false]); eq(ju(b[0]), [false, false, false, false]);
  eq(ju(a[1]), [true, false, false, false]); eq(ju(b[1]), [false, false, false, false]);
  eq(ju(a[2]), [true, false, false, false]); eq(ju(b[2]), [false, false, false, false]);
  eq(why(a[0]), ['希望チャネルが妨害を受けている', '希望どおり', '面の専用候補外', '希望どおり']);
  eq(why(b[0]), ['希望チャネルが妨害を受けている', '希望どおり', '希望どおり', '希望どおり']);
  eq(why(a[1]), ['希望どおり', '希望どおり', '希望どおり', '希望どおり']);
  eq(why(b[1]), ['希望チャネルが妨害を受けている', '希望どおり', '希望どおり', '希望どおり']);
  eq(why(a[2]), ['面の専用候補外', '希望チャネルが妨害を受けている', '希望どおり', '希望どおり']);
  eq(why(b[2]), ['他面の妨害回避のため譲った', '希望チャネルが妨害を受けている', '希望どおり', '希望どおり']);
  eq(a[1][0].free, 0, '方式A・スロット2・1 面の空き候補'); eq(b[1][0].free, 15, '方式B・スロット2・1 面の空き候補');
  eq(b[2][1].free, 1, '方式B・スロット3・2 面の空き候補');
});

// ---- 完成条件 2：候補範囲、重複の禁止、再利用 ----
test('候補範囲：方式A は面ごとに 5 波で互いに素、方式B は全面 20 波', () => {
  eq([1, 2, 3, 4].map(f => FA.candidates('A', f)), [range(1, 5), range(6, 10), range(11, 15), range(16, 20)]);
  const all = [].concat(...[1, 2, 3, 4].map(f => FA.candidates('A', f))); eq(new Set(all).size, 20);
  for (const f of [1, 2, 3, 4]) eq(FA.candidates('B', f), range(1, 20));
});
test('候補範囲：割当結果は必ず自面の候補の中（乱数の入力）', () => {
  eachRandom((row, s, sc, scheme) => row.forEach(r => { if (r.state !== 'off') ok(FA.candidates(scheme, r.face).includes(r.ch), '候補外の割当'); }));
});
test('重複の禁止：時間的に重なる面どうしは別チャネル（乱数の入力）', () => {
  eachRandom(row => { const on = row.filter(r => r.state !== 'off').map(r => r.ch); eq(new Set(on).size, on.length, '同じスロットで重複'); eq(FA.duplicates(row), []); });
  const fake = [{state: 'start', ch: 5, face: 1, iv: FA.slotInterval(0)}, {state: 'start', ch: 5, face: 2, iv: FA.slotInterval(0)}, {state: 'off'}, {state: 'off'}];
  eq(FA.duplicates(fake), [[1, 2, 5]], 'duplicates は重複を見つける');
});
test('再利用：時間的に重ならなければ同じチャネルを使える', () => {
  const b = FA.resolve(scn('basic'), 'B');
  ok(b[0][0].ch === 3 && b[1][2].ch === 3, 'スロット 1 で 1 面が使った f3 を、スロット 2 で 3 面が使う');
  const sc = {slots: [{req: [R(5), R(9, 1, false), R(9, 1, false), R(9, 1, false)], jam: [[], [], [], []]}, {req: [R(1, 1, false), R(5), R(9, 1, false), R(9, 1, false)], jam: [[], [], [], []]}]};
  const r = FA.resolve(sc, 'B'); ok(r[0][0].ch === 5 && r[1][1].ch === 5 && r[1][1].reason === 'OK');
  const sc2 = {slots: [{req: [R(5, 2), R(5, 1, false), R(1), R(2)], jam: [[], [], [], []]}, {req: [R(1), R(5), R(1, 1, false), R(1, 1, false)], jam: [[], [], [], []]}, {req: [R(1, 1, false), R(5), R(1, 1, false), R(1, 1, false)], jam: [[], [], [], []]}]};
  const r2 = FA.resolve(sc2, 'B'); ok(r2[1][1].ch !== 5 && r2[1][1].reason === 'HELD' && r2[2][1].ch === 5, '保持が終わった次のスロットから使える');
});
test('時間的な重なりの判定（区間どうし）', () => {
  const o = FA.overlapsInTime;
  ok(o({t0: 0, t1: 1}, {t0: 0, t1: 1})); ok(o({t0: 0, t1: 3}, {t0: 2, t1: 3})); ok(!o({t0: 0, t1: 1}, {t0: 1, t1: 2})); ok(!o({t0: 2, t1: 3}, {t0: 0, t1: 2}));
  ok(o({t0: 0, t1: 1}, {t0: 0.5, t1: 1.5}), '面ごとにずれたタイミングでも判定できる');
  eq(FA.slotInterval(2, 3), {t0: 2, t1: 5}); ok(FA.mustDiffer(FA.slotInterval(0, 3), FA.slotInterval(2)) && !FA.mustDiffer(FA.slotInterval(0, 2), FA.slotInterval(2)));
});

// ---- 完成条件 3：保持区間 ----
test('保持区間：途中でチャネルが変わらない（乱数の入力）', () => {
  let holds = 0;
  for (const sc of RAND) for (const scheme of ['A', 'B']) { const res = FA.resolve(sc, scheme);
    for (let s = 1; s < res.length; s++) res[s].forEach((r, f) => { if (r.state === 'hold') { holds++; ok(res[s - 1][f].state !== 'off' && res[s - 1][f].ch === r.ch && r.pos === res[s - 1][f].pos + 1 && r.pos <= r.len, '保持中に変わった'); } }); }
  ok(holds > 300, '保持の場面が少ない ' + holds);
});
test('保持区間：途中で妨害を受けても変わらず、印が付く', () => {
  for (const scheme of ['A', 'B']) {
    const sc = {slots: [{req: [R(3, 3), R(7), R(12), R(18)], jam: [[], [], [], []]}, {req: [R(1), R(7), R(12), R(18)], jam: [[3], [], [], []]}, {req: [R(1), R(7), R(12), R(18)], jam: [range(1, 20), [], [], []]}]};
    const r = FA.resolve(sc, scheme);
    eq([r[0][0].ch, r[1][0].ch, r[2][0].ch], [3, 3, 3]); eq([r[0][0].jammed, r[1][0].jammed, r[2][0].jammed], [false, true, true]); eq(r[1][0].reason, 'HOLD');
  }
});
test('保持中のチャネルを、ほかの面に割り当てない（乱数の入力）', () => {
  let n = 0;
  eachRandom(row => row.forEach(r => { if (r.state === 'start') row.forEach(h => { if (h.state === 'hold') { n++; ok(h.ch !== r.ch, '保持中のチャネルを割り当てた'); ok(!r.options.includes(h.ch)); } }); }));
  ok(n > 300);
});

// ---- 完成条件 4：妨害の扱い、割当不能を作らない ----
test('どの入力でも、参加する全部の面にチャネルが割り当たる（乱数の入力）', () => {
  eachRandom((row, s, sc) => row.forEach((r, f) => {
    if (r.state === 'off') ok(r.ch === null); else ok(Number.isInteger(r.ch) && r.ch >= 1 && r.ch <= 20, '割当なし');
    if (r.state === 'start') ok(sc.slots[s].req[f].on);
  }));
  const allJam = {slots: [{req: [R(1), R(1), R(1), R(1)], jam: [range(1, 20), range(1, 20), range(1, 20), range(1, 20)]}]};
  for (const scheme of ['A', 'B']) { const r = FA.resolve(allJam, scheme)[0]; ok(r.every(x => x.ch && x.jammed), '全部が妨害でも割り当たる'); }
});
test('妨害のないチャネルを選べる面に、妨害を受けているチャネルを割り当てない（別の方法の検算）', () => {
  let jamUse = 0;
  eachRandom((row, s, sc, scheme) => {
    const st = starters(row); if (!st.length) return;
    const J = st.filter(r => r.jammed).length; jamUse += J;
    const clean = {}; st.forEach((r, i) => { clean[i] = r.options.filter(c => !r.jam.includes(c)); });
    eq(J, st.length - maxMatching(st.map((r, i) => i), clean), '妨害下の面の数が、最大マッチングから出した最小と違う');
    if (scheme === 'A') st.forEach(r => { if (r.jammed) eq(r.free, 0, '方式A：空き候補があるのに妨害下'); });
  });
  ok(jamUse > 100, '妨害下の場面が少ない ' + jamUse);
});

// ---- 完成条件 5：決定規則の検算 ----
test('決定規則：妨害下の面の数が最小、そのなかで希望どおりの面の数が最大（別の方法の検算）', () => {
  let n = 0;
  eachRandom(row => {
    const st = starters(row); if (!st.length) return; n++;
    const got = {J: st.filter(r => r.jammed).length, W: st.filter(r => r.ch === r.wish).length};
    eq(got, independentBest(st), '検算と違う');
  });
  ok(n > 2000, '場面が少ない ' + n);
});
test('同点時の規則：面ごとのコスト、次にチャネル番号', () => {
  const one = (req, jam) => FA.resolve({slots: [{req, jam: jam || [[], [], [], []]}]}, 'B')[0];
  eq(chs(one([R(1), R(1), R(1), R(1)])), [1, 2, 3, 4], '同じ希望：番号の小さい面が希望どおり、残りは番号の小さいチャネル');
  eq(chs(one([R(9), R(9), R(4), R(4)])), [9, 1, 4, 2]);
  // 枝刈りなしの総当たり（キー：合計、面ごとのコスト、チャネル番号）と一致すること
  const rnd = mulberry32(7); let n = 0;
  for (const sc of RAND.slice(0, 60)) for (const scheme of ['A', 'B']) FA.resolve(sc, scheme).forEach(row => {
    const st = starters(row); if (!st.length || rnd() > 0.5) return; n++;
    let best = null; const cur = [];
    const rec = i => { if (i === st.length) { const costs = cur.map((c, k) => FA.faceCost(c, st[k].wish, st[k].jam)), key = [costs.reduce((a, b) => a + b, 0)].concat(costs, cur); if (!best || cmp(key, best) < 0) best = key; return; }
      for (const c of st[i].options) { if (cur.slice(0, i).includes(c)) continue; cur[i] = c; rec(i + 1); } cur.length = i; };
    const cmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
    rec(0); eq(st.map(r => r.ch), best.slice(1 + st.length), '枝刈りなしの総当たりと違う');
  });
  ok(n > 100);
});
test('コスト：妨害 10、希望外れ 1', () => {
  eq([FA.faceCost(3, 3, []), FA.faceCost(4, 3, []), FA.faceCost(3, 3, [3]), FA.faceCost(4, 3, [4])], [0, 1, 10, 11]); eq([FA.COST_JAM, FA.COST_MISS], [10, 1]);
});
test('理由：どの入力でも 7 つの文言のどれかになる（乱数の入力）', () => {
  const want = ['希望どおり', '面の専用候補外', '希望チャネルが妨害を受けている', '同じスロットで希望が競合', '他面の妨害回避のため譲った', '他面が保持中のチャネルと競合', '保持区間を継続中'];
  eq(Object.values(FA.REASON).sort(), want.slice().sort(), '文言'); eq(FA.MARK_JAM_USE, '妨害下で使用');
  const seen = {};
  eachRandom((row, s, sc, scheme) => row.forEach(r => {
    if (r.state === 'off') return; ok(FA.REASON[r.reason], '未分類の理由 ' + r.reason); seen[scheme + r.reason] = 1;
    if (r.reason === 'OK') ok(r.ch === r.wish); else if (r.state === 'start') ok(r.ch !== r.wish);
    if (r.reason === 'YIELD' || r.reason === 'CONFLICT') { const o = row.find(x => x.face !== r.face && x.state === 'start' && x.ch === r.wish); ok(o && (o.wish === r.wish) === (r.reason === 'CONFLICT')); if (r.reason === 'YIELD') ok(o.options.filter(c => !o.jam.includes(c) && c !== r.wish).every(c => row.some(x => x.state === 'start' && x.ch === c)), '譲った相手に、ほかの妨害のない空きがある'); }
  }));
  for (const k of ['AOK', 'AOUT', 'AJAM', 'AHOLD', 'BOK', 'BJAM', 'BCONFLICT', 'BYIELD', 'BHELD', 'BHOLD']) ok(seen[k], 'この理由が一度も出ていない ' + k);
  ok(!seen.ACONFLICT && !seen.AYIELD && !seen.AHELD && !seen.BOUT, '方式に合わない理由が出た');
});

// ---- 完成条件 6：タイミング図 ----
const TM = FA.timingExample(), TL = FA.timingLabels(TM);
test('タイミング図：各スロットで全 4 面の送信終了が一致し、受信窓がその直後から始まる', () => {
  for (const s of TM.slots) { const p = TM.pulses.filter(x => x.slot === s.slot); eq(p.length, 4); ok(p.every(x => x.t1 === p[0].t1 && x.t0 >= s.t0 && x.t1 > x.t0), '送信終了がそろっていない'); ok(s.rx.t0 === p[0].t1 && s.rx.t1 === s.t1, '受信窓'); }
  ok(new Set(TM.pulses.filter(x => x.slot === 1).map(x => x.t0)).size > 1, '送信開始は面ごとにずれる');
});
test('タイミング図：表示する寸法が、開始・終了時刻の差と一致する', () => {
  for (const l of TL) { eq(l.value, l.t1 - l.t0); eq(l.text, String(Math.round((l.t1 - l.t0) * 100) / 100)); }
  const iv = TL.filter(l => l.kind === 'interval'); eq(iv.length, 12);
  for (const l of iv) { const a = TM.pulses.find(p => p.face === l.face && p.slot === l.slot), b = TM.pulses.find(p => p.face === l.face && p.slot === l.slot + 1), s = TM.slots[l.slot - 1];
    eq([l.t0, l.t1], [a.t0, b.t0]); ok(Math.abs(l.value - ((s.t1 - s.t0) + (a.t1 - a.t0) - (b.t1 - b.t0))) < 1e-9, '開始間隔 ＝ 周期 ＋ 今回の幅 − 次回の幅'); }
  ok(iv.some(l => l.value !== TM.slots[l.slot - 1].t1 - TM.slots[l.slot - 1].t0), '開始間隔が周期からずれる例がある');
  eq(TL.filter(l => l.kind === 'width').length, 16); eq(TL.filter(l => l.kind === 'period').length, 4);
});
test('タイミング図：保持区間の途中にある面は、パルス幅とスロット周期が一定', () => {
  let n = 0;
  for (const p of TM.pulses) { const q = TM.pulses.find(x => x.face === p.face && x.slot === p.slot + 1 && x.hold === p.hold); if (!q) continue; n++;
    const s1 = TM.slots[p.slot - 1], s2 = TM.slots[q.slot - 1]; eq(q.t1 - q.t0, p.t1 - p.t0, 'パルス幅'); eq(s2.t1 - s2.t0, s1.t1 - s1.t0, 'スロット周期'); eq(q.t0 - p.t0, s1.t1 - s1.t0, '保持中は開始間隔も周期と同じ'); }
  eq(n, 2, '2 面のスロット 1→2、2→3');
});

// ---- 完成条件 7：根拠台帳の参照 ----
test('表示の文言：評価していない事項を断定する語を使っていない', () => {
  for (const w of ['干渉なし', '安全', '探知不能', '探知できない']) ok(!html.includes(w), '画面に「' + w + '」がある');
  eq(FA.NO_DUP, '同一チャネル重複なし');
});
test('根拠台帳：規則 ID・出典 ID・実装箇所・テスト名の参照が食い違っていない', () => {
  const rid = new Set(LEDGER.rules.map(r => r.id)), sid = new Set(LEDGER.sources.map(s => s.id)), tn = new Set(tests.map(t => t.name));
  eq(rid.size, LEDGER.rules.length, '規則 ID の重複'); eq(sid.size, LEDGER.sources.length, '出典 ID の重複');
  for (const r of LEDGER.rules) {
    ok(LEDGER.kinds.includes(r.kind), r.id + ' の区分'); ok(r.text && r.claim && r.apply && r.notin, r.id + ' の欄が空');
    for (const s of r.src) { ok(sid.has(s.id), r.id + ' → 出典 ' + s.id + ' がない'); ok(s.loc && typeof s.verified === 'boolean'); }
    ok(r.impl.length && r.tests.length, r.id + ' に実装箇所かテスト名がない');
    for (const f of r.impl) ok(typeof FA[f] === 'function', r.id + ' → FA.' + f + ' がない');
    for (const t of r.tests) ok(tn.has(t), r.id + ' → テスト「' + t + '」がない');
    if (r.kind === '文献が直接支持') ok(r.src.some(s => s.verified && LEDGER.sources.find(x => x.id === s.id).status === '本文確認'), r.id + '：直接支持なのに、本文を確かめた出典がない');
    if (r.kind === '文献からの類推') ok(r.src.some(s => s.verified), r.id + '：類推なのに、確かめた出典がない');
    if (r.kind === '今回の設計条件' || r.kind === '表示・デモ用の仮定') eq(r.src.length, 0, r.id + '：区分が混ざっている');
    for (const m of (r.text + r.apply + r.notin).matchAll(/[A-Z]-\d\d/g)) ok(rid.has(m[0]), r.id + ' の文中の ' + m[0] + ' がない');
    for (const s of r.src) if (LEDGER.sources.find(x => x.id === s.id).status === '本文未確認') ok(!s.verified && /未確認/.test(s.loc), r.id + '：本文未確認の出典に位置を書いている');
  }
  for (const s of LEDGER.sources) { ok(['本文確認', '抄録確認', '一部確認', '本文未確認'].includes(s.status)); ok(s.bib && s.record); ok(LEDGER.rules.some(r => r.src.some(x => x.id === s.id)), s.id + ' がどの規則からも参照されていない'); }
  const linked = new Set([...html.matchAll(/data-rule="([A-Z]-\d\d)"/g)].map(m => m[1]).concat([...script('fa-ui').matchAll(/rlink\('([A-Z]-\d\d)'\)/g)].map(m => m[1])));
  for (const id of linked) ok(rid.has(id), '画面のリンク先の規則 ' + id + ' がない');
  for (const id of ['M-02', 'M-04', 'M-05', 'A-01', 'A-03', 'B-01', 'B-03', 'B-05', 'C-01', 'J-01', 'J-03', 'D-01', 'D-02', 'D-03', 'D-04', 'D-06', 'T-01', 'T-02', 'X-01', 'X-02']) ok(linked.has(id), '主要な規則 ' + id + ' に、画面からのリンクがない');
});
test('README：対応表が台帳と一致する', () => {
  const t = fs.readFileSync(README, 'utf8'), a = t.indexOf(B), b = t.indexOf(E); ok(a >= 0 && b > a, '印がない');
  eq(t.slice(a + B.length, b).trim(), ledgerMd().trim(), '--write-readme で書き出し直す');
  for (const w of ['起動', '基本シナリオ', '妨害シナリオ', '方式A', '方式B', 'デモ用の決定規則', '出典', '評価しない事項']) ok(t.includes(w), 'README に「' + w + '」がない');
});
test('HTML：外部への参照がなく、スクリプトが構文として正しい', () => {
  for (const id of ['fa-model', 'fa-ledger', 'fa-ui']) new vm.Script(script(id), {filename: id});
  for (const re of [/<script[^>]+src=/, /<link\b/, /@import/, /url\(\s*['"]?https?:/, /\bfetch\(/, /XMLHttpRequest/, /<img\b/, /<iframe\b/]) ok(!re.test(html), '外部を読む記述 ' + re);
});

// ---- 実行 ----
let bad = 0;
for (const t of tests) { try { t.fn(); console.log('ok   ' + t.name); } catch (e) { bad++; console.log('NG   ' + t.name + '\n       ' + e.message); } }
console.log(`\nテスト ${tests.length - bad} / ${tests.length}（乱数のシナリオ ${RAND.length} 本 × 2 方式、種は固定）` + (bad ? ' ← 失敗あり' : ''));
process.exit(bad ? 1 : 0);
