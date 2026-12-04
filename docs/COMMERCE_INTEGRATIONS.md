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

- `CONFIRMED`：平台已明确受理或确认；
- `REJECTED`：平台明确拒绝，且可安全判定未产生目标变更；
- `UNKNOWN`：请求可能已到达平台但结果无法确定。

超时、断连、非 2xx、响应 schema 错误一律由 EcomFlow 记录为 `UNKNOWN`，
不会自动重发。操作员必须先用原平台任务引用只读复核：

1. `GET /api/commerce/listing/{id}/refresh` —— 只读，把库里的状态原样读回来；
2. 到平台后台核对（商品是否真的创建了）；
3. `POST /api/commerce/listing/{id}/resolve` —— 记录人工结论：
   `{"status":"CONFIRMED","external_ref":"<平台商品ID>","note":"已核对"}`
   或 `{"status":"REJECTED","note":"后台确认未创建"}`（需 `reviewer` 及以上角色）。

不做这一步的后果：该内容会被 `UNKNOWN` 永久占用，无法重新冻结（防止绕过幂等重复上架），
所以 resolve 是唯一出口，且它只写事实、不触发任何平台调用。

### 1.1.1 凭据联调记录（2026-12-02，真实卖家账号）

已配置到 `/opt/ecomflow/.env`（`chmod 600`，密钥不入库、不写入任何报告）：

```text
LISTING_OZON_CLIENT_ID=4983887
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
当前 `S3_PUBLIC_BASE_URL=http://192.168.3.101:9000/ecom-assets`（局域网 http），
生产模式下预检会直接报 `listing_ozon_https_images_required`。就绪条已经把这条单列为
`ozon_media_https`（`reason=requires_https`），不会再假装"上架已就绪"。

### 1.1.2 首次真实上架记录（2026-12-02）

用平台自己的流程把一张本地生成的图推上了 Ozon（选品沿用已渲染的 SKU-SRV-FBDA）：

| 步骤 | 结果 |
|---|---|
| 图片外链 | 本机只有内网 http，Ozon 抓不到 → 临时用 serveo SSH 隧道暴露 4 张 jpg（仅这个目录） |
| 币种 | 第一次用 RUB 被拒：`currency_differs_from_contract`；账户契约币种是 **CNY**，改后通过 |
| 必填属性 | Пол=Женский(22881)、Цвет=серый(61576)、Тип=Шарф(93263)、Бренд=Нет бренда(126745801) |
| 落库结果 | **Ozon product_id 7208162821**，卡片含 4 张图、名称、价格、类目 41777465/类型 93263 |
| 仍缺 | ОВХ（卡片 depth/width/height 仍为 0）。v3 与 v1 import 都不写这三个字段（v1 已 404），需在 Seller 后台补填尺寸重量 |

平台侧留下了完整审计链：RUB 被拒（task 6181826892）、CNY OK（6181829183）、
补属性（6181834315 / 6181845907）、尺寸探针（6181851914 / 6181854707 skipped）。
临时隧道地址不是长期方案；换公网 https 存储后把 `S3_PUBLIC_BASE_URL` 换掉即可。

### 1.1.2.1 公网映射的实测结论（2026-12-02，重要）

网关（天翼网关 HG5585F-EPON）上已经加好两条虚拟主机映射：

| 网络连接 | 外部端口 | 协议 | 内部 IP | 内部端口 | 状态 |
|---|---|---|---|---|---|
| 3_INTERNET_R_VID_ | 80 | TCP | 192.168.1.9 | 80 | 已启用 |
| 3_INTERNET_R_VID_ | 443 | TCP | 192.168.1.9 | 443 | 已启用 |

但**外网仍然进不来**，原因在网关「网络侧信息」页：

```
3_INTERNET_R_VID_  PPPoE  100.68.47.235/32  网关 100.68.47.1     <- IPv4 是 CGNAT
IPv6 前缀 240e:3b4:f16f:6960::/60（已委派）；LAN 设备有公网 IPv6
```

![网关虚拟主机映射](gateway-portmap-2026-12-02.png)

- IPv4 的 `100.68.x.x` 是运营商级 NAT，**不是公网地址**，端口映射无法被外网访问；
- IPv6 虽然有公网地址，但 Let's Encrypt HTTP-01 从公网连 `:80` 超时
  （网关 IPv6 入站被过滤，用户账号没有可改的 IPv6 防火墙开关）。

结论：**要让这台机当图床，需要运营商给公网 IPv4**（电信 10000 可申请动态公网 IP），
或改用隧道 / 对象存储。映射本身不用重做——公网 IP 一到位立即生效。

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
- 建卡后到 Seller 后台该 offer_id 的卡片里上传图片、填尺寸重量；
- 平台可用 `POST /v4/product/info/attributes` 读回卡片当前的 `images` 数量做核对。

### 1.1.4 必填属性查询与建卡后只读核对（已接入前后端）

针对 §1.1.2 与 §1.1.3 的属性字典和建卡核对需求，平台已提供三个只读接口（均标明 `marketplace_writes: false`，缺凭据返回 503）：

- `POST /api/commerce/listing/ozon/attributes`：入参 `description_category_id`、`type_id`、`required_only`（默认 `true`），拉取 Ozon `/v1/description-category/attribute` 并归一化返回必填属性及 `dictionary_id`；
- `POST /api/commerce/listing/ozon/attribute-values`：入参 `description_category_id`、`type_id`、`attribute_id`、`query`、`limit`，分别调用 `/v1/description-category/attribute/values/search` 或 `/values` 返回字典候选项供工作台一键回填 `dictionary_value_id`；
- `GET /api/commerce/listing/{release_id}/ozon-card`：按冻结草稿中的 `offer_id` 调用 `/v4/product/info/attributes`，汇总返回 `product_id`、当前已上传 `images_count`、包装尺寸/重量完整度与 `missing_on_card`。

**为什么本机不能直接当图床（2026-12-02 实测）**：这台机器出口 IP 是
`14.113.138.38`，但它在 192.168.3.1 的 NAT 后面。用两个独立外部代理分别访问
`:80 / :443 / :8000 / :8096 / :8099 / :9000` 全部超时或 522 —— **入站不可达**。
Ozon 抓图需要"公网能访问的 https URL"，所以不是缺云服务器，而是缺这两样中的任意一个：

1. **路由器端口转发 + 证书**（推荐，永久）：转发 80/443 到本机，用
   `14-113-138-38.sslip.io` 这类免费域名 + Let's Encrypt，本机即成为图床；
2. **隧道**（零配置，临时）：`scripts/media_public.sh` 一行起 https 入口，只暴露图片目录；
3. **对象存储/CDN**：换 `S3_PUBLIC_BASE_URL` 即可。

运营商是否封 80/443 要在转发后实测；封掉的话用方案 2 或 3。

### 1.2 Ozon Seller 直连

```text
LISTING_OZON_CLIENT_ID=<client-id>
LISTING_OZON_API_KEY=<api-key>
LISTING_OZON_BASE_URL=https://api-seller.ozon.ru
LISTING_OZON_CURRENCY=RUB
```

直连模式要求发布申请为 `platform=ozon`、`market=RU`，并在冻结草稿中提供
`description_category_id`、`type_id`、正数价格、币种、标题和至少一张生产环境
HTTPS 图片。缺少这些字段时在发出网络请求前返回 400，不会进入 `UNKNOWN`。

系统调用 `/v3/product/import` 后使用任务 ID 只读查询
`/v1/product/import/info`。只有 `imported` 才记为 `CONFIRMED`；`failed`
记为 `REJECTED` 并保留原因摘要；超时、5xx、网络错误和不可解析状态均为
`UNKNOWN`，不会自动重提。

## 2. 只读经营数据网关

配置：

```text
COMMERCE_DATA_GATEWAY_URL=https://gateway.example.com/v1/store-snapshots
COMMERCE_DATA_GATEWAY_TOKEN=<secret>
```

请求：

```json
{
  "platform": "ozon",
  "store_ref": "primary-store",
  "kind": "sales",
  "idempotency_key": "collect-sales:<operation-id>"
}
```

网关只允许读取运营者已授权的店铺范围，不得返回账号密码、Cookie、会话令牌或
任意股票个人信息。请求 idempotency key 用于外部网关去重。

响应：

```json
{
  "observed_at": "2026-11-30T15:00:00+00:00",
  "source_ref": "authorized-sales-export-id",
  "payload": {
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

EcomFlow 会拒绝重复 SKU、负数、非整数库存、非 ISO 币种、无时区时间、超过
10,000 行的响应。金额进入数据库前规范为十进制定点字符串。

成功响应会原子地关联到 `collection_job`；中断、超时或进程退出保留
`UNKNOWN`，不会自动请求第二次。取消只停止本地采用结果，不声称远端读取已经
取消。

## 3. 网络与密钥

- 两个 URL 生产环境必须是 HTTPS；
- Token 通过环境变量或密钥托管注入，不写入数据库、不返回浏览器；
- 两个网关必须在域名根路径提供 `GET /health`，供上线预检和监控探活；
- 生产 `production_readiness.py` 在两套网关或令牌缺失时拒绝部署；
- 网关应记录请求哈希、幂等键、结果和外部引用，但不能记录明文密钥。
