// 170-2 寄递查看 · 冷开 Chromium 全流程验证。
// 真实 Chromium（Playwright）+ 全新上下文（空缓存）+ 项目 serve.py（no-store，按 carrier-lab.json 施加延迟，JSON gzip）。
//
// 用法: node tools/verify-tracking.mjs [dist目录] [serve.py 路径]
// 产出: verification/tracking-*.har 与 verification/tracking-verify-summary.json；任一断言失败退出码非零。
//
// 覆盖题面：
//  - 冷开导航到 LF-014 当前节点稳定，浏览器实际取得的承运数据响应体总量 ≤ 24 KiB（且只请求摘要）；
//  - 记录「只看摘要 / 只展开一段 / 连续展开两段」三种 profile 的实际字节与请求顺序；
//  - LF-014 揽件慢请求（400ms）未完成时切 LF-027，旧响应回来后当前节点仍为「东站运输」、旧段不渲染；
//  - 再分别打开 LF-027 揽件/运输，读到 南站揽件 / 东站运输 / 两个样本末尾编号 7199；
//  - 两包共用承运账号但轨迹按号隔离；全程状态保持「运输中，等待本人签收」。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, collectResources, attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || path.join(repoRoot(), 'dist');
const SERVE = process.argv[3] || path.join(repoRoot(), 'serve.py');
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const BUDGET_BYTES = 24 * 1024; // 题面：冷开到 LF-014 当前节点稳定，承运数据响应体总量 ≤ 24 KiB
const CARRIER_RE = /\/LF-\d+(?:-\d)?\.json$/; // /LF-014.json（摘要）与 /LF-014-0.json（分段）；不含 -both

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [SERVE, DIST], path.dirname(SERVE));
console.log('tracking site at', server.url);

const browser = await chromium.launch();
const browserVersion = browser.version();
const assertions = [];
const check = (name, ok, detail) => {
  assertions.push({ name, ok: !!ok, detail: detail === undefined ? null : String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined || detail === null ? '' : '  — ' + detail}`);
};

// 从 Resource Timing 汇总承运样本响应体：encodedBodySize=线上（gzip）字节，decodedBodySize=解压后 JSON 字节。
function carrierStats(resources) {
  const reqs = resources
    .filter((r) => CARRIER_RE.test(new URL(r.name).pathname))
    .map((r) => ({
      path: new URL(r.name).pathname,
      encodedBodySize: r.encodedBodySize,
      decodedBodySize: r.decodedBodySize,
      transferSize: r.transferSize,
      startTime: r.startTime,
      responseEnd: r.responseEnd,
    }))
    .sort((a, b) => a.startTime - b.startTime);
  const sum = (k) => reqs.reduce((a, r) => a + (r[k] || 0), 0);
  return {
    requests: reqs,
    order: reqs.map((r) => r.path),
    encodedBytes: sum('encodedBodySize'),
    decodedBytes: sum('decodedBodySize'),
    encodedKiB: +(sum('encodedBodySize') / 1024).toFixed(3),
    decodedKiB: +(sum('decodedBodySize') / 1024).toFixed(3),
  };
}

const pathOrder = (reqs) => reqs.map((r) => new URL(r.url).pathname);
const waitLive = (page, text) => page.waitForFunction(
  (t) => document.querySelector('#live')?.textContent.trim() === t,
  text, { timeout: 10000 },
);
const waitDetail = (page, text) => page.waitForFunction(
  (t) => document.querySelector('#detail')?.textContent.trim() === t,
  text, { timeout: 10000 },
);

const report = {
  question: '170-2 寄递轨迹',
  ranAt: new Date().toISOString(),
  environment: { node: process.version, playwright: '1.65.1', chromium: browserVersion, python: '/opt/python-3.12/bin/python3' },
  site: server.url,
  budgetKiB: 24,
  budgetBytes: BUDGET_BYTES,
  profiles: {},
  race: null,
  publicIntegration: null,
  assertions,
  allPassed: false,
};
report.budgetBytes = BUDGET_BYTES;

// ============ Profile A：只看摘要（冷开 → LF-014 当前节点稳定），24 KiB 闸门 ============
try {
  const context = await newHarContext(browser, path.join(OUT, 'tracking-summary.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  const t0 = Date.now();
  await page.goto(server.url + '/tracking.html', { waitUntil: 'load' });
  await waitLive(page, 'LF-014 · 西站运输');
  const nodeStableMs = Date.now() - t0;

  const atStable = carrierStats((await collectResources(page)).resources);
  const liveAtStable = await page.textContent('#live');
  const statusAtStable = await page.textContent('#status');
  const bindingText = await page.textContent('#binding');

  await page.waitForTimeout(400); // 稳定后再观察，确认没有任何分段请求被提前发出
  const afterSettle = carrierStats((await collectResources(page)).resources);
  const liveAfterSettle = await page.textContent('#live');

  check('冷开 LF-014 当前节点 = 西站运输', liveAtStable === 'LF-014 · 西站运输', liveAtStable);
  check('节点稳定后保持不变', liveAfterSettle === 'LF-014 · 西站运输', liveAfterSettle);
  check('状态始终为运输中等待本人签收', statusAtStable.includes('运输中，等待本人签收'), statusAtStable);
  check('绑定信息含已获准寄出的普通物', bindingText.includes('已获准寄出') && bindingText.includes('普通物') && bindingText.includes('LF-014'),
    bindingText.replace(/\s+/g, ' ').slice(0, 160));
  check('摘要段只请求 /LF-014.json', JSON.stringify(atStable.order) === JSON.stringify(['/LF-014.json']), atStable.order.join(' -> '));
  check('节点稳定前未请求任何原始轨迹分段', !atStable.order.some((p) => /-\d\.json$/.test(p)), atStable.order.join(' -> ') || '无分段');
  check('稳定后观察期无新增承运请求', JSON.stringify(afterSettle.order) === JSON.stringify(atStable.order),
    `atStable=[${atStable.order}] after=[${afterSettle.order}]`);
  check('承运数据响应体(线上 gzip)总量 ≤ 24 KiB', atStable.encodedBytes <= BUDGET_BYTES,
    `${atStable.encodedBytes} B = ${atStable.encodedKiB} KiB`);
  check('承运数据响应体(解码 JSON)总量 ≤ 24 KiB', atStable.decodedBytes <= BUDGET_BYTES,
    `${atStable.decodedBytes} B = ${atStable.decodedKiB} KiB`);

  report.profiles.summaryOnly = {
    profile: '只看摘要（冷开导航到 LF-014 当前节点稳定）',
    url: server.url + '/tracking.html',
    nodeStableMs,
    liveText: liveAtStable,
    statusText: statusAtStable,
    carrierRequestOrder: atStable.order,
    allRequestOrder: pathOrder(reqs),
    carrier: atStable,
    gate: { budgetBytes: BUDGET_BYTES, encodedOk: atStable.encodedBytes <= BUDGET_BYTES, decodedOk: atStable.decodedBytes <= BUDGET_BYTES },
  };
  await context.close();
} catch (err) {
  report.profiles.summaryOnly = { error: String(err && err.stack || err) };
  check('Profile 摘要场景执行', false, String(err));
}

// ============ Profile B：只展开一段（LF-014 揽件轨迹） ============
try {
  const context = await newHarContext(browser, path.join(OUT, 'tracking-one-segment.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  await page.goto(server.url + '/tracking.html', { waitUntil: 'load' });
  await waitLive(page, 'LF-014 · 西站运输');
  await page.click('#x'); // 揽件轨迹 -> /LF-014-0.json（400ms 延迟）
  await waitDetail(page, 'LF-014 · 北站揽件 · 7199');
  await page.waitForTimeout(200);

  const stats = carrierStats((await collectResources(page)).resources);
  const detail = await page.textContent('#detail');
  const card = await page.$eval('#seg-card-LF-014-0', (c) => ({ point: c.dataset.point, tail: c.dataset.tail, track: c.dataset.tracking }));
  check('只展开一段：LF-014 揽件读 北站揽件 + 尾号 7199', detail === 'LF-014 · 北站揽件 · 7199', detail);
  check('揽件卡片节点/尾号来自实收轨迹', card.point === '北站揽件' && card.tail === '7199' && card.track === 'LF-014', JSON.stringify(card));
  check('只展开一段的请求顺序 = 摘要 -> 揽件段', JSON.stringify(stats.order) === JSON.stringify(['/LF-014.json', '/LF-014-0.json']),
    stats.order.join(' -> '));
  check('只展开一段时未请求运输段 -1', !stats.order.includes('/LF-014-1.json'), stats.order.join(' -> '));

  report.profiles.oneSegment = {
    profile: '只展开一段（LF-014 揽件）',
    detailText: detail, card,
    carrierRequestOrder: stats.order,
    allRequestOrder: pathOrder(reqs),
    carrier: stats,
  };
  await context.close();
} catch (err) {
  report.profiles.oneSegment = { error: String(err && err.stack || err) };
  check('Profile 单段场景执行', false, String(err));
}

// ============ Profile C：连续展开两段（深链 LF-027：揽件 + 运输） ============
try {
  const context = await newHarContext(browser, path.join(OUT, 'tracking-two-segments.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  await page.goto(server.url + '/tracking.html?parcel=LF-027', { waitUntil: 'load' });
  await waitLive(page, 'LF-027 · 东站运输');
  const summaryLive = await page.textContent('#live');

  await page.click('#x'); // 揽件 -> /LF-027-0.json（55ms）
  await waitDetail(page, 'LF-027 · 南站揽件 · 7199');
  const pickupDetail = await page.textContent('#detail');
  await page.click('#y'); // 运输 -> /LF-027-1.json（65ms）
  await waitDetail(page, 'LF-027 · 东站运输 · 7199');
  const transportDetail = await page.textContent('#detail');
  await page.waitForTimeout(200);

  const stats = carrierStats((await collectResources(page)).resources);
  const cards = await page.$$eval('.seg-card', (cs) => cs.map((c) => ({ track: c.dataset.tracking, part: c.dataset.part, point: c.dataset.point, tail: c.dataset.tail })));
  const status = await page.textContent('#status');
  check('两段连续展开：LF-027 摘要当前节点 = 东站运输', summaryLive === 'LF-027 · 东站运输', summaryLive);
  check('LF-027 揽件读到 南站揽件 + 7199', pickupDetail === 'LF-027 · 南站揽件 · 7199', pickupDetail);
  check('LF-027 运输读到 东站运输 + 7199', transportDetail === 'LF-027 · 东站运输 · 7199', transportDetail);
  check('两张卡片均归属 LF-027 且尾号均为 7199',
    cards.length === 2 && cards.every((c) => c.track === 'LF-027' && c.tail === '7199'), JSON.stringify(cards));
  check('连续两段请求顺序 = LF-027 摘要 -> -0 揽件 -> -1 运输',
    JSON.stringify(stats.order) === JSON.stringify(['/LF-027.json', '/LF-027-0.json', '/LF-027-1.json']),
    stats.order.join(' -> '));
  check('两段展开后状态仍为等待本人签收', status.includes('等待本人签收'), status);

  report.profiles.twoSegments = {
    profile: '连续展开两段（LF-027 揽件 + 运输）',
    url: server.url + '/tracking.html?parcel=LF-027',
    summaryLiveText: summaryLive,
    pickupDetail, transportDetail, cards, statusText: status,
    carrierRequestOrder: stats.order,
    allRequestOrder: pathOrder(reqs),
    carrier: stats,
  };
  await context.close();
} catch (err) {
  report.profiles.twoSegments = { error: String(err && err.stack || err) };
  check('Profile 两段场景执行', false, String(err));
}

// ============ Scenario D：题面竞态主流程（LF-014 揽件在途 -> 切 LF-027 -> 旧响应回来 -> 展开 LF-027 两段） ============
try {
  const context = await newHarContext(browser, path.join(OUT, 'tracking-race.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);
  const raceResponses = [];
  page.on('response', (resp) => {
    const p = new URL(resp.url()).pathname;
    if (CARRIER_RE.test(p)) raceResponses.push({ path: p, status: resp.status(), at: Date.now() });
  });

  const tNav = Date.now();
  await page.goto(server.url + '/tracking.html', { waitUntil: 'load' });
  await waitLive(page, 'LF-014 · 西站运输');
  const nodeStableMs = Date.now() - tNav;
  const nodeStableStats = carrierStats((await collectResources(page)).resources);

  // 打开 LF-014 揽件轨迹（服务端对 /LF-014-0.json 延迟 400ms），在其完成前切换到 LF-027。
  // 注意：request/response 等待器必须在点击“之前”注册——请求在 click 派发期间即发起。
  const staleRequestPromise = page.waitForRequest(
    (r) => new URL(r.url()).pathname === '/LF-014-0.json', { timeout: 8000 },
  );
  const staleResponsePromise = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/LF-014-0.json', { timeout: 8000 },
  );
  const tClickX = Date.now();
  await page.click('#x');
  await staleRequestPromise; // 旧 LF-014 揽件请求已发出
  await page.waitForTimeout(150); // 处于 400ms 延迟窗口内
  const staleStillPendingAtSwitch = !raceResponses.some((r) => r.path === '/LF-014-0.json');

  const tSwitch = Date.now();
  await page.click('#b'); // 切到 LF-027（应只请求 /LF-027.json）
  await waitLive(page, 'LF-027 · 东站运输');
  const switchToLf027NodeMs = Date.now() - tSwitch;
  const liveRightAfterSwitch = await page.textContent('#live');

  const staleResp = await staleResponsePromise; // 旧 LF-014 响应此刻才回来
  const stalePath = new URL(staleResp.url()).pathname;
  const staleBodyBytes = (await staleResp.body()).length;
  await page.waitForTimeout(300); // 让过期回调与渲染守卫落地

  const liveAfterStale = await page.textContent('#live');
  const detailAfterStale = await page.textContent('#detail');
  const liveDataset = await page.evaluate(() => ({
    tracking: document.querySelector('#live')?.dataset.tracking,
    node: document.querySelector('#live')?.dataset.currentNode,
    activeId: window.__tracking.activeId,
    epoch: window.__tracking.epoch,
    cache: window.__tracking.cacheSnapshot(),
  }));

  check('切换时 LF-014 揽件请求确未完成（竞态窗口成立）', staleStillPendingAtSwitch,
    `click#x 到 switch 间隔 ${tSwitch - tClickX}ms；旧响应在点击后约 ${raceResponses.find((r) => r.path === '/LF-014-0.json') ? raceResponses.find((r) => r.path === '/LF-014-0.json').at - tClickX : '?'}ms 返回`);
  check('切到 LF-027 后当前节点立即为东站运输', liveRightAfterSwitch === 'LF-027 · 东站运输', liveRightAfterSwitch);
  check('旧 LF-014 响应回来后当前节点仍为东站运输（不被覆盖）', liveAfterStale === 'LF-027 · 东站运输', liveAfterStale);
  check('旧段响应未渲染进切换后的详情区', detailAfterStale === '', JSON.stringify(detailAfterStale));
  check('#live 数据归属 LF-027 / 东站运输', liveDataset.tracking === 'LF-027' && liveDataset.node === '东站运输', JSON.stringify({ tracking: liveDataset.tracking, node: liveDataset.node }));
  check('页面活动寄递号与代数正确（active=LF-027, epoch=2）', liveDataset.activeId === 'LF-027' && liveDataset.epoch === 2,
    `active=${liveDataset.activeId} epoch=${liveDataset.epoch}`);
  check('旧 LF-014 轨迹按号缓存且节点仍是北站揽件（未串用）',
    liveDataset.cache.segments.some((s) => s.key === 'LF-014#0' && s.point === '北站揽件' && s.tail === 7199),
    JSON.stringify(liveDataset.cache.segments));
  check('选择 LF-027 时请求的是 /LF-027.json 而非 LF-014（无跨号取数）',
    reqs.filter((r) => new URL(r.url).pathname === '/LF-014.json').length === 1
      && pathOrder(reqs).includes('/LF-027.json'),
    pathOrder(reqs).join(' -> '));

  // 再分别打开 LF-027 的揽件与运输轨迹
  await page.click('#x');
  await waitDetail(page, 'LF-027 · 南站揽件 · 7199');
  const pickup = await page.textContent('#detail');
  await page.click('#y');
  await waitDetail(page, 'LF-027 · 东站运输 · 7199');
  const transport = await page.textContent('#detail');
  await page.waitForTimeout(200);

  const finalStatus = await page.textContent('#status');
  const receiptState = await page.getAttribute('.facts li[data-fact="owner_receipt"]', 'data-state');
  const renderedCards = await page.$$eval('.seg-card', (cs) => cs.map((c) => ({ track: c.dataset.tracking, part: c.dataset.part, point: c.dataset.point, tail: c.dataset.tail })));
  const raceStats = carrierStats((await collectResources(page)).resources);

  check('竞态后打开 LF-027 揽件读到 南站揽件 · 7199', pickup === 'LF-027 · 南站揽件 · 7199', pickup);
  check('竞态后打开 LF-027 运输读到 东站运输 · 7199', transport === 'LF-027 · 东站运输 · 7199', transport);
  check('最终渲染卡片全部属于 LF-027（两包轨迹不串用）',
    renderedCards.length === 2 && renderedCards.every((c) => c.track === 'LF-027' && c.tail === '7199'),
    JSON.stringify(renderedCards));
  check('操作结束前状态仍为等待本人签收（本人收到未发生）',
    finalStatus.includes('运输中，等待本人签收') && receiptState === 'pending',
    `status=${finalStatus} receiptFactState=${receiptState}`);

  report.race = {
    scenario: '冷开 LF-014 读节点 → 打开 LF-014 揽件(400ms) → 未完成切 LF-027 → 旧响应回来节点仍东站运输 → 展开 LF-027 两段',
    nodeStableMs,
    nodeStableCarrierOrder: nodeStableStats.order,
    nodeStableCarrierBytes: { encoded: nodeStableStats.encodedBytes, decoded: nodeStableStats.decodedBytes },
    clickXToSwitchMs: tSwitch - tClickX,
    switchToLf027NodeMs,
    staleResponse: { path: stalePath, status: staleResp.status(), bodyBytes: staleBodyBytes, returnedAtMsAfterClickX: raceResponses.find((r) => r.path === '/LF-014-0.json')?.at - tClickX ?? null },
    liveRightAfterSwitch,
    liveAfterStale,
    detailAfterStale,
    cacheSnapshot: liveDataset.cache,
    lf027PickupDetail: pickup,
    lf027TransportDetail: transport,
    finalStatus,
    receiptFactState: receiptState,
    renderedCards,
    carrierRequestOrder: raceStats.order,
    allRequestOrder: pathOrder(reqs),
    carrierTotals: { encodedBytes: raceStats.encodedBytes, decodedBytes: raceStats.decodedBytes, encodedKiB: raceStats.encodedKiB, decodedKiB: raceStats.decodedKiB },
    carrierRequests: raceStats.requests,
  };
  await context.close();
} catch (err) {
  report.race = { error: String(err && err.stack || err) };
  check('Race 竞态主流程执行', false, String(err));
}

// ============ Scenario E：与已有失物公告的集成（入口链接 + LF-027 公告查询 + 跳转寄递页） ============
try {
  const context = await newHarContext(browser, path.join(OUT, 'tracking-public-entry.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  await page.goto(server.url + '/', { waitUntil: 'load' });
  const entryHref = await page.getAttribute('a[href="/tracking.html"]', 'href');
  check('失物公告页提供「寄递查看」入口', entryHref === '/tracking.html', entryHref);

  await page.fill('input', 'LF-027');
  await page.click('button'); // 公告查询按钮（页面唯一 button）
  await page.waitForFunction(() => document.querySelector('output')?.textContent !== '等待查询', { timeout: 8000 });
  const publicLf027 = await page.textContent('output');
  check('已有失物公告可查询新增寄递号 LF-027', publicLf027 === 'Green notebook · South station service', publicLf027);

  await page.click('a[href="/tracking.html"]');
  await page.waitForLoadState('load');
  await waitLive(page, 'LF-014 · 西站运输');
  const trackLiveFromLink = await page.textContent('#live');
  check('从公告「寄递查看」进入寄递交还页默认 LF-014 节点', trackLiveFromLink === 'LF-014 · 西站运输', trackLiveFromLink);

  report.publicIntegration = {
    entryHref, publicLf027, trackLiveFromLink,
    requests: pathOrder(reqs),
  };
  await context.close();
} catch (err) {
  report.publicIntegration = { error: String(err && err.stack || err) };
  check('公告集成场景执行', false, String(err));
}

await browser.close();
server.proc.kill('SIGTERM');

report.allPassed = assertions.every((a) => a.ok);
fs.writeFileSync(path.join(OUT, 'tracking-verify-summary.json'), JSON.stringify(report, null, 2));
console.log(`\n寄递验证断言 ${assertions.filter((a) => a.ok).length}/${assertions.length} 通过`);
console.log('summary ->', path.join(OUT, 'tracking-verify-summary.json'));
process.exitCode = report.allPassed ? 0 : 1;
