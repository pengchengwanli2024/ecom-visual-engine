# 第三方源码参考（本地，不纳入 git）

用于学习与吸收的上游开源项目。体积大（DSH 170MB / Hermes 263MB，合计 5.2 万文件），
被 .gitignore 排除，只作本地参考与移植来源。

| 项目 | 仓库 | 许可 | 锁定版本 | 用途 |
|---|---|---|---|---|
| DeepSeek Harness | https://github.com/deepseek-ai/deepseek-harness | MIT (c) 2026 DeepSeek | 841f76d3 (master) | agent loop、工具流水线、上下文压缩、技能、子代理、会话持久化 |
| Hermes Agent | https://github.com/NousResearch/hermes-agent | MIT (c) 2025 Nous Research | 314dd0a7 (main) | 记忆策展、技能自进化、FTS5 会话检索、定时任务、多平台网关 |

机器可读的锁定版本与关注路径：third_party/upstream.json
跟随升级的流程：docs/UPSTREAM_SYNC.md

## 检查更新

    python scripts/upstream_sync.py --check
    python scripts/upstream_sync.py --update

## 重新拉取

    git clone --depth 1 --single-branch https://github.com/deepseek-ai/deepseek-harness third_party/deepseek-harness
    git clone --depth 1 --single-branch https://github.com/NousResearch/hermes-agent third_party/hermes-agent

## 许可合规

两者均为 MIT。把其中代码片段移植进本项目时：

1. 在文件头注明来源与版权，例如 Ported from deepseek-harness (MIT, (c) 2026 DeepSeek)；
2. 随项目保留 LICENSE / NOTICE 中的原始版权声明；
3. 不把上游整仓直接打包进发布物，也不提交进本项目 git。

本目录只保留 MANIFEST.md 与 upstream.json；源码目录在本地且被忽略。
