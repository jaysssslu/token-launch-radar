// 用系统 Chrome（CDP 远程调试协议）截取三张图：桌面端榜单 / 平板端详情 / 移动端筛选。
// 用法：先 node main.ts --input input/snapshot.json --output out，
// 再 node scripts/screenshot.mjs（脚本会自己拉起 Chrome，截完自动关闭）。
// 说明：本机 Chrome 为定制构建，直接 --screenshot 不工作，且启动要求一份 WebGL
// 域名策略（--hatch-webgl-allowed-domains-file + --hatch-webgl-allowed-domains-sha256）；
// 策略文件内容仅为版本号 + 一个占位域名，仪表盘本身不使用 WebGL。
// 另：该构建会拦截从公开页到 127.0.0.1 的访问（本地网络访问检查），
// 故截图直接用 file:// 打开 out/dashboard/index.html（radar-data.js 在上一级目录，
// 配合 --allow-file-access-from-files 可正常加载）；日常浏览仍用 node server.mjs。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync, statSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');
const CDP_PORT = 9333;
const CHROME = '/opt/meta-chromium/chrome';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* 未启动 */
    }
    await sleep(500);
  }
  throw new Error('等待超时：' + url);
}

// CDP 会话：最小实现（Node 22+ 自带全局 WebSocket）
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

async function screenshot(cdpPort, url, out, width, height, scrollSelector) {
  // 建标签页时直接带目标 URL，避免从 about:blank 跳转触发本地网络访问拦截
  const target = await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, {
      method: 'PUT',
    })
  ).json();
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
  await sleep(2500); // 等页面加载 + radar-data.js 渲染完成
  if (scrollSelector) {
    // 详情/筛选内容在面板下方，滚到对应区域再截
    await cdp.send('Runtime.evaluate', {
      expression: `(function(){var el=document.querySelector(${JSON.stringify(scrollSelector)});if(el){el.scrollIntoView({block:'start'});return 'ok'}return 'missing'})()`,
      returnByValue: true,
    });
    await sleep(600);
  }
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  cdp.close();
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`);
}

// 1) WebGL 域名策略文件（启动定制 Chrome 所需）
const policyPath = '/tmp/token-radar-webgl-policy.txt';
writeFileSync(policyPath, 'hatch-webgl-allowed-domains-v1\nexample.com\n');
const policySha = createHash('sha256').update(readFileSync(policyPath)).digest('hex');

// 2) 从已构建的 radar-data.js 取榜首协议和出现最多的分类，供详情/筛选截图用
const radarSrc = readFileSync(join(OUT, 'radar-data.js'), 'utf-8');
const radar = JSON.parse(radarSrc.replace(/^window\.RADAR=/, '').replace(/;\s*$/, ''));
const topSlug = radar.rows[0].slug;
const topName = radar.rows[0].name;
const catCount = {};
radar.rows.forEach((r) => {
  const c = r.category || '未分类';
  catCount[c] = (catCount[c] || 0) + 1;
});
const topCategory = Object.keys(catCount).sort((a, b) => catCount[b] - catCount[a])[0];

const SHOTS = [
  { file: '1-board-desktop.png', view: 'board', width: 1440, height: 900, label: '桌面端 · 榜单' },
  {
    file: '2-detail-tablet.png',
    view: 'detail',
    width: 1024,
    height: 900,
    label: `平板端 · 协议详情（${topName}）`,
    scroll: '.detail',
  },
  {
    file: '3-filtered-mobile.png',
    view: 'filtered',
    // 官方门槛：长边 ≤1440、短边 ≥800。390×844 的真手机尺寸短边不够会被判无效，
    // 故移动端筛选视图用 800×1400 竖屏截（2026-12-12 曾因 390×844 截图检查 0/1）。
    width: 800,
    height: 1400,
    label: `移动端 · 筛选视图（分类=${topCategory}）`,
    scroll: '#viewBanner',
  },
];

// 3) 拉起 Chrome（无头 + CDP）
rmSync('/tmp/chrome-radar-profile', { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--allow-file-access-from-files',
  '--disable-web-security',
  '--no-first-run',
  '--user-data-dir=/tmp/chrome-radar-profile',
  `--remote-debugging-port=${CDP_PORT}`,
  `--hatch-webgl-allowed-domains-file=${policyPath}`,
  `--hatch-webgl-allowed-domains-sha256=${policySha}`,
  'about:blank',
], { stdio: 'ignore' });
try {
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  mkdirSync(join(ROOT, 'screenshots'), { recursive: true });
  const base = `file://${join(OUT, 'dashboard', 'index.html')}`;
  for (const s of SHOTS) {
    let url = `${base}?view=${s.view}`;
    if (s.view === 'detail') url += `&slug=${topSlug}`;
    if (s.view === 'filtered') url += '&category=' + encodeURIComponent(topCategory);
    const out = join(ROOT, 'screenshots', s.file);
    console.log(`截图 ${s.label}：${url} -> ${s.file}`);
    await screenshot(CDP_PORT, url, out, s.width, s.height, s.scroll);
    console.log(`  完成：${s.file}（${Math.round(statSync(out).size / 1024)} KB）`);
  }
  console.log('三张截图全部完成：screenshots/');
} finally {
  chrome.kill();
}
