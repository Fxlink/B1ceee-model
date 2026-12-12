# 工作台优化计划（参考 StockDock + daily_stock_analysis）

## 一、结论

这轮不做“再做一个看盘软件”，而是补工作台的**产品化层**和**稳定性工程**：

- StockDock 值得学的是**盘中入口**：一屏、贴边、置顶、单实例、双击即用。
- `ZhuLinsen/daily_stock_analysis` 值得学的是**数据链韧性**：多源优先级、熔断、last-good 缓存、健康状态、降级时说人话。
- 我们的策略、回测、四账户、复盘仍然是主体，不简化成纯看盘器，也不把研究代码塞进生产启动。

本轮已按用户确认，**Phase 1 + Phase 2 一起落地**；提醒不做企业微信/个人微信自动推送，改为“生成文案 + 一键复制 + 手动粘到微信”。

## 二、StockDock 拆解

| 它做对的点 | 具体做法 | 我们的落地 |
|---|---|---|
| 场景极窄 | 只解决盘中快速看一眼 | 独立 `compact.html` 伴随页，不改造完整工作台 |
| 一屏三块 | 指数/自选/分时五档 | 健康灯 + 今天做不做 + 四账户今日票 + 我的持仓 + 数据链 |
| 贴边置顶 | 吸附、置顶、常驻 | `desktop_host.py` 用 Win32 `SetWindowPos` 贴右、置顶 |
| 单实例 | 第二次启动只前置 | 命名互斥体 `Local\\XiaobingWorkbenchCompanion` |
| 双通道 | 腾讯主 + 东财备 | `fetch_quotes_resilient`，主源失败切东财，部分缺失补齐 |
| 提醒闭环 | 涨跌幅阈值推送 | 改为手动复制：伴随窗/复盘发布页生成文案，自己粘到微信；自动推送不做 |
| 零依赖分发 | 8MB exe | 后续便携包再做，不追 8MB |
| 边界清楚 | 本机、只读、不外发 | 保留本地-only；配置和自选不外发 |

## 三、daily_stock_analysis 拆解

仓库：`ZhuLinsen/daily_stock_analysis`，MIT，Python 3.10+。它不是单纯“AI 写报告”，而是完整流水线：Web/桌面工作台、多轮策略问股、图片/CSV/Excel 导入、GitHub Actions/Docker/本地部署、企业微信/飞书/Telegram 等推送、多市场数据源、LLM 多供应商路由。

最值得学的是**稳定性工程**，不是功能数量。

### 3.1 数据源稳定性

- `DataFetcherManager` 按 priority 依次尝试数据源，单源失败切下一个。
- 连续失败 3 次短期熔断约 5 分钟，冷却后半开探测恢复。
- 有 last-good cache：多源都失败但有缓存时返回 `stale/fallback` 数据并提示降级；全部失败且无缓存才返回稳定空态。
- 明确不把“已跳过的源”记成 fallback。
- 指数固定链 `Tencent → AkShare → TickFlow → YFinance`；A 股实时默认 `Tencent → AkShare Sina → Efinance → AkShare EM`。
- 统一只读契约 `GET /api/v1/data/overview` / `capabilities`，返回 `providers`、`datasets`、`priorities` 三层；状态有 `unknown/unconfigured/degraded`；数据集字段有 `status/source/fallback_from/stale/warnings`。
- 失败提示分三类：fallback 成功、缓存 stale、全部失败无缓存，分别给人话。

我们的落地：没有照搬完整注册表，但把“主源 + 备用 + last-good + 健康状态 + 降级原因”做了轻量版；后续可把当前双通道扩展成 provider 注册表。

### 3.2 决策信号与审计

`docs/decision-signals.md` 的 `DecisionSignal` 固定字段：

`action/action_label/confidence/score/horizon/market_phase/plan_quality/status`，以及 `entry_low/entry_high/stop_loss/target_price/invalidation/watch_conditions/reason/risk_summary/catalyst_summary`。

还有评分与动作的 canonical 口径、评分高但动作中性的 guardrail、风控降级保留 `raw_score/adjusted_score/raw_action/final_action`、生命周期、同源去重、过期/失效、反馈、后验 outcome；样本 <30 时只展示样本量，不吹命中率。

对我们的启发：**每日决策卡要有固定字段和审计轨迹**。但当前不照搬整张表，先保持现有页面口径，后续做“今日决策卡”时再引入固定字段。

### 3.3 组合风险看板

`docs/portfolio-risk-exposure-dashboard.md` 的旗标包括：个股集中、行业集中、回撤、止损、AI 信号风险、价格质量。数据缺价/过期时显示“不可用”，不伪装成“正常”；空组合显示真正空态；暴露按市场/币种聚合。

对我们的启发：伴随窗不能只显示“今日票”，还要显示“持仓是否接近止损、行情是否过期、是否过度集中”。本轮已显示成本/现价/止损/盈亏/破止损标记，集中度和价格质量后续补。

### 3.4 桌面包与启动

`docs/desktop-package.md`：Electron + React UI，启动时拉起后端并等待 `/api/health`，Windows 便携/安装模式把 `.env` 和数据库放在 exe 同级，自动从 8000–8100 选可用端口，加载页有“重试启动/打开日志/复制诊断信息”。

我们的落地：不上 Electron，用 Edge `--app` + Win32；但学了“等待健康、失败可读、端口单实例、日志可诊断”。当前启动链路已有健康接口和日志，后续便携包再补“重试/打开日志/复制诊断”。

## 四、本轮已落地（Phase 1 + Phase 2）

### Phase 1｜盘中伴随窗 + 单实例

- 新增 `compact.html`、`css/compact.css`、`js/compact.js`，独立紧凑页，没有改现有 `index.html?mode=float`。
- 顶部健康灯：服务、采集、行情。
- 中部“今天做不做”：周期阶段 + 市场风格 + 涨停/最高板/炸板率。
- “四账户今日票”：按小冰/庄主/周期女王/龙行刺分组。
- “我的持仓”：成本、现价、止损、盈亏、破止损标记。
- 底部数据链：采集时间、账本日期、行情源/延迟、PG 状态。
- 新增 `server/desktop_host.py`：Edge `--app=http://127.0.0.1:8765/compact.html?mode=float`，Win32 贴右、置顶，命名互斥体单实例，`--close` 可关闭。
- 启动入口：`工具\\盘中窗.bat`、`工具\\关闭盘中窗.bat`，保持根目录 4 个 bat 约定。
- 伴随窗右上角新增「复制群文案」：有 9:25 数据时走 `wxtext.js` 生成完整群文案；没有数据时回退成盘中摘要；只复制到剪贴板，不发送。

### Phase 2｜行情双通道 + 数据健康灯 + watchdog

- `server/tdx_bridge.py` 新增 `_QUOTE_HEALTH`、`_QUOTE_LAST_GOOD`、`fetch_quotes_em`、`fetch_quotes_resilient`。
- 腾讯为主、东财备用；主源失败或部分缺失时用东财补齐；两源都失败但有 last-good cache 时返回缓存并标 `stale`；全部失败且无缓存才返回 error。
- `/api/quotes` 返回 `quoteMeta`：`source/fallbackFrom/stale/latencyMs/primaryError/backupError`。
- `/api/health` 新增 `dataHealth`：采集器 PID/心跳、最近账本、行情状态、服务器时间。
- `auto_track_load()` 新增 `latest`，当前日期无票时可显示“最近账本”，不把周末空账本当成本日无票。
- 新增 `server/watchdog.py`：每 60 秒检查 8765 是否监听、采集器心跳是否 >8 分钟、交易日 09:40 后是否无当日账本；异常调用 `start_daemon.py --ensure`，10 分钟内最多触发一次。
- `server/start_daemon.py` 增加 watchdog 启动/停止/PID 管理。
- 完整工作台 `js/realtime.js` 增加 `quoteSource/quoteStale/quoteMeta/dataHealth`；`js/app.js` 的 `renderRefreshStatus()` 显示“东财备用”“缓存旧值”，title 显示行情源与延迟。

## 五、验证结果

- `python -m py_compile server\\tdx_bridge.py server\\start_daemon.py server\\watchdog.py server\\desktop_host.py` → OK。
- `node --check js\\app.js`、`js\\realtime.js`、`js\\compact.js` → OK。
- `python server\\start_daemon.py --restart` 成功：服务 PID 11396、采集器 PID 62420、看门狗 PID 67876；PG 已连，`storage=postgres`、`pg=true`。
- `/api/health` 返回采集心跳与账本 20261203。
- `/api/quotes?codes=000530,000716` 腾讯源成功，`quoteMeta.source=tencent`，延迟约 56ms；东财 `fetch_quotes_em()` 单独调用成功。
- 双通道早期临时脚本已删；现已补永久单测 `server/test_quote_resilience.py`，结果见下。
- `compact.html/css/js` 静态资源均 200；headless Edge DOM 渲染出：风格“退潮/切割/余温”、5 笔最近账本（12/03）、两只持仓均“已破止损”、数据链“采集 10:32 · 账本 12/03 · 行情 tencent 40ms · PG 已连”。
- 用 Edge headless + CDP 真实点击「复制群文案」：按钮从“复制群文案”变“已复制”。周末无竞价时，授权剪贴板后读到 217 字盘中摘要；模拟 9:25 竞价数据后读到 104 字完整文案，含“9:25 竞价观察 · 12月4日”“今日不参与（退潮期），仅观察”“盘面观察：测试票甲、测试票乙”。
- 看门狗新增 `--once --dry-run` 一次性检查：当前正常态返回“正常：端口、心跳、账本三项均通过”。
- 人为把 `data/live/status.json` 心跳改到 20 分钟前，`--once --dry-run` 返回“异常：采集器心跳已停 20 分钟”；再执行 `--once`，`_watchdog.log` 记录“触发 --ensure：采集器心跳已停 20 分钟”和“--ensure 完成”，之后状态文件已恢复。
- `python -m unittest server.test_quote_resilience -v`：5 个用例全部通过，覆盖主源正常、主源失败切东财、主源部分缺失补齐、两源失败回缓存、两源失败无缓存。
- 触发后复查 `/api/health`：`storage=postgres`、`pg=True`、采集器 PID 62420、心跳 age 7 秒；`/api/quotes` 仍为 `tencent`、`stale=False`、延迟 32ms。
- `desktop_host.py` 日志显示“伴随窗已贴右侧并置顶”，窗口标题 `小冰盘中窗`；headless 760px 截图已确认视觉；`cu.screenshot()` 激活后仍返回全白，因此桌面实际视觉不作为验收依据。

## 六、首页编码事故与修复

为了把 `index.html` 里的缓存版本从 `2.0.5d` 改到 `2.1.0`，曾用 PowerShell 以 GBK 936 读取并写回 `index.html`，导致二次编码损坏：

- 当前文件 UTF-8 解码显示 `灏忓啺绗竴姝?`，GBK 解码显示 `鐏忓繐...`，头部仍声明 UTF-8。
- 回溯包内 `index.html` 也是单层乱码版本，不能作为恢复源。

已修复：

- 从 git `HEAD` 恢复 `index.html`（标题正确为“小冰第一步”）。
- 用 Python 以 UTF-8 重新写入，只替换缓存版本：`style.css?v=2.1.0`、`app.js?v=2.1.0`、`realtime.js?v=2.1.0`、`auction_order.js?v=2.1.0`。
- 重新做 headless DOM 验证：标题“小冰第一步”，`rsText` 为“● 实时已连接”，`marketRegime` 为“结构性行情”。

**教训**：不要用 `Get-Content -Raw | Set-Content` 或 GBK 处理中文/JS；所有 HTML/JS/CSS 统一 UTF-8 无 BOM，改版本号用 Python 或明确 UTF-8 的读写。

## 七、暂缓与不做

- **不做企业微信/个人微信自动推送**：个人微信没有官方机器人接口，Hook/UI 自动化封号风险高；企业微信目前也没有。
- **改为手动复制**：`js/wxtext.js` 继续只负责生成合规文案；伴随窗已加“复制群文案”按钮，完整工作台“复盘发布”页保留“复制群消息”。复制后由用户自己粘到群聊，不经过任何自动发送。
- **不做自动隐藏/透明皮肤**：先保证置顶、贴边、单实例、数据不断，再谈手感。
- **不把工作台改成纯看盘器**：策略、回测、四账户、复盘是主体。
- **不追 8MB**：我们的页面、策略和服务比纯看盘器重，硬压体积会牺牲可维护性。
- **不把研究代码塞进生产启动**：研究脚本继续单独跑，避免拖慢盘中。

## 八、后续建议

1. **先真实使用一周伴随窗**：记录“打开后是否真能 3 秒看完”“哪些字段多余”“是否误挡任务栏”，再决定自动收起/托盘。
2. **watchdog 真实触发已补测**：已用 `--once --dry-run` 验证正常态和心跳过期，并用 `--once` 实际触发 `--ensure`；后续只需在交易日 9:40 后补一次“无账本”分支。
3. **双通道已补永久单测**：覆盖主源正常、主源失败切东财、部分缺失补齐、两源失败回缓存、无缓存失败；真实断网切源还建议在交易日盘中做一次。
4. **Phase 3 手动复制**：已加伴随窗“复制群文案”；后续只优化文案质量和复制后的排版，不接 webhook、不碰个人微信自动化。
5. **Phase 4 便携包**：再解决“同事电脑没 Python”的问题，目标 50MB 以内，不追 8MB。
6. **Phase 5 今日一屏**：如果伴随窗用得住，再把“今日结论”回流到完整工作台首页。
