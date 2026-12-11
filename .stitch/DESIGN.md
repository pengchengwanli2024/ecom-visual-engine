---
name: EcomFlow Studio 3.0 — TapNow x Lovart x LibTV
colors:
  background: '#F6F7F9'
  on-background: '#111315'
  surface: '#F6F7F9'
  surface-bright: '#FFFFFF'
  surface-dim: '#ECEEF2'
  surface-container-lowest: '#FFFFFF'
  surface-container-low: '#F8F9FB'
  surface-container: '#F2F3F6'
  surface-container-high: '#E8EAEF'
  on-surface: '#111315'
  on-surface-variant: '#5E6470'
  inverse-surface: '#0B0C0E'
  inverse-on-surface: '#F4F5F7'
  outline: '#D4D7DF'
  outline-variant: '#E6E8EE'
  primary: '#111315'
  on-primary: '#FFFFFF'
  primary-container: '#E8EAEF'
  on-primary-container: '#111315'
  inverse-primary: '#FFFFFF'
  secondary: '#2563EB'
  on-secondary: '#FFFFFF'
  secondary-container: '#EFF6FF'
  tertiary: '#525866'
  on-tertiary: '#FFFFFF'
  tertiary-container: '#F2F3F6'
  error: '#DC2626'
  on-error: '#FFFFFF'
  error-container: '#FEF2F2'
typography:
  display-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
    letterSpacing: -0.025em
  headline-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 15px
    fontWeight: '600'
    lineHeight: 22px
    letterSpacing: -0.015em
  body-base:
    fontFamily: Plus Jakarta Sans
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 19px
    letterSpacing: '0'
  label-caps:
    fontFamily: Plus Jakarta Sans
    fontSize: 11px
    fontWeight: '500'
    lineHeight: 15px
    letterSpacing: 0.01em
  mono-data:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: '0'
rounded:
  sm: 8px
  DEFAULT: 12px
  md: 12px
  lg: 16px
  full: 9999px
spacing:
  unit: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
---

# Design System: EcomFlow Studio 3.0 (TapNow x Lovart x LibTV)

## 1. Visual Theme & Dual-Mode Tokens
An ultra-restrained, gallery-grade **Achromatic Monochrome Studio** fusing **Lovart 2.0 (Light Gallery)**, **TapNow (Obsidian Node OS)**, and **LibTV (Minimal Director Studio)** for cross-border e-commerce creative & autonomous operations.
- **Product Visuals Own All Color**: All UI chrome stays monochrome so product photography, 3D renders, and video frames command 80%+ of attention.
- **Lovart Light Mode**: Gallery canvas `#F6F7F9` / `#F9F8F6`, pure white surfaces `#FFFFFF`, secondary `#F2F3F6`, frosted glass `rgba(255,255,255,0.88)` + `blur(18px)`, hairline borders `#E6E8EE`, ink primary CTA `#111315` (`#FFFFFF` text), studio selection blue `#2563EB`.
- **TapNow / LibTV Obsidian Mode**: Dotted carbon canvas `#0B0C0E` / `#08090B`, elevated charcoal surfaces `#141518` / `#1C1E22` with `inset 0 1px 0 rgba(255,255,255,0.06)`, translucent border `rgba(255,255,255,0.08)`, pure white primary CTA `#FFFFFF` (`#0B0C0E` text), restrained selection blue `#3B82F6`.
- **Typography**: `Plus Jakarta Sans` + `PingFang SC` for UI; `JetBrains Mono` (`tabular-nums`) for prices, FPS, timecodes, Kelvin, and metrics.

## 2. Hard Restraint & Spatial Rules
- **BANNED**: Yellow/gold/orange CTA buttons (`#E5A93C`, `#C88318`); rainbow badge soup; explanatory paragraphs or multi-line helper blurbs inside headers or cards.
- **Semantic Status**: Single `6px` status dot (`#16A34A` pass, `#DC2626` alert/HOLD, `#2563EB` active) beside muted neutral labels (`#5E6470`). Labels stay crisp (2–4 chars: `新建 SKU`, `精修`, `切分`, `整组执行`).
- **Canvas Viewport >= 85% Unobstructed**: Never stack opaque multi-row banners over canvases. Use LibTV `48px` compact top bar + `56px` minimal left icon rail + frosted floating pills.

## 3. Fused Studio Component Primitives
- **`TopBar` (Grouped Studio Header)**: Left logo + compact workspace switcher; center grouped nav capsules (`首页 / 智能运营` | `批量任务 · 品牌套件 · 工作流 · 图像精修 · 视频导演` | `应用市场 / 调研与数据`); right compute credits pill, `⌘K`, `AI 助手`, theme toggle, `上架`, `+ 新建 SKU`.
- **`CommandComposer` (TapNow/LibTV Centered Hub)**: Rounded-3xl prompt bar with attached SKU/media chips, mode selector pills, `/` slash skill strip, and circular `↑` submit button, paired with Lovart 5-card visual **「实用工具」** before/after strip (`发丝去背`, `质感清洗`, `变清晰 4K`, `3D 白模预演`, `九宫格切分`).
- **TapNow Pure Image-First Nodes**: Title + `6px` status dot + 6-color `Pin` tag sit **outside above** the full-bleed rounded image card (with RGBA checkerboard support). Zero inline forms inside nodes. Selecting a node reveals a top 10-icon action pill and a **bottom floating prompt/parameter card** (`+` enters `从画布选择参考 1/20` pick mode).
- **TapNow Group Bar & Selection Gate**: Multi-node Group frame with floating top bar (`颜色点`, `自动整理`, `▶ 整组执行`, `创建模板`, `解组`); `Selection Gate` hard-pause node between image generation and video generation (`0` downstream credit waste until Top-K winners selected).
- **Lovart Studio Polish Workbench**: Full-bleed canvas with **Canvas BG Swatch Picker** (`#F5F5F5`, `#E8E8E8`, `#7A7A7A`, `#1A1A1A`, `#161616`), single centered top floating pill, left `FloatingToolDock`, right collapsible `280px` `图层 / 历史记录` drawer, and **object-anchored bar** (`快捷编辑 | 变清晰 | 去背景 | 拆分图层 | ...`) + inline **Touch Edit** prompt box.
- **LibTV Video Director & 3D-BOX**: `脚本 V2` 3-step stepper (`1 确认镜头` 10-col table -> `2 准备资产` -> `3 合成提示词`), `3D导演台` (`导演视角 | 机位视角` + 3D multi-angle cube + 3D spherical lighting + animation timeline), and 7-tab `剪辑器` with 4-track timeline & transport controls (`在播放头分割`, `声音分离`, `智能粗剪`, `主轨磁吸`, `自动吸附`).
- **Lovart 3-Col Brand Kit**: Category rail (`品牌套件`/`角色`/`产品`/`自定义`) -> Set list -> Markdown `设计指南` + `Logo` (with 3D material preview) + `Color` (WCAG) + `Font` + `Reference` + 4-axis continuity subject library.
- **Autonomous Cross-Border Ops (5 Platforms)**: `Amazon` / `TikTok` / `Ozon` / `MercadoLibre 美客多` / `Independent 独立站` switcher, Lovart `Arti` & `设计委托` proactive toggle cards + scheduled routines, and 3-column L1 Auto-Executed / L2 Four-Eyes Pending Draft / L3 HOLD Circuit-Breaker ledger.
