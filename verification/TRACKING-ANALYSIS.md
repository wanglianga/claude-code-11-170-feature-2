# 170-2 寄递轨迹 · 浏览器实测记录与分析

> 对应题面：外地失主在寄递交还页只想确认包裹仍在运输；旧发布版却在导航时把承运端两段原始轨迹全部下载。
> 本次在既有「多站失物公告 / 柜台交接 / 保管记录」工程上新增**寄递查看**，并用冷开真实 Chromium 实测。
> 所有承运数据均为 `/task-input/fixture.zip` 内的本地虚构样本，不接真实地址或付费接口。

## 1. 实测环境与方法

- 浏览器：真实 **HeadlessChromium 159.0.8154.6**，经全局 **Playwright 1.65.1**（`/opt/node-22/lib/node_modules/playwright`）驱动；Node `v22.14.0`、Python `3.12.10`。
- 每个场景都是**全新 BrowserContext（空缓存）**；项目 `serve.py dist` 对所有响应发 `Cache-Control: no-store`，并按合并后的延迟清单施加延迟：
  柜台资产 `staff-core.js 200ms / handover.js 220ms / inventory.js 220ms`（170-1 冻结清单）；
  承运样本 `/LF-014-0.json 400ms`、`/LF-014-both.json 400ms`、`/LF-027-0.json 55ms`、`/LF-027-1.json 65ms`（与 fixture `dist/lab.json` 字节一致，构建时 SHA-256 校验 `carrier-ok`）。
- 文本/JSON 在客户端带 `Accept-Encoding: gzip` 时由 `serve.py` 实时 gzip。字节口径：
  - **线上传输字节** = Resource Timing `encodedBodySize`（gzip 响应体），与响应头 `Content-Length` 一致；
  - **响应体解码字节** = `decodedBodySize` / `response.body().length`，即磁盘上的原始 JSON 字节。
- 脚本与原始记录：
  - 新功能验证：`node tools/verify-tracking.mjs` → `tracking-verify-summary.json`（**34/34 断言通过，退出码 0**）+ `tracking-*.har`（5 个场景）。
  - 旧发布版复现：`node tools/repro-tracking-original.mjs /tmp/fixture1702/dist /tmp/fixture1702/lab.py`
    → `tracking-original-release.json` + `tracking-original.har`（5 项缺陷全部复现）。
  - 170-1 回归：`node tools/verify-revised.mjs` → `verify-summary.json`（**18/18 通过**）。

## 2. 数据与绑定模型（每个寄递号 = 一件已获准寄出的普通物）

`src/parcels.json`（构建到 `/parcels.json`）登记：

| 寄递号 | 绑定物件 | 类别 | 寄出许可 | 始发节点 | 承运摘要 `/LF-xx.json` | 两段原始轨迹 |
| --- | --- | --- | --- | --- | --- | --- |
| `LF-014` | Blue flask · 蓝色烧瓶（`LF-014`） | 普通物 | `已获准寄出 · MAIL-APPROVE-LF-014` | 北站 | `["北站揽件","西站运输"]`（32 B） | `-0` 揽件=`北站揽件`、`-1` 运输=`西站运输`，各 42,127 B，样本 7200 点、末尾 `7199` |
| `LF-027` | Green notebook · 绿色笔记本（`LF-027`） | 普通物 | `已获准寄出 · MAIL-APPROVE-LF-027` | 南站 | `["南站揽件","东站运输"]`（32 B） | `-0` 揽件=`南站揽件`、`-1` 运输=`东站运输`，各 42,127 B，样本末尾 `7199` |

- 两个寄递号跨站（北站/南站）共用同一**本地承运账号** `LOCAL-CARRIER-ACCT-01`；但接口路径、内存缓存、渲染卡片全部以寄递号为键，轨迹严格隔离。
- 三类事实分离：**承运人取件**（segment 0 的 `point`）、**运输**（segment 1 的 `point` / 摘要末节点）、**本人收到**（样本中无签收事件，页面事实时间线该节点保持 `pending`，状态行全程为「运输中，等待本人签收」）。
- 页面 `src/tracking.html` + `src/tracking.js`（路由 `/tracking.html`，公告页 `/` 与柜台页 `/clerk.html` 均有入口）保留与复现附件相同的钩子 id：`#a`=LF-014、`#b`=LF-027、`#x`=揽件轨迹、`#y`=运输轨迹、`<output#status>`、`#live` 当前节点、`#detail` 展开行，便于按同一选择器冷开驱动。

## 3. 三种读取方式的实际传输量与请求顺序（题面要求记录）

均为**全新上下文冷开**、首次操作（无缓存命中）。「承运请求」只统计 `/LF-*.json` 承运样本；整页顺序另列页面自身资源。

| 场景 | 操作 | 承运请求顺序 | 承运响应解码总量 | 承运响应线上 gzip 总量 |
| --- | --- | --- | --- | --- |
| **只看摘要** | 冷开 `/tracking.html`（默认 LF-014）→ 当前节点稳定，不再展开 | `/LF-014.json` | **32 B（0.031 KiB）** | **53 B（0.052 KiB）** |
| **只展开一段** | 冷开 LF-014 → 点「揽件轨迹」 | `/LF-014.json → /LF-014-0.json` | **42,159 B（41.17 KiB）** | **16,323 B（15.94 KiB）**（摘要 53 + 段 16,270） |
| **连续展开两段** | 冷开 `/tracking.html?parcel=LF-027` → 点「揽件轨迹」→ 点「运输轨迹」 | `/LF-027.json → /LF-027-0.json → /LF-027-1.json` | **84,286 B（82.31 KiB）** | **32,594 B（31.83 KiB）**（53 + 16,270 + 16,271） |

- 「只看摘要」整页资源顺序：`/tracking.html → /tracking.js → /parcels.json → /LF-014.json`。
  即冷开到 **LF-014 当前节点 `LF-014 · 西站运输` 稳定**（本次实测约 86–129 ms）时，浏览器取得的**承运数据响应体合计 32 B（解码）/ 53 B（gzip 线上）**，**远小于 24 KiB（24,576 B）闸门**；稳定后再观察 400 ms 也没有任何分段请求。
- 每段原始轨迹虽有 7200 个采样点、解码 42,127 B，但高度可压缩，gzip 后约 16 KiB；是否下载两段完全由失主点击决定，摘要路径不附带任何轨迹数组。
- 展开后页面显示的节点直接取自**本次实收轨迹响应**的 `point` 字段、末尾编号取 `sample.at(-1)`（卡片 `data-point/data-tail` 与 `#detail` 同行文本均可断言），并在 `<details>` 中保留该段原始响应体。

## 4. 竞态与隔离主流程（题面指定动作，`tracking-race.har`）

脚本严格按题面时序驱动（等待器在点击前注册，避免漏掉点击期间发起的请求）：

1. 冷开 `/tracking.html` → `#live` 稳定为 **`LF-014 · 西站运输`**，此时承运请求仅 `/LF-014.json`。
2. 点 `#x` 打开 LF-014 揽件轨迹 → 请求 `/LF-014-0.json`（服务端延迟 **400 ms**）；约 **203 ms** 后（经断言确认响应尚未返回）点 `#b` 切到 LF-027。
3. 切换后约 **47 ms** `#live` 即变为 **`LF-027 · 东站运输`**（只请求 `/LF-027.json`；`/LF-014.json` 全程仅 1 次）。
4. 旧的 `/LF-014-0.json` 在点击 `#x` 后约 **452 ms** 才回来（响应体 42,127 B，HTTP 200）。落地并等待渲染守卫后：
   - `#live` 仍是 **`LF-027 · 东站运输`**（不含「西站」）；
   - `#detail` 为空 —— 过期分段响应被 **epoch 代数 + activeId 双守卫**丢弃，不写入新寄递号视图；
   - 内部状态 `activeId='LF-027'、epoch=2`；旧 LF-014 段仍按号缓存为 `LF-014#0 {point:'北站揽件', tail:7199}`，证明响应被正确归属而非串用。
5. 再分别点 `#x`、`#y` 打开 LF-027 两段，`#detail` 依次为：
   - **`LF-027 · 南站揽件 · 7199`**
   - **`LF-027 · 东站运输 · 7199`**
   两张卡片 `dataset.tracking` 均为 `LF-027`、`tail` 均为 `7199`。
6. 结束时 `<output#status>` 仍为 **`运输中，等待本人签收`**，事实时间线 `li[data-fact="owner_receipt"]` 的 `data-state="pending"`；两个寄递号登记的 `receiptState` 均为 `waiting_owner_signature`。

该竞态会话完整承运请求顺序：
`/LF-014.json → /LF-014-0.json(旧,慢) → /LF-027.json → /LF-027-0.json → /LF-027-1.json`；
会话承运总量解码 126,445 B / gzip 48,917 B（含被正确隔离缓存的旧 LF-014 慢段）。

## 5. 旧发布版对照（`tracking-original-release.json`）

用附件 `lab.py` 直接服务解包出的原始 `dist`（`app.js` 即旧版）跑同一套动作，实测五项缺陷全部成立：

| 旧版现象 | 实测证据 |
| --- | --- |
| 导航读到 LF-014 节点时即下载两段原始轨迹 | 冷开（任何点击前）请求顺序 `/LF-014.json → /LF-014-0.json → /LF-014-1.json`，承运响应合计 **84,286 B = 82.31 KiB > 24 KiB** |
| 切 LF-027 串用 LF-014 摘要 | `select` 中 `parcel==='LF-027'?'LF-014':parcel` 使切号仍请求 `/LF-014.json`（该摘要累计 2 次）；切换 settle 后 `#live = "LF-027 · 西站运输"`（应为东站运输） |
| 切号时还预取 LF-027 两段 | 顺序中切换后立即出现 `/LF-027-0.json`、`/LF-027-1.json` |
| 缓存声明但未使用，重复展开重复下载 | 端点命中次数：`LF-014-0=2`、`LF-027-0=2`、`LF-027-1=2` |
| 竞态下旧响应/错误摘要可污染当前号 | 旧版靠 `turn` 守卫仅保护摘要渲染，且摘要 URL 本身被硬编码串号；慢段与切号交错时当前节点错误 |

注：旧版点击 `#x/#y` 后 `#detail` 仍能正确显示 `LF-027 · 南站揽件 · 7199`、`LF-027 · 东站运输 · 7199`（`showTrack` 用的是当前 `id`），但**当前节点行错误**且**冷开带宽超标**，正是本次修复的两点。

## 6. 与既有工程的集成与回归

- 公众公告页 `/`（`src/public.js`）新增「寄递查看（寄递交还）」入口 `<a href="/tracking.html">`，并把 `LF-027` 加入公告目录（查询结果 `Green notebook · South station service`）；LF-014 原结果 `Blue flask · East/West service` 不变。
- 柜台页 `/clerk.html`（`src/clerk.js` 渲染的工作台）新增失主侧寄递页链接；170-1 的角色门控、`staff-core` 保管只追加日志、拟移交/已确认接收语义与按需加载柜台指引均未改动。
- `build.mjs` 在原有 4 个 170-1 冻结资产校验之外，新增 9 个 170-2 承运文件的 SHA-256 校验（哈希取自附件 `版本索引.json`，构建输出全部 `carrier-ok` / `frozen-ok`）。
- 同一 `dist/` 上 `tools/verify-revised.mjs` 仍 **18/18 通过**：公众段仅 `public.js`（因新增入口现 1,104 B 解码 / 778 B gzip = 0.76 KiB ≤ 28 KiB），无柜台资产；柜台移交/接收/保管历史与刷新保持全部断言通过。
- Docker：本容器**无 docker CLI / 守护进程**，未实际构建镜像；已直接验证 Dockerfile 的启动命令等价物
  `python serve.py dist --host 0.0.0.0 --port 8000` 可正常服务 `/tracking.html`（200）、`/`（200）与带延迟/gzip 的 `/LF-027-0.json`（线上 16,270 B，约 68 ms）。

## 7. 复跑方式

```bash
# 构建（零依赖，Node 22；校验冻结资产与承运样本哈希）
node build.mjs

# 新功能冷开 Chromium 验证（34 断言，产出 verification/tracking-verify-summary.json + tracking-*.har）
node tools/verify-tracking.mjs

# 复现旧发布版（先把 fixture.zip 解包到 /tmp/fixture1702）
/opt/python-3.12/bin/python3 - <<'PY'   # 或用 unzip 并正确还原中文文件名
import zipfile,os
z=zipfile.ZipFile('/task-input/fixture.zip')
for i in z.infolist():
    n=i.filename
    open('/tmp/fixture1702/'+n,'wb').write(z.open(i).read()) if not i.is_dir() else os.makedirs('/tmp/fixture1702/'+n,exist_ok=True)
PY
node tools/repro-tracking-original.mjs /tmp/fixture1702/dist /tmp/fixture1702/lab.py

# 170-1 既有回归（18 断言）
node tools/verify-revised.mjs
```
