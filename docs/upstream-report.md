# 上游同步报告

生成时间：2026-12-01T23:23:04+08:00

## dsh

- 已是最新：841f76d3

## hermes

- 锁定：314dd0a7
- 远端：1823b3d2

关注路径变更：

```
agent/AGENTS.md                                    |    2 +-
 agent/acp_client.py                                |    2 +-
 agent/agent_init.py                                |   10 +-
 agent/agent_init_plugin_deps.py                    |   36 +
 agent/bot_chain.py                                 |    2 +-
 agent/chat_completion_helpers.py                   |    2 +-
 agent/checkpoints/manager.py                       |   14 +-
 agent/checkpoints/pruning.py                       |    8 +-
 agent/client_lifecycle.py                          |    2 +-
 agent/codex_runtime.py                             |    4 +-
 agent/coding_context.py                            |   10 +-
 agent/command_token_source.py                      |    2 +-
 agent/completion_notices/rendering.py              |    2 +-
 agent/context_compressor.py                        |    6 +-
 agent/context_references.py                        |    4 +-
 agent/conversation_compression.py                  |    2 +-
 agent/conversation_loop.py                         |    2 +-
 agent/copilot_acp_client.py                        |    2 +-
 agent/display.py                                   |    2 +-
 agent/file_safety.py                               |   12 +-
 agent/lsp/client.py                                |    2 +-
 agent/lsp/install.py                               |    4 +-
 agent/lsp/workspace.py                             |    2 +-
 agent/managed_worker.py                            |   12 +-
 agent/monitoring/gateway_health_export.py          |    2 +-
 agent/prompt_builder.py                            |   12 +-
 agent/redact_hermes_home.py                        |    2 +-
 agent/relay_cwd.py                                 |    2 +-
 agent/replay_cleanup.py                            |    2 +-
 agent/runtime_cwd.py                               |    2 +-
 agent/runtime_scope.py                             |    8 +-
 agent/runtime_self_protection.py                   |    4 +-
 agent/secret_sources/base.py                       |    2 +-
 agent/shell_hooks.py                               |    4 +-
 agent/skill_preprocessing.py                       |    2 +-
 agent/status_output.py                             |   10 +-
 agent/subagents/auto_resume.py                     |    2 +-
 agent/subagents/background.py                      |    8 +-
 agent/subagents/batch.py                           |    2 +-
 agent/subagents/child_run.py                       |    2 +-
 agent/subagents/config.py                          |   44 +-
 agent/subagents/progress.py                        |    4 +-
 agent/subagents/results.py                         |    4 +-
 agent/subagents/routes.py                          |    2 +-
 agent/system_prompt.py                             |    2 +-
 agent/terminal_approval_batch.py                   |   12 +-
 agent/terminal_env_provider.py                     |    6 +-
 agent/terminal_env_registry.py                     |    4 +-
 agent/tool_dispatch_helpers.py                     |   19 +-
 agent/tool_executor.py                             |   20 +-
 agent/transports/codex_app_server.py               |    2 +-
 agent/turn_explainers.py                           |    4 +-
 agent/vault_backends/unlock.py                     |    2 +-
 cron/__init__.py                                   |   14 +
 cron/bot_chat_legacy.py                            |    4 +-
 cron/inbox.py                                      |    2 +-
 cron/lifecycle_guard.py                            |   12 +-
 cron/prompt_scan.py                                |    6 +-
 cron/scheduler.py                                  |   17 +-
 cron/scheduler_delivery.py                         |    2 +-
 cron/scheduler_preflight.py                        |   23 +
 cron/scheduler_script.py                           |    2 +-
 persistence/sqlite/_state/readpool.py              |   10 +
 persistence/sqlite/admin/_backup.py                |   58 +-
 .../delegate-task-concurrency-diagnosis.md         |    3 +-
 tools/AGENTS.md                                    |   16 +-
 tools/approval.py                                  | 1611 +-------------
 tools/approval_ansi_c.py                           |  135 --
 tools/approval_applescript.py                      |  306 ---
 tools/approval_config_set.py                       |   33 -
 tools/approval_context.py                          |  437 +---
 tools/approval_detection.py                        | 1926 -----------------
 tools/approval_env_split.py                        |  103 -
 tools/approval_fetch_exec.py                       |  205 --
 tools/approval_floors.py                           |  248 ---
 tools/approval_gateway_wait.py                     |  312 ---
 tools/approval_git_options.py                      |   52 -
 tools/approval_grep_spans.py                       |   83 -
 tools/approval_hermes_store.py                     |   33 -
 tools/approval_home_fold.py                        |  193 --
 tools/approval_human_wait.py                       |  160 --
 tools/approval_notify_lease.py                     |  140 +-
 tools/approval_parser_budget.py                    |  299 ---
 tools/approval_pipe_launchers.py                   |   39 -
 tools/approval_prompt.py                           |  376 ----
 tools/approval_provenance.py                       |   49 -
 tools/approval_quoted_newlines.py                  |   38 -
 tools/approval_shell_tokens.py                     |   82 -
 tools/approval_smart.py                            |  248 ---
 tools/approval_variation_selectors.py              |   19 -
 tools/approval_windows_hardline.py                 |   78 -
 tools/approval_wmic.py                             |   67 -
 tools/approval_wrappers.py                         |  459 +---
 tools/approval_yolo.py                             |  139 +-
 tools/bot_delivery_status.py                       |  222 +-
 tools/bot_desktop/__init__.py                      |   37 +-
 tools/bot_desktop/browser.py                       |   34 +
 tools/bot_desktop/idle_watch.py                    |   96 +-
 tools/bot_desktop/install.py                       |  236 +--
 tools/bot_desktop/launcher.sh                      |    6 +-
 tools/bot_desktop/lease.py                         |  281 +--
 tools/bot_desktop/placement.py                     |  136 +-
 tools/bot_desktop/resources.py                     |  163 +-
 tools/bot_desktop/rfb_filter.py                    |  142 +-
 tools/bot_desktop/runtime.py                       |  956 +--------
 tools/bot_desktop/sandbox_host.py                  |  393 +---
 tools/bot_desktop/thumbnail.py                     |   87 +-
 tools/bot_failure_reasons.py                       |  180 +-
 tools/bot_live_delivery.py                         |  443 +---
 tools/bot_mode_dm.py                               |  912 +-------
 tools/bot_mode_dm_chain.py                         |  145 +-
 tools/bot_mode_dm_coordination.py                  |  269 +--
 tools/bot_mode_dm_outcome.py                       |   71 +-
 tools/bot_mode_probe.py                            |  533 +----
 tools/bot_relay.py                                 |  703 +------
 tools/browser_vault_tool.py                        |    4 +-
 tools/clarify_batch.py                             |   31 -
 tools/clarify_gateway.py                           |  329 +--
 tools/clarify_tool.py                              |    2 +-
 tools/close_terminal_tool.py                       |    2 +-
 tools/code_execution_env.py                        |    6 +-
 tools/code_execution_tool.py                       |   20 +-
 tools/code_kernel.py                               |    8 +-
 tools/code_kernel_remote.py                        |    4 +-
 tools/computer_use/cua_backend.py                  |   10 +-
 tools/computer_use/cua_backend_daemon.py           |    2 +-
 tools/computer_use/cua_backend_session.py          |    4 +-
 tools/computer_use/tool.py                         |   16 +-
 tools/connectors/gateway/files.py                  |    2 +-
 tools/context.py                                   |    8 +-
 tools/credential_files.py                          |  480 +----
 tools/cronjob_tools.py                             |    6 +-
 tools/env_passthrough.py                           |  227 +-
 tools/env_probe.py                                 |    2 +-
 tools/environments/__init__.py                     |   38 +-
 tools/environments/base.py                         |  978 +--------
 tools/environments/base_output.py                  |  525 -----
 tools/environments/base_processes.py               |  184 --
 tools/environments/base_session_env.py             |  369 ----
 tools/environments/base_wait.py                    |   75 -
 tools/environments/daytona.py                      |  217 --
 tools/environments/docker.py                       | 1394 ------------
 tools/environments/docker_egress.py                |  298 ---
 tools/environments/docker_ownership.py             |  313 ---
 tools/environments/fd_wait.py                      |   58 -
 tools/environments/file_sync.py                    |  520 -----
 tools/environments/local.py                        | 1641 +--------------
 tools/environments/local_env_policy.py             |  674 ------
 tools/environments/local_pythonpath.py             |  162 --
 tools/environments/local_secret_handoff.py         |  193 --
 tools/environments/managed_modal.py                |  204 --
 tools/environments/modal.py                        |  444 ----
 tools/environments/path_utils.py                   |   34 -
 tools/environments/remote_common.py                |   99 -
 tools/environments/sandbox_conformance.py          |  607 ------
 tools/environments/sandbox_scope.py                |  366 ----
 tools/environments/ssh.py                          |  368 ----
 tools/environments/streams.py                      |  272 ---
 tools/environments/sudo_password_note.py           |   94 +-
 tools/environments/teardown_scope.py               |  171 --
 tools/environments/vercel_sandbox.py               |  424 ----
 tools/file_operations.py                           |    8 +-
 tools/file_operations_lint.py                      |    4 +-
 tools/file_operations_search.py                    |   20 +-
 tools/file_state.py                                |    2 +-
 tools/file_tools.py                                |  106 +-
 tools/file_tools_paths.py                          |  433 +---
 tools/file_tools_read_tracking.py                  |    6 +-
 tools/file_tools_write_guards.py                   |   22 +-
 tools/hook_output_spill.py                         |    2 +-
 tools/human_input_hooks.py                         |  100 +-
 tools/image_generation_tool.py                     |    6 +-
 tools/image_source.py                              |   12 +-
 tools/mcp/config.py                                |    4 +-
 tools/mcp/elicitation_form.py                      |    2 +-
 tools/mcp/events.py                                |    2 +-
 tools/mcp/handlers.py                              |   10 +-
 tools/mcp/sampling.py                              |    4 +-
 tools/memory_tool.py                               |    4 +-
 tools/memory_tool_store.py                         |    4 +-
 tools/message_agent_tool.py                        |   16 +-
 tools/patch_parser.py                              |   37 +-
 tools/process_manage_tool.py                       |    4 +-
 tools/process_registry.py                          | 2222 +-------------------
 tools/process_registry_access.py                   |    6 +-
 tools/process_registry_checkpoint.py               |  176 --
 tools/process_registry_env_log.py                  |   97 -
 tools/process_registry_env_scope.py                |   44 -
 tools/process_registry_handoff.py                  |    2 +-
 tools/process_registry_output_log.py               |  135 --
 tools/process_registry_ownership.py                |  101 -
 tools/process_registry_results.py                  |  123 --
 tools/process_registry_termination.py              |  191 --
 tools/process_registry_wait.py                     |   32 -
 tools/process_registry_wait_policy.py              |    6 +-
 tools/process_registry_wsl.py                      |   34 -
 tools/pty_query_responder.py                       |  152 +-
 tools/results.py                                   |   14 +-
 tools/self_repo_guard.py                           |  597 +-----
 tools/session_search_tool.py                       |    2 +-
 tools/shell_heredoc.py                             |  332 ---
 tools/skill_lock.py                                |    2 +-
 tools/skill_manager_tool.py                        |    2 +-
 tools/skills_guard.py                              |    2 +-
 tools/skills_guard_credentials.py                  |    2 +-
 tools/skills_tool.py                               |    6 +-
 tools/skills_tool_dedup.py                         |    2 +-
 tools/skills_tool_setup.py                         |    2 +-
 tools/slash_confirm.py                             |  123 +-
 tools/spill_safety.py                              |   91 -
 tools/terminal_hints.py                            |    2 +-
 tools/terminal_scope.py                            |  343 +--
 tools/terminal_tool.py                             |   48 +-
 tools/terminal_tool_backends.py                    |  458 +---
 tools/terminal_tool_background.py                  |    8 +-
 tools/terminal_tool_config.py                      |  317 ---
 tools/terminal_tool_guards.py                      |   10 +-
 tools/terminal_tool_lifecycle.py                   |  436 +---
 tools/terminal_tool_macos_open.py                  |  222 +-
 tools/terminal_tool_result.py                      |    6 +-
 tools/terminal_tool_sudo.py                        |  557 +----
 tools/terminal_tool_sudo_askpass.py                |  372 ----
 tools/threat_patterns.py                           |  270 ---
 tools/web_result_cache.py                          |    2 +-
 tools/web_tools_truncate.py                        |    4 +-
 tools/working_diff.py                              |  137 --
 tools/write_approval.py                            |  446 +---
 227 files changed, 1935 insertions(+), 33315 deletions(-)
```

新增提交：

```
1823b3d2 refactor(compression): build the patch summary template once
```

