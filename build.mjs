// 发布构建：src/ -> dist/。零依赖，Node 22 直接运行：node build.mjs
// 入口与核心逻辑文件来自 src/ 根；柜台指引数据等冻结资产来自 src/assets/（与 170-1 附件字节一致）；
// 170-2 寄递轨迹的本地承运样本来自 src/carrier/（与本题 fixture.zip 内 dist/LF-*.json 字节一致，SHA-256 校验）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist');

const ENTRY_FILES = [
  'index.html', 'clerk.html',
  'public.js', 'clerk.js', 'staff-core.js',
  'tracking.html', 'tracking.js', 'parcels.json',
];
const ASSET_FILES = ['handover.js', 'inventory.js', 'staff-reference.txt', 'lab.json'];

// 170-1 柜台冻结资产哈希（构建时必须字节一致）。
const FROZEN_SHA256 = {
  'handover.js': 'dbb1c637d1955bc2af93ecc99cf0e2f134a5074a944fd4eec0a9b659d04a954b',
  'inventory.js': '2acf4e958f56c2156ab11e7d1042a7f442b7d006e2c3a38bcc2c010a06c59faa',
  'staff-reference.txt': '322c5654640ab975f677ceb9f5503ee335c5626fb917265a7a0f8b77e03c7223',
  'lab.json': '0800e53eb1e2b2c50585d27bd2f0604d24fa250370109e2db809ea7bb04b8916',
};

// 170-2 承运样本哈希（来自题目 fixture 的 版本索引.json；carrier-lab.json 即附件 dist/lab.json）。
const CARRIER_FILES = [
  { name: 'LF-014.json', sha: '63c3e0888e376a94395f19f7afd11c29fbf6d297add4859741f619d79491fdcb' },
  { name: 'LF-014-0.json', sha: '356ae98524c7b7212c1f87d81d13a04f1dad1e4e14d58a8539b09e9454dba465' },
  { name: 'LF-014-1.json', sha: '8ca4527714885773e995927748dd4e3272bf603db9859e16a743b5bd39ad4e7d' },
  { name: 'LF-014-both.json', sha: '47fa1eaf5868e30c675120535cc858930454a9117cb3777560da748da1641a9c' },
  { name: 'LF-027.json', sha: '587dc57bd3f85cf7b935da785a5d3ac976a67fe56d797c1b47f933eeeed68ab9' },
  { name: 'LF-027-0.json', sha: 'e35d3c61bd1a299bff216833384fffd5ab59f487f817645a01b35281f4471ec3' },
  { name: 'LF-027-1.json', sha: '1a71e4882d2c5365643b7cc67fa471a977d0cd3fa68e371d82ccca43ba0f6a05' },
  { name: 'LF-027-both.json', sha: '33cc86109f59e930bc92b18c288ec9fb70669706c402e01f92d5fe723ddcb07a' },
  { name: 'carrier-lab.json', dest: 'carrier-lab.json', sha: 'deeeff5394789e575ea226147be5079640feddbd52ad5d5f24a24981659254d1' },
];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let fail = 0;

for (const name of [...ENTRY_FILES, ...ASSET_FILES]) {
  const from = path.join(SRC, ENTRY_FILES.includes(name) ? name : path.join('assets', name));
  const buf = fs.readFileSync(from);
  fs.writeFileSync(path.join(OUT, name), buf);
  const digest = sha(buf);
  const frozen = FROZEN_SHA256[name];
  const mark = frozen ? (digest === frozen ? 'frozen-ok' : 'FROZEN-MISMATCH') : 'revised';
  if (frozen && digest !== frozen) fail++;
  console.log(`${mark.padEnd(15)} ${name}  ${buf.length}B  sha256=${digest}`);
}

for (const c of CARRIER_FILES) {
  const from = path.join(SRC, 'carrier', c.name);
  const destName = c.dest || c.name;
  const buf = fs.readFileSync(from);
  fs.writeFileSync(path.join(OUT, destName), buf);
  const digest = sha(buf);
  const ok = digest === c.sha;
  if (!ok) fail++;
  console.log(`${(ok ? 'carrier-ok' : 'CARRIER-MISMATCH').padEnd(15)} ${destName}  ${buf.length}B  sha256=${digest}`);
}

if (fail) {
  console.error(`构建失败：${fail} 个冻结/承运样本与题目附件不一致`);
  process.exit(1);
}
console.log(`dist/ 构建完成：${ENTRY_FILES.length + ASSET_FILES.length + CARRIER_FILES.length} 个文件（含 ${CARRIER_FILES.length} 个承运样本/清单）`);
