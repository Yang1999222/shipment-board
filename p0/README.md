# P0：脱敏样本 + 规则测试

对应 Notion：物流订单看板｜MVP 开发规格（链接不放仓库）

## 交付物

| 路径 | 说明 |
| --- | --- |
| `samples/emails/*.json` | 50 封脱敏合成邮件 |
| `samples/expected/*.expected.json` | 每封的分类 / 抽取 / 匹配 / 待办预期 |
| `samples/manifest.json` | 索引与覆盖标签 |
| `scenarios/sequential-rules.json` | 多邮件时序验收场景 |
| `../src/domain/*` | 可复用的合并 / 事件 / 状态纯函数 |
| `../tests/**` | Vitest 用例 |

## 必覆盖标签

`split` · `consolidation` · `dedupe` · `old_event` · `non_logistics` · `partial_sign` · `ambiguous` · `missing_keys` · `user_confirmed` · `payment`

详见 `coverage-matrix.md`。

## 命令

```bash
# 重新生成样本（会覆盖 samples/）
npm run p0:generate

# 跑 P0 / 领域规则测试
npm test
```

## 约定

- 样本全部为**合成脱敏数据**，不含真实邮件原文或真实收件地址。
- AI 抽取结果只是候选；最终写入以服务端规则（`src/domain`）为准。
- 开发台账：仓库 `docs/DEV_LEDGER.md`（Notion 台账 2026-12-07 起停用，见 `AGENTS.md`）
