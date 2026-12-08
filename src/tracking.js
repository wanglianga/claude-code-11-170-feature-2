// 寄递查看（失主侧寄递交还页）。
// 设计要点（对应 170-2 题面）：
//  1) 冷开/切换寄递号只请求“当前节点摘要”（/LF-xx.json，32B），绝不预取两段原始轨迹；
//     揽件(-0) / 运输(-1) 两段 42KB 原始轨迹只在失主点击对应按钮时按需请求。
//  2) 每个寄递号绑定一件“已获准寄出的普通物”（/parcels.json 登记）；取件、运输、本人收到是
//     三条不同事实，样本中只有取件/运输轨迹，故全程状态保持“运输中，等待本人签收”。
//  3) 竞态安全：每次切换寄递号递增 epoch；任何在途响应回来时若 epoch/activeId 已变则丢弃渲染，
//     旧 LF-014 响应不会覆盖 LF-027 的当前节点；网络层仍按寄递号缓存，互不串用。
const $ = (sel) => document.querySelector(sel);

const statusEl = $('#status');
const liveEl = $('#live');
const detailEl = $('#detail');
const bindingEl = $('#binding');
const cardsEl = $('#segment-cards');
const reqLogEl = $('#req-log');

const requestLog = [];
let seqCounter = 0;
const summaryCache = new Map();   // trackingNo -> { points, rawText, bytes }
const segmentCache = new Map();   // `${trackingNo}#${part}` -> { data, rawText, bytes }
const expandedParts = new Map();  // trackingNo -> Set<part>
const lastPartByParcel = new Map();

let registry = null;
const PARCELS = new Map();
let activeId = 'LF-014';
let epoch = 0;                    // 选择代数：切换即 +1，用于丢弃过期响应

const cacheKey = (id, part) => `${id}#${part}`;
const cardId = (id, part) => `seg-card-${id}-${part}`;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function renderReqLog() {
  reqLogEl.innerHTML = requestLog.map((r) => {
    const path = new URL(r.url, location.origin).pathname;
    const state = r.state === 'done'
      ? `<span class="bytes">${r.bytes} B</span> · ${r.ms} ms`
      : '<span class="loading">请求中…</span>';
    return `<li>#${r.seq} ${r.method} ${escapeHtml(path)} <small>[${escapeHtml(r.kind)}]</small> ${state}</li>`;
  }).join('');
}

// 统一取数：读取解码后的响应体字节（arrayBuffer 已去除 Content-Encoding），并记录请求顺序。
async function fetchBody(url, kind) {
  const seq = ++seqCounter;
  const rec = { seq, method: 'GET', url, kind, state: 'start', bytes: null, ms: null };
  requestLog.push(rec);
  renderReqLog();
  const t0 = performance.now();
  const resp = await fetch(url, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`${url} -> HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  const bytes = buf.byteLength;
  const rawText = new TextDecoder('utf-8').decode(buf);
  rec.state = 'done';
  rec.bytes = bytes;
  rec.ms = Math.round(performance.now() - t0);
  renderReqLog();
  return { rawText, bytes };
}

async function getSummary(id) {
  if (summaryCache.has(id)) return summaryCache.get(id);
  const p = PARCELS.get(id);
  const { rawText, bytes } = await fetchBody(p.summaryEndpoint, '当前节点摘要');
  const points = JSON.parse(rawText);   // ["<取件节点>", "<运输节点>"]，节点序列来自承运实收
  const cached = { points, rawText, bytes };
  summaryCache.set(id, cached);
  return cached;
}

async function getSegment(id, part) {
  const key = cacheKey(id, part);
  if (segmentCache.has(key)) return segmentCache.get(key);
  const seg = PARCELS.get(id).segments[part];
  const { rawText, bytes } = await fetchBody(seg.endpoint, part === 0 ? '揽件原始轨迹' : '运输原始轨迹');
  const data = JSON.parse(rawText);     // { point, sample:[0..7199] }
  const cached = { data, rawText, bytes };
  segmentCache.set(key, cached);
  return cached;
}

function detailLine(id, data) {
  return `${id} · ${data.point} · ${data.sample[data.sample.length - 1]}`;
}

function renderBinding(p) {
  const facts = registry.factKinds.map((f) => {
    let state = 'pending';
    let extra = '';
    if (f.key === 'carrier_pickup') { state = 'done'; extra = `（始发 ${p.originStation}）`; }
    if (f.key === 'transport') { state = 'active'; extra = '（当前节点见上方 #live）'; }
    if (f.key === 'owner_receipt') { state = 'pending'; extra = '（样本无签收事件，尚未发生）'; }
    return `<li data-fact="${f.key}" data-state="${state}">${f.label}${extra}</li>`;
  }).join('');
  bindingEl.innerHTML = `
    <div class="bind-row"><span class="k">寄递号</span><b id="bind-tracking">${p.trackingNo}</b></div>
    <div class="bind-row"><span class="k">绑定物件</span><span id="bind-item">${escapeHtml(p.item.label)} · ${p.item.category}（${p.item.id}）</span></div>
    <div class="bind-row"><span class="k">寄出许可</span><span id="bind-approval">${escapeHtml(p.approval.status)} · ${p.approval.ref} · ${p.approval.date}</span></div>
    <div class="bind-row"><span class="k">承运账号</span><span>${escapeHtml(registry.carrier.account)} · ${escapeHtml(registry.carrier.name)}</span></div>
    <ul class="facts" id="facts">${facts}</ul>
    <p class="iso-note">${escapeHtml(registry.carrier.note)}</p>`;
}

function renderSegmentLoading(id, part, seg) {
  let card = document.getElementById(cardId(id, part));
  if (!card) {
    card = document.createElement('article');
    card.id = cardId(id, part);
    card.className = 'seg-card';
    cardsEl.append(card);
  }
  card.dataset.tracking = id;
  card.dataset.part = String(part);
  card.innerHTML = `<h3><span class="fact-tag">${seg.factLabel}</span>
      <b>${id}</b><span class="loading">原始轨迹加载中…（${seg.endpoint}）</span></h3>`;
}

function renderSegmentCard(id, part, result) {
  const p = PARCELS.get(id);
  const seg = p.segments[part];
  const d = result.data;
  const tail = d.sample[d.sample.length - 1];
  let card = document.getElementById(cardId(id, part));
  if (!card) {
    card = document.createElement('article');
    card.id = cardId(id, part);
    card.className = 'seg-card';
    cardsEl.append(card);
  }
  card.dataset.tracking = id;
  card.dataset.part = String(part);
  card.dataset.point = d.point;
  card.dataset.tail = String(tail);
  card.innerHTML = `
    <h3><span class="fact-tag">${seg.factLabel}</span>
      <b id="card-point-${id}-${part}">${id} · ${escapeHtml(d.point)}</b>
      <span class="tail">样本末尾编号 <code class="tail-no" id="card-tail-${id}-${part}">${tail}</code>
        （实收样本 ${d.sample.length} 点）</span></h3>
    <p class="derive">节点取自该寄递号<b>实收轨迹响应</b>的 <code>point</code> 字段；末尾编号取
      <code>sample.at(-1)</code>（本样本为 ${tail}）。该段对应事实：${seg.factLabel}。</p>
    <details class="raw-box"><summary>查看原始轨迹响应体（解码 ${result.bytes} B，${d.sample.length} 个采样点）</summary>
      <pre class="raw">${escapeHtml(result.rawText)}</pre></details>`;
}

function markParcelButtons(id) {
  document.querySelectorAll('.parcel-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.parcel === id);
    b.setAttribute('aria-pressed', b.dataset.parcel === id ? 'true' : 'false');
  });
}

// 选择寄递号：只拉当前节点摘要；不预取任何原始轨迹。
async function selectParcel(id) {
  const p = PARCELS.get(id);
  if (!p) return;
  activeId = id;
  const myEpoch = ++epoch;                 // 使此前所有在途分段响应失效
  markParcelButtons(id);
  statusEl.textContent = p.statusText;     // 始终：运输中，等待本人签收
  detailEl.textContent = '';
  cardsEl.innerHTML = '';
  liveEl.textContent = `${id} · 当前节点读取中…`;
  renderBinding(p);

  let summary;
  try {
    summary = await getSummary(id);
  } catch (err) {
    if (myEpoch === epoch && activeId === id) liveEl.textContent = `${id} · 节点读取失败`;
    console.error(err);
    return;
  }
  // 关键竞态守卫：若等待期间用户已切到别的寄递号，旧摘要/旧响应一律不得渲染。
  if (myEpoch !== epoch || activeId !== id) return;

  const currentNode = summary.points[summary.points.length - 1];  // 最新一段节点=当前节点
  liveEl.innerHTML = `${id} · <span class="node" id="current-node">${escapeHtml(currentNode)}</span>`;
  liveEl.dataset.tracking = id;
  liveEl.dataset.currentNode = currentNode;

  // 回到本寄递号时，用已缓存的展开段重绘（不产生新请求）。
  const parts = [...(expandedParts.get(id) || [])].sort();
  for (const part of parts) {
    const cached = segmentCache.get(cacheKey(id, part));
    if (cached) renderSegmentCard(id, part, cached);
  }
  const lastPart = lastPartByParcel.get(id);
  if (lastPart != null) {
    const cached = segmentCache.get(cacheKey(id, lastPart));
    if (cached) detailEl.textContent = detailLine(id, cached.data);
  }
}

// 展开某一段原始轨迹（part=0 揽件 / part=1 运输），按需请求。
async function openSegment(part) {
  const id = activeId;
  const p = PARCELS.get(id);
  const seg = p.segments[part];
  const myEpoch = epoch;                   // 以当前选择代数为界
  if (!expandedParts.has(id)) expandedParts.set(id, new Set());
  expandedParts.get(id).add(part);
  renderSegmentLoading(id, part, seg);

  let result;
  try {
    result = await getSegment(id, part);
  } catch (err) {
    console.error(err);
    return;
  }
  // 旧寄递号的慢响应此刻才回来：若已切换，丢弃渲染（数据已按号缓存，但绝不写入新号视图）。
  if (myEpoch !== epoch || activeId !== id) return;

  renderSegmentCard(id, part, result);
  detailEl.textContent = detailLine(id, result.data);
  lastPartByParcel.set(id, part);
}

// 绑定控件（与复现附件 dist/app.js 相同的钩子 id，便于冷开 Chromium 脚本按同一选择器驱动）。
$('#a').addEventListener('click', () => selectParcel('LF-014'));
$('#b').addEventListener('click', () => selectParcel('LF-027'));
$('#x').addEventListener('click', () => openSegment(0));
$('#y').addEventListener('click', () => openSegment(1));

// 便于浏览器验证脚本读取内部状态（只读快照）。
window.__tracking = {
  get activeId() { return activeId; },
  get epoch() { return epoch; },
  get requestLog() { return requestLog; },
  get summaryCacheKeys() { return [...summaryCache.keys()]; },
  get segmentCacheKeys() { return [...segmentCache.keys()]; },
  get liveText() { return liveEl.textContent; },
  get detailText() { return detailEl.textContent; },
  cacheSnapshot() {
    return {
      summaries: [...summaryCache].map(([id, v]) => ({ id, points: v.points, bytes: v.bytes })),
      segments: [...segmentCache].map(([key, v]) => ({
        key, point: v.data.point, tail: v.data.sample[v.data.sample.length - 1], bytes: v.bytes,
      })),
      expanded: [...expandedParts].map(([id, set]) => ({ id, parts: [...set] })),
    };
  },
  registry,
};

// 冷开即进入默认寄递号 LF-014 的当前节点（只请求摘要）；支持 /tracking.html?parcel=LF-027 深链。
try {
  registry = await (await fetch('/parcels.json', { cache: 'no-store' })).json();
  for (const p of registry.parcels) PARCELS.set(p.trackingNo, p);
  window.__tracking.registry = registry;
  const wanted = new URLSearchParams(location.search).get('parcel');
  const initial = PARCELS.has(wanted) ? wanted : 'LF-014';
  await selectParcel(initial);
} catch (err) {
  liveEl.textContent = '寄递数据加载失败';
  console.error(err);
}
