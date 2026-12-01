# 跟随上游升级

我们吸收了两份开源实现的思路与代码结构：

| 上游 | 锁定版本 | 许可 |
|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | 见 third_party/upstream.json | MIT |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | 见 third_party/upstream.json | MIT |

源码在 third_party/ 下（已 gitignore，本地克隆），锁定版本记录在 third_party/upstream.json。

## 日常检查

    python scripts/upstream_sync.py --check
    python scripts/upstream_sync.py --check --repo hermes
    python scripts/upstream_sync.py --check --report docs/upstream-report.md

退出码：0 已最新，2 有更新，1 出错（例如离线）。

脚本只比对 upstream.json 里 watch 列出的路径，避免被上游几百个无关改动淹没。

## 升级流程

1. 跑 --check，看「关注路径变更」里哪些模块动了；
2. 对照下表找到受影响的本地实现；
3. 读上游 diff（git -C third_party/<repo> diff <pinned> <head> -- <path>）；
4. 改本地实现，跑一遍 inkling-hub 的冒烟（见下）；
5. python scripts/upstream_sync.py --update，把新版本写回 upstream.json；
6. 在提交信息里写明：升级了哪个上游、影响了哪些本地文件。

## 吸收 ↔ 上游 对照表

| 本地实现 | 依赖的上游模块 | 升级时要看什么 |
|---|---|---|
| inkling-hub/app.py：/api/agent 工具循环 | DSH packages/core/agent、packages/core/tools；Hermes tools/、agent/ | 动作协议字段是否有变、结果回灌方式、审批钩子 |
| inkling-hub/app.py：记忆抽取与召回 | Hermes agent/（记忆策展）、persistence/ | memory provider 接口、nudging 策略 |
| inkling-hub/app.py：结果裁剪 | DSH packages/compaction | 裁剪阈值与保序规则 |
| inkling-hub/web.py：检索/抓取 | Hermes tools/（web 工具） | 工具返回结构、错误语义 |

## 冒烟清单（升级后必跑）

1. 注册 → 聊天流式输出正常；
2. 联网检索返回带来源；
3. 智能体模式能走完 search → final 并带引用；
4. 记忆能自动抽取、下轮召回；
5. 知识库入库 + [K1] 引用；
6. /v1/chat/completions 与 /v1/search 仍兼容。

## 兼容原则

- 本地实现**不直接 import 上游代码**（语言不同：上游 TS/Python 混合，我们是 Python 服务），只吸收协议与结构；
- 上游字段改名时，本地做一次映射层，不追着改业务代码；
- 每次升级在 docs/AGENT_ABSORPTION.md 追加一行「版本 → 吸收点变化」。
## 当前状态（2026-12-01 23:23 复查）

| 上游 | 锁定 | 远端 | 结论 |
|---|---|---|---|
| deepseek-harness | `841f76d3` | `841f76d3` | 已最新 |
| hermes-agent | `314dd0a7` | `1823b3d2` | **有更新**，按下面流程先审阅再 bump |

`scripts/upstream_sync.py --check` 退出码 **2**（有更新），报告见 `docs/upstream-report.md`。
报告是生成物，每次复查会覆盖；**不要**在没有读 diff 的情况下直接 `--update`。

## 升级记录

| 日期 | 上游 | 从 | 到 | 关注路径变化 |
|---|---|---|---|---|
| 2026-12-01 | hermes-agent | 54ebaa31 | 38b408d0 | tools/approval.py、agent/system_prompt.py、persistence/sqlite |
| 2026-12-01 | hermes-agent | 38b408d0 | 314dd0a7 | tools/process_registry.py（测试） |
