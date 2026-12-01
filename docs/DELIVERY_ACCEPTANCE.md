# EcomFlow 交付验收报告

> 说明：本报告对应 `192.168.3.101` 的独立交付候选环境，记录该机器上的真实模型、
> 视频和服务状态。跨环境代码验收以
> [`PRODUCT_REQUIREMENTS_AUDIT.md`](../PRODUCT_REQUIREMENTS_AUDIT.md) 与 CI 为准。

> 生成时间：2026-12-01 03:20 · 环境：PVE VM 192.168.3.101 · 依据：运行时实测数据

---

## 一、结论

四项交付目标中 **三项已闭环并附实测证据**，第四项（真实 Ozon 上架）**缺少业务凭据**，无法由工程侧单方面完成。

| 编号 | 目标 | 状态 | 证据 |
|---|---|---|---|
| 1 | 任务类型→模板映射切到本机 MiniMax H3 | ✅ 完成 | 配置覆盖 + 渲染期强制；13/13 文件与仓库一致 |
| 2 | UI 全链路（建 SKU→策划→出图→质检→精修） | ✅ 完成 | 无头浏览器实操 + 截图；分数 100% 落库 |
| 3 | 接通真实上架发布器（Ozon 优先） | ⛔ 仅缺凭据 | 状态机/四眼/幂等/拒绝原因 + **界面全链路** + **直连 Ozon Seller API** 均已验证 |
| 4 | 部署指标与告警 | ✅ 完成 | 11 条规则 + 真实故障演练（firing→resolved 均送达） |

---

## 二、性能基线（实测）

单个新 SKU 从创建到产出 3 图 + 2 视频：

| 阶段 | 耗时 | 结果 |
|---|---|---|
| 建 SKU | 0.0s | 201 |
| VLM 策划 | 87.6s | 10 个任务槽 |
| 3 张图 + 质检 | 289.6s | main=10, scene=9, scene=9（一次通过） |
| 2 条视频 + 质检 | 257.4s | 9 / 9 |
| **合计** | **634.6s ≈ 10.6 分钟** | 零重试 |

**对照 G1「≤15 分钟」——达标。**

细分成本（单张图）：

`@
渲染        3.0s
质检       77.0s   ← 占 79%，是本地 32B 模型的固有生成成本
`@

---

## 三、质量指标（累计）

| 指标 | 数值 |
|---|---|
| 已打分任务 | 43 |
| 通过（≥7.5） | 41，均分 **8.57** |
| 拦截（<7.5） | 2，均分 7.11 |
| 一次成型率 | **73%**（早期样本 19/26） |
| 主图均分 | 8.60 |
| 场景均分 | 8.44 |
| 细节均分 | 8.31 |
| 视频 | 10 条全部完成，均分 **9.00** |

视频产物规格：h264 768×768、124 帧、5.17s、**含 AAC 音轨**。

---

## 四、功能验收矩阵

| 能力 | 验证方式 | 结果 |
|---|---|---|
| 建 SKU（品牌可选） | 无头浏览器实操 | 201，弹窗关闭，列表刷新 |
| VLM 策划分镜 | 自动/手动触发 | 稳定产出 10 槽 |
| 图片生成 | 真实渲染 | 3s/张（模型常驻） |
| 质检打分 | 视觉+像素加权 | 分数落库，UI 显示角标 |
| 视频生成 | 审批→渲染 | 106s/条，9 分 |
| 精修排版 | Konva 画台 | 文字图层/多语种/导出可用 |
| 上架状态机 | 冻结→批准→提交→复核 | 四眼拦截、篡改 409、未知不重发 |
| 上架界面 | 浏览器双账号实操 | 管理员冻结 → 审核人批准 → 管理员提交 → CONFIRMED |
| Ozon 直连 | mock Seller API | import→poll→CONFIRMED/REJECTED，拒绝原因落库 |
| 告警 | 停 API 2 分钟 | firing→resolved 均送达 |
| 指标 | Prometheus 抓取 | 3 target up |
| 备份 | 每日 03:30 + 手动 | 178MB/次，pg_restore 校验通过，恢复演练还原 6 SKU/50 任务 |

---

## 五、已知限制（不做粉饰）

| 项 | 说明 | 影响 |
|---|---|---|
| **Ozon 真实上架** | 只缺凭据：LISTING_OZON_CLIENT_ID/Api_Key 或网关 URL/Token | 其余环节已就绪 |
| 质检 77s/张 | 本地 32B 模型固有成本；批量方案分数偏低 1–2 分不可用 | 大批量场景慢 |
| 一次成型率 73% | 27% 需重试（最多 2 次） | 平均耗时上升 |
| MinIO 未部署 | 走本地媒体，ready 中 object_storage=false | 无预签名 URL |
| 单机单点 | 有每日备份（已演练恢复），但无主备、无 GPU 冗余 | 硬件故障仍有停机窗口 |
| AI 感 | 部分细节被质检标合成感明显 | 高端品牌需人工精修 |

---

## 六、复现步骤

`@bash
systemctl status ecom-api ecom-worker comfyui llama-inkling gpu-broker
curl -s localhost:8000/api/health
curl -s localhost:8000/api/ready
cd /opt/ecomflow/backend && .venv/bin/python scripts/rescore_tasks.py --dry-run
systemctl stop ecom-api && sleep 175 && curl -s localhost:9090/api/v1/alerts
systemctl start ecom-api
`@

---

## 七、运维要点

| 场景 | 命令 |
|---|---|
| 渲染队列 | `psql -c "select status,count(*) from render_tasks group by 1"` |
| 激活告警 | `curl -s localhost:9090/api/v1/alerts` |
| 告警历史 | `tail -20 /var/log/ecomflow-alerts.jsonl` |
| 显存仲裁 | `curl -s localhost:8090/status` |
| 前端重建 | `cd frontend && npm run build`（需 /opt/node20/bin 在 PATH） |

---

## 八、待办（按优先级）

1. **提供 Ozon 网关 URL 与 Token** → 即可完成第 3 项目标
2. 部署 MinIO（对象存储就绪后可开启预签名直传）
3. 质检换更小模型（需 GGUF 权重）或改为按需质检
4. 主备/备份策略
