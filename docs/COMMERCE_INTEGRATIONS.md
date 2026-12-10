# 电商运营外部网关契约

EcomFlow 不保存平台账号密码，也不允许浏览器直接调用平台。生产环境通过两个
HTTPS 网关隔离外部写操作和只读经营数据。

## 1. 上架提交网关

上架发布支持两条互斥的生产通道：

1. 通用 HTTPS 上架网关；
2. 已明确冻结字段后直连 Ozon Seller API。

### 1.1 通用上架网关

配置：

```text
LISTING_PUBLISHER_URL=https://gateway.example.com/v1/listings/submit
LISTING_PUBLISHER_TOKEN=<secret>
```

请求只发送冻结后的 JSON，并携带稳定业务幂等键：

```http
POST /v1/listings/submit
Authorization: Bearer <secret>
Idempotency-Key: submit:<operation-id>
Content-Type: application/json
```

请求体就是 `listing_release.frozen_json`。网关必须保证同一声明域、同一幂等键
只执行一次；同键不同内容返回冲突，不能覆盖或再次提交。

响应：

```json
{
  "status": "CONFIRMED",
  "external_ref": "platform-task-id",
  "detail": {}
}
```

`status` 只能是：

- `CONFIRMED`：网关收到平台的受理或成功回执；
- `REJECTED`：平台明确拒绝，且可安全判定未产生目标变更；
- `UNKNOWN`：请求可能已到达平台但结果无法确定。

网关请求发出前，EcomFlow 先保存提交台账及复核开放时间。等待回执期间，台账显示
`SUBMITTING`，相同幂等键只读取原申请，换键重提和人工裁决均被拦截。超时、断连、
非 2xx、响应 schema 错误均记录为 `UNKNOWN`。进程中断后，Worker 定期检查仍在等待回执的申请，
到达复核开放时间后将状态记为 `UNKNOWN`，保留原导入任务号和提交次数，并通知已打开的台账。
已到期的申请可直接通过读取接口进入人工复核。系统不会自动重发。操作员须先用原平台任务引用只读复核。

1. `GET /api/commerce/listing/{id}/refresh` 读取本地台账状态。
2. 对 Ozon 申请，审核员在「上架审批」点击「查询并保存回读」，调用 `POST /api/commerce/listing/{id}/ozon-readback`。其他平台按原任务引用到平台后台核对。
3. `POST /api/commerce/listing/{id}/resolve` 记录人工结论：
   `{"status":"CONFIRMED","external_ref":"<平台商品ID>","note":"已核对"}`
   或 `{"status":"REJECTED","note":"后台确认未创建"}`（需 `reviewer` 及以上角色）。

证据不足时，`UNKNOWN` 继续占用该货号并拦截重发。Ozon 确认需要最新回读匹配。若导入回执给出了商品 ID，人工确认的 ID 必须同时符合导入回执和独立回读。未创建结论需要本次商品查询为空、没有历史匹配，并从本次直接提交记录的任务 ID 查到对应货号的失败回执。缺原始任务号的旧申请和仅有网关引用的申请，依然可以补齐正向商品证据；仅有空返回时保持未知。复核接口在平台侧只发起查询。

Ozon 网关成功回执和直连 `imported` 均显示为待商品回读。直连接受任务后返回 `failed`，也要先复核商品状态。台账分别保留提交回执编号和经独立回读确认的商品 ID。迁移 `20261208_0028` 将缺少独立结论的历史确认及符合条件的直连失败记录重新置为待复核，保留原回执和原因。

直连 Ozon 的冻结申请记录卖家 Client-Id 与接口地址的摘要。批准、提交及后续回读均需使用绑定的卖家。API Key 轮换不影响绑定。已有的未提交直连申请若缺少卖家绑定，须重新冻结和批准。旧的未决申请可重新查询同一货号，更新回读证据。

卖家接口返回导入任务号后，EcomFlow 在轮询前保存该任务号。提交仍在等待回执时，商品身份回读返回 409。轮询中断后，审核员可在复核开放时间到达后继续检查原任务与原货号。

### 1.1.1 凭据联调记录（2026-12-02，真实卖家账号）

已配置到 `/opt/ecomflow/.env`（`chmod 600`，密钥不入库、不写入任何报告）：

```text
LISTING_OZON_CLIENT_ID=<client-id>
LISTING_OZON_API_KEY=<uuid>
LISTING_OZON_CURRENCY=RUB
```

只读验证（不创建任何商品）：

```
POST https://api-seller.ozon.ru/v1/description-category/tree  ->  200
返回真实类目树，拍平后 7362 个 type
lookup "шарф"  -> type_id 93263, category 41777465 (Аксессуары / Шарф)
lookup "платок"-> type_id 93181 / 97171
```

配套能力：

- `POST /api/commerce/listing/ozon/lookup {query}` —— 只读查 category/type id（进程内缓存 1 小时）；
- `GET /api/commerce/listing` 的 `publisher_mode` 已从 `simulated` 变为 **`ozon`**，
  `external_execution_allowed=true`；
- 情报就绪条：`listing_publish` 已配置。

**仍缺的一环：商品图必须是公网 https 且平台能抓到。**
当前 `S3_PUBLIC_BASE_URL=http://deployment.example.com:9000/ecom-assets`（局域网 http），
生产模式下预检会直接报 `listing_ozon_https_images_required`。就绪条已经把这条单列为
`ozon_media_https`（`reason=requires_https`），不会再假装"上架已就绪"。

### 1.1.2 首次真实上架记录（2026-12-02）

用平台自己的流程把一张本地生成的图推上了 Ozon：

| 步骤 | 结果 |
|---|---|
| 图片外链 | 本机只有内网 http，Ozon 抓不到 → 临时用 serveo SSH 隧道暴露 4 张 jpg（仅这个目录） |
| 币种 | 第一次用 RUB 被拒：`currency_differs_from_contract`；账户契约币种是 **CNY**，改后通过 |
| 必填属性 | Пол=Женский(22881)、Цвет=серый(61576)、Тип=Шарф(93263)、Бренд=Нет бренда(126745801) |
| 落库结果 | Ozon 返回商品编号，卡片含 4 张图、名称、价格、类目 41777465/类型 93263 |
| 当时回读仍缺 | 卡片的 `depth`、`width`、`height` 为 0，包装数据需再核对。 |

平台回执记录了币种校验、属性补全和包装尺寸检查。
临时隧道地址不是长期方案；换公网 https 存储后把 `S3_PUBLIC_BASE_URL` 换掉即可。

### 公网映射的实测结论

测试环境的 IPv4 出口使用运营商级 NAT，网关端口映射无法接收公网连接。IPv6 入站连接同样超时，图片发布改用公网 HTTPS 对象存储或手动上传。

### 1.1.3 手动上传图片（已实测可行，2026-12-02）

不想暴露公网图床也可以：**平台负责建卡，图片由运营在 Ozon Seller 后台上传**。

实测：`POST /v3/product/import` 不带 `images` 时，Ozon 依然创建商品卡
（product_id 正常返回，只报 `missing_dimension`），因此这条路径成立。

用法：

```json
{
  "offer_id": "SKU-XXX",
  "name": "商品名",
  "price": 129.0,
  "currency": "CNY",
  "description_category_id": 41777465,
  "type_id": 93263,
  "images_manual": true,
  "attributes": [ "…四个必填属性…" ]
}
```

- `images_manual: true` 时预检不再要求 `images`，提交也不会带图片字段；
- 建卡后到 Seller 后台对应货号的卡片上传图片，并核对包装尺寸重量。直连按 Ozon 的同级字段发送长宽高、`dimension_unit=mm`、重量和 `weight_unit=g`。[Ozon 导入字段说明](https://dev.ozon.ru/start/294-Avtomaticheskii-import-i-obnovlenie-tovarov-v-Seller-API/)
- 平台可用 `POST /v4/product/info/attributes` 读回卡片当前的 `images` 数量做核对。

### 1.1.4 必填属性查询与建卡后只读核对（已接入前后端）

针对 §1.1.2 与 §1.1.3 的属性字典和建卡核对需求，平台已提供三个只读接口（均标明 `marketplace_writes: false`，缺凭据返回 503）：

- `POST /api/commerce/listing/ozon/attributes`：入参 `description_category_id`、`type_id`、`required_only`（默认 `true`），拉取 Ozon `/v1/description-category/attribute` 并归一化返回必填属性及 `dictionary_id`；
- `POST /api/commerce/listing/ozon/attribute-values`：入参 `description_category_id`、`type_id`、`attribute_id`、`query`、`limit`，分别调用 `/v1/description-category/attribute/values/search` 或 `/values` 返回字典候选项供工作台一键回填 `dictionary_value_id`；
- `GET /api/commerce/listing/{release_id}/ozon-card` 按冻结草稿中的 `offer_id` 调用 `/v4/product/info/attributes`，回读商品卡的图片数量、包装尺寸和重量。卡片 ID 需要与同一冻结申请最近一次独立身份回读匹配，才会用完整商品 ID 调用 `/v2/product/pictures/info`。界面显示 Seller 回读的去重图片数、本申请预计图片数及平台报告的错误数。回读带有时间和响应摘要。只统计普通商品图与主图，错误优先显示。数量一致后，运营仍须在 Seller 后台核对主图、次序和实际可见状态。[Ozon 配图接口](https://docs.ozon.ru/api/seller/#operation/ProductAPI_ProductInfoPicturesV2)

独立身份回读使用 Seller `/v3/product/info/list`，查询冻结的商家货号。响应必须恰好包含一条同货号的商品，记录独立的商品 ID 与平台 SKU。身份匹配后，用完整商品 ID 调用 `/v3/product/list` 的 `IN_SALE` 筛选。查询结果与商品 ID、货号和商品资料一致时显示「Seller 列为在售」。列表不完整、身份不符、商品已归档或价格与库存信号冲突时，保留未确认状态。台账同时留存来自 Seller 的审核状态、来源、响应 SHA-256、观察时间和操作人。买家端实际可见和可购买状态仍需现场核对。[Ozon 在售筛选](https://dev.ozon.ru/community/1250-Spisok-vsekh-tovarov/) · [Ozon 商品状态说明](https://docs.ozon.ru/global/en/products/upload/created-pdp/status/)

Seller 查询限定在已配置的 Ozon 店铺及工作区。使用提交网关时，仍需为独立回读配置同一店铺的 Seller 读取凭据。暂停写入时可留空写入授权版本，已获准的范围内仍可读取原申请。

自动上传需要从公网可访问的 HTTPS 图片地址。可将 `S3_PUBLIC_BASE_URL` 配置为对象存储或 CDN 的公网地址，也可以使用手动上传流程。

生产环境的链接配图须使用当前公网媒体域名下对应归档图的固定 URL。提交前系统逐张匿名下载，要求直接返回图片且 SHA-256 与已审校文件一致。遇到权限错误、跳转或 CDN 返回改写后的图片时，申请保留批准状态和原提交次数。修复公网访问或恢复原文件后可重试。平台接收后的抓取进度仍以商品卡回读为准。

### 1.2 Ozon Seller 直连

```text
LISTING_OZON_CLIENT_ID=<client-id>
LISTING_OZON_API_KEY=<api-key>
LISTING_OZON_BASE_URL=https://api-seller.ozon.ru
LISTING_OZON_CURRENCY=RUB
```

直连模式要求发布申请为 `platform=ozon`、`market=RU`，并在冻结草稿中提供
独立填写的商家货号 `offer_id`、类目、类型、标题和最多两位小数的正数价格。外部提交还需要明确填写已获准的店铺币种、店铺确认的 VAT 比例、包装长宽高（毫米）和重量（克）。图片可使用生产环境 HTTPS 链接或 `images_manual: true`。候选 `sku` 用于工作台追溯。上架表单会初始化为当前工作区的授权目标。授权店铺和币种在预检、冻结和提交时都会重新核对。历史草稿缺字段或店铺币种变更后，须核对金额和店铺资料，再冻结审批。[Ozon 导入字段说明](https://dev.ozon.ru/start/294-Avtomaticheskii-import-i-obnovlenie-tovarov-v-Seller-API/)

系统调用 `/v3/product/import` 后使用任务 ID 只读查询 `/v1/product/import/info`。同货号的导入回执保留原状态、任务号和失败摘要，申请进入待复核。审核员通过独立商品回读核对身份后记录确认。导入失败需要同一任务的失败回执及空商品查询，才可记录未创建。货号不一致、多条回执、超时或平台错误时继续锁定重发。

### 1.3 商品准备包与冻结审批

从「经营测算 → 上架审批」展开商品准备包。用当前候选 SKU 生成模板，补齐报价、实物和图片权利证据，并关联本次实际外发的商品标题、描述及逐条卖点。Ozon 准备包需要俄语文案及每个字段的翻译出处。归档图按 `artifact_ids` 顺序绑定，手动传图也保存预定图片的实际字节 SHA-256。

Ozon 准备包和正式 Ozon 图片包使用同一项图片规格，要求可解码的 3:4 JPEG 或 PNG。显示比例按图片方向元数据计算。链接配图与手动传图均需通过检查；已审校的其他比例素材可继续留在商品档案。打开「核对准备包」可查看需要更换的归档图。

准备包版本为 `ecomflow-listing-prep-v1`。`candidate` 填工作台记录 ID 和候选 SKU，`offer_id` 填拟上架商家货号。若草稿引用已有 `platform_sku`，附原平台的 `platform_observation`。所有证据、供应商报价、翻译出处和平台观察都登记 `source_id`、`source_ref`、`source_version`、`content_sha256` 与带时区的 `observed_at`。供应商报价还需 `supplier_ref`、三位币种和正数十进制价格字符串。

`lineage.facts[].evidence_ids` 指向商品证据，`claims[].fact_ids` 指向事实，`fields[].claim_ids` 指向卖点。字段编号采用 `title`、`description` 或从零开始的 `selling_points.0`，值必须和草稿一致。翻译记录保存原文、原文 SHA-256 和译文，通过 `translation_ids` 连接字段。`verification.rights` 与 `verification.physical_goods` 记录状态和引用的证据 ID，由独立审校人对照资料确认。

`POST /api/commerce/listing/preparation` 核对当前草稿及准备包，返回 `HOLD` 的具体原因或 `READY_FOR_REVIEW`。`POST /freeze` 把发往平台的 JSON 与内部证明分别写入台账，审批哈希覆盖两者。独立批准时提交 `reviewed_preparation: true`，系统重新核对冻结的授权、原图、归档图片和审校记录。提交前再次核对。素材退回或重新审校后，旧申请须重新冻结并批准。缺新版准备包的历史申请可复核、裁决，待提交记录须补证后重新冻结审批。提交结果未知时，同一店铺的相同货号即使改价也会被拦截，直至审校人完成复核。

冻结、批准和提交会在读取文件后锁定并再次核对商品原图引用和归档审校记录，锁在台账事务完成时释放。素材正在写入或已变更时返回 409，提交尝试仍为零。提交意图写入台账之后，由已存在的回执核对流程处理提交结果。

台账变更提交到数据库后，会通知同一工作区的在线页面重新读取列表。审核人批准后，已经打开台账的运营可以直接看到待提交状态。台账保留当前选中的申请和正在编辑的草稿。实时连接恢复时会再次读取台账，运营也可以使用「最近申请」旁的「刷新」。

### 1.4 Ozon 独立改价

在「经营测算 → 改价审批」选择已核对身份的 Ozon 商品，也可以从上架台账的已确认申请打开。工作台读取卖家基础售价 `price.price`，按店铺币种和完整平台商品 ID 校验回读。冻结时记录原价、请求新价、授权版本和原价回读摘要。另一位成员核对后批准，再由运营提交。提交前重新读取售价。原价、商品身份、币种或授权版本变化时暂停提交。 [Ozon 售价查询版本说明](https://dev.ozon.ru/news/497-Novye-metody-dlia-raboty-s-tovarami-tsenami-i-kontentom-Seller-API/)

外发请求使用 `/v1/product/import/prices`，发送固定商品 ID、币种和基础售价。上架与改价依照同一工作区、店铺和货号串行登记提交。平台受理、断连或响应歧义进入待核对。审校员从 `/v5/product/info/prices` 取得冻结新价后可记录确认。原价仍在或回读不匹配时继续待核对，系统禁止自动重发。售价回读证明观察到的价格，平台后台并发改价仍可能发生在读取和提交之间。 [Ozon 改价接口说明](https://docs.ozon.ru/api/seller/#operation/ProductAPI_ImportProductsPrices)

改价写入默认为关闭。授权店铺启用 `LISTING_OZON_PRICE_WRITES_ENABLED` 时应同时设置 `LISTING_OZON_PRICE_AUTHORIZATION_VERSION`，使用拥有售价写入权限的直连 Seller 凭据。变更或撤销改价授权时更新该版本。恢复时 `LISTING_WRITES_ENABLED=false` 也会暂停改价写入，原台账和已授权的售价回读可供复核。

### 1.5 Ozon FBS 备货、标签和交运状态

在「经营测算 → FBS 发货」读取已授权店铺的货件编号。查得待备货货件及收货点限制后，按实物分配各包裹的商品，逐件填写毫米尺寸与克重量，并核对页面显示的收货点货值限制。冻结校验各包裹的尺寸、重量和合计数量。订单或限制变化后须重新读单并冻结。涉及标识码、报关、按重销售或特殊物流的货件交由 Seller 后台处理。 [Ozon FBS 备货要求](https://dev.ozon.ru/start/257-FAQ-spravochnik-oshibok-i-sposoby-ikh-resheniia)

独立审校人核对完整包裹后批准，运营提交到 `/v4/posting/fbs/ship`。协议中 `product_id` 对应货件明细的 Ozon SKU。台账在写入前登记提交意图，拦截同货件的并行提交与新幂等键重发。收到受理回执或断连时，以 `/v3/posting/fbs/get` 核对同一订单下每个拆分包裹的 SKU、数量和状态。只有完整匹配时才能记录已备货，部分货件仍待备货时继续暂停。可确认的新 `ship_failed` 允许记录失败，后续由运营发起新申请。 [备货提交](https://docs.ozon.ru/api/seller/#operation/PostingAPI_ShipFbsPostingV4) · [货件回读](https://docs.ozon.ru/api/seller/#operation/PostingAPI_GetFbsPostingV3)

已核对备货后，运营可为对应包裹下载 Ozon 标签。系统用 `/v3/posting/fbs/package-label/create` 创建生成任务，并用 `/v2/posting/fbs/package-label/get` 查询进度。等待期间重复查询复用任务编号。Seller 返回缺件时，界面列出缺少标签的包裹，运营可以明确发起下一次生成。创建回执丢失时，请先在 Seller 后台核对。全部包裹标签就绪后，单种规格下载 PDF，两种规格打包下载。台账保存任务编号和包裹范围，PDF 和临时下载链接不进台账。[Ozon 标签迁移公告](https://dev.ozon.ru/news/800-Podderzhka-novoi-etiketki-scanit-i-migratsiia-metodov-v-Seller-API/)

打印标签后，审校员可在「FBS 发货」面板扫描或输入包装条码（ScanIT / 上下条码），调用 `POST /api/commerce/ozon-fbs/{release_id}/label-readback`（需 `reviewer` 及以上角色，只读模式亦可核对）。服务端通过 `/v2/posting/fbs/get-by-barcode` 反查包裹，再用 `/v3/posting/fbs/get` 核对货件编号、订单号、商品 SKU/数量与包装条码类型，并规范化 ScanIT 格式。仅当条码属于本申请已确认包裹且核对一致时记入核对台账；台账与响应不保存原始条码明文及买家个人信息，响应带 `Cache-Control: private, no-store`。

Seller 返回「待交运」后，运营在 Seller 后台安排交运。审校员将 Seller 单据编号填入对应的已备货申请，可回读 `/v2/posting/fbs/act/get-postings` 和 `/v2/posting/fbs/act/check-status`。台账记录核对人、时间、两份回执的 SHA-256，以及该单据覆盖的本申请包裹。单据含其他订单时，只显示本申请包裹。无关联或返回不一致的单据不进入台账。单据生成状态和货件物流状态各以自己的 Seller 回读为准。 [单据货件查询](https://docs.ozon.ru/api/seller/#operation/PostingAPI_ActPostingList) · [单据生成状态](https://docs.ozon.ru/api/seller/#operation/PostingAPI_PostingFBSActCheckStatus)

启用备货写入需单独配置 `LISTING_OZON_FBS_WRITES_ENABLED`、`LISTING_OZON_FBS_AUTHORIZATION_VERSION` 与该店铺的直连 Seller 权限。恢复时全局关闭写入，保留已授权的读单、交运单据与物流状态核对能力。 [Ozon FBS 实物交运说明](https://www.youtube.com/watch?v=mN2pcpP_Vhk)

## 2. 只读经营数据网关

配置：

```text
COMMERCE_DATA_GATEWAY_URL=https://gateway.example.com/v1/store-snapshots
COMMERCE_DATA_GATEWAY_TOKEN=<secret>
COMMERCE_DATA_GATEWAY_SCOPES='[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"primary-store"}]'
```

请求：

```json
{
  "workspace_id": "workspace_default",
  "platform": "ozon",
  "store_ref": "primary-store",
  "kind": "sales",
  "idempotency_key": "collect-sales:<operation-id>"
}
```

授权由部署管理员配置，店铺引用必须与网关的授权记录一致。API 入队前和 Worker 派发前分别核对工作区、平台和店铺。网关还须依据自身的授权独立验证这三项。网关只返回经营汇总，不返回账号密码、Cookie、会话令牌或买家个人信息。请求的幂等键供网关去重。

响应：

```json
{
  "scope": {
    "workspace_id": "workspace_default",
    "platform": "ozon",
    "store_ref": "primary-store",
    "kind": "sales"
  },
  "observed_at": "2026-11-30T15:00:00+00:00",
  "source_ref": "authorized-sales-export-id",
  "payload": {
    "sku_namespace": "seller_offer_id",
    "currency": "EUR",
    "period_start": "2026-11-01T00:00:00+00:00",
    "period_end": "2026-11-30T00:00:00+00:00",
    "rows": [
      {
        "sku": "SKU-1",
        "units": 290,
        "orders": 240,
        "gross_revenue": "5800.10",
        "refunds": "120.00"
      }
    ]
  }
}
```

`kind=inventory` 的行结构：

```json
{
  "sku": "SKU-1",
  "available": 20,
  "inbound": 12,
  "reserved": 3
}
```

`sku_namespace` 写在销售和库存各自的 `payload` 中。填 `seller_offer_id` 时，行内的 `sku` 为商家货号。填 `platform_sku` 时，`sku` 为平台 SKU 的字符串。两份快照的标识类型须一致。旧版网关可在两份响应中省略该字段，经营概览仍可计算，但不会据此关联商品档案。若只更新了一份响应，或者销售和库存采用了不同标识类型，经营概览与补货测算暂停，直至两份快照一致。

经营概览仅用当前工作区和店铺内已确认的 Ozon 上架记录关联商品档案。相同文本的候选 SKU、商家货号和平台 SKU 各自按其声明的类型处理。后续有效回读发现编号冲突、返回多条商品或查不到原商品时，经营概览显示「商品档案待复核」，并继续显示报表原始编号、销量与库存。临时接口故障会保留此前的复核状态。新回读再次匹配原商品身份后可恢复关联。一个编号对应多条相互冲突的确认记录时，须先核实这些记录。原确认和原始快照仍保存在台账。若旧版只保留了临时查询错误，须重新回读以核实当前身份。

EcomFlow 会拒绝重复 SKU、负数、非整数库存、非 ISO 币种、无时区时间、超过
10,000 行的响应。金额进入数据库前规范为十进制定点字符串。

`source_ref` 必须是非空来源编号，最长 500 字符。回执的 `scope` 必须与请求完全一致。来源编号无效或范围不一致时，采集任务进入 `UNKNOWN`，保留原有快照。历史快照缺少来源或店铺核验记录时，经营概览和经营建议显示 `HOLD`。可用的经营概览会返回两份快照的来源编号和经规范化的快照 SHA-256。

采集时间必须带时区，且不得晚于系统接收时间。销售观察期的结束时间须晚于或等于开始时间，且不得晚于采集时间。不合格的回执记录为 `UNKNOWN`，原快照仍可查询。有效快照按采集时间选择，延迟到达的旧快照会存档。如果已保存的历史快照时间矛盾，系统优先使用时间有效的快照。只有异常记录时，经营概览和运营建议显示时间待核对，按快照补货返回 409。

成功响应会原子地关联到 `collection_job`；中断、超时或进程退出保留
`UNKNOWN`，不会自动请求第二次。取消只停止本地采用结果，不声称远端读取已经
取消。

「经营概览」中销售和库存齐全的 SKU 可打开「测算补货」。运营人员填写采购交期、安全库存天数和供应商装箱数。服务端重新核对工作区授权、两份快照的 ID、有效期和 SKU。测算使用快照中的销量、当前可用库存和实际销售观察期。观察期须为 1 至 365 天。结果附数据来源与摘要，供运营人员复核。快照更新后须从经营概览重新发起测算。

只读接口为 `POST /api/commerce/restock-plan/from-snapshots`。请求填写 `platform`、`store_ref`、`sku`、`sales_snapshot_id`、`inventory_snapshot_id` 及三个补货参数。接口拒绝调用方传入销量、库存或观察期。手工测算仍可使用 `POST /api/commerce/restock-plan`。

## 3. 网络与密钥

- 两个 URL 生产环境必须是 HTTPS；
- Token 通过环境变量或密钥托管注入，不写入数据库、不返回浏览器；
- 两个网关必须在域名根路径提供 `GET /health`，供上线预检和监控探活；
- 生产 `production_readiness.py` 在两套网关或令牌缺失时拒绝部署；
- 网关应记录请求哈希、幂等键、结果和外部引用，但不能记录明文密钥。

## 运营日报通知

日报先写入工作区。上海时区每天 08:00 的定时任务和运营智能面板的「推送」共用投递台账。只有配置的工作区可以向获准渠道发送。设置 `INTEL_DIGEST_WEBHOOK`、`INTEL_DIGEST_WORKSPACE_ID`、`INTEL_DIGEST_CHANNEL_REF` 和对应的 `INTEL_DIGEST_AUTHORIZATION_VERSION`。如中继要求鉴权，通过 `INTEL_DIGEST_TOKEN` 注入 Bearer 令牌。日报中继与基础设施告警的接收端独立配置。

中继收到包含 `report_id`、`delivery_id`、`channel_ref`、`title`、`generated_at`、`window_hours`、`summary` 和 `text` 的 JSON。请求头 `Idempotency-Key` 与 `delivery_id` 一致。中继应按此编号去重，并在指定渠道确认接收后返回 HTTP 200 或 201 和如下 JSON。

```json
{
  "status": "delivered",
  "report_id": "原请求的 report_id",
  "delivery_id": "原请求的 delivery_id",
  "channel_ref": "实际接收渠道，须与原请求相符",
  "receipt_id": "渠道回执编号"
}
```

如果渠道明确拒绝且未送达，中继仍返回同样的身份字段及回执编号，状态改为 `rejected`。仅受理、超时、无回执、回执与本次请求不符或服务中断时，台账保留待核实状态并锁定重发。历史仅凭 HTTP 状态判为成功的记录也显示待核实。明确拒绝可以由运营按当次编号重试。已取得送达回执的日报，主动重发仍需引用界面所见的上一次投递编号。

发送、重试或主动重发含销售与库存数据的日报前，系统按当前采集授权核对工作区、平台和店铺。授权已撤回或历史日报缺失店铺来源时，工作台提示重新生成日报，并将跳过原因写入审计。原日报和已确认回执仍可在工作区查阅。撤权时须让运行中的 API 和 Worker 都加载更新后的采集授权。

灾备复核时设 `INTEL_DIGEST_DELIVERY_ENABLED=false` 暂停定时和手动投递。备份中的旧日报保留原记录和回执，切换后仍暂停发送。复核完中继记录后可为当前数据生成一份新日报。[备份恢复步骤](../observability/README-backup.md#在独立-compose-项目恢复)

台账保存渠道标识、授权版本、尝试及回执记录时间、回执编号和原始回执字节的 SHA-256。收到渠道回执后，应用可以确认送达。收件人是否已读或事项是否已处理，需要各自的记录。
