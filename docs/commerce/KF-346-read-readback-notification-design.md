# KF-3 / KF-4 / KF-6 对比设计

本文件只比较做法。本轮不实现真实读取、上架回读或通知适配器，也不调用外部店铺或消息通道。

签收口径与 `docs/commerce/KF-0-absorption-baseline.md` 相同：这三项目前都只能停在设计，不能签成真实经营。CI、页面检查、PVE 演练和本仓库夹具都不是「一店一商品可运营」。

真实读取和回读仍要等：经营者授权和凭据、已选定的店铺与 SKU、本增量的 KF-1 合同、起始 SHA 里已经存在的 KF-2a / KF-2c 写路径，以及只读和通知依赖。这些条件本轮都没有齐。

## 已有写路径（本轮不改）

| 编号 | 起始 SHA 上的代码 | 行为 |
|---|---|---|
| KF-2a | `HTTPPublisher` | 通用 HTTPS 上架网关。同一幂等键只提交冻结 JSON 一次 |
| KF-2b | `OzonSellerPublisher` | 仅在没有网关 URL、且配了 Ozon 凭据时使用。平台必须是 `ozon`、市场必须是 `RU` |
| KF-2c | `listing_release` 与 `listing_release_op` | 唯一上架账本。`UNKNOWN` 留在生效状态里，不能用一份新发布绕过 |

`configured_publisher()` 先取网关，否则取 Ozon，生产环境两者都没有就拒绝。两条适配器不会同时生效。本轮不增加第三条写路径。

Ozon 适配器里的 `/v1/product/import/info` 只给当次导入分类。它不是 KF-4 的事后回读，也不是 KF-3 的经营数据读取。

## KF-3 真实读取

目标：读到经营者已经授权的店铺数据，留下带来源版本的不可变快照。读失败或不确定不能被写成零，也不能自动再请求一次。

| 方案 | 落点 | 能复用什么 | 还不能做什么 |
|---|---|---|---|
| A. 继续用通用只读网关 | 已有 `COMMERCE_DATA_GATEWAY_URL`、`collection_job`、`commerce_snapshot` | 同一套任务状态、`UNKNOWN` 不自动重放、快照哈希、概览 `HOLD` | 网关 URL 和令牌只说明配置存在。没有授权记录，也没有真实店铺响应。合同里的 `authorized` 因此保持为假 |
| B. 以后加 Ozon 只读适配器 | 与 A 互斥，仍写入 `collection_job` / `commerce_snapshot` | 和写路径一样，只选一个适配器，不另建账本 | 本轮不实现。要等店铺、只读范围和凭据。不能把 KF-2b 的导入状态查询当成销售或库存读取 |

不采用的做法：再引入一套采集引擎；把快照字段 `sku` 改名后当成矩阵里的 `sku_code`；用夹具净额代替真实读取。

快照行里的 `sku` 保持原字段名，合同追加 `identity_kind=platform_sku`。它和 `sku_projects.sku_code`（候选 SKU）不是同一种标识。

## KF-4 受控上架回读

目标：在受控写入之后，再做一次独立只读，用来源版本核对平台上的记录和冻结哈希是否一致。对不上要可见，并且不能触发再写。

| 方案 | 现在的代码 | 若以后要做 |
|---|---|---|
| A. 本地 `refresh` | `ListingReleaseService.refresh` 只按工作区重读 `listing_release`。它能证明本地行还在，不能证明平台上的商品 | 保留这个本地读。不要把 HTTP 200 写成回读成功 |
| B. 当次导入轮询 | `ozon_publisher` 在 `publish()` 里轮询 `import/info`，结果写进同一条发布记录 | 继续只作为当次结果分类。`UNKNOWN` 之后仍然不能自动重发 |
| C. 事后独立回读 | 没有实现 | 新的只读观察绑定 `listing_release.id`，自带 `source_ref`、`source_sha256`、带时区的 `observed_at`。比对 `preview_sha256`、`offer_id` 和观察到的 `platform_sku`。不一致记为可见失败。观察本身 `UNKNOWN` 时不创建新的提交。观察写入现有快照或发布结果的只读槽，不新建第二本账 |

`CONFIRMED` 和 `SIMULATED` 都不是回读。`DryRunPublisher` 只回显哈希。`docs/DELIVERY_ACCEPTANCE.md` 里的 mock Seller API 和浏览器 `CONFIRMED` 是页面 / 演练记录，作者没有重跑，也不能当作本方案已经落地。

准备包闸门位于发布器之前：包里权利或实物仍待核时状态是 `HOLD`，`write_allowed` 为假，不会进入 `SUBMITTING`。这只挡住「待核未过就写」，不是回读。

多个不同 `offer_id` 即使全部 `imported`，也不能合成一条 `CONFIRMED`，也不能合成平台 SKU。候选 SKU 与平台 SKU 仍是两列。`offer_id = sku_code` 的合并在冻结时被拒绝。

读失败与翻页失败是两条保护：读失败保留旧快照（`read_failed_snapshot_kept`），翻页失败保留已有证据（`pagination_failed_evidence_kept`）。后者不改快照，前者不改证据列表。

## KF-6 通知可达

目标：失败或待办能够到达选定渠道，并留下送达回执。送达、已读、已知晓、已解决是四件不同的事。消息未送达归 KF-2 的语义：合同只写明 `failure_visible_ne_notification_reachable`（失败可见不等于通知可达）。本设计不实现通知适配器。

| 方案 | 状态 | 边界 |
|---|---|---|
| A. 应用内注意力 | 本增量有纯函数 `transition_attention` 和 `POST /api/commerce/attention`。状态为 `unread` / `read` / `acknowledged` / `resolved` | 不落新账，不发送。`read` 和 `acknowledge` 的 `resolved` 为假。`resolve` 缺操作者或原因则 `HOLD`。返回体里的 `message_delivered` 为假 |
| B. 基础设施告警 | 起始 SHA 的 `observability/` 和交付记录里的 Alertmanager 演练 | 那是进程和备份告警的 PVE 记录。作者没有重跑。它不是经营消息，也不能把告警 resolved 写成商务事项已解决 |
| C. 外部渠道 | 未实现 | 渠道还没定，因此不能选邮件、即时消息或站内信实现。以后的适配器只负责回执，回执写入 `message_delivered`。它不能改 `read_success` 或 `write_allowed`，也不能把事项标成 `resolved` |

本轮不新增通知配置、不调用现有告警出口、不对外发送。

## 五道门在这三份设计里怎么用

KF-1 的五道门继续分开：

| 门 | KF-3 | KF-4 | KF-6 |
|---|---|---|---|
| `configured` | 网关或未来只读适配器的配置存在 | 写适配器配置存在 | 渠道配置存在 |
| `authorized` | 另有授权记录，不能由配置推导 | 写范围另有授权 | 发送范围另有授权 |
| `read_success` | 只读快照通过校验且来源版本齐全 | 事后观察成功，不是本地 `refresh` | 不使用这道门表示送达 |
| `write_allowed` | 读取不能打开这道门 | 回读不能打开这道门 | 送达不能打开这道门 |
| `message_delivered` | 读取不能打开这道门 | 回读不能打开这道门 | 只有渠道回执可以打开，本轮恒为假 |

采集任务的 `UNKNOWN` 可以由人显式重试：那会新建一条任务和新的幂等键。上架账本的 `UNKNOWN` 不能靠换一个新幂等键自动重发。这是两个动作。读取、回读和发送里的 `UNKNOWN` 都不会在超时之后自动重发。
