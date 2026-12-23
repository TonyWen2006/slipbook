# Slipbook

> **免登录、断网也能用的本地优先票据账本** — 拍小票、导账单、自动对账找缺票、预算预测与多币种管理。
>
> **Local-First Receipt & Expense Ledger PWA** — Zero-login IndexedDB storage with optional cloud sync, single & batch receipt scanning, Alipay/WeChat CSV import, statement reconciliation, auto-categorization rules, budget forecasting, and one-click reimbursement ZIP export.

---

## 核心功能

- **标准真账本（Local-First）**：免登录即用（Dexie.js IndexedDB `version(2)`），支持账户/支付方式、支出/收入/转账/退款净额口径、两级自定义分类、历史汇率锁定与可选 Supabase 云端双向同步。
- **小票与长账单识别**：单张小票明细读取 + 八达通/支付宝/微信长截图批量提取，支持本地缓存、SHA-256 + 感知哈希 `dHash` 双重防重，以及断网拍摄排队自动识别。
- **账单导入与流水对账**：支持支付宝（自动解 GBK）、微信支付与通用银行 CSV 导入、交易单号去重、整批撤销，以及流水↔小票打分匹配与缺票缺口补录。
- **规则引擎与预算预测**：条件自动分类 + 手动修改 3 次学习规则；支持预算结转（Rollover）、月底预测与「今天还能花多少」。
- **深度洞察与导出**：单品历史价格曲线、周期订阅预告、保修凭证归档库、`.ics` 手机日历提醒导出、1080×1350 月报图卡 PNG 与报销包 ZIP 一键打包。
- **查账与快速录入**：支持自然语言查账（本地汇总结果）与文字/语音快速记账。

---

## 本地运行

```bash
npm install
cp .env.local.example .env.local
npm run dev
```

## 测试与构建

```bash
npx tsc --noEmit
npm test
npm run build
```
