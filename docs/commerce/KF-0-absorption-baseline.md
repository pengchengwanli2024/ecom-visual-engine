# KF-0 吸收边界、许可证与能力基线

本文是新文件。它不替换 `PRODUCT_REQUIREMENTS_AUDIT.md` 或 `docs/PROJECT_STATUS.md`。
独立 QA 稍后会签；本文正文由本增量作者根据拉取到的树和项目负责人转述的 QA 口径写成，QA 不代写正文。

作者没有重跑独立 QA，也没有重跑 PVE 演练、页面验收或 CI。下面凡是「树里的记录写了……」都只表示该文件存在于起始提交，不表示作者复现了那次运行。

## 1. 两个 SHA

| 仓库 | 角色 | 提交 |
|---|---|---|
| `pengchengwanli2024/ecom-visual-engine` | 本增量的起点。作者在 `git fetch origin main` 之后从当时的 `origin/main` 拉出分支 | `6426018c9260ee329c8e3134b1c33f643cd7b848`（`docs: verify alert self-resolution and no resource leak under load`，2026-12-01 18:16 +0800） |
| `pengchengwanli2024/phone-lab` | 唯一吸收来源。官方 `main` | `43a638a1f509a7cb0005324be7e9825010d706c6`（`Record the 2026-11-18 publication and its verification`，2026-11-18） |

拉取时 `origin/main` 仍是 `6426018c9260ee329c8e3134b1c33f643cd7b848`，与项目负责人转述 QA 结论时使用的 `6426018c` 是同一提交，main 没有前移。分支基线就是这个 SHA。

phone-lab 只读核对：GitHub compare `43a638a1f509a7cb0005324be7e9825010d706c6...main` 的 `status` 为 `identical`。未合并进该 `main` 的分支，以及该提交之后的本地交付物，都不算已经吸收。作者没有改 phone-lab，也没有把 Studio 挪进去。

## 2. 签收口径

采用项目负责人转述的、独立 QA 对 `6426018c` 的只读差距口径，不另定一套完成标准：

五个维度都只能签在**夹具 / 合同 / PVE 演练**范围内，不能签成真实经营。

CI 通过、页面检查、PVE 演练，都不是「一店一商品可运营」。本增量里的合同测试和 JSON 夹具变绿，同样不是这个标准。

## 3. 起始 SHA 上已经能对上的文件

这些是作者在 `6426018c` 树上读到的实现，不是 phone-lab 的搬迁结果。

| 领域 | 起始 SHA 上的文件 | 作者读到的行为 |
|---|---|---|
| 测算 | `backend/app/commerce/operations.py`、`routes.py` | 缺字段返回 `HOLD` 和 `missing`，金额用 `Decimal`，不写平台 |
| 上架账本 | `backend/app/commerce/listing_release.py`、`listing_pg.py`、`listing_routes.py`，模型 `ListingRelease` / `ListingReleaseOperation` | 同一条 `listing_release` 账本。冻结哈希、四眼批准、24 小时过期、同键不同内容冲突。`UNKNOWN` 与仍在生效的内容不能靠再冻结绕过。`refresh` 只重读本地行 |
| 写适配器 | `listing_release.configured_publisher`、`ozon_publisher.py`、`docs/COMMERCE_INTEGRATIONS.md` | 通用 HTTPS 网关与 Ozon 直连互斥，先看网关 URL，否则看 Ozon 凭据。生产两者都没有则 `UnavailablePublisher`。开发环境才 `DryRunPublisher` |
| Ozon 闭环形状 | `ozon_publisher.py` | `POST /v3/product/import` 之后读 `POST /v1/product/import/info`。`imported` → `CONFIRMED`，`failed` → `REJECTED`，超时、5xx、不可解析 → `UNKNOWN`，不自动重发。这是同一次提交里的结果分类，不是事后的平台回读 |
| 只读采集 | `collection_service.py`、`collection_pg.py`、`collection_routes.py`，模型 `CollectionJob` / `CommerceSnapshot` | 通用只读网关写入不可变快照。中断记 `UNKNOWN`，`automatic_retry` 为假。显式 `retry()` 会新建一条任务和新的幂等键，不重放同一次未知操作 |
| 矩阵与视觉产物 | `models.py` 的 `SkuProject`、`SkuArtifact`、`RenderTask` | `sku_projects.sku_code` 是矩阵行上的候选编码。`sku_artifacts` 有 `url` 和 `meta_json`，没有文件字节哈希列。`render_tasks` 仍是出图状态的唯一来源。`canvas_json` 的约束见根目录 `.cursorrules` |
| 词表 | 上述模块与 `docs/ARCHITECTURE_UNIFIED.md` | 测算用 `HOLD` / `CALCULATED`；概览用 `HOLD` / `READY`；上架用 `FROZEN` / `APPROVED` / `SUBMITTING` / `CONFIRMED` / `SIMULATED` / `UNKNOWN` / `REJECTED` |
| 交付记录 | `docs/DELIVERY_ACCEPTANCE.md`、`docs/PROJECT_STATUS.md` | 树里记录了 PVE VM `192.168.3.101` 上的页面、mock Seller API 和告警演练。作者没有重跑。按第 2 节口径，这些记录停在 PVE 演练 / 页面检查，不升格为真实经营 |
| 许可证库存 | 起始 SHA 的仓库根目录没有 `LICENSE`，也没有吸收来源、许可证和禁拷清单 | 这是本文件要补的缺口 |

起始 SHA 上不存在：多来源证据包、多供应商报价、翻译出处、上架血缘、权利 / 实物待核、注意力「已读 ≠ 已解决」、以及把「已配置 / 已授权 / 读成功 / 允许写入 / 消息送达」分成五道门的合同对象。

## 4. 五维差距矩阵

每一维的签收范围都是夹具 / 合同 / PVE 演练。本增量新增的合同和夹具也写在「现有证据范围」里，并标明它们没有改变这个范围。

| 维度 | 现有证据范围 | 还差什么 |
|---|---|---|
| 1. 真实读取 | 夹具 / 合同 / PVE 演练。起始 SHA 有通用只读网关合同（`docs/COMMERCE_INTEGRATIONS.md` 第 2 节）和 `collection_job` / `commerce_snapshot`。缺快照或快照过期时概览为 `HOLD`。测试夹具里的销售额（例如净额 `5680.10`）是合成快照。`docs/DELIVERY_ACCEPTANCE.md` 没有记录一次已授权真实店铺的销售或库存读取；作者也没有重跑 PVE。本增量只在概览和快照上补了来源版本，并把快照行标成 `identity_kind=platform_sku`。合同里的 `read_success` 只在概览 `READY` 时为真，`authorized` 仍为假，因为快照上没有单独的授权记录。 | 经营者还没有选定第一家店和 SKU，也没有给出可使用的只读凭据。配置了网关 URL 或令牌不等于已授权，已授权不等于读成功。没有真实店铺响应，没有把平台 SKU 和矩阵候选 SKU 对上的现场观察。KF-3 的直连只读适配器本轮只写设计，没有实现。 |
| 2. 可追溯准备 | 夹具 / 合同。起始 SHA 有缺参 `HOLD` 的测算，以及上架冻结哈希。没有证据、报价、翻译出处、血缘、权利 / 实物待核。本增量新增 `backend/app/commerce/listing_prep.py` 和 `backend/tests/fixtures/listing_prep_*.json`：至少两个来源、至少两家报价、翻译必须带来源版本、声明必须绑到事实和证据、权利或实物不是 `verified` 则 `HOLD` 且 `write_allowed` 为假。矩阵绑定用 `sku_projects.id` / `sku_code`，视觉产物哈希是 `digest()` 对 `sku_artifacts` 行身份（id、sku_id、artifact_type、url、label、meta_json）的计算，不是图片文件字节。采购单字段直接拒绝。夹具通过只说明这份 JSON 满足合同。 | 没有选定的真实商品、真实证据文件、真实供应商报价、人工核对过的权利和实物。行身份哈希不能代替文件字节哈希；若经营要核文件字节，要由视觉流水线提供并持久化，本轮不改渲染核心。准备包 `READY` 或夹具里的 `write_allowed=true` 都不是店铺写入许可。 |
| 3. 受控上架回读 | 夹具 / 合同 / 页面检查 / PVE 记录。起始 SHA 的写路径只有一条账本：通用网关和 Ozon 直连互斥，共用 `listing_release`。`UNKNOWN` 提交会被拒绝重发。`GET .../refresh` 只把本地行读出来。Ozon 适配器在同一次提交里轮询 `import/info`，用来把当次结果分成 `CONFIRMED` / `REJECTED` / `UNKNOWN`。`docs/DELIVERY_ACCEPTANCE.md` 写了浏览器双账号走到 `CONFIRMED`，以及 mock Seller API；作者没有重跑，也不把 mock 或 `DryRunPublisher` 的 `SIMULATED` 当成平台回读。本增量在提交前增加准备包闸门：包存在且 `write_allowed` 为假时，在进入 `SUBMITTING` 和调用发布器之前返回 `listing_prep_hold`。发布行上的合同投影仍把 `write_allowed` 保持为假，因为读到一条发布记录不等于允许再写。 | 没有真实店铺写入，也没有写入之后再向平台做一次独立只读、用新的来源版本和冻结哈希比对。当次 `import/info` 轮询不是这维要求的回读。凭据、店铺、上架写入范围都还没定。KF-4 只写设计。生产未配置发布器时的 fail-closed 只说明「没配置就不能发」，不说明「已经回读一致」。冻结会拒绝把 `offer_id` 写成与 `sku`、`sku_code` 或 `candidate_sku` 相同的草稿；这不能证明 Ozon 适配器在缺少 `offer_id` 时用 `sku` 填写 `offer_id` 的回退绕不过冻结。只带 `sku`、不带 `offer_id` 的载荷仍能冻结，并在 `ozon_publisher._item` 里变成 `offer_id`。本增量没有改这条适配器行为。 |
| 4. 失败可见 | 夹具 / 合同 / PVE 演练记录。起始 SHA 会把缺参、非法草稿、平台拒绝摘要、采集 `error_code` 和 `UNKNOWN` 留在接口或账本上。`docs/DELIVERY_ACCEPTANCE.md` 记录了停 API 后告警 firing→resolved 送达；那是基础设施演练记录，作者没有重跑，也不把它当成经营失败已解决。本增量把注意力分成 `unread` / `read` / `acknowledged` / `resolved`：已读和已知晓的 `resolved` 为假，响应里 `read_equals_resolved` 与 `acknowledged_equals_resolved` 都为假；要解决必须有操作者和原因。五道门各有一个错误码（`gate_not_configured`、`gate_not_authorized`、`gate_read_unsuccessful`、`gate_write_not_allowed`、`gate_message_not_delivered`），不会收成一个共享的 `failed`。读失败保留旧快照（`read_failed_snapshot_kept`）和翻页失败保留已有证据（`pagination_failed_evidence_kept`）是两条保护。读接口不会把事项改成已解决，合同也不发送消息。 | 没有选定的通知渠道，注意力没有单独落库，没有一条真实经营失败被负责人解决的现场记录。失败已经出现在接口上，并不等于通知已经送到人。告警演练里的 resolved 不是本维的「已解决」。打开页面、CI 失败日志和夹具断言都不能代替经营者看得见的失败。 |
| 5. 通知可达 | 夹具 / 合同 / PVE 演练记录。树里有 `observability/` 的 Prometheus 规则和交付记录中的 Alertmanager 演练。商务代码里没有消息适配器。本增量把 `message_delivered` 固定为假，并写明 `failure_visible_ne_notification_reachable`：失败可见不等于通知可达。消息未送达归 KF-2 的语义，不归本轮实现。 | 通知渠道未选定。没有外部收件回执。KF-2 只记下「未送达」这个语义，没有通知适配器。即便将来有回执，送达也不是已读，已读也不是已解决，更不是读成功或允许写入。本轮不实现、不调用任何通知适配器，也不对外发消息。 |

## 5. 本增量落在哪，没有声称什么

| 编号 | 本增量 | 签收范围 |
|---|---|---|
| KF-0 | 本文件 | 边界说明。不是经营验收 |
| KF-1 | `backend/app/commerce/operating_contract.py`，并接入测算、采集概览、发布行和 `/api/commerce/contract`、`/api/commerce/attention` | 合同。五道门各有错误码；候选 SKU 不等于平台 SKU；已读 / 已知晓不等于已解决；失败可见不等于通知可达 |
| KF-5 | `listing_prep.py`、`/api/commerce/listing-prep/evaluate`、`backend/tests/fixtures/listing_prep_*.json`、`backend/tests/fixtures/kf1_kf5_explicit_rules.json`、`tests/test_operating_contract.py` | 夹具 / 合同。待核未过必须 HOLD，且不能进入 `write_allowed`。翻页失败不得覆盖已有证据 |
| KF-3 / KF-4 / KF-6 | `docs/commerce/KF-346-read-readback-notification-design.md` | 只设计。没有真实读取、回读或通知适配器 |

写适配器仍只有起始 SHA 的那一条路径（KF-2a 通用网关、KF-2b Ozon 直连、KF-2c 同一条 `listing_release` 账本）。本增量没有加第二套工作流引擎、第二套数据库或第二本任务账。

## 6. 许可证

作者只读了 phone-lab `43a638a1` 上的许可证和说明，没有把对应源码抄进本仓库。

| 来源 | 在该 SHA 上读到的许可 | 对本仓库的约束 |
|---|---|---|
| phone-lab 根 `LICENSE` | MIT，Copyright (c) 2026 phone-lab contributors | 可以参考机制。若复制 substantial portions，必须保留 MIT 声明。本增量是在现有 FastAPI / PostgreSQL / Redis / ARQ 上重写合同，不复制 `commerce/` 实现 |
| phone-lab `commerce/THIRD_PARTY_NOTICES.md` | ozon-ops、kjds 为 MIT；Natural Earth 公有领域；A2UI 规范为 Apache-2.0；nightly-labs/openbot 为 PolyForm Noncommercial 1.0.0，原文写明只借鉴想法、不复制代码；Personal Agent OS 没有被断言上游许可；scrcpy 为 Apache-2.0 且 jar 不入库；World Monitor 的 AGPL 应用代码原文写明未打包 | 这些材料都不进入本增量。PolyForm 与 AGPL 代码不能复制 |
| SeaLeap `commerce/sealeap/ecommerce-LICENSE` 与 `amazon-LICENSE` | MIT，Copyright (c) 2026 SeaLeap | 许可允许使用，但本任务禁止整库导入。只保留本仓库里已经存在的 Ozon 闭环方法形状，不复制技能正文、目录或脚本 |
| SeaLeap `amazon-NOTICE` | MIT 不及于商标，也不把第三方材料、讲稿和摘录再许可为 MIT | 不复制 Amazon 技能中的第三方摘录、商标和 logo |
| SeaLeap `ecommerce-THIRD_PARTY_NOTICES.md` | 其中 Nexscope AI eCommerce-Skills、Meta Robyn 为 MIT；原文同时写明上游营销、固定收益、过时费用和控制项不作为该集合的规则 | 不导入 Nexscope 或 Robyn 的正文、数据或实现 |
| 本仓库 `.cursorrules` | 只允许 MIT / Apache-2.0 / BSD。禁止 `11cafe/jaaz` | 本增量没有改前端，没有引入 jaaz |
| 本仓库根目录 | 起始 SHA 没有项目级 `LICENSE` 文件 | 本增量不补造一个项目许可证，也不把 phone-lab 或 SeaLeap 的 MIT 文本贴进来冒充本仓库许可证 |

## 7. 禁止复制

下列内容即使许可看起来宽松，本增量也不复制：

- phone-lab 的 `commerce/` 实现、SQLite 账本、MCP 壳、蓝白旧界面和 workbench 打包产物
- phone-lab 未合并进 `43a638a1` 的分支，以及该提交之后的本地交付物
- SeaLeap 两个技能库的目录、SKILL 正文、脚本、logo，以及 Amazon NOTICE 所说的未再许可第三方摘录
- Nexscope 技能正文、Meta Robyn 代码和数据
- `11cafe/jaaz` 代码
- PolyForm Noncommercial 的 openbot 代码、World Monitor 的 AGPL 代码、scrcpy 源码或 jar、Personal Agent OS 源码、A2UI 规范的整套搬迁
- 第二套工作流引擎，或与 `listing_release` 并存的另一本上架账

Ozon 只采用本仓库 `ozon_publisher.py` 里已经有的闭环方法合同：一次导入、一次导入状态查询、不确定则 `UNKNOWN` 且不自动重发。不从 SeaLeap 技能正文再摘一套方法。

## 8. 给会签的边界

会签时可以直接核对：

- 起点是 `6426018c9260ee329c8e3134b1c33f643cd7b848`，phone-lab 吸收点是 `43a638a1f509a7cb0005324be7e9825010d706c6`
- 五维都还停在夹具 / 合同 / PVE 演练
- 测试或夹具变绿不是「一店一商品可运营」
- 真实读取、真实回读和通知发送都没有在本增量里实现
- 冻结拒绝 `offer_id` 抄自候选标识，并不能证明 `ozon_publisher._item` 在 `offer_id` 缺失时用 `sku` 填入的回退绕不过冻结。本增量没有改这条适配器行为
