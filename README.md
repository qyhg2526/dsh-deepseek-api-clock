# DeepSeek API 闲时峰时提示

> GitHub: <https://github.com/qyhg2526/dsh-deepseek-api-clock> · License: [MIT](LICENSE)

![DSH 输入框下方统计栏中的 DeepSeek API 闲时读数与倒计时](assets/screenshot-1.png)

![说明面板显示已联网更新节假日数据](assets/screenshot-2.png)

在 DSH 输入框下方的会话统计与 Token 用量旁，显示一个可点击的状态读数：当前是 DeepSeek API 的闲时还是峰时，以及距离下次切换还有多久。

- 闲时显示：`DeepSeek 闲时 · 距峰时 3天 14:15:19`
- 峰时显示：`DeepSeek 峰时 · 距闲时 00:42:07`

读数紧跟在原生 `usage` 条目右侧（`conversation.composer.dock`，`id: deepseek-api-clock`，`order: 2`），不会替换会话统计或 Token 用量。窄窗口下会自动缩短为 `闲时 · 距峰时 …`，仍保留倒计时。

点击读数会打开说明面板，显示当前时段、完整倒计时、下次切换时间（北京时间）、峰时/闲时规则、当天是否为中国法定节假日、节假日数据的更新状态，以及日历未覆盖年份的警告。点击外部或按 `Esc` 关闭。

## 计费规则

按官方文档当前规定（2026-12-31 核对）：

- **峰时（高峰时段）**：北京时间周一至周五 09:00–12:00、14:00–18:00（UTC 01:00–04:00、06:00–10:00），不含中国法定节假日。
- **闲时（空闲时段）**：其余所有时间，包括周末及中国法定节假日全天。官方说明闲时价格为峰时价格的一半。
- 调休上班的周六、周日仍按周末计算，即闲时；插件不会把调休工作日当作峰时。

来源：
- [DeepSeek API 模型与价格（中文）](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)
- [Models & Pricing（English）](https://api-docs.deepseek.com/quick_start/pricing)
- [国务院办公厅关于 2027 年部分节假日安排的通知](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)
- [国务院办公厅关于 2026 年部分节假日安排的通知](https://www.gov.cn/zhengce/content/202511/content_7047090.htm)

## 节假日联网获取

插件在运行时自动联网获取**当年与下一年**的中国法定节假日安排，不需要每年手动改代码。

### 数据来源与请求

- 数据来自 [NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn)（MIT），该项目根据国务院办公厅节假日通知生成 JSON。
- 每个年份依次尝试两个地址，前一个失败或超时（8 秒）后再试下一个：
  1. `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/<年份>.json`
  2. `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/<年份>.json`
- URL 里只有年份，不携带任何本地、会话或 API Key 信息；插件不读取 API Key，也不向其他地址发送数据。
- 只采用 `isOffDay: true` 的放假日；`isOffDay: false` 的调休上班日按前述规则忽略。
- holiday-cn 按国务院通知的标题年份归档，12 月的日期可能出现在下一年的文件里。插件会同时检查两个文件，并把下一年文件中的 12 月日期合并回上一年。
- 中文节日名会映射为界面文案（如「春节」→ `Spring Festival`）；未来新增的节日名会原样显示。

### 刷新与缓存

- 插件启用（或页面加载）时立即检查并获取；之后每 60 秒检查一次，页面重新可见时也会检查。
- 已公布年份的在线数据缓存 **24 小时**；官方尚未公布（`days` 为空）的年份每 **6 小时**复查一次，公布后会自动采用。
- 请求失败后 **60 秒**再重试；已有数据会继续显示，不会被清空。
- 在线数据同时缓存在浏览器 `localStorage` 的 `deepseek-api-clock.holidays.v1` 键中，刷新页面后先使用缓存再后台复查。缓存损坏、隐私模式或写入失败时自动退回内置日历，不影响倒计时。

### 离线兜底与异常提示

- 内置 2026–2027 年官方节假日日历作为兜底（2026 年 33 天、2027 年 29 天），共 62 天：网络不可用、首次请求尚未返回、或缓存不可用时仍能准确判断这两年的时段。
- 面板的「节假日数据」一行会显示当前数据状态：`已联网更新（时间）`、`正在联网获取…`、`联网失败，暂用内置日历` 或 `内置日历（尚未联网）`。
- 如果某年官方放假安排尚未公布，面板会明确提示「`YYYY` 年放假安排尚未公布」，该年份暂按周一至周五计算；公布后下一次检查会自动更新。
- 如果某年份既没有在线数据也没有内置日历（例如更远的未来且处于离线状态），面板会提示「暂无节假日数据」，而不是把未知当作已覆盖。
- 本插件只做提示，不参与计费；实际扣费以 DeepSeek 官方账单为准。价格或时段规则变化时，需要同步修改 [client.js](client.js) 中的 `PEAK_WINDOWS_UTC` 与文案。

## 安装与开发

通过 GitHub 安装：

```sh
dsh plugin add github:qyhg2526/dsh-deepseek-api-clock
```

也可以在 DSH 的 **插件** 页面使用 **添加插件**，填入 GitHub 地址或本地目录。启用后打开任意已有会话，在输入框下方统计栏、Token 用量右侧可见读数。

运行逻辑与清单测试（需要 Node.js 22 或更新版本）：

```sh
node --test test/clock.test.cjs
```

测试覆盖峰时/闲时与边界、周末与调休、内置日历、在线 JSON 校验与跨年合并、双线路回退、失败重试与 TTL、缓存恢复与损坏降级、数据状态与未公布/缺失年份提示、组件渲染与生命周期清理。

## English

Adds a clickable DeepSeek API off-peak/peak reading and live countdown immediately after the built-in session statistics and token usage below the composer. Off-peak shows `DeepSeek off-peak · peaks in …`; peak shows `DeepSeek peak · off-peak in …`. Opening the reading shows the current period, next switch time in Beijing time, pricing-hour rules, today's holiday status, holiday-data update status, and warnings for years whose holiday calendar is unavailable.

Peak hours follow the official DeepSeek API pricing page as checked on 2026-12-31: Beijing-time Monday–Friday 09:00–12:00 and 14:00–18:00 (UTC 01:00–04:00 and 06:00–10:00), excluding Chinese public holidays. All other times are off-peak, including weekends and public holidays in full.

At runtime the plugin fetches the current and next Beijing year's Chinese public-holiday schedule from [NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn) (MIT, generated from State Council notices), trying jsDelivr and then GitHub raw. Only the year appears in the request URL; no local or session data and no API key are sent. Official days off are cached for 24 hours (unpublished years are rechecked every 6 hours), failures retry after 60 seconds, and previous online data stays visible while a refresh is in flight or fails. A fresh copy is also cached in `localStorage` for instant startup.

A bundled 2026–2027 State Council holiday calendar remains as the offline fallback (62 days). A year without data is explicitly reported in the panel rather than silently treated as covered; a year whose official schedule is not yet published shows a warning and uses weekday rules until the next refresh picks up the announcement.
