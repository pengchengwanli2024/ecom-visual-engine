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

11 条，分三组：

- `ecomflow-availability`：API / 数据库 / Redis / 对象存储 不可用
- `ecomflow-production-health`：渲染失败、工作流失败、队列积压、渲染卡住
- `ecomflow-host`：根分区 <10%、可用内存 <8%、load1 >16

## 告警去向

Alertmanager 通过 webhook 投递到本机 sink，落盘 `/var/log/ecomflow-alerts.jsonl`
（同时写 journald）。本机落盘是本地记录 / 演练捕获，不是「消息已送达」；「通道已配置」也不是「消息已送达」。外部通知渠道仍待确认。要做外部通知，把 `alertmanager.yml` 的 receiver 换成
Slack / 邮件 / 企业微信即可。

## 已验证（2026-12-01）

停掉 `ecom-api` 两分钟后触发 `EcomFlowApiDown`：

```
00:47:05  firing   EcomFlowApiDown  critical
00:48:35  resolved EcomFlowApiDown
```

同时 `EcomFlowObjectStorageDown` 因 MinIO 未安装长期 active，属已知项。
