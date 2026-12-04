"""番外「周波数割当方式 比較シミュレータ」（docs/freq-assign-viewer/index.html）をブラウザで確かめる。
    python tests/fatest.py
3 通りの画面（1366 幅ライト、820 幅ライト、1366 幅ダーク）で、組み込みシナリオの期待値・理由・印が画面に出ること、
入力と妨害条件の変更で両方式が同時に更新されること、根拠台帳へのリンク、タイミング図の寸法、エラーと外部への通信がないことを見る。
合格の形は「checks N / N | errors [] | external [] | overflowX 0」。スクリーンショットは tests/_shots/fa_*.png。
計算そのものの確認は tests/harness/tfa.js（Node.js）。"""
from conf import SHOTS, LAUNCH, URL
import asyncio, sys
from playwright.async_api import async_playwright

PAGE = URL + 'freq-assign-viewer/index.html'
OK, DUP = '希望どおり', '同一チャネル重複なし'
BASIC = {  # (方式, スロット): (割当結果, 理由)
    ('A', 1): (['f3', 'f7', 'f11', 'f18'], [OK, OK, '面の専用候補外', OK]),
    ('B', 1): (['f3', 'f7', 'f1', 'f18'], [OK, OK, '同じスロットで希望が競合', OK]),
    ('A', 2): (['f1', 'f7', 'f11', 'f18'], ['面の専用候補外', '保持区間を継続中', '面の専用候補外', OK]),
    ('B', 2): (['f1', 'f7', 'f3', 'f18'], ['他面が保持中のチャネルと競合', '保持区間を継続中', OK, OK]),
}
JAMW = '希望チャネルが妨害を受けている'
JAM = {  # (方式, スロット): (割当結果, 理由, 「妨害下で使用」の印)
    ('A', 1): (['f2', 'f7', 'f11', 'f18'], [JAMW, OK, '面の専用候補外', OK], [0, 0, 0, 0]),
    ('B', 1): (['f2', 'f7', 'f1', 'f18'], [JAMW, OK, OK, OK], [0, 0, 0, 0]),
    ('A', 2): (['f3', 'f7', 'f12', 'f18'], [OK, OK, OK, OK], [1, 0, 0, 0]),
    ('B', 2): (['f6', 'f7', 'f12', 'f18'], [JAMW, OK, OK, OK], [0, 0, 0, 0]),
    ('A', 3): (['f1', 'f7', 'f12', 'f18'], ['面の専用候補外', JAMW, OK, OK], [1, 0, 0, 0]),
    ('B', 3): (['f8', 'f7', 'f12', 'f18'], ['他面の妨害回避のため譲った', JAMW, OK, OK], [0, 0, 0, 0]),
}
READ = """(a) => { const [scheme, slot] = a; const rows = [...document.querySelectorAll(`.alloc[data-scheme="${scheme}"][data-slot="${slot}"] .sum tbody tr`)];
  return {res: rows.map(r => r.querySelector('.res').textContent), why: rows.map(r => r.querySelector('.why').textContent), ju: rows.map(r => r.querySelector('.ju') ? 1 : 0),
          free: rows.map(r => r.querySelector('.free').textContent), dup: document.querySelector(`.alloc[data-scheme="${scheme}"][data-slot="${slot}"] .dup`).textContent}; }"""
CELL = """(a) => { const [scheme, slot, face, ch] = a; const e = document.querySelector(`.alloc[data-scheme="${scheme}"][data-slot="${slot}"] .c[data-face="${face}"][data-ch="${ch}"]`);
  return {cls: e.className.split(' ').filter(x => x && x !== 'c').sort().join(' '), txt: e.textContent}; }"""


async def run(b, w, h, scheme, tag):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, color_scheme=scheme); pg = await ctx.new_page()
    errs, ext, res = [], [], []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('request', lambda r: ext.append(r.url) if not r.url.startswith('file:') else None)
    def chk(name, cond, info=''):
        res.append((name, bool(cond)))
        if not cond: print('   NG', tag, name, info)
    read = lambda s, n: pg.evaluate(READ, [s, n])
    cell = lambda s, n, f, c: pg.evaluate(CELL, [s, n, f, c])
    sel = lambda s, n, f, c: f'.alloc[data-scheme="{s}"][data-slot="{n}"] .c[data-face="{f}"][data-ch="{c}"]'

    await pg.goto(PAGE); await pg.wait_for_timeout(200)
    # 1. 初期画面は基本シナリオ。期待値・理由・印
    chk('初期画面は基本シナリオ', await pg.evaluate("document.querySelector('#scnBar button[aria-pressed=true]').dataset.scn") == 'basic')
    chk('スロットは 4 つ', await pg.locator('#allocBox .slot').count() == 4)
    for (s, n), (want, why) in BASIC.items():
        r = await read(s, n)
        chk(f'基本 {s} スロット{n} 割当', r['res'] == want, r['res']); chk(f'基本 {s} スロット{n} 理由', r['why'] == why, r['why'])
        chk(f'基本 {s} スロット{n} 印なし', r['ju'] == [0, 0, 0, 0]); chk(f'基本 {s} スロット{n} 重複の表示', r['dup'] == DUP, r['dup'])
    chk('基本 B スロット4：1 面が f7 を使う', (await read('B', 4))['res'][0] == 'f7' and (await read('A', 4))['res'][0] == 'f1')
    # セルの見分け：候補外／候補内、希望、割当、他面が保持中、保持の継続
    c = await cell('B', 1, 3, 7); chk('セル：希望だけ（○）', c == {'cls': 'in wish', 'txt': '○'}, c)
    c = await cell('B', 1, 3, 1); chk('セル：希望とは別の割当（●）', c == {'cls': 'asg in', 'txt': '●'}, c)
    c = await cell('B', 1, 1, 3); chk('セル：希望どおりの割当（◎）', c == {'cls': 'asg in wish', 'txt': '◎'}, c)
    c = await cell('A', 1, 3, 7); chk('セル：候補外の希望', c == {'cls': 'out wish', 'txt': '○'}, c)
    c = await cell('B', 2, 1, 7); chk('セル：他面が保持中（▲）', c == {'cls': 'heldo in wish', 'txt': '○▲'}, c)
    c = await cell('B', 2, 2, 7); chk('セル：保持の継続（◆、次へ続く ↓）', c == {'cls': 'asg in wish', 'txt': '◆↓'}, c)
    c = await cell('B', 3, 2, 7); chk('セル：保持の最後（◆）', c == {'cls': 'asg in wish', 'txt': '◆'}, c)
    chk('照射要求：2 面のスロット 2・3 は継続の表示', await pg.locator('#reqBox td[data-cont]').count() == 2)
    await pg.screenshot(path=str(SHOTS / f'fa_{tag}_basic.png'), full_page=True)

    # 2. 入力の変更で、両方式が同時に更新される
    await pg.select_option('#q0_2_wish', '12'); a, bb = await read('A', 1), await read('B', 1)
    chk('希望を変える：両方式が更新', a['res'][2] == 'f12' and bb['res'][2] == 'f12' and a['why'][2] == OK and bb['why'][2] == OK, (a, bb))
    await pg.select_option('#q0_1_len', '1'); r = await read('B', 2)
    chk('保持の長さを 1 にする：スロット 2 で f7 が空く', r['res'][0] == 'f7' and r['why'][1] != '保持区間を継続中' and await pg.locator('#reqBox td[data-cont]').count() == 0, r)
    await pg.uncheck('#q0_3_on'); a, bb = await read('A', 1), await read('B', 1)
    chk('参加を外す：その面は割当なし', a['res'][3] == '—' and bb['res'][3] == '—' and a['free'][3] == '—')
    await pg.click('#resetBtn'); r = await read('B', 1)
    chk('初期状態に戻す', r['res'] == BASIC[('B', 1)][0] and await pg.locator('#reqBox td[data-cont]').count() == 2, r)

    # 3. 妨害シナリオ。期待値・理由・印
    await pg.click('#scnBar button[data-scn="jam"]')
    chk('妨害シナリオ：スロットは 3 つ', await pg.locator('#allocBox .slot').count() == 3)
    for (s, n), (want, why, ju) in JAM.items():
        r = await read(s, n)
        chk(f'妨害 {s} スロット{n} 割当', r['res'] == want, r['res']); chk(f'妨害 {s} スロット{n} 理由', r['why'] == why, r['why'])
        chk(f'妨害 {s} スロット{n} 印', r['ju'] == ju, r['ju']); chk(f'妨害 {s} スロット{n} 重複の表示', r['dup'] == DUP)
    chk('印の文言', await pg.evaluate("document.querySelector('.ju').textContent") == '妨害下で使用')
    chk('空き候補：A スロット2 の 1 面は 0、B は 15', (await read('A', 2))['free'][0] == '0' and (await read('B', 2))['free'][0] == '15')
    c = await cell('B', 1, 1, 1); chk('セル：妨害を受けている希望（○×）', c == {'cls': 'in jam wish', 'txt': '○×'}, c)
    c = await cell('B', 1, 3, 1); chk('セル：同じ f1 でも 3 面は妨害なし', c == {'cls': 'asg in wish', 'txt': '◎'}, c)
    c = await cell('A', 2, 1, 3); chk('セル：妨害下で使用（◎×）', c == {'cls': 'asg in jam wish', 'txt': '◎×'}, c)
    await pg.screenshot(path=str(SHOTS / f'fa_{tag}_jam.png'), full_page=True)
    # 妨害条件をセルで切り替える（方式A の図を押すと、方式B にも入る）
    await pg.click(sel('A', 1, 1, 2)); a, bb = await read('A', 1), await read('B', 1)
    ca, cb = await cell('A', 1, 1, 2), await cell('B', 1, 1, 2)
    chk('妨害をセルで足す：両方式に入り、結果が変わる', 'jam' in ca['cls'] and 'jam' in cb['cls'] and a['res'][0] == 'f3' and bb['res'][0] == 'f3', (a['res'], bb['res']))
    chk('妨害条件の行が更新', 'f1～f2' in await pg.evaluate("document.querySelector('.slot[data-slot=\"1\"] .jamline').textContent"))
    await pg.click(sel('B', 1, 1, 2)); a, bb = await read('A', 1), await read('B', 1)
    chk('妨害をセルで消す（方式B の図から）：元に戻る', a['res'] == JAM[('A', 1)][0] and bb['res'] == JAM[('B', 1)][0])
    await pg.click(sel('B', 2, 1, 6)); r = await read('B', 2); chk('逃げた先を妨害すると、次の空きへ移る', r['res'][0] == 'f8' and r['ju'][0] == 0, r['res'])
    await pg.click('#scnBar button[data-scn="basic"]'); chk('基本シナリオへ戻る', (await read('B', 1))['res'] == BASIC[('B', 1)][0])

    # 4. 根拠台帳へのリンク
    links = await pg.evaluate("[...document.querySelectorAll('a[data-rule]')].map(a => [a.dataset.rule, a.getAttribute('href'), !!document.getElementById('rule-' + a.dataset.rule)])")
    chk('「この規則の根拠」のリンク先がある', len(links) >= 20 and all(x[2] and x[1] == '#rule-' + x[0] for x in links), [x for x in links if not x[2]])
    srcs = await pg.evaluate("[...document.querySelectorAll('a[data-src]')].map(a => !!document.getElementById('src-' + a.dataset.src))")
    chk('出典へのリンク先がある', len(srcs) >= 8 and all(srcs))
    await pg.click('#schemes a[data-rule="B-03"]'); await pg.wait_for_timeout(150)
    chk('リンクを押すと、台帳のその規則へ移る', await pg.evaluate("location.hash === '#rule-B-03' && (() => { const r = document.getElementById('rule-B-03').getBoundingClientRect(); return r.top >= -2 && r.top < innerHeight; })()"))
    chk('台帳：規則ごとに区分・実装箇所・テスト名が出る', await pg.evaluate("[...document.querySelectorAll('.rule')].every(r => r.querySelector('.kb') && r.querySelectorAll('dt').length === 6 && r.querySelector('code'))"))
    chk('台帳：4 つの区分がすべて出る', await pg.evaluate("new Set([...document.querySelectorAll('.rule .kb')].map(e => e.textContent)).size") == 4)

    # 5. タイミング図：描画データ（data-t0・data-t1）から寸法を計算し直す
    tm = await pg.evaluate("""() => ({pulses: [...document.querySelectorAll('.tsvg rect.pulse')].map(e => ({f: +e.dataset.face, s: +e.dataset.slot, t0: +e.dataset.t0, t1: +e.dataset.t1, x: +e.getAttribute('x'), w: +e.getAttribute('width')})),
      dims: [...document.querySelectorAll('.tsvg .dimg')].map(e => ({k: e.dataset.kind, f: +e.dataset.face, s: +e.dataset.slot, t0: +e.dataset.t0, t1: +e.dataset.t1, text: e.dataset.text, shown: e.querySelector('text').textContent}))})""")
    P = {(p['f'], p['s']): p for p in tm['pulses']}
    chk('タイミング図：パルスは 4 面 × 4 スロット', len(P) == 16)
    chk('タイミング図：各スロットで送信終了が一致', all(len({P[(f, s)]['t1'] for f in range(1, 5)}) == 1 for s in range(1, 5)))
    chk('タイミング図：描いた位置も終了がそろう', all(len({round(P[(f, s)]['x'] + P[(f, s)]['w'], 3) for f in range(1, 5)}) == 1 for s in range(1, 5)))
    fmt = lambda v: str(int(v)) if float(v).is_integer() else str(round(v, 2))
    chk('タイミング図：寸法の文字が時刻の差と一致', all(d['text'] == fmt(d['t1'] - d['t0']) and d['shown'].endswith(d['text']) for d in tm['dims']), [d for d in tm['dims'] if d['text'] != fmt(d['t1'] - d['t0'])][:3])
    iv = [d for d in tm['dims'] if d['k'] == 'interval']
    chk('タイミング図：開始間隔は開始時刻の差', len(iv) == 12 and all(d['t0'] == P[(d['f'], d['s'])]['t0'] and d['t1'] == P[(d['f'], d['s'] + 1)]['t0'] for d in iv))
    chk('タイミング図：保持中の 2 面は幅と開始間隔が一定', len({P[(2, s)]['t1'] - P[(2, s)]['t0'] for s in (1, 2, 3)}) == 1 and len({d['text'] for d in iv if d['f'] == 2 and d['s'] in (1, 2)}) == 1)

    # 6. 表示の切り替え、はみ出し、禁止の語
    before = await pg.evaluate("getComputedStyle(document.body).backgroundColor"); await pg.click('#themeBtn')
    chk('表示の切り替え', await pg.evaluate("getComputedStyle(document.body).backgroundColor") != before); await pg.click('#themeBtn')
    ov = await pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"); chk('横のはみ出しなし', ov <= 0, ov)
    txt = await pg.evaluate("document.body.innerText")
    chk('断定の語を使っていない', not any(x in txt for x in ['干渉なし', '安全', '探知不能']))
    chk('必要な説明がある', all(x in txt for x in ['デモ用の決定規則', '今回の説明用に選んだ同期方式', '人工的な入力', '評価しない事項', '隣接チャネル干渉']))
    chk('目次へのリンク', await pg.evaluate("document.querySelector('header a.btn').getAttribute('href')") == '../00_index.html')
    await pg.screenshot(path=str(SHOTS / f'fa_{tag}_end.png'), full_page=True)
    n = sum(1 for _, v in res if v)
    print(f'{tag} {w}x{h} {scheme}: checks {n} / {len(res)} | errors {errs} | external {ext} | overflowX {ov}')
    await ctx.close()
    return n == len(res) and not errs and not ext


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**LAUNCH); ok = True
        for cfg in [(1366, 768, 'light', 'a'), (820, 900, 'light', 'n'), (1366, 768, 'dark', 'd')]:
            ok = await run(b, *cfg) and ok
        await b.close()
    sys.exit(0 if ok else 1)
asyncio.run(main())
