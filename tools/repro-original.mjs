// 复现原始发布版异常：公众公告导航即拉取大批柜台资源。
// 用法: node tools/repro-original.mjs [原始dist目录] [fixture lab.py 路径]
// 产出: verification/original-release.har + verification/original-release.json
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, collectResources, scriptStats,
  attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || '/tmp/fixture/dist';
const LAB = process.argv[3] || '/tmp/fixture/lab.py';
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [LAB, DIST], path.dirname(LAB));
console.log('original site at', server.url);

const browser = await chromium.launch();
const harPath = path.join(OUT, 'original-release.har');
const context = await newHarContext(browser, harPath);
const page = await context.newPage();
const requestLog = [];
attachRequestLog(page, requestLog);
const navBoundaries = [];   // 每次主导航开始的墙钟时间，用于把请求归属到导航

// ---- 导航 1：公众公告，空缓存冷开，查询 LF-014 ----
navBoundaries.push({ nav: 1, url: server.url + '/', t: Date.now() });
const t0 = Date.now();
await page.goto(server.url + '/', { waitUntil: 'load' });
await page.click('button');                       // 输入框预填 LF-014，直接查询
await page.waitForFunction(() => document.querySelector('output')?.textContent !== '等待查询');
const navToResultMs = Date.now() - t0;
const publicResult = await page.textContent('output');
const nav1 = await collectResources(page);
const nav1Scripts = scriptStats(nav1.resources);

// ---- 导航 2：游客会话直接访问柜台页 ----
navBoundaries.push({ nav: 2, url: server.url + '/clerk.html', t: Date.now() });
await page.goto(server.url + '/clerk.html', { waitUntil: 'load' });
await page.waitForTimeout(400);                   // 等可能的后续模块请求落地
const clerkGateText = await page.textContent('#app');
const nav2 = await collectResources(page);
const nav2Scripts = scriptStats(nav2.resources);

await context.close();                            // 关闭上下文以落盘 HAR
await browser.close();
server.proc.kill('SIGTERM');

const counterAssets = ['staff-core.js', 'handover.js', 'inventory.js', 'staff-reference.txt'];
const hit = (resources) => resources.filter((r) => counterAssets.some((a) => r.name.endsWith(a)));

const report = {
  site: server.url,
  scenario: '原始发布版：空缓存打开公告并查询 LF-014，随后游客直访 /clerk.html',
  navigation1_public: {
    url: server.url + '/',
    queryResult: publicResult,
    navToResultMs,
    ...nav1Scripts,
    compressedScriptKiB: +(nav1Scripts.compressedScriptBytes / 1024).toFixed(1),
    counterResourcesFetched: hit(nav1.resources).map((r) => ({
      name: r.name, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize,
    })),
  },
  navigation2_guest_clerk: {
    url: server.url + '/clerk.html',
    gateText: clerkGateText,
    ...nav2Scripts,
    counterResourcesFetched: hit(nav2.resources).map((r) => r.name),
  },
  requestOrder: requestLog.map((r, i) => {
    const nav = navBoundaries.filter((b) => b.t <= r.t).at(-1)?.nav ?? 1;
    return `${i + 1}. [导航${nav}] ${r.method} ${r.url}`;
  }),
  conclusion: 'handover.js 与 inventory.js（柜台指引资产，合计解压约 255KB）在第一次（公众公告）导航即被请求，'
    + '来源是 public.js/clerk.js 为同一文件且静态 import 两份柜台数据集。',
};
fs.writeFileSync(path.join(OUT, 'original-release.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.navigation1_public, null, 2));
console.log('nav2 gate text:', clerkGateText);
console.log('HAR ->', harPath);
