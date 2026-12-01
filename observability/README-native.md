# 原生部署的可观测性（本机 192.168.3.101）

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

11 条，分三组：

- `ecomflow-availability`：API / 数据库 / Redis / 对象存储 不可用
- `ecomflow-production-health`：渲染失败、工作流失败、队列积压、渲染卡住
- `ecomflow-host`：根分区 <10%、可用内存 <8%、load1 >16

## 告警去向

Alertmanager 通过 webhook 投递到本机 sink，落盘 `/var/log/ecomflow-alerts.jsonl`
（同时写 journald）。这条本地记录的 `external_delivery` 为 false：sink 已配置
不等于告警已经送到外部。通知渠道目前是待确认，Feishu 只是候选，没有接通。
在确认渠道之前，不要把 receiver 换成真实 webhook。隔离演练使用
`observability/alertmanager.drill.yml`，它仍然只指向本机。

## 本机文件记录样本（2026-12-01）

下面只是本机 sink 上的一条本地记录，不是正式通知可达，也不是外部渠道已经收到告警。

停掉 `ecom-api` 两分钟后，本机记录里出现 `EcomFlowApiDown`：

```
00:47:05  firing   EcomFlowApiDown  critical
00:48:35  resolved EcomFlowApiDown
```

同时 `EcomFlowObjectStorageDown` 因 MinIO 未安装长期 active，属已知项。
