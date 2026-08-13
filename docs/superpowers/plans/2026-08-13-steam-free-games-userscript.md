# Steam 官方限时免费游戏领取脚本 Implementation Plan

> **For agentic workers:** 该计划已按用户要求调整为直接实施生产脚本，不新增测试框架或测试用例。

**Goal:** 在 SteamFreeGameClaim 仓库中交付一个只使用 Steam 官方商店、识别原价大于零且 -100% 限时免费游戏并在登录态下安全领取的 Tampermonkey 用户脚本。

**Architecture:** 一个可直接导入的用户脚本内部包含官方搜索与官方折扣页补充解析、当前商品页核验、商品页事实采集、零价结算安全门、跨页面任务状态和页面打开期间的监控通知。领取动作只通过当前 Steam 页面可见控件执行；任何证据不明确都停止。

**Tech Stack:** JavaScript userscript、Chrome、Tampermonkey、Node.js `node --check`；不添加第三方运行时依赖，不创建后台服务。

## Global Constraints

- 唯一发现源是 Steam 官方特殊促销搜索页和 Steam 官方商品页，不使用 IT之家或其他聚合站。
- 候选必须同时满足原价大于零、现价为零、折扣严格为 -100%、商品为游戏且不是试玩/免费周末/永久免费内容。
- 不读取或保存 Steam 密码、Cookie、令牌、支付资料，不调用带 sessionid 的隐藏领取接口。
- 领取前确认唯一商品、明确零价和唯一可用按钮；不确定时停止并提示人工处理。
- 监控只在 Steam 商店页面打开期间运行；浏览器关闭后不宣称后台监控。
- 官方折扣页只是补充入口；Steam 官方没有公开的 Free to Keep 全量浏览列表，不宣称覆盖所有仅在商品页出现的活动。
- 每次只处理一个项目，跨导航保存状态，提交后不自动重复点击。
- 按用户要求不新增测试文件、测试框架或测试用例。

---

### Task 1: 官方搜索与折扣页发现和候选筛选

**Files:**
- Modify: `steam-free-games.user.js`

实现 `STEAM_SEARCH_URL`、`STEAM_SPECIALS_URL`、金额与折扣解析、官方搜索分页、官方折扣卡片解析、同源 URL 校验、候选去重和严格筛选。搜索结果行使用 `data-ds-appid`、官方商品 URL、标题、折扣、原价和现价；折扣页只读取包含官方价格组件的商品卡片，标题优先取商品图片 alt，价格组件中的原价和现价必须可独立解析。最多读取 10 页搜索结果；补充入口失败时保留搜索结果，两个入口都失败才报错。

候选必须满足 `discountPercent === 100`、`originalMinor > 0`、`finalMinor === 0`、`kind === 'game'`，并排除 DLC、Demo、原声带、工具、软件、捆绑包、订阅、Free to Play 和 Free Weekend。

验证：`node --check steam-free-games.user.js`。

### Task 2: 商品页事实和领取安全门

**Files:**
- Modify: `steam-free-games.user.js`

实现 Steam 商品页可见事实采集：商品 appid、标题、折扣、原价、现价、商品类型、免费周末语义、拥有状态、可见领取按钮和验证码/登录/地区/年龄阻断。

领取模式只接受唯一可见且启用的“添加到账户/加入库”按钮。若页面进入购物车，必须确认唯一商品与目标匹配、合计金额唯一且为零、没有支付字段或安全阻断，并且只有一个可用继续/购买按钮。

验证：`node --check steam-free-games.user.js`，静态核对所有点击前条件均为 fail-closed。

### Task 3: 跨页面任务与显式控制

**Files:**
- Modify: `steam-free-games.user.js`

使用油猴存储键 `steam-free-games:run-v1` 保存模式、队列、当前索引、阶段、结果、创建时间和单次提交标记。实现仅检查、检查并领取、停止并清除当前任务、状态面板和页面刷新后的恢复。

检查模式只打开商品页并记录已拥有/可领取/人工处理，绝不点击。领取模式逐项导航，点击前保存 `submitStartedAt`，点击后只等待明确已入库状态；不确定时进入人工检查，不重试。

验证：`node --check steam-free-games.user.js`，静态核对导航、停止、刷新恢复和提交幂等路径。

### Task 4: 当前商品页核验、官方页面监控和交付说明

**Files:**
- Modify: `steam-free-games.user.js`
- Create: `README.md`
- Modify: `docs/acceptance/2026-08-13-steam-real-chrome.md`（如需记录实际验收）

实现油猴菜单的当前商品页仅检查、当前商品页检查并领取、开始/停止监控。当前商品页命令只接受当前官方 `/app/<appid>/` 页面，并从该页自身提取原价、-100% 折扣、零价、游戏类型和阻断语义后复用同一领取安全门。监控每 30 分钟轮询官方搜索页和官方折扣页，以 appid + 原价 + 现价 + 折扣组成指纹，只通知新促销，不自动领取；页面关闭后定时器停止。

README 说明安装、官方来源、检查/领取/监控操作、账号风险、人工接管条件和真实页面未验收边界。

最终验证：

```powershell
node --check steam-free-games.user.js
git diff --check
```

真实 Chrome 验收由用户在自己的 Steam 登录会话中完成；离线静态检查不等同于真实账户领取成功。
