# 多站失物招领与保管交还 · 公众公告 + 柜台交接 + 寄递查看

本地虚构样本的失物招领全栈前端发布（零第三方运行时依赖：构建/验证用 Node 22，静态服务用 Python 3.12 标准库）。
在既有**失物公告、柜台交接、保管记录**（170-1 修订版）之上，新增 **170-2 寄递查看**：
外地失主打开寄递交还页即可确认包裹仍在运输，**当前节点只取一个 32 B 摘要**；
承运人取件、运输两段各约 42 KB 的原始轨迹改为**点击后按需分段加载**，并修复切号竞态与跨寄递号串用。

所有承运数据均来自本题 `/task-input/fixture.zip` 的本地样本（构建时 SHA-256 与附件 `版本索引.json` 校验一致），
**不接真实地址、不调用付费或外部接口**。

## 寄递查看（170-2）做了什么

- **每个寄递号绑定一件已获准寄出的普通物**：`/parcels.json` 登记 `LF-014 → Blue flask（普通物，已获准寄出，北站）`、
  `LF-027 → Green notebook（普通物，已获准寄出，南站）`；两包跨站共用同一虚构承运账号 `LOCAL-CARRIER-ACCT-01`，
  但接口路径、缓存与渲染一律以寄递号为键，**轨迹互不串用**。
- **先读当前节点（小响应）**：冷开 `/tracking.html` 默认 LF-014，只请求 `/LF-014.json`
  （`["北站揽件","西站运输"]`，32 B），当前节点取最新一段 `西站运输`；切换 LF-027 只请求 `/LF-027.json` → `东站运输`。
  冷开到节点稳定的承运数据实测 **32 B（解码）/ 53 B（gzip 线上）≪ 24 KiB**。
- **两段原始轨迹按需展开**：`#x` 揽件轨迹 → `/LF-xx-0.json`（`{point, sample:[0..7199]}`，42,127 B）；
  `#y` 运输轨迹 → `/LF-xx-1.json`。展开行与卡片显示**从实收轨迹得出的节点 `point`** 与**样本末尾编号 `sample.at(-1)=7199`**，
  并可展开查看原始响应体。不点击就不下载这两段（旧发布版导航即下载合计 82.31 KiB）。
- **三类事实分离、签收不提前发生**：承运人取件 / 运输 / 本人收到是不同事实；样本无签收事件，
  整个操作过程状态始终为「运输中，等待本人签收」，事实时间线中「本人收到」保持待处理。
- **竞态安全**：每次切换寄递号递增 epoch，在途旧响应回来时若代数/活动号已变则丢弃渲染。
  题面时序实测：LF-014 揽件慢请求（400 ms）发出约 203 ms 后切到 LF-027，旧响应约 452 ms 回来后，
  当前节点仍为 **`LF-027 · 东站运输`**，旧段不渲染；随后展开 LF-027 两段读到
  **`南站揽件`、`东站运输` 与两个样本末尾编号 `7199`**。
- 页面保留与复现附件一致的驱动钩子：`#a`(LF-014)、`#b`(LF-027)、`#x`(揽件)、`#y`(运输)、
  `output#status`、`#live`(当前节点)、`#detail`(展开行)；页内还有「本页承运请求顺序与实际字节」面板。
  支持深链 `/tracking.html?parcel=LF-027`。

## 既有能力（170-1，保持可用并回归通过）

1. **公众/柜台代码分离**：公众 `public.js` 不静态 import 任何柜台资产；`clerk.js` 先校验本地角色，
   通过后才动态 `import('/staff-core.js')`；`handover.js` / `inventory.js` 仅在柜台员点击时按需导入。
2. **归属语义**：保管事件为只追加日志，`拟移交` 与 `已确认接收` 是两条独立事件；实际归属只认 `已确认接收`。
3. **公众入口信息边界**：公告页只显示公开描述与咨询站，不显示存放地点、认领证据、工作人员指引。

## 目录结构

```
src/
  index.html / public.js        多站失物公告（公众入口；含「寄递查看」链接，目录含 LF-014/LF-027）
  clerk.html / clerk.js         柜台交接页（本地角色门控 + 工作台；含寄递页链接）
  staff-core.js                 保管/移交领域逻辑（只追加日志）
  tracking.html / tracking.js    170-2 寄递交还/寄递查看页（懒加载 + 竞态守卫 + 按号隔离缓存）
  parcels.json                  寄递号 ↔ 已获准寄出普通物绑定、三类事实、承运账号
  assets/                        170-1 冻结资产 handover.js/inventory.js/staff-reference.txt/lab.json
  carrier/                      170-2 本地承运样本 LF-*.json（与 fixture 字节一致）+ carrier-lab.json 延迟清单
build.mjs                       零依赖构建 src/ -> dist/，校验全部冻结/承运样本 SHA-256
serve.py                        静态服务：合并两套 lab 延迟 + no-store + 文本 JSON gzip
tools/
  common.mjs                    Playwright/Chromium、服务启动、Resource Timing、HAR 公共工具
  verify-tracking.mjs           170-2 冷开 Chromium 34 断言 + 三种流量 profile + 竞态主流程
  repro-tracking-original.mjs   复现 fixture 旧发布版缺陷（ eager 两段 + LF-027 串号）
  verify-revised.mjs             170-1 修订版 18 断言回归
  repro-original.mjs            170-1 原始发布版复现（需对应旧 fixture）
verification/
  TRACKING-ANALYSIS.md          170-2 实测方法、流量表、竞态证据、新旧对照
  tracking-verify-summary.json tracking-*.har / tracking-original-release.json + HAR
  verify-summary.json / revised-*.har / ANALYSIS.md / original-release.json（170-1 记录）
Dockerfile / docker-compose.yml  一键容器（多阶段构建 dist 后用 Python 标准库服务）
```

## 本地启动

```bash
# 方式一：直接运行（Python 3.12，仅标准库；Node 22 仅在需要重新构建时使用）
node build.mjs                 # 可选：由 src/ 重建 dist/ 并校验哈希（仓库已带构建产物）
python3 serve.py dist --host 127.0.0.1 --port 8000
#   失物公告   http://127.0.0.1:8000/
#   寄递查看   http://127.0.0.1:8000/tracking.html
#   柜台交接   http://127.0.0.1:8000/clerk.html

# 方式二：Docker / Compose（一键；镜像内多阶段执行 node build.mjs，无需本机先构建）
docker compose up --build
#   寄递查看   http://localhost:8000/tracking.html
```

> 本容器内没有 docker CLI/守护进程，Docker 镜像构建未在本环境实际执行；
> 已直接验证 Dockerfile 的运行命令等价物 `python serve.py dist --host 0.0.0.0 --port 8000`
> 可正常服务三个页面与带延迟/gzip 的承运接口。

## 测试账号（本地角色模拟，无真实账号）

- **失主/公众（游客）**：寄递查看页与失物公告**无需登录**，打开即用；寄递号通过页面 `LF-014 / LF-027` 按钮或
  `/tracking.html?parcel=LF-027` 切换。
- **柜台员**：在同源会话把 `user` 设为 `clerk` 再访问 `/clerk.html`，DevTools 控制台执行：
  ```js
  sessionStorage.setItem('user', 'clerk')
  ```
  清除：`sessionStorage.clear()`。游客直访柜台显示「此页面需要柜台身份」且不加载任何柜台资产。

## 使用流程

- **外地失主寄递查看（本题主流程）**：打开 `/tracking.html` → 自动读 LF-014 当前节点 `西站运输`；
  可点「揽件轨迹」看 `北站揽件 · 7199`、点「运输轨迹」看 `西站运输 · 7199`；点 `LF-027` 切到另一包，
  当前节点为 `东站运输`，再分别展开得到 `南站揽件 · 7199`、`东站运输 · 7199`。全程状态保持等待本人签收。
- **公众公告**：`/` 输入编号（预填 LF-014，也可填 LF-027）→ 查询；点「寄递查看（寄递交还）」进入追踪页。
- **柜台员**：`/clerk.html` 显示 `LF-014 · 当前实际归属`（初始 East）；`核实际原站`、`移交到 West`（登记拟移交，
  归属不变，按需加载 HANDOVER-012）、`确认接收`（归属变更 West）、`打开保管历史`（按需加载 INVENTORY-012，
  列出只追加事件）。

## 本题验证方式与实际结论（2026-12-08，本容器内真实执行）

浏览器验证使用真实 **Chromium 159（Playwright 1.65.1）**，每场景全新上下文（空缓存），服务端 `no-store`
并按 `lab.json` / `carrier-lab.json` 施加延迟；字节取自浏览器 Resource Timing `encodedBodySize`（gzip 线上字节）
与 `decodedBodySize`（解码 JSON 字节），并用响应体长度/`Content-Length` 交叉核对。

```bash
node build.mjs                                   # 21 个文件，frozen-ok + carrier-ok 全通过
node tools/verify-tracking.mjs                   # 34/34 通过，退出码 0
node tools/repro-tracking-original.mjs \
  /tmp/fixture1702/dist /tmp/fixture1702/lab.py  # 旧版缺陷复现（需先解包 fixture.zip）
node tools/verify-revised.mjs                    # 170-1 回归 18/18 通过
```

### 三种读取方式的实测流量与请求顺序（`verification/tracking-verify-summary.json`）

| 读取方式 | 承运请求顺序 | 承运响应解码 | 承运响应 gzip 线上 |
| --- | --- | --- | --- |
| 只看摘要（冷开 LF-014 到节点稳定） | `/LF-014.json` | **32 B（0.031 KiB）** | **53 B（0.052 KiB）** |
| 只展开一段（LF-014 揽件） | `/LF-014.json → /LF-014-0.json` | 42,159 B（41.17 KiB） | 16,323 B（15.94 KiB） |
| 连续展开两段（LF-027 揽件→运输） | `/LF-027.json → /LF-027-0.json → /LF-027-1.json` | 84,286 B（82.31 KiB） | 32,594 B（31.83 KiB） |

- **24 KiB 闸门**：冷开导航到 LF-014 当前节点稳定时，浏览器实际取得的承运数据响应体合计 **32 B 解码 / 53 B 线上
  ≤ 24 KiB**；该段只有摘要请求，稳定后观察 400 ms 无任何分段请求。
- **竞态**：LF-014 揽件慢请求（400 ms）在途（点击后约 203 ms 切号、响应约 452 ms 才回）时切到 LF-027，
  旧响应回来后 `#live` 仍为 **`LF-027 · 东站运输`**，`#detail` 不被旧段污染；随后 LF-027 揽件/运输分别读到
  **南站揽件 · 7199**、**东站运输 · 7199**，两张卡片均归属 LF-027、尾号 7199；结束时状态仍为
  **运输中，等待本人签收**（`owner_receipt` 事实为 pending）。
- **不串用**：切 LF-027 只请求 `/LF-027.json`（`/LF-014.json` 全程仅 1 次）；旧 LF-014 慢段按号缓存为
  `LF-014#0=北站揽件/7199`，未进入 LF-027 视图；公告页新增入口与 LF-027 查询（`Green notebook · South station service`）
  及从公告跳转追踪页均断言通过。

### 旧发布版对照（`verification/tracking-original-release.json`）

用附件原始 `dist` + `lab.py` 跑同一动作：冷开任何点击前的承运顺序就是
`/LF-014.json → /LF-014-0.json → /LF-014-1.json`，合计 **84,286 B（82.31 KiB）> 24 KiB**；
切 LF-027 时因硬编码三元表达式仍请求 `/LF-014.json`，当前节点被串成 **`LF-027 · 西站运输`**；
且 `cache` 声明未用、重复展开重复下载（`LF-014-0`/`LF-027-0`/`LF-027-1` 各命中 2 次）。五项缺陷均有 HAR/JSON 证据。

### 170-1 回归

同一 `dist/` 上 `node tools/verify-revised.mjs` **18/18 通过**：公众段仅 `public.js`
（因新增寄递入口现 1,104 B 解码 / **778 B gzip = 0.76 KiB ≤ 28 KiB**），无柜台资产、无敏感信息泄露；
柜台冷开只移交/移交+历史的请求顺序、延迟、归属语义与刷新保持全部不变。

详细时序与证据见 `verification/TRACKING-ANALYSIS.md`；HAR 位于 `verification/tracking-*.har`、`tracking-original.har`。
