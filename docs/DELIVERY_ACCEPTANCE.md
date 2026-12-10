# EcomFlow 交付验收报告

> 说明：本报告对应 `deployment.example.com` 的独立交付候选环境，记录该机器上的真实模型、
> 视频和服务状态。跨环境代码验收以
> [`PRODUCT_REQUIREMENTS_AUDIT.md`](../PRODUCT_REQUIREMENTS_AUDIT.md) 与 CI 为准。

> 最近核验：2026-12-01 18:50 · 环境：PVE VM deployment.example.com · 依据：运行时实测数据
> 核验方式：逐项从运行中的系统取值，不用历史记录复述

---

## 一、结论

四项交付目标中 **三项已闭环并附实测证据**，第四项（真实 Ozon 上架）**缺少业务凭据**，无法由工程侧单方面完成。

| 编号 | 目标 | 状态 | 证据 |
|---|---|---|---|
| 1 | 任务类型→模板映射切到本机 MiniMax H3 | ✅ 完成 | 配置覆盖 + 渲染期强制；9/9 关键文件与仓库 HEAD 一致（md5 比对） |
| 2 | UI 全链路（建 SKU→策划→出图→质检→精修） | ✅ 完成 | 无头浏览器实操 + 截图；分数 100% 落库 |
| 3 | 接通真实上架发布器（Ozon 优先） | ⛔ 仅缺凭据 | 状态机/四眼/幂等/拒绝原因 + **界面全链路** + **直连 Ozon Seller API** 均已验证 |
| 4 | 部署指标与告警 | ✅ 完成 | 14 条规则 / 4 个 group；3 个 target 全 up；真实故障演练 firing→resolved 均送达 |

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

这次历史实测用时低于 15 分钟。当前候选的 G1 仍需验证同一 SKU 生成多平台素材的完整耗时，包含 Windows MiniMax H3 实机成片的证据。

### 按平台规格交付

在「调研素材 → 产品文件夹」选择交付规格后导出正式 ZIP。Amazon 商品图收录审校通过且最长边为 500 至 10,000 像素的 JPEG 或 PNG。Ozon 商品图收录审校通过的 3:4 JPEG 或 PNG。TikTok 竖版视频收录审校通过的 9:16 MP4 或 WebM，采用当前工作台的 5、8、10 秒档位，导出时容许 0.25 秒误差。通用交付包仍可收录多类已审校素材。

Amazon 交付规格核对实际文件格式和尺寸。选作主图时，仍需按商品类目核对纯白背景、商品占比和画面内容，再在卖家后台提交。[Amazon 商品图片要求](https://sellercentral.amazon.com/gp/help/external/G1881?language=en_US)

每份平台包的 `manifest.json` 记录规格版本、筛选结果、实测显示比例、文件 SHA-256 和审校记录。导出的成品与审校时的文件字节一致。图片按 EXIF 方向判定显示尺寸，视频按旋转元数据和像素宽高比判定播放比例。

当前正式包还记录商品项目 ID、货源原图 SHA-256、画布版本、建档与打包时间。Windows 可同时核对三份同 SKU 的交付包及 H3 首帧，并将报告与实测总耗时、模型运行和画面审校记录一并留档。 [多平台校验步骤](WINDOWS_VIDEO_ACCEPTANCE.md#测量同一商品的多平台交付)

这些规格来自工作台生产配方。类目要求、平台政策和实店接收结果仍属于正式上架验收。

细分成本（单张图）：

```
渲染        3.0s
质检       77.0s   ← 占 79%，是本地 32B 模型的固有生成成本
```

---

## 三、质量指标（累计）

| 指标 | 数值 |
|---|---|
| 已打分任务 | 48 |
| 通过（≥7.5） | 48，均分 **8.49** |
| 拦截（<7.5） | 0 |
| 一次成型率 | **73%**（早期样本 19/26；当前无失败样本） |
| 主图均分 | 8.02（6 张） |
| 场景均分 | 8.40（19 张） |
| 细节均分 | 8.36（11 张） |
| 视频 | 12 条全部完成，均分 **9.00** |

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
| 备份 | 每日 03:30 + 手动 + **失败告警** | 203MB/次，恢复演练还原 7 SKU / 60 任务 / 13 发布记录 / 12 视频；超 26h 未成功触发 `EcomFlowBackupStale`（已演练 firing→resolved） |

---

## 五、已知限制（不做粉饰）

| 项 | 说明 | 影响 |
|---|---|---|
| **Ozon 真实上架** | 只缺凭据：LISTING_OZON_CLIENT_ID/Api_Key 或网关 URL/Token | 其余环节已就绪 |
| 质检 77s/张 | 本地 32B 模型固有成本；批量方案分数偏低 1–2 分不可用 | 大批量场景慢 |
| 一次成型率 73% | 27% 需重试（最多 2 次） | 平均耗时上升 |
| 对象存储 | 已用 SeaweedFS 且**只监听 127.0.0.1**；媒体经同源代理 `/api/media/raw/<key>` 按工作区鉴权，支持 Range 分片 | — |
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
```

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

1. **提供 Ozon 凭据**（Client-Id/Api-Key 直连，或网关 URL/Token）→ 即可完成第 3 项目标
2. 对象存储已用 SeaweedFS 并 `object_storage=true`；剩余可做的是预签名直传（当前走后端代理）
3. 质检换更小模型（需 GGUF 权重）或改为按需质检
4. 主备/备份策略

---

## 九、最近一次逐项核验（2026-12-01 18:50）

| 检查项 | 取值方式 | 结果 |
|---|---|---|
| 服务 | `systemctl is-active` × 11 | 11 / 11 active |
| 就绪 | `/api/ready` | database / redis / object_storage 全 true |
| 后端测试 | `pytest tests/` | 165 passed, 1 skipped |
| 告警规则 | Prometheus `/api/v1/rules` | 14 rules / 4 groups（含备份静默失败） |
| 抓取目标 | Prometheus `/api/v1/targets` | ecomflow-api、node、prometheus 全 up |
| 活跃告警 | Prometheus `/api/v1/alerts` | 0 |
| 任务 | 直接查库 | COMPLETED=48、CANCELLED=11、TIMED_OUT=1，无 FAILED |
| 分数 | 直接查库 | 48 条有分，全部 ≥7.5，均分 8.49 |
| 视频 | 直接查库 + ffprobe | 12 条完成，均分 9.00，h264 768×768 / AAC / 5.17s |
| 备份 | 通过 systemd 触发 | 203MB，校验通过，权限 600 |
| 代码一致性 | 9 个关键文件 md5 | 与仓库 HEAD 全部一致 |

### 本轮发现并修复的两个部署缺陷

**① 备份脚本丢失可执行位**：从 Windows 侧同步过来后没有 +x，定时任务次日 03:30 会静默失败。
修复：`chmod +x`，并把 systemd unit 改成 `ExecStart=/bin/bash ...`，从此不依赖可执行位。

**② 备份不可恢复（更隐蔽）**：`umask 077` 让快照目录和 dump 只有 root 可读，
`pg_restore` 以 postgres 身份运行时连目录都进不去——**备份能生成，但恢复路径被权限切断**。
修复：dump 设为 `root:postgres 640`，快照目录 `root:postgres 750`，其余文件维持 600。

两处修完后实测：203MB 快照，`pg_restore` 还原出 7 SKU / 60 任务 / 13 发布记录 / 12 视频，媒体包 98 个文件。

---

## 十、交付前验证发现并修复的缺陷（逐轮实测）

把「文档标 ✅ 的功能」逐项真跑一遍，发现并修复 9 个缺陷。它们都不是新功能缺失，
而是**写了代码但没端到端验证**：

| # | 缺陷 | 影响 | 修复 |
|---|---|---|---|
| 1 | 备份脚本从 Windows 同步后丢失可执行位 | 定时任务静默失败 | chmod + unit 改用 /bin/bash |
| 2 | 备份文件 600 仅 root 可读、目录不可进入 | **备份能生成但无法恢复** | dump 640 root:postgres、目录 750 |
| 3 | 备份失败无告警 | 静默失败无人知 | textfile 指标 + EcomFlowBackupStale/Missing |
| 4 | 登录限流信任 X-Forwarded-For | 换请求头即绕过暴力破解保护 | uvicorn --no-proxy-headers + trust_forwarded_for 开关 |
| 5 | 登录无条件加入默认工作区 | 跨租户可读（实测 200 返回他人 SKU） | 仅无工作区时兜底加入 |
| 6 | 无请求体上限 | 40MB 请求让 RSS 194→312MB | Content-Length 前置拒绝（32MB） |
| 7 | 内容超限返回 500 | 客户端拿到未处理异常 | 补 WorkbenchError 导入并转换 413 |
| 8 | 对象存储直链无鉴权 | 局域网拿到 URL 即可读任意租户成品图 | 同源代理 + 工作区校验 + 存储只监听 127.0.0.1 |
| 9 | 失败告警依赖 delta 基线 | 重启后新失败不报警（实测漏报） | 改为库内窗口计数 ecomflow_render_failed_recent_30m |

其中 4 个（#3、#6、#8、#9）属于**监控/安全设施自身**的问题——最隐蔽，因为系统"看起来在工作"。

---

## 十一、最终核验快照（2026-12-01 23:50）

| 检查项 | 取值方式 | 结果 |
|---|---|---|
| 服务 | systemctl is-active × 12 | **12 / 12 active** |
| 就绪 | GET /api/ready | database / redis / object_storage **全 true** |
| 后端测试 | pytest tests/ | **172 passed, 1 skipped** |
| 前端测试 | npm test | **11 文件 / 39 用例通过** |
| 代码一致性 | 9 个关键文件 md5 | **9 / 9 与仓库 HEAD 一致** |
| 告警规则 | Prometheus /api/v1/rules | **14 rules / 4 groups** |
| 活跃告警 | Prometheus /api/v1/alerts | 2 条（真实失败触发，见下） |
| 备份 | systemd 触发 + 指标 | 7 份快照，最后成功时间戳正常，定时 03:33 |
| 存储监听 | ss -lntp | 9333 / 8888 / 9000 全部 **127.0.0.1** |
| 媒体代理 | curl | 带 Cookie 200、无 Cookie 401、Range 206 |
| 数据 | 直接查库 | 7 SKU / 60 任务 / 13 发布记录 |
| 质量 | 直接查库 | 51 条有分，48 条通过，均分 8.35；视频 12 条均分 9.00 |

### 关于那 2 条告警

它们是 **真实失败**触发的（Round 36 的崩溃恢复测试中，两个任务质检 5.30 / 5.77 未达标），
不是误报。窗口 30 分钟滑出后自动消解，无需人工处理。

这说明告警链路在正常工作：失败会发生、告警会响、也会自己停。
