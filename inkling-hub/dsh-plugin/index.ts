/** Inkling Hub tools for DSH (LLM-era: no ComfyUI controls). */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'inkling-native-tools'
export const inject = ['tools', 'webServer']

const BASE = process.env.HUB_BASE ?? 'http://127.0.0.1:8096'
const KEY = process.env.HUB_KEY ?? ''
const UPLOAD_DIR = (process.env.HUB_UPLOAD_DIR ?? '/opt/inkling-hub/data/uploads').replace(/\/+$/, '')

async function call(path: string, body?: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(path + ' ' + res.status + ': ' + text.slice(0, 200))
  return JSON.parse(text)
}

function textOutput() {
  return {
    schema: { type: 'string' as const },
    render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
  }
}

function proxyUrl(url?: string): string {
  return '/inkling/comfy/file?name=' + String(url ?? '').split('/').pop()
}

export function apply(ctx: Context) {
  // Local-model priority: when the session switches to the local Inkling model,
  // unload ComfyUI weights so the GPU belongs to the LLM. Cloud models leave ComfyUI alone.
  let lastModel = ''
  ctx.on('session/event', (_session: unknown, event: any) => {
    if (event?.type !== 'request/header') return
    const config = event?.data?.header?.config ?? {}
    const model = String(config.model ?? event?.data?.header?.model?.id ?? '')
    if (model === '' || model === lastModel) return
    lastModel = model
    const local = /inkling/i.test(model)
    console.log('[inkling-vram] model=' + model + ' local=' + local)
    if (!local) return
    void fetch('http://127.0.0.1:8188/free', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    }).then(() => console.log('[inkling-vram] ComfyUI models unloaded for local LLM'))
      .catch((error: unknown) => console.log('[inkling-vram] free failed ' + String(error).slice(0, 120)))
  })

  ctx.webServer.register({
    kind: 'prefix',
    path: '/inkling/comfy/file',
    handler: async (req: any, res: any) => {
      const { readFile } = await import('node:fs/promises')
      const name = new URL(String(req.url ?? '/'), 'http://localhost').searchParams.get('name') ?? ''
      if (!/^[0-9a-f]{32}\.(png|jpg|jpeg|webp|gif|mp4|webm|mov)$/i.test(name)) {
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end('{"error":"bad name"}')
      }
      const lower = name.toLowerCase()
      const type = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp'
        : lower.endsWith('.gif') ? 'image/gif' : lower.endsWith('.mp4') ? 'video/mp4'
        : lower.endsWith('.webm') ? 'video/webm' : lower.endsWith('.mov') ? 'video/quicktime' : 'image/jpeg'
      try {
        const bytes = await readFile(UPLOAD_DIR + '/' + name)
        res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=31536000' })
        res.end(bytes)
      } catch {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{"error":"not found"}')
      }
    },
  })

  ctx.tools.register(defineTool({
    name: 'web_search',
    description: '联网搜索网页，返回标题、链接和摘要。',
    parameters: {
      query: { type: 'string', required: true, description: '检索词' },
      n: { type: 'number', description: '返回条数，默认 5' },
    },
    output: textOutput(),
    async execute(args: { query: string; n?: number }) {
      const data = await call('/v1/tools/search', { query: args.query, n: args.n ?? 5 })
      const rows = (data.results ?? []) as Array<{ title?: string; url?: string; snippet?: string }>
      return rows.map((item, i) => (i + 1) + '. ' + (item.title ?? '') + '\n' + (item.url ?? '') + '\n' + (item.snippet ?? '')).join('\n\n') || '没有结果'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'web_fetch',
    description: '抓取一个网页的正文。',
    parameters: { url: { type: 'string', required: true, description: '网址' } },
    output: textOutput(),
    async execute(args: { url: string }) {
      const page = await call('/v1/tools/fetch', { url: args.url })
      return (page.title ?? '') + '\n\n' + (page.text ?? '').slice(0, 8000)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'kb_search',
    description: '检索用户知识库，返回最相关的片段。',
    parameters: {
      query: { type: 'string', required: true, description: '问题或关键词' },
      limit: { type: 'number', description: '片段数，默认 4' },
    },
    output: textOutput(),
    async execute(args: { query: string; limit?: number }) {
      const data = await call('/v1/tools/kb', { query: args.query, limit: args.limit ?? 4 })
      const chunks = (data.chunks ?? []) as Array<{ title?: string; text?: string }>
      const memories = (data.memories ?? []) as string[]
      const parts: string[] = []
      if (memories.length) parts.push('记忆：\n' + memories.map((m) => '- ' + m).join('\n'))
      if (chunks.length) parts.push('知识库：\n' + chunks.map((c, i) => '[K' + (i + 1) + '] ' + (c.title ?? '') + '\n' + (c.text ?? '')).join('\n\n'))
      return parts.join('\n\n') || '没有命中'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'kb_add',
    description: '把正文或网址写入知识库。',
    parameters: {
      title: { type: 'string', required: true, description: '标题' },
      text: { type: 'string', description: '正文' },
      url: { type: 'string', description: '或给一个网址' },
    },
    output: textOutput(),
    async execute(args: { title: string; text?: string; url?: string }) {
      const data = await call('/v1/tools/kb_add', { title: args.title, text: args.text ?? '', url: args.url ?? '' })
      return '已入库：' + data.title + '（' + data.chars + ' 字）'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'remember',
    description: '写入一条长期记忆（4–240 字）。',
    parameters: { text: { type: 'string', required: true, description: '要记住的内容' } },
    output: textOutput(),
    async execute(args: { text: string }) {
      const data = await call('/v1/tools/remember', { text: args.text })
      return data.ok ? '已记住' : '已存在相同记忆'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_search',
    description: '全文检索历史对话。',
    parameters: {
      query: { type: 'string', required: true, description: '关键词' },
      limit: { type: 'number' },
    },
    output: textOutput(),
    async execute(args: { query: string; limit?: number }) {
      const data = await call('/v1/tools/session_search', { query: args.query, limit: args.limit ?? 10 })
      const rows = (data.items ?? []) as Array<{ title?: string; snippet?: string }>
      return rows.map((r, i) => (i + 1) + '. ' + (r.title ?? '') + '\n' + (r.snippet ?? '')).join('\n\n') || '没有命中'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'plugin_list',
    description: '列出已登记的 HTTP 插件。',
    parameters: {},
    output: textOutput(),
    async execute() {
      const data = await call('/v1/tools/plugin_list')
      return JSON.stringify(data, null, 2).slice(0, 3000)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'plugin_call',
    description: '调用一个 HTTP 插件。',
    parameters: {
      name: { type: 'string', required: true },
      args: { type: 'object', additionalProperties: true, description: 'URL 占位符参数' },
    },
    output: textOutput(),
    async execute(args: { name: string; args?: Record<string, unknown> }) {
      const data = await call('/v1/tools/plugin_call', { name: args.name, args: args.args ?? {} })
      return String(data.result ?? JSON.stringify(data)).slice(0, 4000)
    },
  }))


  ctx.tools.register(defineTool({
    name: 'image_generate',
    description: '用服务器上的 ComfyUI 生成图片（可指定配方复用已认可的提示词）。',
    parameters: {
      prompt: { type: 'string', description: '画面描述（英文更稳，配方模式下可省略）' },
      width: { type: 'number', description: '默认 1024' },
      height: { type: 'number', description: '默认 1024' },
      steps: { type: 'number', description: '默认 6' },
      seed: { type: 'number', description: '固定种子可复现' },
      recipe: { type: 'string', description: '配方名，使用则忽略 prompt' },
    },
    output: textOutput(),
    async execute(args: { prompt?: string; width?: number; height?: number; steps?: number; seed?: number; recipe?: string }) {
      const out = args.recipe
        ? await call('/v1/tools/recipe_image', { name: args.recipe })
        : await call('/v1/tools/image', {
            prompt: args.prompt ?? '',
            width: args.width ?? 1024,
            height: args.height ?? 1024,
            steps: args.steps ?? 6,
            seed: args.seed,
          })
      return '![生成图](' + proxyUrl(out.url) + ')\n\n实际提示词：' + String(out.prompt_used ?? '').slice(0, 400)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_generate',
    description: '用服务器上的 ComfyUI 做图生视频（可省略首帧，会自动生成）。',
    parameters: {
      prompt: { type: 'string', required: true, description: '运镜/动作描述' },
      image_path: { type: 'string', description: '/api/uploads/ 下的首帧图片' },
      steps: { type: 'number', description: '默认 8' },
    },
    output: textOutput(),
    async execute(args: { prompt: string; image_path?: string; steps?: number }) {
      const out = await call('/v1/tools/video', {
        prompt: args.prompt,
        image_path: args.image_path ?? '',
        steps: args.steps ?? 8,
      })
      return '![生成视频](' + proxyUrl(out.url) + ')'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'comfy_status',
    description: '查看服务器 ComfyUI 是否在线、默认参数与队列。',
    parameters: {},
    output: textOutput(),
    async execute() {
      const d = await call('/v1/tools/comfy_status')
      return 'ComfyUI：' + (d.online ? '在线' : '离线') + '\n开关：' + (d.enabled ? '开' : '关') +
        '\n默认：' + d.size + ' / ' + d.steps + ' 步\n队列：运行 ' + d.running + '，等待 ' + d.pending
    },
  }))

  ctx.tools.register(defineTool({
    name: 'prompt_recipe_list',
    description: '列出已保存的提示词配方（本地生图时复用）。',
    parameters: { kind: { type: 'string', description: 'image 或 video，可省略' } },
    output: textOutput(),
    async execute(args: { kind?: string }) {
      const data = await call('/v1/tools/recipe_list?kind=' + encodeURIComponent(args.kind ?? ''))
      const rows = (data.items ?? []) as Array<{ name: string; uses: number; prompt: string }>
      return rows.map((r) => '- ' + r.name + '（用 ' + r.uses + ' 次）\n  ' + String(r.prompt).slice(0, 160)).join('\n') || '还没有配方'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'prompt_recipe_save',
    description: '保存一条提示词配方，供本地生图复用。',
    parameters: {
      name: { type: 'string', required: true },
      prompt: { type: 'string', required: true },
      style: { type: 'string' },
      kind: { type: 'string' },
    },
    output: textOutput(),
    async execute(args: { name: string; prompt: string; style?: string; kind?: string }) {
      const data = await call('/v1/tools/recipe_save', {
        name: args.name, prompt: args.prompt, style: args.style ?? 'product', kind: args.kind ?? 'image',
      })
      return '已保存配方「' + data.name + '」'
    },
  }))

  console.log('[inkling-native-tools] registered 13 tools via ' + BASE)
}
