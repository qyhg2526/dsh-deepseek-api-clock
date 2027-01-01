# DeepSeek API 闲时峰时提示

> GitHub: <https://github.com/qyhg2526/dsh-deepseek-api-clock> · License: [MIT](LICENSE)

![DSH 输入框下方统计栏中的 DeepSeek API 闲时读数与倒计时](assets/screenshot-1.png)

在 DSH 输入框下方的会话统计与 Token 用量旁，显示一个可点击的状态读数：当前是 DeepSeek API 的闲时还是峰时，以及距离下次切换还有多久。

- 闲时显示：`DeepSeek 闲时 · 距峰时 3天 14:15:19`
- 峰时显示：`DeepSeek 峰时 · 距闲时 00:42:07`

读数紧跟在原生 `usage` 条目右侧（`conversation.composer.dock`，`id: deepseek-api-clock`，`order: 2`），不会替换会话统计或 Token 用量。窄窗口下会自动缩短为 `闲时 · 距峰时 …`，仍保留倒计时。

点击读数会打开说明面板，显示当前时段、完整倒计时、下次切换时间（北京时间）、峰时/闲时规则、当天是否为中国法定节假日，以及内置节假日日历的覆盖范围。点击外部或按 `Esc` 关闭。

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

## 离线与节假日日历

插件不联网、不读取 API Key、不修改任何设置，只按本机时钟计算。显示的时间固定按北京时间（UTC+8）计算，不依赖电脑所在时区。

内置的法定节假日日历来自国务院办公厅通知，覆盖 **2026 年与 2027 年**（共 62 个节假日日期）：

- 2026 年：元旦 1/1–1/3，春节 2/15–2/23，清明节 4/4–4/6，劳动节 5/1–5/5，端午节 6/19–6/21，中秋节 9/25–9/27，国庆节 10/1–10/7。
- 2027 年：元旦 1/1–1/3，春节 2/5–2/13，清明节 4/3–4/5，劳动节 5/1–5/5，端午节 6/9，中秋节 9/15，国庆节 10/1–10/7。

如果当前日期或下一次切换日期超出该范围，读数仍会按周一至周五的时段显示，但面板会明确警告“节假日日历未覆盖”，避免把不完整的判断当成准确结果。届时需要把新一年的官方放假日期补充到 [client.js](client.js) 顶部的 `HOLIDAY_RANGES`，并更新 `HOLIDAY_COVERAGE_LABEL` 与测试。

本插件只做提示，不参与计费；实际扣费以 DeepSeek 官方账单为准。价格或时段规则变化时，需要同步修改 [client.js](client.js) 中的 `PEAK_WINDOWS_UTC` 与文案。

## 安装与开发

通过 GitHub 安装：

```sh
dsh plugin add github:qyhg2526/dsh-deepseek-api-clock
```

也可以在 DSH 的 **插件** 页面使用 **添加插件**，填入 GitHub 地址或本地目录。启用后打开任意已有会话，在输入框下方统计栏、Token 用量右侧可见读数。

运行逻辑与清单测试（需要 Node.js）：

```sh
node --test test/clock.test.cjs
```

## English

Adds a clickable DeepSeek API off-peak/peak reading and live countdown immediately after the built-in session statistics and token usage below the composer. Off-peak shows `DeepSeek off-peak · peaks in …`; peak shows `DeepSeek peak · off-peak in …`. Opening the reading shows the current period, next switch time in Beijing time, pricing-hour rules, today's holiday status, and the bundled holiday-calendar coverage.

Peak hours follow the official DeepSeek API pricing page as checked on 2026-12-31: Beijing-time Monday–Friday 09:00–12:00 and 14:00–18:00 (UTC 01:00–04:00 and 06:00–10:00), excluding Chinese public holidays. All other times are off-peak, including weekends and public holidays in full. The plugin is offline, needs no API key, makes no network requests, and only reads the device clock. The bundled Chinese public-holiday calendar covers 2026–2027; outside that range the panel shows an explicit coverage warning.
