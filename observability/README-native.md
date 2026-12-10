# 原生部署的可观测性（本机 deployment.example.com）

本目录的 `prometheus/` 子目录是**原生 systemd 部署**的配置；上级目录的
`prometheus.yml` / `alerts.yml` 是给 docker-compose 用的（目标名 `api:8000`、
Bearer token 走 `/run/secrets/metrics_token`）。两者不要混用。

## 组件与端口

| 组件 | 端口 | 单元 |
|---|---|---|
| Prometheus | 9090 | prometheus.service |
| Alertmanager | 9093 | prometheus-alertmanager.service |
| node_exporter | 9100 | prometheus-node-exporter.service |
| 告警落地（webhook 接收） | 9095 | ecomflow-alert-sink.service |

## 规则

- `ecomflow-availability` 检查 API、数据库、Redis 和对象存储。
- `ecomflow-production-health` 检查近期失败、已提交任务积压及渲染或质检失联。运行中的任务按 Worker 的心跳时限判断，工作流告警只统计最近 30 分钟内的失败及超时。
- `ecomflow-host` 检查根分区、可用内存及负载。
- `ecomflow-backup` 检查备份超期或成功时间指标缺失。

## 告警去向

Alertmanager 通过 webhook 投递到本机 sink，落盘 `/var/log/ecomflow-alerts.jsonl`
（同时写 journald）。要做外部通知，把 `alertmanager.yml` 的 receiver 换成
Slack / 邮件 / 企业微信即可。

## `/api/metrics` 抓取鉴权

生产环境配置 `METRICS_TOKEN` 后，`/api/metrics` 对本机 `127.0.0.1` 同样要求
`Authorization: Bearer <token>`。原生 Prometheus 需将令牌写入
`/etc/prometheus/ecomflow_metrics_token`（`chmod 600` 并属主 `prometheus:prometheus`），
并取消 `observability/prometheus/prometheus.yml` 中 `ecomflow-api` 任务下的
`authorization` 三行注释。

## 已验证（2026-12-01）

停掉 `ecom-api` 两分钟后触发 `EcomFlowApiDown`：

```
00:47:05  firing   EcomFlowApiDown  critical
00:48:35  resolved EcomFlowApiDown
```

同时 `EcomFlowObjectStorageDown` 因 MinIO 未安装长期 active，属已知项。
