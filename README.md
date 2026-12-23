# Receipt Tracker V2 — Local-First AI Expense Copilot

> **免登录即用的本地优先 AI 财务记账 PWA（V2 + V3 完整版）** — 断网秒开、2 秒单笔/批量识图、防重检测、多币种汇率换算、单品价格追踪、AA 分账、自然语言查账、语音秒记、AI 消费周报与报销包 ZIP 一键导出。
>
> **Local-First AI Receipt & Expense Copilot PWA (V2 + V3)** — Zero-login IndexedDB storage with optional Supabase cloud sync, 2s single/batch receipt extraction, duplicate detection, live FX conversion, item price tracking, AA & category splitting, natural-language expense Q&A, voice quick-log, AI digests, and one-click reimbursement ZIP export.

---

## V2 + V3 核心功能全景

### V2：Local-First 与深度体验
- **免登录本地优先（Dexie.js IndexedDB）**：打开即用、0 延迟秒开；断网拍小票自动入本地离线队列，联网后自动触发 AI 识别；自动申请 `navigator.storage.persist()` 持久化保护；支持纯本地隐私模式与自愿登录 Supabase 增量双向同步（Last-Write-Wins）。
- **防重复检测（Duplicate Detection）**：前端 Web Crypto `SHA-256` 图片哈希查重 + `商家 + 日期 + 金额` 联合防重预警。
- **多币种自动换算**：每日缓存 Frankfurter 免费汇率 API（含离线兜底汇率），支持 `HKD / CNY / USD / JPY / EUR / GBP` 自动折算为主币种展示。
- **单品级搜索与价格追踪（Insights → Price Tracker）**：按商品名（如“牛奶”“咖啡”）检索历史购买记录、最低/均价/最高价及单价折线图。
- **AA 分账 & 按明细拆分类**：账单详情内勾选明细一键生成可复制的 AA 分账清单，或将一张混合小票按明细拆分为多笔不同分类的账单。
- **月度总预算 & 分类预算进度条**：看板顶部实时展示预算消耗进度（绿 → 琥珀 → 红超支预警）。
- **JSON / CSV 备份与导入**：随时一键导出/导入本地数据。

### V3：AI 财务副驾驶与自动化洞察
- **自然语言查账（Chat with Receipts）**：Text-to-Filter 架构——AI 生成结构化查询条件，前端在本地 Dexie 执行精准统计（零 LLM 数学幻觉），返回精准结论与匹配账单卡片。
- **一句话 / 语音极速记账**：输入或语音说出“午饭 45” / “星巴克 38 港币”，AI 秒级解析结构化入账（断网支持本地正则兜底）。
- **AI 消费周报 / 月报（Digest）**：本地计算精确环比、高频商家、最大支出后由 AI 润色为 2–3 句洞察并缓存至 Dexie `reports` 表。
- **周期性订阅识别（Recurring Subscriptions）**：自动规则识别同商家、金额波动 < 5%、间隔 26–34 天或 350–380 天的固定扣款，预告下次扣款日期与月度固定开销。
- **报销包一键导出 ZIP**：筛选 `#reimburse` 或任意条件，前端 `jszip` 零服务器开销打包汇总 CSV + 全部小票原图。
- **保修期 / 退换货小票归档库（Warranty Vault）**：AI 自动标记电子产品/耐用品并记录质保月数，归档库展示剩余质保天数。

---

## 技术栈

- **框架**：Next.js 16 (App Router) + React 19 + TypeScript
- **UI & 图表**：Tailwind CSS v4 + shadcn/ui + Lucide Icons + Recharts
- **本地存储 & 同步**：Dexie.js (IndexedDB) + `dexie-react-hooks` + Supabase (可选双向增量同步 & RLS)
- **AI 引擎**：DeepSeek (`deepseek-flash`, ~2s) / 阿里云百炼 (`qwen-vl-ocr`) + Zod + IP 滑动窗口限流
- **打包导出 & PWA**：JSZip + Web App Manifest + Service Worker (`share_target`)

---

## 快速开始

```bash
git clone https://github.com/TonyWen2006/receipt_tracker-v2.git
cd receipt_tracker-v2
npm install
cp .env.local.example .env.local
# 在 .env.local 中填入 DEEPSEEK_API_KEY（以及可选的 Supabase 配置）
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000) 即可**免登录直接体验全部本地功能**；如需跨设备云同步，在 Supabase SQL Editor 运行 [`supabase/schema.sql`](./supabase/schema.sql) 并在应用「设置」页登录即可。
