# Windows 台式机视频验收

本机先使用 ImageGen 图片或 Lovart 成片推进素材审校。Windows 单独验收项目内置 MiniMax H3 图生视频。

## 外部素材先行

Lovart 或其他工具导出的成片可从「批量矩阵」的视频格直接导入，也可从「异步队列监控」打开同一任务。上传时按视频格的比例和时长验收，支持不超过 20 MB 的 MP4 或 WebM，时长容差为 0.15 秒。导入成功后，在该视频格打开「素材审校」对照原图，通过后可随任务进入正式交付包。已通过审校的成片须先退回才能替换。发布版画布会读取符合本次规格的外部成片记录。

在工作台打开「调研素材 → 产品文件夹」，选择商品和「导入外部生成素材」。选择 ImageGen、Lovart 或其他来源，上传 PNG、JPEG、WebP、MP4 或 WebM，单文件上限为 20 MB。来源由上传者声明。视频入库前执行解码检查并保存 SHA-256。导入素材停在待审校状态，结果只进入当前商品的归档。审校人在「素材审校」中对照原图和成品。正式交付包仅收录审校通过且字节匹配的素材。内部审校包可保留退回样本。

使用仓库内的磨豆机验收样品时，可将内置 ImageGen 生成的 3:4 PNG 交给浏览器回归验证。设置 `E2E_EXTERNAL_IMAGE_PNG` 为该文件的绝对路径，再运行 `bash scripts/accept-browser.sh`。脚本在隔离环境验证导入、独立审校和 Ozon ZIP 回读。该轮测试视频使用本地制备的样本。

## 台式机运行条件

1. 将当前候选代码和测试商品资料带到 Windows。把经核验的原图、场景图和测试样本授权记录一并保存。使用隔离工作区。
2. 安装与本机 GPU 兼容的 ComfyUI 和 FFmpeg，在工作站执行 `nvidia-smi`、`ffprobe -version`，记录操作系统、显卡型号、显存、ComfyUI 版本、PyTorch 和驱动版本。启动后验证 `http://127.0.0.1:8188/system_stats` 及 `/object_info/MiniMaxH3ImageToVideo`。使用项目节点和文件清单核对实际加载项。[ComfyUI MiniMax H3 原生工作流文档](https://docs.comfy.org/tutorials/video/minimax/minimax-h3-native)
3. 检查 [项目图生视频工作流](../backend/app/comfy/workflows/wf_i2v_video.json) 的五份权重能在对应加载节点中看到。原生 ComfyUI 示例与项目所用量化文件可能不同，优先按当前 JSON 的文件名和节点输入核对。记录来源、SHA-256 和 GPU 能否加载。

| ComfyUI 目录 | 本项目要求的权重 |
|---|---|
| `models/diffusion_models` | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` |
| `models/text_encoders` | `qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors` |
| `models/vae` | `minimax_h3_video_vae_int8_convrot.safetensors` |
| `models/vae` | `minimax_h3_audio_vae_fp32.safetensors` |
| `models/loras` | `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors` |

## 从候选包启动隔离工作台

使用 Docker Desktop 的 Linux 容器模式。Windows 主机运行 ComfyUI 和 LM Studio 的 OpenAI 兼容视觉服务。容器通过 `host.docker.internal` 访问两者。请使用本机可用的网络接口和防火墙范围，保留工作台的 `127.0.0.1` 端口。默认使用 SD 1.5 场景图工作流生成首帧，需要把 `v1-5-pruned-emaonly.safetensors` 放进 ComfyUI 的 `models/checkpoints`。[Docker Desktop 主机网络说明](https://docs.docker.com/desktop/features/networking/networking-how-tos/#connect-a-container-to-a-service-on-the-host)

解包前可用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 核对 ZIP 和随附的 `.sha256` 文件。解压后，在项目根目录执行 `-VerifyCandidate` 核对清单里每个文件的 SHA-256，并保留输出的候选编号。此步骤可在 Docker 或模型服务启动前运行。需要从本地工作树重建候选包时，在仓库根目录执行 `python3 scripts/package-windows-candidate.py --output-dir /path/to/handoff`。

使用默认的 ComfyUI 8188 和视觉服务 1234 端口时，依次执行下面的命令。视觉模型 ID 以实际服务的 `/v1/models` 返回为准。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-windows-video.ps1 -VerifyCandidate
$env:ECOMFLOW_WINDOWS_VISION_MODEL = 'qwen2.5-vl-3b-instruct'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-windows-video.ps1 -CheckOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-windows-video.ps1
```

端口或地址不同可设置 `ECOMFLOW_WINDOWS_COMFYUI_URL` 和 `ECOMFLOW_WINDOWS_VISION_URL`。视觉服务启用鉴权时可用当前会话的 `ECOMFLOW_WINDOWS_VISION_API_KEY`。`-AspectRatio` 和 `-Duration` 只选择预检的规格，实际规格在工作台的视频任务中设置。脚本先用 Worker 容器核对 ComfyUI 节点、H3 和场景图模型、视觉模型列表及 `ffprobe`，通过后才启动迁移、工作台和任务队列。预检只查询模型与节点信息。真实视觉判断和生成结果从下面的验收流程取得。

工作台默认在 `http://127.0.0.1:5274/`，空库首次登录时初始化测试管理员。启动脚本会为默认工作区的空库填充品牌和排版模板。建档时选择一个品牌供分镜策划和发布校验使用。指定 `-Port` 或 `-ProjectName` 可隔离不同测试环境。暂停时保留数据库和媒体卷。

```powershell
docker compose -p ecomflow-windows-video -f docker-compose.yml -f docker-compose.local.yml -f docker-compose.windows-video.yml stop
```

### 已有原生 Windows 运行环境

已安装项目所需 PostgreSQL、Redis、Python 和 Node 依赖的机器可以继续使用 [本机启动脚本](../scripts/start-local.ps1)。将以下设置写入测试环境的 `backend/.env`，并核对图片模式和本地视觉质检已启用。

```dotenv
COMFYUI_VIDEO_MODE=local
COMFYUI_BASE_URL=http://127.0.0.1:8188
```

ComfyUI 启动后，从项目根目录执行只读预检。报告会列出目标规格、缺失的节点或权重，以及 `ffprobe` 是否可用。

```powershell
Set-Location backend
.\.venv\Scripts\python.exe -m scripts.check_video_workflow --check-scene-qa --aspect-ratio 9:16 --duration 5s
```

## 验收顺序

1. 从矩阵中选择同一商品通过视觉质检的场景图，人工对照实拍后批准。也可在「调研素材 → 产品文件夹」对通过素材审校的合成图或 ImageGen、Lovart 等外部图片点击「用作视频首帧」，选择一条待审批视频并批准入队。记录审批人、审批时间、场景任务或素材 ID、素材审校版本和首帧 SHA-256。核对数据库中待审视频到 Worker 处理的流转。
   若先运行了发布版，审批框会显示冻结的版本、比例和时长。草稿里后续编辑的规格会供下一次运行使用。验收时把清单中的 `workflow_run` 与画布运行记录的编号、版本和输入摘要一并核对。
   首帧退回、素材审校版本更新或对应货源原图变更后，相关的排队或处理任务回到待审批。使用失效首帧生成的成片保留在内部审校包，正式交付包会排除这些成片。原图更新后，外部图可按新原图重新审校，合成图需要重新合成。通过审校后还需重新批准首帧。
2. 完成一条视频并用 `ffprobe`、实际播放器及人工对照检查视频轨、帧数、时长、比例、首帧、商品轮廓、部件、标识及运镜。内置工作流的 16:9 对应 1024×576，9:16 对应 576×1024。5 秒、8 秒、10 秒分别使用 124、192、243 帧，统一以 24 fps 输出。首帧先等比例缩放，必要时补边。成片尺寸、帧数或时长不符时，任务失败并记录实际规格。自定义工作流按自身绑定执行。
3. 让审校人通过成片，导出正式交付包，再次计算视频 SHA-256 并与审校和解码记录比对。保存候选版本、运行日志、MP4、首帧和审校结论。用同一商品保留外部导入和 H3 渲染的各自来源记录。

### 复核正式交付包

通过上述验收后，可运行以下命令，以只读方式对照交付包里的成片、首帧与审批和审校记录。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-windows-video.ps1 -VerifyDeliveryZip 'C:\验收\商品-delivery.zip'
```

校验脚本可以从通用正式包读取场景图、合成图或外部首帧，并复核包内首帧素材的审校版本。使用仅收录视频的交付包时，增加 `-FirstFrame 'C:\验收\已批准的场景图.png'`，传入生成时批准的首帧原文件。多条 H3 成片可用清单里的 `task_id` 配合 `-TaskId` 指定。通过时保存输出的 JSON，与同次 Windows 运行日志和人工画面检查一并留档。

### 测量同一商品的多平台交付

使用新建商品，从提交导入前开始计时。记录发布的画布版本、首帧审批、模型运行和成片审校的时间。对同一份货源原图导出 Amazon 商品图、Ozon 商品图及 TikTok 视频，在最后一个下载完成时停止计时。保留实际总耗时，并另记必须由人工完成的操作和等待。已预制的测试素材可以演练导出流程，正式 G1 验收还需要本次由模型生产的成品。

在 Windows 上可用项目的浏览器计时脚本采集实收文件。使用已安装 Chrome 和 Node.js 的工作站，进入候选项目的 `frontend` 目录执行以下命令。若 Chrome 安装在其他位置，先将 `CHROME_PATH` 设为其可执行文件路径。

```powershell
npm ci
node scripts/record-marketplace-delivery.mjs http://127.0.0.1:5274/ 'C:\验收\run-01'
```

在脚本打开的 Chrome 中正常登录，单独建一件验收商品。在同一个会话内分别下载三个平台的正式包。独立审校员可以在自己的会话操作。脚本记录建档请求发出到最后一份浏览器下载完成的单调时钟耗时，并将三份 ZIP 和 `browser-delivery-timing.json` 保存到验收目录。

回到候选项目根目录，将 TikTok 视频包、两份图片包和批准的首帧交给同一个校验命令。命令检查三份清单指向同一商品项目、货源摘要和打包时的画布版本，重新读取每份已审校媒体的规格和摘要，并额外核验 TikTok 包里内置 H3 成片与首帧的关联。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-windows-video.ps1 `
  -VerifyDeliveryZip 'C:\验收\run-01\tiktok_video.zip' -AmazonZip 'C:\验收\run-01\amazon_images.zip' `
  -OzonZip 'C:\验收\run-01\ozon_images.zip' -BrowserTiming 'C:\验收\run-01\browser-delivery-timing.json' `
  -FirstFrame 'C:\验收\已批准的场景图.png' -RequireProductionEvidence
```

报告顶层的 `elapsed_seconds` 从服务器写入商品记录算到最后一份包生成清单；`browser_timing.elapsed_seconds` 计入上传处理和下载完成时间，并用三个 ZIP 的 SHA-256 校验同一次记录。每个交付文件的 `origin` 标明其导入、归档或渲染证据，外部来源名称由上传人声明。用浏览器计时、独立审校与人工等待记录、画面检查和 Windows 模型日志共同验收 G1。旧包没有建档和打包时间时，用当前工作台重新导出。

`-RequireProductionEvidence` 用于正式运行技术证据检查。Amazon 和 Ozon 包各须包含通过视觉质检的渲染图，TikTok 包须包含通过成片及首帧复核的 H3 视频。检查将生成时间与建档和审校对齐，并核对发行版本、根运行及输入摘要。同一冻结输入的断点续跑沿用根运行。技术证据完整时报告显示 `ready_for_operator_review`，操作者仍需核对真实模型日志、画面和审批等待时间。

需要演练外部素材时，可省略 `-RequireProductionEvidence` 并按实际是否有 H3 首帧选择 `-FirstFrame`。旧版本的合格成品可供日常交付。若签收最新发布版，需在新版本运行后审校并重新下载；报告会标明旧成品所属的版本。
