---
name: EcomFlow Studio 2.0 — Lovart Light & TapNow Obsidian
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

# Design System: EcomFlow Studio 2.1 (Lovart 2.0 Light × TapNow Obsidian Studio)

## 1. Visual Theme & Aesthetic Philosophy
Inspired directly by **Lovart 2.0 (Light Gallery Canvas)** and **TapNow (Obsidian Dark Canvas)**, this is an ultra-restrained, gallery-grade **Achromatic Monochrome Studio** for Cross-Border E-Commerce visual and video production.
- **Product Photography Is The Only Color**: All interface chrome stays crisp neutral monochrome so product photos, renders, and video frames command 80% of visual attention.
- **Light Mode (Lovart Exact)**: Cool gallery canvas (`#F6F7F9`), pure white floating pills and panels (`#FFFFFF`), frosted glass toolbars (`rgba(255,255,255,0.88)` + `blur(18px)`), whisper hairline borders (`#E6E8EE`), deep ink charcoal primary CTA buttons (`#111315` with `#FFFFFF` text), subtle studio blue (`#2563EB`) strictly reserved for active object selection boxes and focus rings.
- **Dark Mode (TapNow Exact)**: Deep carbon canvas (`#0B0C0E`), charcoal elevated surfaces (`#141518` / `#1C1E22`) with subtle top hairline highlight (`inset 0 1px 0 rgba(255,255,255,0.06)`), crisp `1px` translucent borders (`rgba(255,255,255,0.08)`), pure white primary CTA buttons (`#FFFFFF` with `#0B0C0E` text), restrained `#3B82F6` selection outline.

## 2. Strict Color Restraint Rules
- **BANNED**: Yellow, mustard, brown, gold, orange CTA buttons (`#E5A93C`, `#C88318` are STRICTLY REMOVED).
- **BANNED**: Rainbow badge soup (no green/red/purple/yellow filled pill clusters competing across cards).
- **Semantic Status**: Use a single tiny `6px` colored status dot (`#16A34A` OK, `#DC2626` alert, `#2563EB` active) beside neutral muted text (`#5E6470`).

## 3. Radical Copy Minimalism & Spatial Discipline
- **ZERO explanatory paragraphs, ZERO feature blurbs, ZERO multi-line helper subtitles** anywhere in headers, cards, or panels.
- **Short scannable labels only** (2–4 characters per button or tab: `新建 SKU`, `精修`, `切分`, `推演`, `重拍`, `导出`).
- **Single Top Chrome & Floating Pills**: Never stack 3–4 opaque horizontal toolbars on top of a canvas. Float compact frosted pills (`rounded-full` or `rounded-2xl` with `backdrop-blur-xl`) directly over an edge-to-edge dotted artboard.
- **Image-First Cards (`MediaCard`)**: Nodes, SKU rows, storyboard shots, recent projects, and brand references lead with crisp full-bleed thumbnails (`rounded-xl` / `rounded-2xl`) and minimal single-line captions. Transparent RGBA outputs MUST sit over `.ef-checkerboard` so dark products remain razor-sharp in Obsidian dark mode.
- **Typography**: `Plus Jakarta Sans` + `PingFang SC` for UI, `JetBrains Mono` (`tabular-nums`) for prices, ratios, Kelvin, and timecodes. Zero `Inter`, zero generic serifs, zero neon glows.

## 4. Lovart × TapNow Studio Component Primitives (`frontend/src/components/ui/`)
All view upgrades MUST flow from the shared UI kit rather than ad-hoc one-off styles:
- **`CommandComposer`**: Rounded-3xl studio prompt capsule (pinned visual thumbnail chips, mode pills, `/` slash skill strip, optional safety-valve toggle, and circular `↑` primary send CTA).
- **`FloatingToolDock`**: TapNow-style vertical frosted floating capsule with optional top circular `+` primary action and instant right-flying tooltip labels with keyboard shortcut chips.
- **`FloatingActionPill`**: Lovart/TapNow object-level & canvas-level frosted floating toolbar pill with crisp dividers.
- **`MediaCard`**: Lovart image-first card with edge-to-edge aspect frame, optional RGBA checkerboard, frosted glass corner badges, subtle hover image scale (`1.02`), and minimal action bar.
- **`StarterCard`**: TapNow proactive suggestion card with icon badge, crisp title, 1-line cue, and hover-sliding `→` affordance (eliminates dead empty states in Home & Copilot).
- **`SegmentedTabs`**: Supports `default`, `pill`, and `glass` variants for airy floating workspace/mode switchers.
- **`Button` / `SurfaceCard` / `Badge` / `MetricTile` / `ModalShell` / `PageShell`**: Shared tactile spring motion (`cubic-bezier(0.22, 1, 0.36, 1)`), `active:scale-[0.98]` press feedback, and synchronized Light/Obsidian Dark tokens.
