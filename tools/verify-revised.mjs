// 修订版全流程浏览器验证：真实 Chromium、空缓存、lab.json 延迟生效。
// 用法: node tools/verify-revised.mjs [dist目录] [serve.py 路径]
// 产出: verification/revised-*.har + verification/verify-summary.json；任一断言失败则退出码非零。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, collectResources, scriptStats,
  attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || path.join(repoRoot(), 'dist');
const SERVE = process.argv[3] || path.join(repoRoot(), 'serve.py');
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const COUNTER_ASSETS = ['staff-core.js', 'handover.js', 'inventory.js', 'staff-reference.txt'];
const BUDGET_BYTES = 28 * 1024;

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [SERVE, DIST], path.dirname(SERVE));
console.log('revised site at', server.url);

const browser = await chromium.launch();
const assertions = [];
const check = (name, ok, detail) => {
  assertions.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const counterHits = (reqs) => reqs.filter((u) => COUNTER_ASSETS.some((a) => u.endsWith(a)));
const summary = { site: server.url, scenarios: {} };

// ============ 场景 1：公众会话。导航1 空缓存开公告查 LF-014；导航2 点柜台入口（游客） ============
{
  const context = await newHarContext(browser, path.join(OUT, 'revised-public.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  const t0 = Date.now();
  await page.goto(server.url + '/', { waitUntil: 'load' });
  await page.click('button');                       // 输入框预填 LF-014
  await page.waitForFunction(() => document.querySelector('output')?.textContent !== '等待查询');
  const navToResultMs = Date.now() - t0;
  const result = await page.textContent('output');
  const nav1 = await collectResources(page);
  const stats = scriptStats(nav1.resources);
  const nav1Urls = reqs.map((r) => r.url);

  check('公众查询结果', result === 'Blue flask · East/West service', result);
  check('公众段脚本压缩字节 ≤ 28 KiB', stats.compressedScriptBytes <= BUDGET_BYTES,
    `${stats.compressedScriptBytes}B = ${(stats.compressedScriptBytes / 1024).toFixed(2)} KiB（解码 ${stats.decodedScriptBytes}B）`);
  check('公众段无柜台资产请求', counterHits(nav1Urls).length === 0,
    counterHits(nav1Urls).join(',') || '无');
  const pageText = await page.textContent('body');
  check('公众页不泄露存放地点/认领证据/工作人员指引',
    !/(HANDOVER|INVENTORY|认领证据|实际归属|实际存放|工作人员指引)/.test(pageText), '页面文本检查');

  // 导航2：同一公众会话点击柜台入口 → 应被门控且仍不拉柜台资产
  const nav2Start = reqs.length;
  await page.click('a[href="/clerk.html"]');
  await page.waitForLoadState('load');
  await page.waitForTimeout(300);
  const gate = await page.textContent('#app');
  const nav2Urls = reqs.slice(nav2Start).map((r) => r.url);
  check('公众会话点柜台入口被门控', gate === '此页面需要柜台身份', gate);
  check('门控页仍无柜台资产请求', counterHits(nav2Urls).length === 0,
    counterHits(nav2Urls).join(',') || '无');

  summary.scenarios.public = {
    navToResultMs, queryResult: result,
    compressedScriptBytes: stats.compressedScriptBytes,
    compressedScriptKiB: +(stats.compressedScriptBytes / 1024).toFixed(2),
    decodedScriptBytes: stats.decodedScriptBytes,
    scripts: stats.scripts,
    nav1Requests: nav1Urls,
    nav2GateText: gate,
    nav2Requests: nav2Urls,
  };
  await context.close();
}

// 柜台流程公共步骤：冷开柜台（addInitScript 模拟本地角色）→ 移交 → 确认接收
async function openClerkAndTransfer(context, page, reqs) {
  await page.goto(server.url + '/clerk.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('output')?.textContent?.startsWith('LF-014'));
  const initial = await page.textContent('output');

  await page.click('#go');                          // 移交到 West（登记拟移交 + 交接指引）
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('HANDOVER-012'));
  const afterPlan = await page.textContent('output');

  await page.click('#verify');                      // 核实际原站：拟移交不得计入
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('实际归属'));
  const verifyText = await page.textContent('article');

  await page.click('#recv');                        // 确认接收 → 归属变更为 West
  await page.waitForFunction(() => document.querySelector('output')?.textContent?.includes('West'));
  const afterRecv = await page.textContent('output');
  return { initial, afterPlan, verifyText, afterRecv };
}

// ============ 场景 2：柜台冷开，只移交便结束 ============
{
  const context = await newHarContext(browser, path.join(OUT, 'revised-clerk-transfer.har'));
  await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  const r = await openClerkAndTransfer(context, page, reqs);
  const res = await collectResources(page);
  const stats = scriptStats(res.resources);

  check('柜台初始归属 East', r.initial === 'LF-014 · East', r.initial);
  check('登记拟移交后归属仍为 East', r.afterPlan === 'LF-014 · East', r.afterPlan);
  check('拟移交不计入实际归属', r.verifyText.includes('实际归属：East')
    && r.verifyText.includes('未确认接收，不计入实际归属'), r.verifyText.replace(/\n/g, ' | '));
  check('确认接收后归属 West', r.afterRecv === 'LF-014 · West', r.afterRecv);
  check('只移交流程未请求 inventory.js', !reqs.some((q) => q.url.endsWith('inventory.js')), '');

  summary.scenarios.clerkTransferOnly = {
    ...r,
    cumulativeCompressedScriptBytes: stats.compressedScriptBytes,
    cumulativeCompressedScriptKiB: +(stats.compressedScriptBytes / 1024).toFixed(2),
    cumulativeDecodedScriptBytes: stats.decodedScriptBytes,
    scripts: stats.scripts,
    requestOrder: reqs.map((q) => `${q.method} ${new URL(q.url).pathname}`),
  };
  await context.close();
}

// ============ 场景 3：柜台冷开，移交后紧接着打开保管历史 ============
{
  const context = await newHarContext(browser, path.join(OUT, 'revised-clerk-transfer-history.har'));
  await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);

  const r = await openClerkAndTransfer(context, page, reqs);

  // 紧接着点击“打开保管历史”，计时到指引可读
  const tClick = Date.now();
  await page.click('#hist');
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('INVENTORY-012'));
  const clickToGuidanceMs = Date.now() - tClick;
  const lastActionMs = await page.evaluate(() => window.lastActionMs);
  const histText = await page.textContent('article');
  const eventLines = await page.$$eval('article p[data-event]', (ns) => ns.map((n) => n.textContent));

  check('历史指引可读（INVENTORY-012）', histText.includes('INVENTORY-012'), '');
  check('保管历史含拟移交与已确认接收两条事件',
    eventLines.some((t) => t.includes('拟移交')) && eventLines.some((t) => t.includes('已确认接收')),
    eventLines.join(' | '));

  // 复验：移交后再核实际归属 = West
  await page.click('#verify');
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('实际归属：West'));
  const verifyAfter = await page.textContent('article');
  check('移交后核实际归属为 West', verifyAfter.includes('实际归属：West'), verifyAfter);

  // 复验：刷新（同一会话）后 West 与历史仍在（归属源自保管日志）
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('output')?.textContent?.startsWith('LF-014'));
  const afterReload = await page.textContent('output');
  await page.click('#hist');
  await page.waitForFunction(() => document.querySelector('article')?.textContent?.includes('INVENTORY-012'));
  const eventsAfterReload = await page.$$eval('article p[data-event]', (ns) => ns.map((n) => n.textContent));
  check('刷新后归属保持 West', afterReload === 'LF-014 · West', afterReload);
  check('刷新后保管历史保持', eventsAfterReload.length === 2, eventsAfterReload.join(' | '));

  const res = await collectResources(page);   // 注：reload 后仅含 reload 段资源
  const order = [];
  for (const q of reqs) {
    const p = new URL(q.url).pathname;
    if (!order.includes(p)) order.push(p);
  }
  summary.scenarios.clerkTransferThenHistory = {
    ...r,
    historyClickToGuidanceMs: clickToGuidanceMs,
    historyClickToGuidanceMsInPage: Math.round(lastActionMs * 100) / 100,
    historyEvents: eventLines,
    verifyAfterTransfer: verifyAfter,
    afterReload,
    eventsAfterReload,
    firstSeenRequestOrder: order,
    allRequests: reqs.map((q) => `${q.method} ${new URL(q.url).pathname}`),
  };
  await context.close();
}

// ============ 场景 4：公众会话直接访问 /clerk.html ============
{
  const context = await newHarContext(browser, path.join(OUT, 'revised-public-direct-clerk.har'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);
  await page.goto(server.url + '/clerk.html', { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const gate = await page.textContent('#app');
  const urls = reqs.map((r) => r.url);
  check('公众会话直访柜台被门控', gate === '此页面需要柜台身份', gate);
  check('直访柜台不加载任何柜台资产', counterHits(urls).length === 0,
    counterHits(urls).join(',') || '无');
  summary.scenarios.publicDirectClerk = { gateText: gate, requests: urls };
  await context.close();
}

await browser.close();
server.proc.kill('SIGTERM');

summary.assertions = assertions;
summary.allPassed = assertions.every((a) => a.ok);
fs.writeFileSync(path.join(OUT, 'verify-summary.json'), JSON.stringify(summary, null, 2));
console.log(`\n断言 ${assertions.filter((a) => a.ok).length}/${assertions.length} 通过`);
console.log('summary ->', path.join(OUT, 'verify-summary.json'));
process.exitCode = summary.allPassed ? 0 : 1;
