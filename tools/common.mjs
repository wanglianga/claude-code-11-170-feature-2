// 公共工具：启动被测静态服务、创建带 HAR 记录的真实 Chromium 上下文、采集性能数据。
// 运行环境：本容器内全局 playwright（/opt/node-22/lib/node_modules/playwright）+ 镜像自带 Chromium。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

export async function loadPlaywright() {
  const candidates = [
    'playwright',
    '/opt/node-22/lib/node_modules/playwright/index.mjs',
  ];
  for (const c of candidates) {
    try {
      return await import(c);
    } catch { /* try next */ }
  }
  throw new Error('playwright not resolvable; set NODE_PATH=/opt/node-22/lib/node_modules');
}

// 启动一个静态服务器子进程（lab.py / serve.py 均会打印一行 URL）。
export function startServer(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      const line = buf.split('\n')[0].trim();
      if (/^https?:\/\//.test(line)) {
        clearTimeout(timer);
        resolve({ url: line, proc });
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early: ${code}`));
    });
  });
}

// 采集页面当前已加载资源的性能数据（同源，无 TAO 限制）。
// encodedBodySize = 线上传输的压缩后响应体字节；decodedBodySize = 解压后字节。
export async function collectResources(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource').map((r) => ({
      name: r.name,
      initiatorType: r.initiatorType,
      startTime: Math.round(r.startTime * 100) / 100,
      fetchStart: Math.round(r.fetchStart * 100) / 100,
      responseEnd: Math.round(r.responseEnd * 100) / 100,
      transferSize: r.transferSize,
      encodedBodySize: r.encodedBodySize,
      decodedBodySize: r.decodedBodySize,
    }));
    return {
      navigation: nav ? {
        url: nav.name,
        domContentLoaded: Math.round(nav.domContentLoadedEventEnd * 100) / 100,
        loadEvent: Math.round(nav.loadEventEnd * 100) / 100,
        encodedBodySize: nav.encodedBodySize,
      } : null,
      resources,
    };
  });
}

export function scriptStats(resources) {
  const scripts = resources.filter((r) => r.name.endsWith('.js'));
  const sum = (k) => scripts.reduce((a, r) => a + (r[k] || 0), 0);
  return {
    scriptCount: scripts.length,
    scripts: scripts.map((s) => ({
      name: s.name,
      encodedBodySize: s.encodedBodySize,
      decodedBodySize: s.decodedBodySize,
      startTime: s.startTime,
    })),
    compressedScriptBytes: sum('encodedBodySize'),
    decodedScriptBytes: sum('decodedBodySize'),
  };
}

// 记录请求顺序（按发起时间）。
export function attachRequestLog(page, log) {
  page.on('request', (req) => {
    log.push({ t: Date.now(), method: req.method(), url: req.url(), resourceType: req.resourceType() });
  });
}

export async function newHarContext(browser, harPath) {
  const context = await browser.newContext({
    recordHar: { path: harPath, mode: 'full' },
    bypassCSP: true,
  });
  return context;
}

export function repoRoot() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
}
