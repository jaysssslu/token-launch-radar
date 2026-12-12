#!/usr/bin/env python3
"""radar-3.2 提交前逐项 assert：7 项 gate + 规格红线。"""
import json, os, re, sys
from PIL import Image

ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'out')
SNAP = json.load(open(os.path.join(ROOT, '../kit/token-radar-01-kit/input/snapshot.json')))
fails = []
def chk(name, cond, detail=''):
    print(('PASS' if cond else 'FAIL'), name, detail)
    if not cond: fails.append(name)

board = json.load(open(os.path.join(OUT, 'board.json')))['rows']
radar = json.loads(open(os.path.join(OUT, 'radar-data.js')).read()[len('window.RADAR='):].rstrip(';\n'))
slugs = [r['slug'] for r in board]
chk('board 200行', len(board) == 200, str(len(board)))
chk('唯一slug', len(set(slugs)) == 200)
chk('watchlist 40全覆盖', set(SNAP['watchlist']) <= set(slugs))
chk('rank 1..200', sorted(r['rank'] for r in board) == list(range(1, 201)))
vals = [r['implied_value_usd'] for r in sorted(board, key=lambda r: r['rank'])]
chk('严格降序(不升)', all(vals[i] >= vals[i+1] for i in range(199)) and vals[0] > vals[-1])
chk('implied正整数', all(isinstance(v, int) and 0 < v <= 10**14 for v in vals))
snap_slugs = {p['slug'] for p in SNAP['protocols']}
chk('slug均在快照内', set(slugs) <= snap_slugs)
fs_ok = all(3 <= len(r['farm_steps']) <= 12 and all(20 <= len(s.strip()) <= 600 for s in r['farm_steps']) for r in board)
chk('farm_steps 3-12步/20-600字', fs_ok)
chk('farm_steps均6步', all(len(r['farm_steps']) == 6 for r in board))
chk('board无NaN/Inf', not re.search(r'NaN|Infinity', open(os.path.join(OUT,'board.json')).read()))
chk('board<=8MiB', os.path.getsize(os.path.join(OUT,'board.json')) <= 8*1024*1024)

shots = sorted(os.listdir(os.path.join(ROOT, 'screenshots')))
chk('截图3-4张', 3 <= len(shots) <= 4, str(shots))
for f in shots:
    p = os.path.join(ROOT, 'screenshots', f)
    im = Image.open(p); im.verify()
    w, h = Image.open(p).size
    chk(f'截图 {f}', os.path.getsize(p) <= 512*1024 and max(w,h) <= 1440 and min(w,h) >= 800,
        f'{w}x{h} {os.path.getsize(p)}B')

dash = [os.path.join(ROOT,'dashboard',f) for f in os.listdir(os.path.join(ROOT,'dashboard'))]
total = sum(os.path.getsize(p) for p in dash)
chk('dashboard源码<64KB(dossier不截断)', total < 65536, f'{total}B')
chk('dashboard<=4MiB/400文件', total <= 4*1024*1024 and len(dash) <= 400)
http = [p for p in dash if 'http://' in open(p).read() or 'https://' in open(p).read()]
chk('dashboard零http地址', not http, str(http))
chk('dossier<=1.5MiB', os.path.getsize(os.path.join(OUT,'dossier.json')) <= int(1.5*1024*1024),
    str(os.path.getsize(os.path.join(OUT,'dossier.json'))))

# radar 数据一致性
chk('radar rows=200', len(radar['rows']) == 200)
chk('radar与board榜首一致', radar['rows'][0]['slug'] == board[0]['slug'] and radar['rows'][0]['implied_value_usd'] == board[0]['implied_value_usd'])
chk('bear<=base<=bull', all(r['bear_usd'] <= r['implied_value_usd'] <= r['bull_usd'] for r in radar['rows']))
chk('memo top5/avoid3在榜内', set(radar['memo']['top5'] + radar['memo']['avoid3']) <= set(slugs))
chk('validation消融含ensemble', any(a['model']=='ensemble' for a in radar['validation']['ablation']))
chk('params<200KB', os.path.getsize(os.path.join(ROOT,'lib/params.json')) < 200*1024,
    str(os.path.getsize(os.path.join(ROOT,'lib/params.json'))))
print('RESULT:', 'ALL PASS' if not fails else f'{len(fails)} FAIL: {fails}')
sys.exit(1 if fails else 0)
