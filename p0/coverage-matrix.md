# P0 样本覆盖矩阵

| 标签 | 含义 | 示例样本 ID（生成后以 manifest 为准） |
| --- | --- | --- |
| `split` | 一单多票发货 | 002–005 |
| `partial_sign` | 部分签收 | 008 |
| `consolidation` | 转运入库 / 可集运 / 出库 | 013–015 |
| `dedupe` | 同 source+externalId 去重 | 009 |
| `old_event` | 旧物流事件不覆盖新进展 | 010 |
| `new_event` | 新事件可更新进展 | 011 |
| `empty_no_overwrite` | 空值不覆盖有效字段 | 012 |
| `non_logistics` | 营销等非物流邮件 | 024、填料 spam |
| `payment` | 银行摘要 / 发票 / 退款 | 021、023、031 |
| `ambiguous` | 重复 merge_key 进核实 | 025 |
| `missing_keys` | 缺平台或订单号 | 013、019、034 |
| `user_confirmed` | 人工确认不可被自动覆盖 | 035 |
| `customs` / `action_required` | 清关 / 取件 / 付款被拒待办 | 006、037、填料 |
| `account` | 同平台多账号 merge_key | 026 |
| `digital` | 数字商品无实体物流 | 022 |

## 规则 → 测试映射

| 订单同步规则 | 测试 |
| --- | --- |
| §2 合并键 `平台｜订单号[｜账号]` | `tests/domain/rules.test.ts` buildMergeKey |
| §3 0/1/多条查询结果 | decideMatch create/update/review |
| §4 缺键与运单兜底 | missing_keys / tracking_fallback |
| §5 旧事件不覆盖；空值不覆盖 | shouldApplyEventProgress / mergeFields |
| §6 按来源区分邮件 ID | buildDedupeKey gmail vs qq_mail |
| MVP：部分签收 / 待核实 | recomputeOrderStatus |
