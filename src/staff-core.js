// 柜台核心：多站保管/交还的领域逻辑（仅柜台会话动态加载）。
// 保管事件为只追加日志：拟移交 与 已确认接收 是两条独立事件。
// 实际归属只认“已确认接收”；拟移交（在途未接收）不计入实际归属。
const KEY = 'handoffs';
const ITEM = 'LF-014';
const ORIGIN_STATION = 'East';

const read = () => JSON.parse(sessionStorage.getItem(KEY) || '[]');
const write = (log) => sessionStorage.setItem(KEY, JSON.stringify(log));

export function custody(id = ITEM) {
  const events = read().filter((e) => e.id === id);
  const received = events.filter((e) => e.status === '已确认接收');
  const pending = events.filter((e) => e.status === '拟移交'
    && !events.some((r) => r.status === '已确认接收' && r.from === e.from && r.to === e.to));
  return {
    id,
    stations: ['East', 'West', 'South'],
    publicLabel: 'Blue flask',
    actualStation: received.length ? received[received.length - 1].to : ORIGIN_STATION,
    pending,
  };
}

// 发起移交：登记一条“拟移交”，实际归属不变。
export function planTransfer(to, id = ITEM) {
  const view = custody(id);
  if (view.pending.some((e) => e.to === to)) return view;      // 已有相同在途移交
  const log = read();
  log.push({ id, from: view.actualStation, to, status: '拟移交' });
  write(log);
  return custody(id);
}

// 确认接收：补记一条“已确认接收”，实际归属自此变更。
export function confirmReceipt(id = ITEM) {
  const view = custody(id);
  const target = view.pending[0];
  if (!target) return null;
  const log = read();
  log.push({ id, from: target.from, to: target.to, status: '已确认接收' });
  write(log);
  return custody(id);
}

export function history(id = ITEM) {
  return read().filter((e) => e.id === id);
}

export function output(node, text) { node.textContent = text; }
