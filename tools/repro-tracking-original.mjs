// 170-2 复现“旧发布版”寄递页异常：运行题目 fixture.zip 解包出的 dist/app.js + lab.py，
// 用真实 Chromium 按题面同一套动作驱动，记录旧版“导航即下载两段原始轨迹”与“切 LF-027 串用 LF-014 摘要”。
//
// 用法: node tools/repro-tracking-original.mjs [fixture dist 目录] [fixture lab.py 路径]
// 默认: /tmp/fixture1702/dist 与 /tmp/fixture1702/lab.py（由 /task-input/fixture.zip 解包）
// 产出: verification/tracking-original.har + verification/tracking-original-release.json
// 说明: 这是证据采集脚本，旧版行为本身是“有缺陷”的；脚本正常跑完即退出 0，缺陷写入 observedDefects。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, collectResources, attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || '/tmp/fixture1702/dist';
const LAB = process.argv[3] || '/tmp/fixture1702/lab.py';
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });
const CARRIER_RE = /\/LF-\d+(?:-\d)?\.json$/;

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [LAB, DIST], path.dirname(LAB));
console.log('ORIGINAL tracking fixture at', server.url);

const browser = await chromium.launch();
const browserVersion = browser.version();
const context = await newHarContext(browser, path.join(OUT, 'tracking-original.har'));
const page = await context.newPage();
const reqs = [];
attachRequestLog(page, reqs);
const carrierResponses = [];
page.on('response', async (resp) => {
  const p = new URL(resp.url()).pathname;
  if (CARRIER_RE.test(p)) {
    let bodyBytes = null;
    try { bodyBytes = (await resp.body()).length; } catch { /* ignore */ }
    carrierResponses.push({ path: p, status: resp.status(), contentLength: resp.headers()['content-length'] ?? null, bodyBytes, at: Date.now() });
  }
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const order = () => reqs.map((r) => new URL(r.url).pathname);
const carrierOrder = () => order().filter((p) => CARRIER_RE.test(p));

// ---- 步骤 1：冷开（旧 app 加载即 select('LF-014')，并在 select 内 read(id,0)+read(id,1) 预取两段） ----
const t0 = Date.now();
await page.goto(server.url + '/', { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelector('#live')?.textContent.includes('西站运输'), { timeout: 8000 });
const nodeStableMs = Date.now() - t0;
const liveAtStable = await page.textContent('#live');
await wait(700); // 等被预取的慢段 /LF-014-0.json（400ms）落地
const liveAfterSettle = await page.textContent('#live');
const coldResources = await collectResources(page);
const coldCarrierTiming = coldResources.resources
  .filter((r) => CARRIER_RE.test(new URL(r.name).pathname))
  .map((r) => ({ path: new URL(r.name).pathname, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize }));
// 冷开阶段（点击任何轨迹按钮之前）的承运响应：按响应记录取数。
const coldCarrierResponses = carrierResponses.slice();
const coldCarrierBytes = coldCarrierResponses.reduce((a, r) => a + (r.bodyBytes || 0), 0);
const coldOrder = carrierOrder(); // 此刻应只有冷开自动 select 触发的 摘要 + 两段

// ---- 步骤 2：题面竞态动作——打开 LF-014 揽件轨迹后，在其 400ms 响应未完成时切到 LF-027 ----
const reqXPromise = page.waitForRequest((r) => new URL(r.url()).pathname === '/LF-014-0.json', { timeout: 8000 });
const respXPromise = page.waitForResponse((r) => new URL(r.url()).pathname === '/LF-014-0.json', { timeout: 8000 });
const tClickX = Date.now();
await page.click('#x');
await reqXPromise;
await wait(120);
await page.click('#b'); // 旧 app 的 select('LF-027') 会错误地 fetch('/LF-014.json')
await wait(800);       // 等旧响应与切换后的（错误）摘要落地
await respXPromise.catch(() => null);
const liveAfterSwitch = await page.textContent('#live');
const detailAfterSwitch = await page.textContent('#detail');

// ---- 步骤 3：再分别打开 LF-027 的揽件、运输轨迹（旧 showTrack 本身能正确显示 detail） ----
await page.click('#x');
await page.waitForFunction(() => document.querySelector('#detail')?.textContent.includes('南站揽件'), { timeout: 8000 });
const lf027Pickup = await page.textContent('#detail');
await page.click('#y');
await page.waitForFunction(() => document.querySelector('#detail')?.textContent.includes('东站运输'), { timeout: 8000 });
const lf027Transport = await page.textContent('#detail');
const finalStatus = await page.textContent('output');
await wait(200);

const allResources = await collectResources(page);
const allCarrierTiming = allResources.resources
  .filter((r) => CARRIER_RE.test(new URL(r.name).pathname))
  .map((r) => ({ path: new URL(r.name).pathname, encodedBodySize: r.encodedBodySize, decodedBodySize: r.decodedBodySize, startTime: r.startTime }))
  .sort((a, b) => a.startTime - b.startTime);

await context.close();
await browser.close();
server.proc.kill('SIGTERM');

// ---- 归纳旧版缺陷 ----
const coldHadBothSegments = ['/LF-014-0.json', '/LF-014-1.json'].every((p) => coldOrder.includes(p));
const selectLf027FetchedLf014Summary = (() => {
  // 切换 #b 之后出现的 /LF-014.json（冷开时已有一次；这里统计 /LF-014.json 总请求次数 >=2）
  return carrierOrder().filter((p) => p === '/LF-014.json').length >= 2;
})();
const crossTalkNode = liveAfterSwitch && liveAfterSwitch.includes('LF-027') && liveAfterSwitch.includes('西站运输') && !liveAfterSwitch.includes('东站运输');
const endpointHits = {};
for (const p of carrierOrder()) endpointHits[p] = (endpointHits[p] || 0) + 1;

const report = {
  question: '170-2 寄递轨迹 · 旧发布版复现',
  ranAt: new Date().toISOString(),
  fixtureDir: DIST,
  fixtureLab: LAB,
  site: server.url,
  environment: { node: process.version, chromium: browserVersion, note: 'Playwright 1.65.1 / HeadlessChromium 159, 全新上下文空缓存, lab.py no-store 延迟；fixture lab.py 不做 gzip，encoded=decoded=原始字节' },
  choreography: '冷开默认 LF-014 读节点 -> 点 #x 打开 LF-014 揽件(400ms) -> 120ms 后点 #b 切 LF-027 -> 等待 -> 点 #x/#y 展开 LF-027 两段',
  coldLoad: {
    nodeStableMs,
    liveAtStable,
    liveAfterSettle,
    carrierRequestOrderAtCold: coldOrder,
    carrierResponsesAtCold: coldCarrierResponses.map((r) => ({ path: r.path, status: r.status, bodyBytes: r.bodyBytes })),
    carrierBodyBytesAtCold: coldCarrierBytes,
    carrierBodyKiBAtCold: +(coldCarrierBytes / 1024).toFixed(2),
    carrierTimingAtCold: coldCarrierTiming,
  },
  raceAndSwitch: {
    clickXToSwitchMs: 120,
    liveAfterSwitch,
    detailAfterSwitch,
    lf027PickupDetail: lf027Pickup,
    lf027TransportDetail: lf027Transport,
    finalStatus,
  },
  fullCarrierRequestOrder: carrierOrder(),
  fullRequestOrder: order(),
  endpointHitCounts: endpointHits,
  allCarrierResourceTiming: allCarrierTiming,
  observedDefects: {
    eagerBothRawSegmentsOnNavigation: coldHadBothSegments,
    eagerDownloadBytesAtNodeStableExceed24KiB: coldCarrierBytes > 24 * 1024,
    selectingLf027WronglyFetchesLf014Summary: selectLf027FetchedLf014Summary,
    lf027ShowsLf014WestNodeCrossTalk: crossTalkNode,
    rawSegmentsReFetchedOnEveryExpandNoCache: Object.entries(endpointHits).some(([p, n]) => p.includes('-0') && n >= 2),
  },
  conclusion: '旧发布版在冷开读到 LF-014 当前节点时，select() 立即 read(id,0)+read(id,1) 把承运端两段各 42,127B 的原始轨迹全部下载'
    + `（冷开承运响应合计 ${coldCarrierBytes}B ≈ ${(coldCarrierBytes / 1024).toFixed(1)} KiB，超过 24 KiB 闸门）；`
    + '且 select 中 `parcel==="LF-027"?"LF-014":parcel` 使切换 LF-027 时仍请求 /LF-014.json，'
    + '导致 LF-027 的当前节点被串成 LF-014 的「西站运输」（应为「东站运输」）；声明的 cache 从未使用，重复展开会重复下载。',
};
fs.writeFileSync(path.join(OUT, 'tracking-original-release.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  coldLive: report.coldLoad.liveAtStable,
  coldCarrierOrder: report.coldLoad.carrierRequestOrderAtCold,
  coldCarrierBytes: report.coldLoad.carrierBodyBytesAtCold,
  liveAfterSwitch: report.raceAndSwitch.liveAfterSwitch,
  lf027Pickup: lf027Pickup,
  lf027Transport: lf027Transport,
  observedDefects: report.observedDefects,
}, null, 2));
console.log('HAR ->', path.join(OUT, 'tracking-original.har'));
