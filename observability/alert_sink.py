"""把 Alertmanager 的 webhook 记到本地文件。

这是本地记录 / 演练捕获，不是消息已送达。通道已配置也不等于消息已送达。
"""
import json
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

LOG = "/var/log/ecomflow-alerts.jsonl"


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode("utf-8", "replace")
        try:
            data = json.loads(raw)
        except Exception:
            data = {"raw": raw[:2000]}
        # Local capture only. external_delivery stays false: configuration of this
        # sink is not delivery, and Feishu is not connected (channel 待确认).
        rec = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "sink": "local-file",
            "label": "drill",
            "external_delivery": False,
            "channel_confirmation": "pending",
            "payload": data,
        }
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        for a in data.get("alerts", []):
            print(f"[ALERT] {a.get('status')} {a.get('labels', {}).get('alertname')} "
                  f"{a.get('labels', {}).get('severity')}", flush=True)
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


HTTPServer(("127.0.0.1", 9095), H).serve_forever()
