# Slipbook

**本地优先，以真实凭证为核心的个人账本。**

[English](README.md) · [最新 Beta 源码](https://github.com/TonyWen2006/slipbook/tree/beta/0.2.0-rc.1) · [版本记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

Slipbook 将日常收支、原始凭证、银行与电子钱包流水连接起来，解决「记了账却找不到小票」、「转账被算成收入」、「月底余额对不上」的问题。产品主要服务个人，尤其适合香港多支付方式及跨币种场景。

> 版本：0.2.0-rc.1 / P2.6（2026 年 12 月 25 日，小规模 Beta）。最新实现位于 beta/0.2.0-rc.1；main 保留早期应用基线。朋友测试环境不作为无门槛公开 AI Demo，欢迎本地部署体验。

## 核心功能与目的

| 功能 | 设计目的 |
| --- | --- |
| 统一账本 | 支出、收入、退款、转账统一记录，转账明确流向账户，避免重复计算收支；退款冲减净支出。 |
| 小票识别 | 相机、相册、图片/PDF、支持的系统分享入口；AI 结构化识别、金额自检、图片哈希去重、低置信度待确认和手动修改。 |
| 快速记账 | 手动、文字及支持的语音输入；识别错误可编辑，离线数据留在本地。 |
| 账户与币种 | 八达通、银行卡、现金、信用卡、支付宝、微信支付及自定义账户；历史汇率锁定、独立收入分类、两级支出分类、规则和标签。 |
| 流水导入与对账 | CSV/TSV、单工作表 XLSX、OFX/QFX、QIF、PDF；明确源账户、日期与正负方向，导入预览、去重、匹配差异和缺失凭证补录。 |
| 月结 | 区分未匹配流水、缺失凭证、金额不一致，确保每笔钱有据可查。 |
| 洞察与查账 | 预算、趋势、收支统计、本地优先自然语言过滤、可选 AI 摘要、报销导出。 |
| 真实提醒 | 依据实际还款日期、已记录订阅、明确保修期限提醒，支持日历导出。 |
| 离线与同步 | Dexie/IndexedDB 保存数据；PWA 缓存、离线队列、可选 Supabase 同步、版本冲突提示、删除标记同步。 |
| 备份恢复 | ZIP 内含账本、元数据、原图/缩略图与 SHA-256 清单；验证后合并或覆盖；可用密码加密。 |
| 易用性 | 中英双语、深浅主题、帮助与引导、独立试用账本。 |

## 系统架构

浏览器是账本的主要工作副本。Next.js/React 负责界面，Dexie 管理本地 IndexedDB；Server API 适配模型服务并保管密钥。Supabase Auth、PostgreSQL 和私有 Storage 仅在明确开启云同步后参与。备份使用 JSZip 与 Web Crypto；Service Worker 负责离线缓存和分享入口。架构图见[英文版](README.md)。

## 本地部署

建议 Node.js 24（与 CI 一致）：

```bash
git clone --branch beta/0.2.0-rc.1 https://github.com/TonyWen2006/slipbook.git
cd slipbook
npm ci
npm run dev
```

浏览器打开 http://localhost:3000。手动记账等本地核心流程不必配置 AI 或 Supabase，建议先使用试用账本与模拟数据。

需要 AI：复制 .env.local.example 为 .env.local，按需填写 VISION_PROVIDER、对应模型服务密钥和模型名、API_SIGNING_SECRET；未使用的占位符应删除。正式部署中的付费 API 还需要 Supabase 配额 RPC、服务端 SUPABASE_SERVICE_ROLE_KEY 与 DAILY_API_CALL_CAP。密钥不可放入 NEXT_PUBLIC_、Git、截图或者日志中。

需要云同步：新建独立 Supabase 项目，先应用 [schema.sql](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/supabase/schema.sql)，再应用 [cloud_sync_v3.sql](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/supabase/cloud_sync_v3.sql)。配置公开 URL 与 publishable key、Auth Site URL 和允许的回调地址。邮箱登录后再手动开启云同步；已有数据库先备份再迁移。

## 测试及验收

```bash
npx tsc --noEmit
npm test
npm run lint
npm run build
```

P2.6 基线：13 个测试文件、118 项测试通过，TypeScript、ESLint、GitHub Actions 和 Vercel 构建通过。真实环境完成双浏览器同步、冲突处理、删除传播、AI 小票/文字识别、带凭证备份恢复、浏览器脱机记账及重连。360px/390px 移动视口已验收；iOS/Android 真机 PWA 安装、系统分享和离线冷启动仍需验证。

## 已知限制与迭代方向

- 本项目是个人账本 Beta，并非自动银行联网服务、金融建议工具或经过审计的财务系统；AI 与匹配建议必须核对。
- PDF 账单每份上限 20 页、20 MB；复杂布局与特殊银行格式可能需要转换。
- 浏览器未缓存的页面需联网；浏览器清理数据前请备份。大文件备份的内存性能需要进一步测试。
- 云端删除标记、凭证对象不会自动清理；合并恢复不会覆盖现有记录。
- 下一阶段：移动真机验收、独立合成数据 Demo、商户标准化、更多银行样本、无障碍与个人洞察。

更多信息：[用户指南](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/docs/USER_GUIDE.md)、[技术验收](https://github.com/TonyWen2006/slipbook/blob/beta/0.2.0-rc.1/docs/TECHNICAL_REMEDIATION.md)。代码采用 [MIT](LICENSE)，第三方组件遵循原许可证，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。请勿提交私人账单、密钥或真实凭证。
