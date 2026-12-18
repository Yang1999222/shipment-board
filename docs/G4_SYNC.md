# G4 同步可靠性

依据 `ARCHITECTURE_PLAN_v1.md` §7 / §13。

## 交付

| 项 | 说明 |
| --- | --- |
| T05 | 轮询与 webhook 同一事实只入库一次 |
| T06 | 同时刻不同扫描摘要均保留 |
| due 作业 | `listDueMirrorJobs`；`mode=due\|retry`；`retry_wait` + `Retry-After` |
| 互斥 / 定时 | `withSyncLock(notion_mirror)`；`NOTION_MIRROR_MINUTES` |
| 邮件积压清扫 | `sweepUnprocessedSources`：sync 后处理 pending/processing/failed |
| T03 | `createOrder` 事务内写入订单 + `enqueueNotionMirrorJob` |
| 日同步 | `runDailySync` 追加 `mode=due` 镜像冲刷（可 `skipNotion`） |

## 运维

```bash
curl -X POST .../api/sync/notion -d '{"mode":"due","limit":20}'
NOTION_MIRROR_MINUTES=15   # 进程内到期冲刷（需 NOTION_TOKEN）
```

今日同步条「冲刷到期镜像」= `mode=due`，不再盲推 `mode=all`。
