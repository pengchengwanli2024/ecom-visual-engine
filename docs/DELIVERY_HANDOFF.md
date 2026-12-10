# EcomFlow 交付说明（Handoff）

> 本文记录 2026-12-01 在独立交付环境 `deployment.example.com` 的实测与交接。当期模型、部署、账号和验收结果对应当时的候选版本。
> 当前工作树、Windows 视频交接和生产待验收事项见[全面验收计划](ACCEPTANCE_PLAN.md)。

---

## 一、一句话结论

四项交付目标中 **三项已闭环并附实测证据**；第四项（真实 Ozon 上架）**只缺业务凭据**，
工程侧已就绪到"填入凭据即可发起真实提交"的程度。

---

## 二、目标状态

| # | 目标 | 状态 | 证据 |
|---|---|---|---|
| 1 | 任务类型 → 本机 MiniMax H3 模板映射 | ✅ | 9/9 关键文件与仓库一致；48 张图/12 条视频均由本机 H3 产出 |
| 2 | UI 全链路（建 SKU→策划→出图→质检→精修） | ✅ | 五环节均有浏览器实操与接口实测；异常态（500/401）也已验证 |
| 3 | 接通真实上架发布器（Ozon 优先） | ⛔ **仅缺凭据** | 状态机/四眼/幂等/拒绝原因/预检/直连发布器均已实现并验证；**无真实平台回执** |
| 4 | 部署指标与告警 | ✅ | 14 条规则；故障演练 firing→resolved 均送达；告警会自己消解 |

---

## 三、怎么验证（可直接复制）

```bash
ssh "$DEPLOYMENT_USER@deployment.example.com"

# 服务与就绪
systemctl is-active postgresql redis-server ecom-api ecom-worker comfyui llama-inkling \
  gpu-broker seaweedfs prometheus prometheus-alertmanager ecomflow-alert-sink prometheus-node-exporter
curl -s localhost:8000/api/ready

# 测试
cd /opt/ecomflow/backend && .venv/bin/python -m pytest tests/ -q
cd /opt/ecomflow/frontend && PATH=/opt/node20/bin:$PATH npm test

# 告警
curl -s localhost:9090/api/v1/rules  | python3 -m json.tool | head -40
curl -s localhost:9090/api/v1/alerts

# 备份（会真跑一次）
systemctl start ecomflow-backup.service && ls -lt /var/backups/ecomflow | head -3

# 媒体鉴权
URL=$(sudo -u postgres psql -d ecom_visual -tAc "select output_url from render_tasks where output_url like '%:9000/%' limit 1")
KEY=${URL#*:9000/}
curl -s -o /dev/null -w '%{http_code}\n' "localhost:8000/api/media/raw/$KEY"   # 401
```

预期：12 个服务 active、ready 三项 true、172 passed、39 前端用例通过。

---

## 四、还差什么（需要你提供）

**第 3 项目标只差下面任意一组**，填入 `/opt/ecomflow/.env` 后重启 ecom-api 即可：

```bash
# 方案 A：直连 Ozon 官方 Seller API（推荐，无需网关）
LISTING_OZON_CLIENT_ID=<卖家 Client-Id>
LISTING_OZON_API_KEY=<卖家 Api-Key>

# 方案 B：走已有上架网关（必须是 https）
LISTING_PUBLISHER_URL=https://<网关>/publish
LISTING_PUBLISHER_TOKEN=<token>
```

拿到后我会：界面冻结 → 换人审批 → 提交 → 记录平台回执或拒绝原因，并把结果截图给你。
如果首次被平台以"缺类目/属性"拒绝，按返回的 `rejection_reason` 补映射再提交。

---

## 五、已知限制（不粉饰）

| 项 | 说明 |
|---|---|
| 质检 77s/张 | 本地视觉模型的固有生成成本；批量方案分数系统性偏低 1–2 分，不可用于判定 |
| 一次成型率约 73% | 其余靠最多 2 次重试；重试确实能把 6.x 救到 7.5 |
| 无货源图的 SKU | 几何分只能给中性分，天花板约 7.48，容易卡在通过线下方（反馈里已写明原因） |
| 单机单点 | 有每日备份且演练过恢复，但无主备、无 GPU 冗余 |
| 发布器网关路径 | `HTTPPublisher` 强制 https，本地无法用 http mock 端到端验证；其异常由服务层兜底为 UNKNOWN |

---

## 六、验证阶段发现并修复的 10 个缺陷

这些都不是"新功能缺失"，而是**写了代码但没端到端验证**。全部已修并有实测证据：

| # | 缺陷 | 类别 |
|---|---|---|
| 1 | 备份脚本丢失可执行位，定时任务静默失败 | 可用性 |
| 2 | 备份文件权限导致**能备份但不能恢复** | 可用性 |
| 3 | 备份失败没有任何告警 | 可观测性 |
| 4 | 登录限流信任 X-Forwarded-For，换个头即可绕过 | 安全 |
| 5 | 登录无条件加入默认工作区 → 跨租户可读 | 安全 |
| 6 | 无请求体上限，40MB 请求让内存翻倍 | 健壮性 |
| 7 | 内容超限返回 500 而非 413 | 健壮性 |
| 8 | 对象存储直链无鉴权，局域网可读任意成品图 | 安全 |
| 9 | 失败告警依赖 delta 基线，重启后漏报 | 可观测性 |
| 10 | GPU 租约崩溃后占用 30 分钟，阻塞后续渲染 | 可用性 |

---

## 七、日常运维

| 场景 | 命令/位置 |
|---|---|
| 看任务队列 | `psql -d ecom_visual -c "select status,count(*) from render_tasks group by 1"` |
| 看告警 | `curl -s localhost:9090/api/v1/alerts` |
| 告警历史 | `/var/log/ecomflow-alerts.jsonl` |
| 显存仲裁 | `curl -s localhost:8090/status` |
| 备份 | `systemctl start ecomflow-backup.service`（每日 03:30 自动） |
| 恢复 | 见 `observability/README-backup.md` |
| 前端重建 | `cd frontend && PATH=/opt/node20/bin:$PATH npm run build` |

---

## 八、文档索引

| 文档 | 用途 |
|---|---|
| `docs/DELIVERY_ACCEPTANCE.md` | 交付验收报告（含最终核验快照） |
| `docs/PROJECT_STATUS.md` | 逐轮工作日志，所有实测记录都在这里 |
| `docs/ARCHITECTURE_UNIFIED.md` | 架构说明 |
| `docs/COMMERCE_INTEGRATIONS.md` | 电商平台对接说明 |
| `observability/README-*.md` | 监控、存储、备份的原生部署说明 |
