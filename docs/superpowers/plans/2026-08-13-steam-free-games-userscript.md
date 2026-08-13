# Steam 官方限时免费游戏领取脚本 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在独立的 SteamFreeGameClaim 仓库中交付一个只使用 Steam 官方商店、能识别 -100% 限时免费游戏并在用户登录态下安全领取的 Tampermonkey 用户脚本。

**Architecture:** 使用一个可直接导入的用户脚本承载浏览器运行时，内部把官方搜索解析、商品页事实、零价结算安全门、跨页面运行状态和监控通知分成独立函数。所有领取动作都通过当前 Steam 商品页的可见控件完成；搜索页和商品页任一证据不明确就停止。

**Tech Stack:** JavaScript userscript、Chrome、Tampermonkey、Node.js 内置 `node:test`；不添加第三方运行时依赖，不创建后台服务。

## Global Constraints

- 唯一发现源是 Steam 官方商店特殊促销搜索页和 Steam 官方商品页。
- 候选必须同时满足原价大于零、现价为零、折扣严格为 -100%、商品为游戏且不是试玩/免费周末/永久免费内容。
- 不读取或保存 Steam 密码、Cookie、令牌、支付资料，不调用带 sessionid 的隐藏领取接口。
- 领取前必须确认唯一商品、明确零价和唯一可用按钮；不确定时停止并提示人工处理。
- 监控只在 Steam 商店页面打开期间运行；浏览器关闭后不宣称后台监控。
- 每次只处理一个项目，跨导航保存状态，提交后不自动重复点击。
- 生产文件和测试文件只在 `D:\自研软件\Steam免费游戏领取-油猴脚本` 内创建或修改。
- 不修改当前 Epic 项目 `C:\Users\sunjp\Documents\EPIC免费项目获取`。

---

### Task 1: 建立项目骨架和纯函数测试契约

**Files:**
- Create: `package.json`
- Create: `tests/steam-free-games.test.cjs`
- Create: `steam-free-games.user.js`

**Interfaces:**
- Produces `parseSteamMoney(text, locale) -> { minor: number, currency: string } | null`。
- Produces `parseDiscountPercent(text) -> number | null`。
- Produces `mapSteamSearchRows(rows, now) -> SteamCandidate[]`，其中候选包含 `appid`、`url`、`title`、`discountPercent`、`originalMinor`、`finalMinor`、`discoveredAt`。
- Produces `filterLimitedFreeCandidates(candidates) -> SteamCandidate[]`。
- Produces `dedupeCandidates(candidates) -> SteamCandidate[]`。
- Node 环境通过 `module.exports` 暴露上述纯函数，浏览器环境不依赖 CommonJS。

- [ ] **Step 1: 写失败测试，固定 Steam 价格和折扣契约**

在 `tests/steam-free-games.test.cjs` 写入以下测试组：

```js
test('parses zero and positive Steam money without treating free text as paid', () => {
  assert.deepEqual(parseSteamMoney('$19.99', 'en'), { minor: 1999, currency: 'USD' });
  assert.deepEqual(parseSteamMoney('¥0.00', 'zh'), { minor: 0, currency: 'CNY' });
  assert.equal(parseSteamMoney('Free', 'en'), null);
});

test('keeps only paid games with an exact 100 percent promotion', () => {
  const rows = [
    { appid: '100', title: 'Paid Giveaway', url: 'https://store.steampowered.com/app/100/x/', discount: '-100%', original: '$19.99', final: '$0.00', kind: 'game' },
    { appid: '101', title: 'Permanent Free', url: 'https://store.steampowered.com/app/101/y/', discount: '', original: 'Free', final: 'Free', kind: 'game' },
    { appid: '102', title: 'Ninety Off', url: 'https://store.steampowered.com/app/102/z/', discount: '-90%', original: '$19.99', final: '$1.99', kind: 'game' },
  ];
  assert.deepEqual(filterLimitedFreeCandidates(mapSteamSearchRows(rows, 1700000000000)).map((item) => item.appid), ['100']);
});
```

- [ ] **Step 2: 运行失败测试，确认契约尚未实现**

Run: `node --test tests/steam-free-games.test.cjs`

Expected: FAIL because `steam-free-games.user.js` does not yet export the declared functions.

- [ ] **Step 3: 创建最小用户脚本元数据和 CommonJS 安全出口**

在 `steam-free-games.user.js` 添加 `@match https://store.steampowered.com/*`、Tampermonkey 存储/通知权限和 `module.exports` 防护；浏览器入口先保持空闲，不执行任何自动导航或点击。

- [ ] **Step 4: 实现金额、折扣、搜索行映射和候选筛选**

金额解析统一为最小货币单位；搜索行必须先有有效 appid、标题和 Steam 官方商品 URL，再转换价格。`filterLimitedFreeCandidates` 只接受 `discountPercent === 100`、`originalMinor > 0`、`finalMinor === 0`、`kind === 'game'` 且没有 `freeWeekend`、`freeToPlay`、`demo`、`dlc`、`soundtrack` 或 `bundle` 标记的候选。

- [ ] **Step 5: 运行聚焦测试并提交骨架**

Run: `node --test tests/steam-free-games.test.cjs`

Expected: 所有当前纯函数测试 PASS。

Commit: `git add package.json steam-free-games.user.js tests/steam-free-games.test.cjs; git commit -m "文档：建立 Steam 脚本测试骨架"`

### Task 2: 官方 Steam 搜索发现和商品页二次核验

**Files:**
- Modify: `steam-free-games.user.js`
- Modify: `tests/steam-free-games.test.cjs`

**Interfaces:**
- Produces `STEAM_SEARCH_URL`，值为 `https://store.steampowered.com/search/?category1=998&specials=1&ndl=1&os=win&sort_by=Price_ASC`。
- Produces `parseSteamSearchDocument(document, now) -> SteamCandidate[]`。
- Produces `getSteamProductFacts(document, target) -> SteamProductFacts`，返回 `appId`、`title`、`discountPercent`、`originalMinor`、`finalMinor`、`kind`、`temporaryAccess`、`ownershipState`、`claimButtons` 和 `blockers`。
- Produces `isConfirmedLimitedFreeProduct(facts, target) -> boolean`。

- [ ] **Step 1: 为官方搜索行和错误候选写失败测试**

增加测试：缺失 appid、第三方链接、永久 Free、DLC、Free Weekend、折扣 -90% 和原价为零都不能进入队列；同一个 appid 在不同分页出现时只保留一条。

- [ ] **Step 2: 实现同源官方搜索请求和分页**

使用当前 Steam 商店页面的 `fetch(STEAM_SEARCH_URL + '&start=' + offset + '&count=50', { credentials: 'include' })`，通过 `DOMParser` 解析 `.search_result_row`。只读取 `data-ds-appid`、官方链接、标题和价格/折扣节点；连续页没有新行时结束，最多读取 10 页，避免异常页面造成无限请求。

- [ ] **Step 3: 实现商品页事实收集和失败关闭分类**

从商品页当前可见文本和商品区域收集价格、折扣、类型、领取按钮和拥有状态。把 `Free Weekend`、`Play for free`、`Free to Play`、`Demo`、`DLC`、`Soundtrack`、`Bundle` 及对应中文语义列入阻断词。只有明确 `In Library`/`已在库中` 或唯一可见免费领取按钮才产生确定状态。

- [ ] **Step 4: 运行发现器聚焦测试并提交**

Run: `node --test tests/steam-free-games.test.cjs`

Expected: 官方来源、分页、去重和所有负例测试 PASS。

Commit: `git add steam-free-games.user.js tests/steam-free-games.test.cjs; git commit -m "功能：增加 Steam 官方限免发现"`

### Task 3: 跨页面状态、检查模式和停止控制

**Files:**
- Modify: `steam-free-games.user.js`
- Modify: `tests/steam-free-games.test.cjs`

**Interfaces:**
- Produces `createRun(mode, candidates, now) -> RunState`，其中 `mode` 为 `check` 或 `claim`。
- Produces `canContinueRun(run, now) -> boolean`、`advanceRun(run, result, reason) -> RunState`、`markRunCancelled(run, reason, now) -> RunState`。
- Produces `startRun(mode)`、`resumeRun()`、`cancelRun(reason)` 和 `finishRun(run)` 浏览器控制函数。

- [ ] **Step 1: 为状态恢复、过期和幂等写失败测试**

覆盖新任务、两小时过期、取消后不可继续、同一 appid 已处理不重复、刷新后保留 `submitStartedAt` 且不再次提交等场景。

- [ ] **Step 2: 实现本地 RunState 和单项目推进器**

使用版本化存储键 `steam-free-games:run-v1`。每次写入包含 `runId`、`mode`、`queue`、`index`、`phase`、`results`、`createdAt`、`updatedAt`、`cancelled` 和 `submitStartedAt`。导航前、按钮点击前和点击后都持久化；旧异步回调必须通过 `runId` 比较后才能写回。

- [ ] **Step 3: 实现油猴菜单、状态面板和停止机制**

注册“仅检查 Steam 限免”“检查并领取 Steam 限免”“开始监控 Steam 限免”“查看当前状态”“停止并清除当前任务”。面板显示模式、当前标题、进度、阶段、最近原因和停止按钮。停止时清理所有定时器并阻止后续导航、点击和回调。

- [ ] **Step 4: 在检查模式运行候选队列**

检查模式只打开商品页并记录 `owned`、`claimable`、`manual-review` 或 `blocked`，永远不调用点击函数。状态不确定或页面事实与队列不一致时停止当前任务并显示具体中文原因。

- [ ] **Step 5: 运行状态测试并提交**

Run: `node --test tests/steam-free-games.test.cjs`

Expected: 状态恢复、取消、过期、停止和检查模式测试 PASS。

Commit: `git add steam-free-games.user.js tests/steam-free-games.test.cjs; git commit -m "功能：增加 Steam 任务状态与停止控制"`

### Task 4: 零价领取安全门和明确成功确认

**Files:**
- Modify: `steam-free-games.user.js`
- Modify: `tests/steam-free-games.test.cjs`

**Interfaces:**
- Produces `classifyClaimAction(document, target) -> { state: 'owned' | 'claimable' | 'blocked' | 'unknown', button: Element | null, reason: string }`。
- Produces `collectSteamCheckoutFacts(document, target) -> CheckoutFacts`。
- Produces `evaluateSteamCheckoutFacts(facts) -> { safe: boolean, reason: string }`。
- Produces `waitForOwnershipConfirmation(target, timeoutMs) -> Promise<boolean>`。

- [ ] **Step 1: 为领取安全门写失败测试**

覆盖唯一可见免费按钮、已在库、非零价格、两个候选按钮、Free Weekend、验证码/地区限制、商品不匹配、零价购物车和非零购物车。只有明确安全事实返回 `safe: true`。

- [ ] **Step 2: 实现商品页领取按钮识别**

只接受目标 appid 商品区域内唯一可见、启用且文本匹配“Add to Account”“Add to Library”“添加到账户”“加入库”等明确领取语义的按钮。`Add to Cart` 只允许进入下一步零价结算核验，不直接假设可以领取；`Install`、`Play`、`Wishlist`、`Buy`、`Purchase` 和模糊按钮均不能作为直接领取按钮。

- [ ] **Step 3: 实现零价结算安全门**

结算事实必须包含一个与目标 appid/标题匹配的商品行、一个可解析且等于零的订单合计、没有付款方式/支付输入/验证码/地区/年龄/协议阻断，以及唯一可用的继续或购买按钮。点击前重新收集事实；任何条件不满足立即停止。

- [ ] **Step 4: 实现单次点击和成功确认**

写入 `submitStartedAt` 后只允许一次点击。点击后轮询商品页明确拥有状态或成功提示；整页刷新后只恢复确认阶段，不恢复提交阶段。超时或状态不明确进入 `manual-review`，不重试。

- [ ] **Step 5: 运行领取安全测试并提交**

Run: `node --test tests/steam-free-games.test.cjs`

Expected: 所有领取正例和危险负例 PASS。

Commit: `git add steam-free-games.user.js tests/steam-free-games.test.cjs; git commit -m "安全：增加 Steam 零价领取保护"`

### Task 5: 浏览器内监控、通知和使用文档

**Files:**
- Modify: `steam-free-games.user.js`
- Modify: `package.json`
- Create: `README.md`
- Create: `docs/acceptance/2026-08-13-steam-real-chrome.md`

**Interfaces:**
- Produces `startMonitor()`、`stopMonitor()` 和 `pollOfficialSteamPromotions()`。
- Monitor state stores `enabled`、`intervalMs`、`lastPollAt`、`knownOffers` and `lastError` under `steam-free-games:monitor-v1`。

- [ ] **Step 1: 为监控去重规则写测试**

验证相同 appid 和相同折扣窗口不重复通知；新 appid 或促销窗口变化才产生通知；请求失败保留上次已知项目并记录具体原因。

- [ ] **Step 2: 实现页面打开期间的周期监控**

默认间隔为 30 分钟。监控只调用官方搜索发现器，更新本地指纹并通过 `GM_notification` 提示新候选；监控不自动点击领取。页面卸载时清除定时器，但保留用户启用状态供下一次 Steam 页面加载恢复。

- [ ] **Step 3: 编写中文安装和操作说明**

说明 Tampermonkey 导入、Steam 登录、仅检查、显式领取、开始/停止监控、人工接管条件、账号风险和“浏览器关闭后不运行”的事实；明确 IT之家不是数据源。

- [ ] **Step 4: 记录真实 Chrome 验收边界**

在验收文档中记录待用户在自己的 Steam 会话中执行的步骤：未登录提示、官方搜索候选、已拥有跳过、手动停止、免费周末拦截、零价领取和不确定状态停止。未实际操作前不得填写成功结果。

- [ ] **Step 5: 运行全量静态验证并提交**

Run: `npm.cmd test`

Expected: all tests PASS。

Run: `node --check steam-free-games.user.js`

Expected: exit code 0。

Run: `git diff --check`

Expected: no whitespace errors。

Commit: `git add README.md package.json steam-free-games.user.js tests docs/acceptance; git commit -m "文档：补充 Steam 脚本使用与验收边界"`

