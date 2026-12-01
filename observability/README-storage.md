# 对象存储（原生部署）

## 结论：用 SeaweedFS，不用 MinIO

MinIO 社区版二进制已停止分发：

- `dl.min.io/server/minio/release/linux-amd64/minio` → HTTP 410
- 新地址 `dl.min.io/aistor/...` 可下载，但运行时要求商业许可（`mc mb` 返回 Access denied / No license is installed）

因此改用 **SeaweedFS 3.80**（单二进制、S3 兼容、无许可限制）。

## 部署

`@bash
curl -fsSL -o /tmp/sw.tar.gz https://github.com/seaweedfs/seaweedfs/releases/download/3.80/linux_amd64.tar.gz
tar xzf /tmp/sw.tar.gz -C /tmp weed && install -m755 /tmp/weed /usr/local/bin/weed
mkdir -p /var/lib/seaweed
cp observability/seaweedfs.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now seaweedfs
`@

**端口注意**：volume 默认 8080 与 llama-server 冲突，本部署改用 **8380**。

## 验证

`@bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9000/          # 200
curl -s http://127.0.0.1:8000/api/ready                                   # object_storage: true
`@

开启后新渲染产物写入 S3，URL 形如 `http://<host>:9000/ecom-assets/renders/<hash>.png`；
历史产物仍在 `/media`（本地），两条路径并存，读取逻辑自动兼容。

## 未做

- 未配置 S3 认证（SeaweedFS 默认匿名可写，仅适合内网）
- 未把对象存储接到异地长期保留。本机备份和本地卷窗口都不是长期存储完成，见 `deploy/FOUNDATION.md`