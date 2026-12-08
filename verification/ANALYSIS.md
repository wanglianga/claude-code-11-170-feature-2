# 异常请求出自哪次导航 —— 浏览器记录分析

## 结论

异常请求（柜台指引资产 `handover.js`、`inventory.js`）出现在**第一次导航：公众公告页 `GET /`**。
公众只是打开公告查询编号，浏览器却在该次导航内随 `public.js` 一并拉取了约 255.5 KiB 的柜台资源。

## 证据（original-release.har / original-release.json）

记录方式：真实 Chromium 159（Playwright 1.65），全新上下文（空缓存），附件 `lab.py` 为附件 `dist` 提供服务
（`Cache-Control: no-store`，`handover.js`/`inventory.js` 各 220ms 延迟）。同一会话两次导航：

| 序 | 导航 | 该次导航内出现的请求 |
| --- | --- | --- |
| 1 | `GET /`（公众公告，查询 LF-014） | `/`、`/public.js`、**`/handover.js`（128,818 B）**、**`/inventory.js`（130,618 B）** |
| 2 | `GET /clerk.html`（游客会话） | `/clerk.html`、`/clerk.js`、`/handover.js`、`/inventory.js`（再次拉取） |

- HAR `log.pages` 记录页面（标签页）及其导航时间线，`entries[].startedDateTime` 与
  `original-release.json` 的 `requestOrder`（按导航边界标注）共同把每个请求归属到具体导航。
- 导航 1 的脚本合计 **261,682 B（255.5 KiB）**，其中 99% 是柜台指引数据。
- 导航 2 即便是不具备柜台身份的游客会话（页面显示“此页面需要柜台身份”），柜台指引仍被下载到公众会话。

## 根因

附件 `dist` 中 `public.js` 与 `clerk.js` 是**同一个文件**（SHA-256 相同：
`22b04c06…f125b5464`），文件首行静态导入了柜台数据：

```js
import{instructions as H}from'/handover.js';import{instructions as I}from'/inventory.js';
```

因此无论公众入口（`index.html → public.js`）还是柜台入口（`clerk.html → clerk.js`），
浏览器都必须在执行前取回整棵静态模块图——柜台指引在第一次（公众）导航即落地。

## 修订后对照（revised-*.har）

| 场景（HAR） | 该会话实际脚本请求 | 压缩后脚本字节 |
| --- | --- | --- |
| 公众查 LF-014（revised-public.har，导航1） | `public.js` | **704 B ≤ 28 KiB** |
| 公众点柜台入口/直访（revised-public.har 导航2、revised-public-direct-clerk.har） | `clerk.js`（门控，无柜台资产） | — |
| 柜台只移交（revised-clerk-transfer.har） | `clerk.js → staff-core.js → handover.js` | 7,797 B（7.61 KiB） |
| 柜台移交+查历史（revised-clerk-transfer-history.har） | 上述 + 点击后 `inventory.js` | 点击到指引可读 257 ms |

修订要点：`public.js` 不再静态导入任何柜台资产；`clerk.js` 先过本地角色门控再动态
`import('/staff-core.js')`；`handover.js` / `inventory.js` 仅在柜台员点击对应按钮时动态导入。
同一套资产（冻结文件 SHA-256 与附件一致）、同一份 `lab.json` 延迟配置。
