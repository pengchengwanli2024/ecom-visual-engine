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
        "title_zh": "创意战役总控导演",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "静图与视频全案编排及哈希验真",
        "capabilities": [
            "7 态战役状态机",
            "防重扣与哈希验真",
            "资产血缘清单",
        ],
        "contracts": [
            "creative-manifest.json 不可变产物清单",
            "单次审批防重扣，产出须通过像素哈希校验",
        ],
        "trigger_keywords": ["全案", "战役总控", "创意总监", "视觉策略", "campaign", "lovart"],
        "suggested_prompts": [
            "/creative-campaign-director 为当前 SKU 规划主图、A+ 详情与 15s 短视频全案",
            "梳理当前商品在 Amazon 与 Ozon 的交付清单与合规门禁",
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
        "title_zh": "品牌 VI 与视觉套件",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "锁定 Logo、色板、字体与包装样机",
        "capabilities": [
            "Logo 与色板锁",
            "WCAG 对比度预检",
            "包装材质样机",
        ],
        "contracts": [
            "brand-vi-tokens.json 色板与字体不可漂移",
            "正文对比度强制 ≥ 4.5:1",
        ],
        "trigger_keywords": ["品牌", "VI", "品牌套件", "色板", "字体", "Logo", "包装样机"],
        "suggested_prompts": [
            "/lovart-brand-vi 整理当前品牌套件的主辅色板、字体规范与棚拍光影指南",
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
        "title_zh": "社媒种草与大促套图",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "锁定主视觉并延展多平台社媒套图",
        "capabilities": [
            "主视觉多尺寸延展",
            "5–9 页种草轮播",
            "移动端安全区",
        ],
        "contracts": [
            "先锁 Hero 主视觉再延展衍生尺寸",
            "campaign-matrix.json 隔离各平台安全区",
        ],
        "trigger_keywords": ["社媒", "海报", "小红书", "多尺寸", "安全区", "角标"],
        "suggested_prompts": [
            "/lovart-campaign-and-social 把当前主图延展为 3:4 种草套图与 9:16 竖屏海报",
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
        "title_zh": "电商视觉证明体系",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "卖点拆解视觉证明格与合规门禁",
        "capabilities": [
            "10 格视觉证明",
            "卖点证据三级门禁",
            "可换促销角标",
        ],
        "contracts": [
            "sku-visual-contract.json 禁止无证据夸大卖点",
            "底图禁止烘焙不可编辑乱码文字",
        ],
        "trigger_keywords": ["主图", "电商视觉", "视觉证明", "高点击", "卖点排版", "商品图"],
        "suggested_prompts": [
            "/lovart-ecommerce-visual 将当前 SKU 卖点映射为高转化首图与详情证明格",
            "审核当前商品卖点证据状态并标出合规风险项",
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
        "title_zh": "商业短视频与同源抽帧",
        "source": "lovart",
        "kind": "skill",
        "version": "2.2.0",
        "summary": "15s 商品短视频与同源静帧封面",
        "capabilities": [
            "15s 单主题运镜",
            "商品几何防变形锁",
            "同源抽帧封面",
        ],
        "contracts": [
            "tvc-manifest.json 锁定商品物理轮廓与材质",
            "降级封面必须取自同源渲染帧",
        ],
        "trigger_keywords": ["商业短视频", "TVC", "同源抽帧", "视频首帧", "种草视频"],
        "suggested_prompts": [
            "/lovart-video-commercial 为当前 SKU 规划 15s 商业短视频与同源静帧封面",
            "拆解商品材质高光镜头，确保 I2V 零几何漂移",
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
        "title_zh": "17 项原子直修引擎",
        "source": "lovart",
        "kind": "plugin",
        "version": "2.2.0",
        "summary": "去背景、去字清洗、重绘与 4K 超分",
        "capabilities": [
            "精准去背景 RGBA",
            "OCR 与多语翻译",
            "局部重绘与扩图",
        ],
        "contracts": [
            "直修优先于整图重绘，蒙版外 ΔRGB < 5",
            "SHA-256 差异校验防空跑并保留原图对比",
        ],
        "trigger_keywords": ["去背景", "质感清洗", "4K", "直修", "精修", "RGBA"],
        "suggested_prompts": [
            "/lovart-visual-polish 对当前主图执行去背景抠图并保留透明通道",
            "对当前成图做 2D 质感清洗并放大至 4K",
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
        "title_zh": "Arti 品牌技能蒸馏器",
        "source": "lovart",
        "kind": "plugin",
        "version": "2.2.0",
        "summary": "过审视觉与参考规则沉淀为品牌技能",
        "capabilities": [
            "参考规则板提炼",
            "调性与违禁项封装",
            "审校反馈迭代",
        ],
        "contracts": [
            "reference-board.json 明确绑定参考图用途边界",
            "蒸馏技能须附带触发关键词与正反例规则",
        ],
        "trigger_keywords": ["蒸馏", "沉淀技能", "封装技能", "品牌套件", "参考规则板", "Arti"],
        "suggested_prompts": [
            "/lovart-skill-distiller 把当前品牌套件与参考板规则蒸馏为团队共享技能",
            "总结改稿反馈并沉淀为团队视觉记忆规则",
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
        "title_zh": "四轮电影光学与 3D 布光",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "四轮电影光学、3D 布光与九宫格切分",
        "capabilities": [
            "四轮电影机光学",
            "3D 球面布光",
            "3×3 九宫格切分",
        ],
        "contracts": [
            "cinema-shot-spec.json 统一物理焦段与景深",
            "尾接首无缝过渡与低成本预演",
        ],
        "trigger_keywords": ["电影机", "3D布光", "色温", "光圈", "镜头", "光学", "tapnow"],
        "suggested_prompts": [
            "/tapnow-cinema-director 为当前 SKU 配置 5200K 柔光 + Cooke 50mm 光学方案",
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
        "title_zh": "角色工坊与合规资产包",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "代言人三视图锁与肖像合规校验",
        "capabilities": [
            "三视图与服饰锁",
            "跨镜头身份一致",
            "肖像合规拦截",
        ],
        "contracts": [
            "character-manifest.json 锁定面部微特征与服装",
            "严禁未授权真实名人肖像用于商业物料",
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
        "title_zh": "3s 钩子 A/B 测投实验室",
        "source": "tapnow",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "复用中段镜头，批量生成 3s 钩子 A/B",
        "capabilities": [
            "3 组 0–3s 钩子",
            "复用中段降本 60%",
            "德/日转创命名",
        ],
        "contracts": [
            "ad-matrix.json 保持中段卖点帧一致可归因",
            "预留德语 +25% 扩容与日语敬体断行",
        ],
        "trigger_keywords": ["3秒钩子", "3s 钩子", "钩子", "A/B", "完播", "投放", "广告增长"],
        "suggested_prompts": [
            "/tapnow-growth-ad-lab 为当前 SKU 生成 3 组 0-3s 钩子 A/B 变体",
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
        "title_zh": "宫格切分与代码视频管线",
        "source": "tapnow",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "参数化模板与 2×2~4×4 确定性切图",
        "capabilities": [
            "多 SKU 参数扫参",
            "宫格切分去黑边",
            "9:16 信息流数据卡",
        ],
        "contracts": [
            "零二次扩散重绘，100% 保持原图材质像素",
            "内置路径穿越、跨租户与 SSRF 防线",
        ],
        "trigger_keywords": ["切分", "宫格切图", "slice", "代码视频", "黑边裁剪"],
        "suggested_prompts": [
            "/tapnow-code-video-pipeline 把当前九宫格合图按 3×3 切分并自动去黑边",
            "切片后直接归档到当前 SKU 成品目录",
        ],
        "launch_target": {
            "view": "video",
            "sub_tab": "whitebox-previs",
            "copilot_skill_id": "tapnow-code-video-pipeline",
        },
    },
    {
        "id": "tapnow-workflow-canvas",
        "slug": "tapnow-workflow-canvas",
        "name": "TapNow DAG Node Workflow Canvas",
        "title_zh": "双模态 DAG 编排画布",
        "source": "tapnow",
        "kind": "template",
        "version": "1.1.0",
        "summary": "故事板与 DAG 双视图及 0 扣费预演",
        "capabilities": [
            "故事板 ↔ DAG 双视图",
            "0 扣费拓扑预演",
            "模板与断点续跑",
        ],
        "contracts": [
            "workflow.json 显式端口依赖与缓存哈希",
            "支持人工 Selection Gate 卡点与幂等执行",
        ],
        "trigger_keywords": ["工作流", "DAG", "节点画布", "自动化", "编排", "blueprint"],
        "suggested_prompts": [
            "在节点画布中构建带多语翻译与发布节点的全链路出图流",
            "开启手动预演检查画布节点拓扑与预估渲染成本",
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
        "title_zh": "剧本拆解与结构化分镜",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "卖点拆解编号分镜与 4 维参考拉片",
        "capabilities": [
            "四拍结构化分镜",
            "4 维参考视频拉片",
            "跨镜卖点校验",
        ],
        "contracts": [
            "script_v2.json 编号镜位与时长精确闭合",
            "卖点变更自动触发跨镜 Ripple 检查",
        ],
        "trigger_keywords": ["剧本", "分镜表", "拉片", "拆解", "storyboard", "libtv"],
        "suggested_prompts": [
            "/libtv-script-to-storyboard 把当前 SKU 卖点拆解为 15s 6 镜分镜表",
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
        "title_zh": "四维连续性资产账本",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "角色、空景、单品与色温四维连续性锁",
        "capabilities": [
            "角色三视图与音色",
            "空景双视角生成",
            "@Image1 防串锁",
        ],
        "contracts": [
            "continuity-ledger.json 四维资产全局共享",
            "强制挂载防文字/Logo 串染背景条款",
        ],
        "trigger_keywords": ["连续性", "资产锁", "防串染", "角色锁", "空景", "continuity"],
        "suggested_prompts": [
            "/libtv-continuity-foundry 检查当前 SKU 四维连续性资产锁与防串染状态",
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
        "title_zh": "剧情推演与无损单镜重拍",
        "source": "libtv",
        "kind": "skill",
        "version": "1.1.0",
        "summary": "前后推演过渡桥接镜与无损单镜重拍",
        "capabilities": [
            "前后帧推演补镜",
            "无损单镜重拍",
            "幂等防重扣",
        ],
        "contracts": [
            "reshoot-patch.json 严格隔离重拍作用域",
            "单镜重拍保留全局 idempotency_key 防重扣",
        ],
        "trigger_keywords": ["剧情推演", "单镜重拍", "桥接镜", "重拍", "reshoot", "deduce"],
        "suggested_prompts": [
            "/libtv-plot-deduction-reshoot 在第 2 镜前推演开箱特写过渡桥接镜",
            "单独重拍第 1 镜并保留其余已锁定镜头不变",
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
        "title_zh": "四轨音画与 -60dB 静音守卫",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "四轨音画时间轴与 -60dB 静音守卫",
        "capabilities": [
            "画面/配音/配乐/字幕",
            "-60dB 原声静音",
            "多平台字幕安全区",
        ],
        "contracts": [
            "静音强制配置 decibel: -60 衰减防漏音",
            "视频生成禁 BGM，后期统一四轨装配",
        ],
        "trigger_keywords": ["时间轴", "四轨", "-60dB", "静音", "配音", "字幕轨"],
        "suggested_prompts": [
            "核查当前视频四轨时间轴的 -60dB 原声静音守卫状态",
            "把 15s 分镜表映射到四轨时间轴并对齐字幕安全区",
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
        "title_zh": "16:9 商业导演提案简报",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "分镜与光学参数导出 16:9 HTML 提案",
        "capabilities": [
            "16:9 提案排版",
            "分镜与光学清单",
            "独立 HTML 导出",
        ],
        "contracts": [
            "所有用户输入字段严格执行 html.escape 防注入",
            "提案页同步最新分镜并支持离线审阅打印",
        ],
        "trigger_keywords": ["导演提案", "16:9", "HTML", "审片", "方案导出", "treatment"],
        "suggested_prompts": [
            "导出当前 SKU 的 16:9 商业导演提案 HTML 用于团队审片",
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
        "title_zh": "开放 MCP 与 Ripple 校验",
        "source": "libtv",
        "kind": "plugin",
        "version": "1.1.0",
        "summary": "跨镜 Ripple 漂移扫描与开放 MCP 调用",
        "capabilities": [
            "卖点/色温漂移扫描",
            "告警一键修复",
            "开放 MCP 协议",
        ],
        "contracts": [
            "变更卖点或分镜后自动触发 Ripple 校验",
            "外部调用强制白名单权限与幂等保护",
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
        "title_zh": "Amazon 纯白首图 + A+ 套件",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "Amazon 纯白首图、场景与微距 A+ 套件",
        "capabilities": [
            "85% 纯白首图",
            "1 主+2 场景+1 细节",
            "英语 A+ 节奏",
        ],
        "contracts": [
            "Amazon 首图严禁水印、促销角标与背景杂物",
            "绑定 bp_amazon_fast 7 节点模板",
        ],
        "trigger_keywords": ["Amazon", "亚马逊", "纯白主图", "A+", "美区"],
        "suggested_prompts": [
            "为当前 SKU 套用 Amazon 出图流并运行合规红线审计",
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
        "title_zh": "Ozon 俄区 3:4 合规套图",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "Ozon 3:4 竖图占比与俄语合规门禁",
        "capabilities": [
            "3:4 构图占比校验",
            "俄语溢出预警",
            "合规雷达拦截",
        ],
        "contracts": [
            "Ozon 商品图强制 3:4 竖幅与单主体识别",
            "BLOCKED 违规项未修复前拦截上架",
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
        "title_zh": "TikTok 9:16 钩子矩阵流",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "TikTok 9:16 首帧与运镜视频节点流",
        "capabilities": [
            "9:16 首帧转视频",
            "TikTok UI 安全区",
            "3s 开场与口播",
        ],
        "contracts": [
            "绑定 bp_tiktok_video 8 节点竖屏短视频模板",
            "字幕避开底部文案区与右侧互动图标区",
        ],
        "trigger_keywords": ["TikTok", "9:16", "竖屏", "短视频矩阵", "爆款钩子"],
        "suggested_prompts": [
            "为当前 SKU 启动 TikTok 9:16 短视频流并生成 3 组开头钩子",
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
        "title_zh": "跨境定价与毛利 CFO",
        "source": "ecommerce",
        "kind": "skill",
        "version": "3.0.0",
        "summary": "多平台佣金物流毛利与补货天数测算",
        "capabilities": [
            "多平台毛利测算",
            "盈亏 ACOS 与补货",
            "成本同步与导出",
        ],
        "contracts": [
            "全链路 Decimal 高精度计算零浮点误差",
            "负毛利或高退货率 SKU 自动标红预警",
        ],
        "trigger_keywords": ["毛利", "定价", "ROI", "补货", "利润", "CFO", "成本"],
        "suggested_prompts": [
            "/ecom-profit-roi-cfo 评估当前 SKU 贡献毛利率与广告盈亏红线",
            "结合库存与日销给出安全补货数量与备货节点",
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
        "title_zh": "多语本地化与 RTL 排版",
        "source": "ecommerce",
        "kind": "skill",
        "version": "3.0.0",
        "summary": "7 语种卖点转译、膨胀校验与阿语 RTL",
        "capabilities": [
            "双引擎多图层翻译",
            "德语扩容与日语断行",
            "阿语 RTL 安全区",
        ],
        "contracts": [
            "绑定 bp_me_arabic_rtl 多语转译模板",
            "保留规格数字与单位并支持中文回译核对",
        ],
        "trigger_keywords": ["翻译", "多语种", "本地化", "德语", "日语", "俄语", "阿语", "RTL"],
        "suggested_prompts": [
            "将当前画布全部文字层本地化为俄语与德语并查字符溢出",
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
        "title_zh": "竞品情报转批量任务",
        "source": "ecommerce",
        "kind": "template",
        "version": "3.0.0",
        "summary": "竞品调研与网页提图直转批量任务流",
        "capabilities": [
            "价格带与差评痛点",
            "网页批量提取参考图",
            "一键转批量任务",
        ],
        "contracts": [
            "绑定 bp_full_publish 10 节点全链路模板",
            "严格区分货源锁真图与竞品构图参考",
        ],
        "trigger_keywords": ["竞品", "调研", "情报", "提图", "拉片", "批量任务"],
        "suggested_prompts": [
            "检索手摇咖啡磨豆机在 Ozon 俄区的竞品卖点与构图趋势",
            "把提取的竞品参考图配置版式参考规则后转入批量任务",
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
