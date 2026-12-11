"""EcomFlow 3.0 应用市场后端服务（24 项真实内置技能 / 插件 / 模板）。

汇总吸收自 Lovart (7) + TapNow (5) + LibTV (6) + 跨境电商专项 (6) 共 24 项可执行能力，
按工作区持久化启用开关（`marketplace_states`）与调用计数（`marketplace_usage`），
并在切换开关时同步更新同工作区匹配的 `AiSkill` 数据库行。
"""

from __future__ import annotations

import copy
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AiSkill
from app.workbench.extras import load, save
from app.workbench.service import WorkbenchError
from app.workbench.workspaces import current_workspace_id

MARKETPLACE_SOURCES = ("lovart", "tapnow", "libtv", "ecommerce")
MARKETPLACE_KINDS = ("skill", "plugin", "template")

MARKETPLACE_CATALOG: tuple[dict[str, Any], ...] = (
    # ==================== Lovart (7) ====================
    {
        "id": "creative-campaign-director",
        "slug": "creative-campaign-director",
        "name": "Creative Campaign Director",
        "title_zh": "创意总监与全案策略师",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "先诊断商品卖点、受众心智与渠道合规，再编排 10 格主图/场景/细节/视频全案路线。",
        "capabilities": [
            "3 步澄清向导锁定渠道、视觉风格与交付形态",
            "卖点到单焦点视觉证明格映射",
            "自动隔离棚拍与 UGC 光线风格",
        ],
        "contracts": [
            "底图严禁烤死文字与促销价格",
            "未核实参数必须进入待确认清单",
        ],
        "trigger_keywords": ["全案", "创意总监", "视觉策略", "campaign", "lovart"],
        "suggested_prompts": [
            "/creative-campaign-director 为当前 SKU 制定 Ozon 与 Amazon 双渠道主图及场景全案",
            "帮我把核心卖点映射到 10 格分镜并标注合规红线",
        ],
        "launch_target": {
            "view": "workspace",
            "sub_tab": "batch",
            "copilot_skill_id": "ecommerce-strategy",
        },
    },
    {
        "id": "lovart-brand-vi",
        "slug": "lovart-brand-vi",
        "name": "Lovart Brand VI System",
        "title_zh": "品牌 VI 与视觉规范系统",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "围绕主色/强调色/底色、字体层级、色温与镜头构建跨批次统一的品牌基因库。",
        "capabilities": [
            "WCAG 对比度校验与色板一键复制",
            "AI 生成品牌定位、布光风格与负向提示词",
            "绑定 SKU 后自动透传全套 10 格渲染",
        ],
        "contracts": [
            "全批次主图与短视频锁定统一色温与负向词",
            "品牌 Logo 独立叠加在安全区不破坏商品主体",
        ],
        "trigger_keywords": ["品牌", "VI", "色板", "字体", "品牌基因"],
        "suggested_prompts": [
            "/lovart-brand-vi 为极简咖啡器具品牌生成冷调工业风 VI 与布光规范",
            "核查当前品牌色板在浅色与暗色主图上的对比度",
        ],
        "launch_target": {
            "view": "workspace",
            "sub_tab": "brands",
            "copilot_skill_id": "brand-vi-distill",
        },
    },
    {
        "id": "lovart-campaign-and-social",
        "slug": "lovart-campaign-and-social",
        "name": "Lovart Campaign & Social Kit",
        "title_zh": "营销海报与社媒多尺寸套图",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "先锁 1 张主视觉 Hero，再按小红书 3:4、TikTok 9:16、Amazon A+ 横幅与直播贴片安全区无损重组。",
        "capabilities": [
            "多平台安全区遮罩实时校对",
            "独立矢量促销角标、卢布/美元价签与指引线",
            "大促换价只改图层不重绘底图",
        ],
        "contracts": [
            "小红书避开底部 15% 标题区与右侧互动区",
            "直播贴片中心保留 ≥60% 透明通透区",
        ],
        "trigger_keywords": ["社媒", "海报", "小红书", "多尺寸", "安全区", "角标"],
        "suggested_prompts": [
            "/lovart-campaign-and-social 把当前主图延展为 3:4 社媒种草套图与 9:16 竖屏海报",
            "给当前主图配置可替换的大促角标和底部暗色衬底",
        ],
        "launch_target": {
            "view": "studio",
            "copilot_skill_id": "multi-size-safe-area",
        },
    },
    {
        "id": "lovart-ecommerce-visual",
        "slug": "lovart-ecommerce-visual",
        "name": "Lovart E-Commerce Visual Studio",
        "title_zh": "电商视觉与高点击主图引擎",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "聚焦商品几何锁真、高点击首图构图与留白排版，将货源实拍转化为平台高转化视觉。",
        "capabilities": [
            "货源实拍锁真 + 竞品版式拆解隔离",
            "高对比首图留白与矢量卖点排版",
            "可替换促销组件库与一键套用装饰预设",
        ],
        "contracts": [
            "严禁篡改商品结构、接口数量与真实外观",
            "所有卖点文案均保持独立可编辑矢量层",
        ],
        "trigger_keywords": ["主图", "电商视觉", "高点击", "卖点排版", "商品图"],
        "suggested_prompts": [
            "/lovart-ecommerce-visual 诊断当前主图点击率短板并推荐装饰套装",
            "检查主图留白占比与核心卖点信息层级",
        ],
        "launch_target": {
            "view": "studio",
            "copilot_skill_id": "promo-badges",
        },
    },
    {
        "id": "lovart-video-commercial",
        "slug": "lovart-video-commercial",
        "name": "Lovart Commercial Video & Frame Fallback",
        "title_zh": "商业短视频与同源抽帧工作流",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "先审核达标静帧再放行图生视频，支持 15s 四拍节奏与同源高清静帧封面降级。",
        "capabilities": [
            "15s 四拍脚本（钩子/演示/场景/收口）",
            "已审静帧冻结与产品 DNA 锁定",
            "主视频同源抽帧输出封面图",
        ],
        "contracts": [
            "货源原图变动后自动作废旧视频审批并提醒复核",
            "默认开启 -60dB 原声静音守卫防多语配音串音",
        ],
        "trigger_keywords": ["商业短视频", "TVC", "抽帧", "视频首帧", "种草视频"],
        "suggested_prompts": [
            "/lovart-video-commercial 为当前 SKU 设计 15 秒商业短视频四拍节奏与运镜方案",
            "检查待审批视频的首帧锁真状态",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "script",
            "copilot_skill_id": "video-commercial",
        },
    },
    {
        "id": "lovart-visual-polish",
        "slug": "lovart-visual-polish",
        "name": "Lovart 2D Direct Visual Polish",
        "title_zh": "2D 确定性精修与发丝去背插件",
        "source": "lovart",
        "kind": "plugin",
        "version": "2.2.0",
        "summary": "坚持直接操作优先：渐变感知 RGBA 去背景、AI 质感清洗、4K 超清放大、OCR 识别与局部涂抹重绘。",
        "capabilities": [
            "多色调渐变/暗罩感知 RGBA 发丝去背",
            "质感清洗去塑料噪点 + 4K LANCZOS 超清放大",
            "Anti-Noop SHA-256 实质变化校验与原图对比保留",
        ],
        "contracts": [
            "每次精修强制产出不同 SHA-256，杜绝静默无改动",
            "首次覆盖任务图时自动保留 original_output_url 供对比原图",
        ],
        "trigger_keywords": ["去背景", "质感清洗", "4K", "直修", "精修", "RGBA"],
        "suggested_prompts": [
            "/lovart-visual-polish 对当前主图执行渐变感知去背景并保留透明通道",
            "对当前成图做 2D 质感清洗去除 AI 塑料感",
        ],
        "launch_target": {
            "view": "studio",
            "copilot_skill_id": "visual-polish",
        },
    },
    {
        "id": "lovart-skill-distiller",
        "slug": "lovart-skill-distiller",
        "name": "Lovart Brand Skill Distiller",
        "title_zh": "品牌风格技能蒸馏器",
        "source": "lovart",
        "kind": "plugin",
        "version": "2.2.0",
        "summary": "将沉淀好的品牌五色、字体、布光镜头与参考板规则一键蒸馏为团队共享 AI 技能。",
        "capabilities": [
            "自动提取品牌基因与参考规则板契约",
            "写入团队共享 AiSkill 供全工作区复用",
            "支持结合失败/审校记录持续进化优化指令",
        ],
        "contracts": [
            "蒸馏后的技能同步生效于工作台与 Copilot 对话",
            "禁止将一次性促销价写入长期品牌技能",
        ],
        "trigger_keywords": ["蒸馏", "沉淀技能", "封装技能", "品牌规范", "skill distiller"],
        "suggested_prompts": [
            "/lovart-skill-distiller 把当前品牌基因与参考板规则蒸馏为团队共享技能",
            "优化已沉淀的品牌视觉技能指令以适配德语/俄语留白",
        ],
        "launch_target": {
            "view": "workspace",
            "sub_tab": "brands",
            "copilot_skill_id": "brand-vi-distill",
        },
    },
    # ==================== TapNow (5) ====================
    {
        "id": "tapnow-cinema-director",
        "slug": "tapnow-cinema-director",
        "name": "TapNow Cinema Optics & 3D Lighting",
        "title_zh": "四轮电影机光学与 3D 布光导演",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "通过机身/镜头/光圈/色温四轮光学盘与 3D 球面主辅布光穹顶，锁定广告级棚拍光影语言。",
        "capabilities": [
            "Arricam LT / RED / Alexa 机身与 Cooke / Zeiss 定焦镜头组合",
            "3D 球面方位角/仰角主光与轮廓光布光指令生成",
            "直连单镜非破坏性重拍与节点提示词注入",
        ],
        "contracts": [
            "同批次多景别镜头保持统一色温与景深语言",
            "严禁直闪硬光破坏金属/陶瓷材质质感",
        ],
        "trigger_keywords": ["电影机", "3D布光", "色温", "光圈", "镜头", "光学", "tapnow"],
        "suggested_prompts": [
            "/tapnow-cinema-director 为当前 SKU 配置 5200K 北窗柔光 + Cooke 50mm f/2.0 光学方案",
            "给第 2 镜切换 85mm 微距镜头与 45° 侧逆轮廓光",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "optics-reshoot",
            "copilot_skill_id": "cinema-lens",
        },
    },
    {
        "id": "tapnow-character-foundry",
        "slug": "tapnow-character-foundry",
        "name": "TapNow Character & Multi-Grid Foundry",
        "title_zh": "角色三视图与九宫格一致性工坊",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "一图出 2×2 / 3×3 多景别一致性合图，同步管理模特/手模三视图与商品多视角锚点。",
        "capabilities": [
            "单张九宫格合图同时锁定 9 个一致景别与材质",
            "角色正/侧/背三视图与外观特征词固化",
            "配合确定性切图 0 损耗产出独立素材",
        ],
        "contracts": [
            "角色与商品外观锚点在分镜与宫格间强制锁定",
            "切片均附带独立 SHA-256 哈希与 SKU 归档",
        ],
        "trigger_keywords": ["九宫格", "三视图", "角色", "多景别", "一致性", "合图"],
        "suggested_prompts": [
            "/tapnow-character-foundry 为当前产品设计 3×3 多景别一致性合图提示词",
            "为手冲演示场景建立手模与桌面角色一致性设定",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "continuity",
            "copilot_skill_id": "grid-storyboard",
        },
    },
    {
        "id": "tapnow-growth-ad-lab",
        "slug": "tapnow-growth-ad-lab",
        "name": "TapNow 3s Hook A/B Growth Ad Lab",
        "title_zh": "3秒钩子 A/B 增长广告实验室",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "为短视频前 3 秒设计痛点反差 / 微距质感 / 结果兑现三组 A/B 钩子，中段卖点一次拍好全套复用。",
        "capabilities": [
            "0–3s 三组差异化开头钩子一键切换对比",
            "锁定 3–12s 中段核心卖点压低 60% 重拍成本",
            "适配 TikTok / Reels / Ozon / 抖音竖屏转化节奏",
        ],
        "contracts": [
            "预估 CTR 提升区间明确标注为投前规划基准",
            "字幕与卖点条放安全区，支持多语快速换皮",
        ],
        "trigger_keywords": ["3秒钩子", "钩子", "A/B", "完播", "投放", "广告增长"],
        "suggested_prompts": [
            "/tapnow-growth-ad-lab 为当前 SKU 生成 3 组 0-3 秒高完播钩子 A/B 变体",
            "对比痛点反差与微距扫光两种开头策略",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "script",
            "copilot_skill_id": "hook-ab-lab",
        },
    },
    {
        "id": "tapnow-code-video-pipeline",
        "slug": "tapnow-code-video-pipeline",
        "name": "TapNow Grid-Slice & Code Pipeline",
        "title_zh": "宫格切分与代码化媒体流水线",
        "source": "tapnow",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "确定性 Pillow 2×2 ~ 4×4 像素宫格切分（支持自定义分割线与自动去黑/白边），一键回写 SKU 资产库。",
        "capabilities": [
            "2×2 至 4×4 精确像素切分与自定义 row/col 分割线",
            "自动裁除近黑/近白分隔沟槽黑边",
            "每格独立计算 SHA-256 并归档为 SkuArtifact 或货源图",
        ],
        "contracts": [
            "零二次扩散重绘，100% 保持原图材质像素",
            "内置路径穿越、跨租户与 SSRF 防线",
        ],
        "trigger_keywords": ["切分", "宫格切图", "slice", "代码流水线", "黑边裁剪"],
        "suggested_prompts": [
            "/tapnow-code-video-pipeline 把当前九宫格合图按 3×3 确定性切分并自动去黑边",
            "切片后直接归档到当前 SKU 成品目录",
        ],
        "launch_target": {
            "view": "studio",
            "copilot_skill_id": "grid-storyboard",
        },
    },
    {
        "id": "tapnow-workflow-canvas",
        "slug": "tapnow-workflow-canvas",
        "name": "TapNow DAG Node Workflow Canvas",
        "title_zh": "TapNow DAG 节点工作流画布",
        "source": "tapnow",
        "kind": "template",
        "version": "1.1.0",
        "summary": "可视化编排货源图、品牌基因、VLM 策划、多语翻译、条件路由、代码节点与批量出图 DAG 流水线。",
        "capabilities": [
            "经典 DAG 节点图 / Agent 分镜 / 分镜表三视图无缝切换",
            "支持变量绑定、单节点试运行与后台批量执行",
            "内置草稿校验、版本发布与失败节点重试",
        ],
        "contracts": [
            "HTTP 写节点受幂等凭证与恢复开关保护",
            "代码节点在沙箱内仅执行纯 return 表达式",
        ],
        "trigger_keywords": ["工作流", "DAG", "节点画布", "自动化", "编排", "blueprint"],
        "suggested_prompts": [
            "在节点画布中构建带多语翻译与发布节点的全链路出图流",
            "试运行翻译节点并核对变量绑定结果",
        ],
        "launch_target": {
            "view": "workflow",
            "blueprint_id": "bp_full_publish",
        },
    },
    # ==================== LibTV (6) ====================
    {
        "id": "libtv-script-to-storyboard",
        "slug": "libtv-script-to-storyboard",
        "name": "LibTV Script-to-Storyboard Engine",
        "title_zh": "剧本转结构化分镜表引擎",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "将商品卖点剧本自动拆解为含景别、运镜、四轮光学参数、口播与字幕安全区的可执行分镜表。",
        "capabilities": [
            "按 钩子 → 卖点实证 → 场景演示 → CTA 自动拆解 5–6 镜",
            "支持竞品视频 4 维拉片（节奏/构图/卖点/转化）",
            "持久化至当前 SKU 支持持续迭代演进",
        ],
        "contracts": [
            "每镜自动绑定 SKU 产品锁与品牌色温",
            "口播与字幕严格落在安全区不遮挡主体",
        ],
        "trigger_keywords": ["剧本", "分镜表", "拉片", "拆解", "storyboard", "libtv"],
        "suggested_prompts": [
            "/libtv-script-to-storyboard 把当前 SKU 的核心卖点拆成 15 秒 6 镜可执行分镜表",
            "对竞品爆款视频做 4 维拉片拆解",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "script",
            "copilot_skill_id": "script-to-shot",
        },
    },
    {
        "id": "libtv-continuity-foundry",
        "slug": "libtv-continuity-foundry",
        "name": "LibTV 4-Axis Continuity Ledger",
        "title_zh": "四维连续性资产锁与防串染工坊",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "锁定角色、空景双视角、商品 `@Image1` 几何与 Look-Dev 色温四维连续性账本，杜绝跨镜串染与漂移。",
        "capabilities": [
            "角色库、空景双视角（正面/反打）与光影色温 CRUD",
            "`@Image1` 商品几何防文字串染强守卫",
            "跨镜一致性与卖点证据 Ripple 联动校验",
        ],
        "contracts": [
            "开启 anti_text_leak_enforced 禁止把屏幕文字烤入镜头",
            "任意镜改色温或卖点变更时自动触发 Ripple 影响扫描",
        ],
        "trigger_keywords": ["连续性", "资产锁", "防串染", "角色锁", "空景", "continuity"],
        "suggested_prompts": [
            "/libtv-continuity-foundry 检查当前 SKU 的四维连续性资产锁与防串染状态",
            "为咖啡桌面场景添加正反双视角空景锚点",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "continuity",
            "copilot_skill_id": "script-to-shot",
        },
    },
    {
        "id": "libtv-plot-deduction-reshoot",
        "slug": "libtv-plot-deduction-reshoot",
        "name": "LibTV Plot Deduction & Single-Shot Reshoot",
        "title_zh": "剧情前后推演与非破坏性单镜重拍",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "围绕任意锚点镜头向前/向后推演桥接过渡镜，并支持针对单镜的光学微调重拍而不触碰其他已锁定镜头。",
        "capabilities": [
            "锚点镜头向前/向后推演 bridge 过渡镜并自动重排镜号",
            "单镜非破坏性重拍（其余已通过镜头 100% 保持原样）",
            "重拍次数与导演光学指令尾注全程可追溯",
        ],
        "contracts": [
            "单镜重拍绝不重置其他已锁定镜头的状态与提示词",
            "推演桥接镜自动继承锚点镜的机身/镜头/色温连续性",
        ],
        "trigger_keywords": ["剧情推演", "单镜重拍", "桥接镜", "重拍", "reshoot", "deduce"],
        "suggested_prompts": [
            "/libtv-plot-deduction-reshoot 在第 2 镜前推演一个开箱特写过渡桥接镜",
            "单独重拍第 1 镜并保留其余镜头不变",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "optics-reshoot",
            "copilot_skill_id": "plot-deduction",
        },
    },
    {
        "id": "libtv-audio-timeline-edit",
        "slug": "libtv-audio-timeline-edit",
        "name": "LibTV 4-Track Timeline & -60dB Mute Guard",
        "title_zh": "四轨音画时间轴与 -60dB 静音守卫",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "视频/配音/BGM/字幕四轨可视化时间轴剪辑，强制原声 `-60dB` 静音保护避免跨境多语配音串音。",
        "capabilities": [
            "4 轨（画面/口播配音/BGM/多语字幕）精准时长对齐",
            "原声 `-60dB` 静音守卫一键锁定与状态核验",
            "Playhead 实时预演与字幕安全区检查",
        ],
        "contracts": [
            "多语配音出口成片必须开启原声 ≤ -60dB 静音守卫",
            "时间轴变更实时持久化到 SKU 分镜元数据",
        ],
        "trigger_keywords": ["时间轴", "四轨", "-60dB", "静音", "配音", "字幕轨"],
        "suggested_prompts": [
            "核查当前视频四轨时间轴的 -60dB 原声静音守卫状态",
            "把 15 秒分镜表映射到四轨时间轴并对齐字幕安全区",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "timeline-proposal",
            "copilot_skill_id": "video-commercial",
        },
    },
    {
        "id": "libtv-director-treatment",
        "slug": "libtv-director-treatment",
        "name": "LibTV 16:9 Director's Treatment Proposal",
        "title_zh": "16:9 跨境上新导演提案生成器",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "一键聚合 SKU 卖点、品牌五色、四轮光学、分镜表与合规审计结果，输出可离线审片的 16:9 演示 HTML。",
        "capabilities": [
            "自动生成 16:9 多页演示级导演提案 HTML",
            "完整展示分镜表、连续性资产锁与合规评分",
            "严格 XSS 转义，支持一键预览与下载交付",
        ],
        "contracts": [
            "所有用户输入字段严格执行 html.escape 防止脚本注入",
            "演示占位数据与真实数据在提案中明确区分",
        ],
        "trigger_keywords": ["导演提案", "16:9", "HTML", "审片", "方案导出", "treatment"],
        "suggested_prompts": [
            "导出当前 SKU 的 16:9 跨境上新导演提案 HTML 用于团队审片",
            "核对提案中的合规评分与待确认卖点清单",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "timeline-proposal",
            "copilot_skill_id": "script-to-shot",
        },
    },
    {
        "id": "libtv-agent-open-skills",
        "slug": "libtv-agent-open-skills",
        "name": "LibTV Agent Open Skills & Ripple Protocol",
        "title_zh": "Agent 分镜开放技能与联动协议",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "打通工作流画布、MCP 工具、AI 副驾驶与跨镜 Ripple 校验的开放技能协议，让多模块协同执行。",
        "capabilities": [
            "白盒 trace_steps 展示实时读取的工作台上下文与规则契约",
            "Ripple 联动校验一键扫描卖点与跨镜一致性缺口",
            "兼容 MCP 与工作区共享技能库双向读写",
        ],
        "contracts": [
            "所有联动作业仅走白名单动作种类与权限校验",
            "严禁编造未验证的经营指标或店铺流水",
        ],
        "trigger_keywords": ["开放技能", "Ripple", "联动", "Agent", "MCP", "白盒"],
        "suggested_prompts": [
            "/libtv-agent-open-skills 运行当前 SKU 的跨镜与卖点 Ripple 联动校验",
            "盘点当前工作区所有已启用的开放技能与连接器",
        ],
        "launch_target": {
            "view": "workflow",
            "copilot_skill_id": "plot-deduction",
        },
    },
    # ==================== Cross-Border E-Commerce (6) ====================
    {
        "id": "ecom-amazon-aplus-kit",
        "slug": "ecom-amazon-aplus-kit",
        "name": "Amazon Hero & A+ Compliance Kit",
        "title_zh": "Amazon 纯白主图与 A+ 合规套装",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "严格遵守 Amazon 主图纯白 `#FFFFFF` 无字无角标规则与 A+ `1464×600` 常青功能横幅模板。",
        "capabilities": [
            "1 主图 + 2 场景 + 1 微距细节一键建流",
            "自动拦截主图水印、促销价与限时字眼",
            "支持英文高转化直接利益点排版",
        ],
        "contracts": [
            "Amazon 主图必须纯白底、无文字、无促销角标",
            "A+ 页面严禁出现限时折扣与绝对化违禁词",
        ],
        "trigger_keywords": ["Amazon", "亚马逊", "纯白主图", "A+", "美区"],
        "suggested_prompts": [
            "为当前 SKU 套用 Amazon 高点击精简出图流并运行上新合规红线审计",
            "检查主图是否满足 Amazon 纯白无字上架标准",
        ],
        "launch_target": {
            "view": "workflow",
            "blueprint_id": "bp_amazon_fast",
            "copilot_skill_id": "ecommerce-strategy",
        },
    },
    {
        "id": "ecom-ozon-34-compliance",
        "slug": "ecom-ozon-34-compliance",
        "name": "Ozon RU 3:4 Compliance & Price Kit",
        "title_zh": "Ozon 俄区 3:4 竖图与合规红线包",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "专为 Ozon 俄语市场打造 3:4 竖图比例、主体 65%–80% 占比、底部俄文安全区与卢布促销价签体系。",
        "capabilities": [
            "3:4 竖图构图锁真与俄语西里尔文长度安全校验",
            "内置 Ozon ХИТ 热卖角标与卢布划线价格卡",
            "联动上架预检、定价发布与 FBS 履约报价",
        ],
        "contracts": [
            "底图零烤死俄文，文字统一放底部安全区矢量层",
            "严禁添加未证实认证、二维码、水印或竞品造型",
        ],
        "trigger_keywords": ["Ozon", "俄语", "俄区", "3:4", "卢布", "ХИТ"],
        "suggested_prompts": [
            "帮我给当前主图添加 Ozon 俄语 ХИТ 热卖角标与卢布促销卡",
            "运行 Ozon 3:4 俄区上架合规红线审计",
        ],
        "launch_target": {
            "view": "smart-ops",
            "sub_tab": "release",
            "copilot_skill_id": "ecommerce-strategy",
        },
    },
    {
        "id": "ecom-tiktok-hook-matrix",
        "slug": "ecom-tiktok-hook-matrix",
        "name": "TikTok 9:16 Hook Video Matrix",
        "title_zh": "TikTok 9:16 3秒钩子矩阵模板",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "9:16 竖屏双首帧 + 双运镜短视频模板，搭配 3 组 0–3 秒开头钩子 A/B 测控快速起量。",
        "capabilities": [
            "9:16 竖屏首帧顶部安全区 + 双运镜视频节点",
            "3 组高反差开头钩子直接对接分镜台",
            "支持同源抽帧导出竖屏商品封面",
        ],
        "contracts": [
            "视频生成前必须通过首帧视觉锁真审核",
            "多语字幕避开底部文案区与右侧点赞区",
        ],
        "trigger_keywords": ["TikTok", "9:16", "竖屏", "短视频矩阵", "爆款钩子"],
        "suggested_prompts": [
            "为当前 SKU 启动 TikTok 9:16 竖屏短视频工作流并生成 3 组开头钩子",
            "检查竖屏字幕是否避开 TikTok 右侧互动图标区",
        ],
        "launch_target": {
            "view": "workflow",
            "blueprint_id": "bp_tiktok_video",
            "copilot_skill_id": "hook-ab-lab",
        },
    },
    {
        "id": "ecom-profit-roi-cfo",
        "slug": "ecom-profit-roi-cfo",
        "name": "Cross-Border Profit & Restock CFO",
        "title_zh": "跨境毛利定价与补货 CFO 顾问",
        "source": "ecommerce",
        "kind": "skill",
        "version": "3.0.0",
        "summary": "基于高精度 Decimal 算力测算售价、头尾程物流、平台扣点与盈亏广告上限，同步 SKU 成本与补货计划。",
        "capabilities": [
            "Amazon US / Ozon RU / TikTok Shop / EU DE 多平台毛利测算",
            "库存周转天数、安全库存与补货量自动核算",
            "一键同步成本档案至 SKU 并支持 CSV / JSON 导出",
        ],
        "contracts": [
            "未接入真实店铺快照时严禁伪造 GMV 或转化结论",
            "建议贡献毛利率 ≥ 25% 再放量投入素材制作",
        ],
        "trigger_keywords": ["毛利", "定价", "ROI", "补货", "利润", "CFO", "成本"],
        "suggested_prompts": [
            "/ecom-profit-roi-cfo 帮我评估当前 SKU 的贡献毛利率与广告盈亏红线",
            "如果毛利率低于 20%，应该先调价还是先优化主图转化率？",
        ],
        "launch_target": {
            "view": "smart-ops",
            "sub_tab": "economics",
            "copilot_skill_id": "pricing-cfo",
        },
    },
    {
        "id": "ecom-de-jp-localization",
        "slug": "ecom-de-jp-localization",
        "name": "DE / JP / RU / AR Multi-Locale Studio",
        "title_zh": "德日俄阿多语种本地化与 RTL 排版",
        "source": "ecommerce",
        "kind": "skill",
        "version": "3.0.0",
        "summary": "一键将主副标题及画布全部文字层译为 EN/DE/JA/RU/FR/AR，自动执行德语 +25% 长度校验与阿语 RTL 右对齐。",
        "capabilities": [
            "支持在线 VLM 批量翻译与 7 语种离线跨境电商词库分词",
            "同步翻译画布全部文字层（主标题/副标题/指引线/自定义层）",
            "自动切换阿语 RTL 右对齐与德/俄/日字符防溢出预警",
        ],
        "contracts": [
            "保留数字、规格型号与单位（如 36档 / IPX7 / 350g）不失真",
            "明确返回 translated 状态与 engine（vlm / offline_lexicon）",
        ],
        "trigger_keywords": ["翻译", "多语种", "本地化", "德语", "日语", "俄语", "阿语", "RTL"],
        "suggested_prompts": [
            "将当前画布全部文字层本地化为俄语与德语并检查字符溢出",
            "为中东阿语 RTL 市场切换右文左图留白安全区",
        ],
        "launch_target": {
            "view": "studio",
            "blueprint_id": "bp_me_arabic_rtl",
            "copilot_skill_id": "multi-size-safe-area",
        },
    },
    {
        "id": "ecom-competitor-intel-to-batch",
        "slug": "ecom-competitor-intel-to-batch",
        "name": "Competitor Intel to Batch Pipeline",
        "title_zh": "竞品情报拉片一键转批量任务",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "结合公开关键词竞品搜索与网页链接提图/提视频，快速归档竞品参考图并一键转入批量生产与 DAG 工作流。",
        "capabilities": [
            "公开关键词竞品情报检索与市场卖点汇总",
            "商品链接图片/视频自动提取与单图参考规则板标注",
            "一键从调研报告创建批量任务或节点工作流",
        ],
        "contracts": [
            "竞品图仅用于学习版式与信息层级，严禁抄袭文案或替换自家外观",
            "外链提取严格执行公网 SSRF 安全校验",
        ],
        "trigger_keywords": ["竞品", "调研", "情报", "提图", "拉片", "批量任务"],
        "suggested_prompts": [
            "检索手摇咖啡磨豆机在 Ozon 俄区的公开竞品卖点与构图趋势",
            "把提取的竞品参考图配置「仅学版式/严禁抄文案」规则后转入批量任务",
        ],
        "launch_target": {
            "view": "research",
            "sub_tab": "research",
            "copilot_skill_id": "ecommerce-strategy",
        },
    },
)

_CATALOG_BY_ID: dict[str, dict[str, Any]] = {
    item["id"]: item for item in MARKETPLACE_CATALOG
}


def _hydrate_item(
    raw: dict[str, Any],
    states: dict[str, Any],
    usage: dict[str, Any],
) -> dict[str, Any]:
    item = copy.deepcopy(raw)
    item_id = item["id"]
    item["enabled"] = bool(states.get(item_id, True))
    item["usage_count"] = int(usage.get(item_id) or 0)
    return item


def _matches_query(item: dict[str, Any], needle: str) -> bool:
    if not needle:
        return True
    haystack_parts = [
        item.get("id", ""),
        item.get("slug", ""),
        item.get("name", ""),
        item.get("title_zh", ""),
        item.get("summary", ""),
        item.get("source", ""),
        item.get("kind", ""),
        *(item.get("capabilities") or []),
        *(item.get("trigger_keywords") or []),
    ]
    joined = " ".join(str(part) for part in haystack_parts).lower()
    return needle in joined


def list_marketplace_items(
    *,
    source: str | None = None,
    kind: str | None = None,
    q: str | None = None,
) -> dict[str, Any]:
    """返回当前工作区全部 24 项应用市场条目（含按条件过滤结果与全局统计 counts）。"""
    document = load()
    states = document.get("marketplace_states")
    if not isinstance(states, dict):
        states = {}
    usage = document.get("marketplace_usage")
    if not isinstance(usage, dict):
        usage = {}

    hydrated = [_hydrate_item(raw, states, usage) for raw in MARKETPLACE_CATALOG]

    by_source = {src: 0 for src in MARKETPLACE_SOURCES}
    for item in hydrated:
        src = item["source"]
        if src in by_source:
            by_source[src] += 1

    counts = {
        "total": len(hydrated),
        "enabled": sum(1 for item in hydrated if item["enabled"]),
        "by_source": by_source,
    }

    src_filter = str(source or "").strip().lower()
    if src_filter == "all":
        src_filter = ""
    kind_filter = str(kind or "").strip().lower()
    if kind_filter == "all":
        kind_filter = ""
    needle = str(q or "").strip().lower()

    filtered = [
        item
        for item in hydrated
        if (not src_filter or item["source"] == src_filter)
        and (not kind_filter or item["kind"] == kind_filter)
        and _matches_query(item, needle)
    ]

    return {
        "items": filtered,
        "counts": counts,
    }


async def toggle_marketplace_item(
    session: AsyncSession,
    item_id: str,
    enabled: bool,
) -> dict[str, Any]:
    """切换应用市场条目启用状态并按工作区持久化，同步更新匹配的 AiSkill 数据库行。"""
    raw = _CATALOG_BY_ID.get(item_id)
    if raw is None:
        raise WorkbenchError(404, f"应用市场条目不存在：{item_id}")

    flag = bool(enabled)
    document = load()
    states = document.setdefault("marketplace_states", {})
    if not isinstance(states, dict):
        states = {}
        document["marketplace_states"] = states
    states[item_id] = flag

    # 同步工作区 JSON 技能列表（若存在匹配 slug/id）
    for doc_skill in document.get("skills") or []:
        if isinstance(doc_skill, dict) and (
            doc_skill.get("slug") in {raw["slug"], raw["id"]}
            or doc_skill.get("id") == raw["id"]
        ):
            doc_skill["enabled"] = flag

    # 同步数据库共享 AiSkill 行（若存在匹配 slug/id）
    workspace_id = current_workspace_id()
    matching_rows = list(
        (
            await session.execute(
                select(AiSkill).where(
                    AiSkill.workspace_id == workspace_id,
                    or_(
                        AiSkill.slug == raw["slug"],
                        AiSkill.slug == raw["id"],
                        AiSkill.id == raw["id"],
                    ),
                )
            )
        ).scalars()
    )
    if matching_rows:
        for row in matching_rows:
            row.enabled = flag
        await session.commit()

    save(document)
    usage = document.get("marketplace_usage")
    return _hydrate_item(raw, states, usage if isinstance(usage, dict) else {})


def launch_marketplace_item(item_id: str) -> dict[str, Any]:
    """记录应用市场条目启动次数并返回跳转目标 `launch_target`。"""
    raw = _CATALOG_BY_ID.get(item_id)
    if raw is None:
        raise WorkbenchError(404, f"应用市场条目不存在：{item_id}")

    document = load()
    states = document.get("marketplace_states")
    if not isinstance(states, dict):
        states = {}
    usage = document.setdefault("marketplace_usage", {})
    if not isinstance(usage, dict):
        usage = {}
        document["marketplace_usage"] = usage
    usage[item_id] = int(usage.get(item_id) or 0) + 1
    save(document)

    hydrated = _hydrate_item(raw, states, usage)
    return {
        "ok": True,
        "item": hydrated,
        "launch_target": hydrated["launch_target"],
    }
