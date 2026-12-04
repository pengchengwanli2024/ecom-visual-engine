/** Native ComfyUI panel: chat, image, video and set modes. No embedded web UI. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

const SIZES = [512, 768, 1024]
const STEPS = [2, 4, 6]
const pic = (url?: string): string => '/inkling/comfy/file?name=' + String(url ?? '').split('/').pop()
const isVideo = (url?: string): boolean => /\.(mp4|webm|mov)$/i.test(String(url ?? ''))
type Mode = 'chat' | 'image' | 'video' | 'set' | 'workflow'

interface GalleryItem { kind?: string; url?: string; prompt_original?: string }
interface RecipeItem { name: string; prompt: string; uses?: number }
interface Status { online?: boolean; enabled?: boolean; size?: string; steps?: number; running?: number; pending?: number }
interface ChatMessage { role: 'user' | 'assistant'; text: string }

async function jget(path: string): Promise<any> {
  const res = await fetch(path, { credentials: 'same-origin' })
  const text = await res.text()
  if (!res.ok) throw new Error(text.slice(0, 200) || res.statusText)
  return JSON.parse(text)
}

async function jpost(path: string, body: unknown): Promise<any> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(text.slice(0, 200) || res.statusText)
  return JSON.parse(text)
}

const box: Record<string, unknown> = {
  display: 'flex', flexDirection: 'column', gap: 10, padding: 12, height: '100%', overflow: 'auto',
  color: 'inherit', fontSize: 13,
}
const row: Record<string, unknown> = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const field: Record<string, unknown> = {
  background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,0.35)',
  borderRadius: 8, padding: '6px 8px', fontSize: 13, outline: 'none',
}
const button: Record<string, unknown> = {
  ...field, cursor: 'pointer', padding: '6px 14px', background: 'rgba(127,127,127,0.12)',
}
const tab: Record<string, unknown> = { ...field, cursor: 'pointer', padding: '4px 10px', fontSize: 12 }
const muted: Record<string, unknown> = { opacity: 0.65, fontSize: 12 }
const bubble: Record<string, unknown> = {
  padding: '8px 10px', borderRadius: 10, border: '1px solid rgba(127,127,127,0.22)', whiteSpace: 'pre-wrap',
}

function renderRich(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const re = /!\[[^\]]*\]\(([^)]+)\)/g
  let last = 0
  let index = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push(<div key={index++} style={{ whiteSpace: 'pre-wrap' }}>{text.slice(last, match.index)}</div>)
    const url = match[1]
    parts.push(isVideo(url)
      ? <video key={index++} src={pic(url)} controls style={{ width: '100%', borderRadius: 8 }} />
      : <img key={index++} src={pic(url)} style={{ width: '100%', borderRadius: 8, border: '1px solid rgba(127,127,127,0.25)' }} />)
    last = re.lastIndex
  }
  if (last < text.length) parts.push(<div key={index++} style={{ whiteSpace: 'pre-wrap' }}>{text.slice(last)}</div>)
  return parts
}

export function ComfyBody(_props: PropsRuntime<'sidebar.right.pane.tab'>): ReactNode {
  const [status, setStatus] = useState<Status | null>(null)
  const [mode, setMode] = useState<Mode>('chat')
  const [prompt, setPrompt] = useState('a matte white ceramic coffee mug on a wooden desk, soft window light, commercial product photography')
  const [videoPrompt, setVideoPrompt] = useState('slow push-in on the product, soft rim light, cinematic, no text')
  const [firstFrame, setFirstFrame] = useState('')
  const [setName, setSetName] = useState('亚马逊咖啡杯套装')
  const [setProduct, setSetProduct] = useState('matte white ceramic coffee mug with a rounded handle')
  const [size, setSize] = useState(512)
  const [steps, setSteps] = useState(2)
  const [recipe, setRecipe] = useState('')
  const [recipes, setRecipes] = useState<RecipeItem[]>([])
  const [gallery, setGallery] = useState<GalleryItem[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ url?: string; prompt_used?: string } | null>(null)
  const [setItems, setSetItems] = useState<Array<{ slot?: string; url?: string }>>([])
  const [setId, setSetId] = useState('')
  const [setPrefix, setSetPrefix] = useState('')
  const [setPacked, setSetPacked] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [recipeName, setRecipeName] = useState('')
  const [saved, setSaved] = useState('')
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [chatInput, setChatInput] = useState('')
  const [cfg, setCfg] = useState('1')
  const [scheduler, setScheduler] = useState('simple')
  const [seed, setSeed] = useState('')
  const [videoSteps, setVideoSteps] = useState('8')
  const [videoSampler, setVideoSampler] = useState('res_multistep')
  const [queueText, setQueueText] = useState('')
  const [conversationId, setConversationId] = useState('')
  const chatEnd = useRef<HTMLDivElement | null>(null)
  const vueHost = useRef<HTMLDivElement | null>(null)
  const [vueState, setVueState] = useState('未挂载')

  const loadAll = async (): Promise<void> => {
    try {
      const [st, ga, rc] = await Promise.all([
        jget('/inkling/comfy/status'), jget('/inkling/comfy/gallery'), jget('/inkling/comfy/recipes'),
      ])
      setStatus(st as Status)
      setGallery((ga.items ?? []).slice(0, 12) as GalleryItem[])
      setRecipes((rc.items ?? []) as RecipeItem[])
    } catch (e) {
      setError(String((e as Error).message))
    }
  }

  useEffect(() => { void loadAll() }, [])
  useEffect(() => {
    if (!busy) { setElapsed(0); return }
    const timer = setInterval(() => setElapsed((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [busy])
  useEffect(() => { chatEnd.current?.scrollIntoView({ block: 'end' }) }, [chatMessages])

  useEffect(() => {
    if (mode !== 'workflow') return
    const P = '/inkling/comfyui'
    const COMFY_API = /^\/api\/(prompt|queue|history|object_info|embeddings|view|upload|userdata|settings|extensions|system_stats|features|experiment|models|interrupt|free|internal|i18n|search|users|global_subgraphs|jobs)/
    const originalFetch = window.fetch
    const originalWS = window.WebSocket
    const originalXhrOpen = window.XMLHttpRequest.prototype.open
    const rewrite = (u: string): string => (u.startsWith(P) ? u : COMFY_API.test(u) ? P + u : u)
    const patchedFetch = ((input: any, init?: any) => {
      if (typeof input === 'string') input = rewrite(input)
      else if (input && typeof input === 'object' && typeof input.url === 'string') {
        const parsed = new URL(input.url)
        input = new Request(rewrite(parsed.pathname + parsed.search), input)
      }
      return originalFetch.call(window, input, init)
    }) as typeof fetch
    const PatchedWS = function (this: unknown, url: string, protocols?: string | string[]) {
      const target = typeof url === 'string' && url.indexOf('/ws') === 0
        ? (location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host + P + url
        : url
      return protocols ? new originalWS(target, protocols) : new originalWS(target)
    } as unknown as typeof WebSocket
    PatchedWS.prototype = originalWS.prototype
    window.fetch = patchedFetch
    window.WebSocket = PatchedWS
    const xhrOpen = originalXhrOpen
    window.XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      const target = typeof url === 'string' ? rewrite(url) : url
      return (xhrOpen as any).call(this, method, target, ...rest)
    } as typeof window.XMLHttpRequest.prototype.open
    let disposed = false
    void (async () => {
      try {
        setVueState('加载中…')
        const html = await originalFetch(P + '/', { credentials: 'same-origin' }).then((r) => r.text())
        const entry = /<script type="module"[^>]*src="([^"]+)"/.exec(html)?.[1] ?? ''
        for (const m of Array.from(html.matchAll(/<link[^>]+href="([^"]+)"/g))) {
          const href = String(m[1] ?? '')
          if (!/css/i.test(href)) continue
          const abs = P + '/' + href.replace(/^\.\//, '')
          if (!document.querySelector('link[data-comfyui="' + abs + '"]')) {
            const link = document.createElement('link')
            link.rel = 'stylesheet'
            link.href = abs
            link.dataset.comfyui = abs
            document.head.appendChild(link)
          }
        }
        if (!entry) { setVueState('入口脚本未找到'); return }
        if ((window as unknown as { __comfyuiMounted?: boolean }).__comfyuiMounted) { setVueState('已挂载'); return }
        await import(/* @vite-ignore */ P + '/' + entry.replace(/^\.\//, ''))
        ;(window as unknown as { __comfyuiMounted?: boolean }).__comfyuiMounted = true
        if (!disposed) setVueState('已挂载')
      } catch (error) {
        if (!disposed) setVueState('挂载失败：' + String((error as Error).message).slice(0, 120))
      }
    })()
    return () => {
      disposed = true
      window.fetch = originalFetch
      window.WebSocket = originalWS
      window.XMLHttpRequest.prototype.open = originalXhrOpen
    }
  }, [mode])


  useEffect(() => {
    if (!busy) { setQueueText(''); return }
    const timer = setInterval(() => {
      void jget('/inkling/comfy/status').then((st: Status) => {
        setQueueText('队列 ' + (st.running ?? 0) + ' 运行 / ' + (st.pending ?? 0) + ' 等待')
      }).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [busy])

  const run = async (label: string, task: () => Promise<void>): Promise<void> => {
    setBusy(label); setError(''); setSaved('')
    try { await task() } catch (e) { setError(String((e as Error).message)) } finally { setBusy('') }
  }

  const refreshGallery = async (): Promise<void> => {
    const ga = await jget('/inkling/comfy/gallery')
    setGallery((ga.items ?? []).slice(0, 12) as GalleryItem[])
  }

  const sendChat = async (): Promise<void> => {
    const text = chatInput.trim()
    if (!text || busy) return
    setChatInput('')
    setChatMessages((prev) => [...prev, { role: 'user', text }])
    await run('思考/执行中…', async () => {
      const out = await jpost('/inkling/comfy/chat', { content: text, conversation_id: conversationId })
      setConversationId(String(out.conversation_id ?? ''))
      setChatMessages((prev) => [...prev, { role: 'assistant', text: String(out.reply ?? '') }])
      await refreshGallery()
    })
  }

  const generateImage = (): Promise<void> => run('生成图片…', async () => {
    const out = await jpost('/inkling/comfy/generate', {
      prompt, width: size, height: size, steps, recipe: recipe || undefined,
      cfg: Number(cfg) || 1, scheduler, seed: seed.trim() === '' ? undefined : Number(seed),
    })
    setResult(out as { url?: string; prompt_used?: string })
    await refreshGallery()
  })

  const generateVideo = (): Promise<void> => run('生成视频…', async () => {
    const out = await jpost('/inkling/comfy/video', {
      prompt: videoPrompt, image_path: firstFrame,
      steps: Number(videoSteps) || 8, sampler: videoSampler,
    })
    setResult(out as { url?: string; prompt_used?: string })
    await refreshGallery()
  })

  const generateSet = (): Promise<void> => run('生成整套 7 张…', async () => {
    const out = await jpost('/inkling/comfy/set', { name: setName, product: setProduct })
    setSetItems((out.items ?? []) as Array<{ slot?: string; url?: string }>)
    setSetId(String(out.set_id ?? ''))
    setSetPrefix(setName)
    setSetPacked('')
    await refreshGallery()
  })

  const packSet = async (): Promise<void> => {
    if (!setId) return
    await run('打包套装配方…', async () => {
      const out = await jpost('/inkling/comfy/set_recipes', { set_id: setId, prefix: setPrefix || setName })
      setSetPacked('已存 ' + (out.saved ?? []).length + ' 个配方')
      const rc = await jget('/inkling/comfy/recipes')
      setRecipes((rc.items ?? []) as RecipeItem[])
    })
  }

  const saveRecipe = async (): Promise<void> => {
    if (!recipeName.trim() || !result?.prompt_used) return
    await run('保存配方…', async () => {
      const out = await jpost('/inkling/comfy/recipes', { name: recipeName.trim(), prompt: result.prompt_used })
      setSaved('已保存配方：' + (out.name ?? recipeName))
      const rc = await jget('/inkling/comfy/recipes')
      setRecipes((rc.items ?? []) as RecipeItem[])
      setRecipeName('')
    })
  }

  const cancelGeneration = async (): Promise<void> => {
    try { await jpost('/inkling/comfy/cancel', {}); setError('已发送中断请求') } catch (e) { setError(String((e as Error).message)) }
  }

  const galleryImages = gallery.filter((g) => !isVideo(g.url))

  return (
    <div style={box}>
      <div style={row}>
        <strong>ComfyUI</strong>
        <span style={muted}>
          {status ? (status.online ? '在线' : '离线') + ' · ' + (status.size ?? '') + ' / ' + (status.steps ?? '') + ' 步 · 队列 ' + (status.running ?? 0) + '/' + (status.pending ?? 0) : '读取中…'}
        </span>
        <button style={button} onClick={() => { void loadAll() }}>刷新</button>
        {busy ? <button style={{ ...button, color: '#e5484d' }} onClick={() => { void cancelGeneration() }}>中断</button> : null}
      </div>

      <div style={row}>
        {(['chat', 'image', 'video', 'set', 'workflow'] as Mode[]).map((m) => (
          <button key={m} style={{ ...tab, background: mode === m ? 'rgba(127,127,127,0.28)' : 'rgba(127,127,127,0.10)' }} onClick={() => setMode(m)}>
            {m === 'chat' ? '对话' : m === 'image' ? '图片' : m === 'video' ? '视频' : m === 'set' ? '套装' : '工作流'}
          </button>
        ))}
      </div>

      {mode === 'chat' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 auto', minHeight: 240 }}>
          <div style={muted}>直接用说话的方式描述，例如「做一套亚马逊产品图，产品是白色咖啡杯」或「生成一张 512 的产品图」。</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {chatMessages.length === 0 ? <div style={muted}>还没有对话。</div> : null}
            {chatMessages.map((m, i) => (
              <div key={i} style={{ ...bubble, alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '96%', background: m.role === 'user' ? 'rgba(127,127,127,0.16)' : 'transparent' }}>
                {renderRich(m.text)}
              </div>
            ))}
            {busy ? <div style={muted}>{busy} {elapsed}s</div> : null}
            <div ref={chatEnd} />
          </div>
          <div style={row}>
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendChat() } }}
              placeholder="说出你要的图或视频…"
              style={{ ...field, flex: 1, minWidth: 160 }}
            />
            <button style={{ ...button, opacity: busy ? 0.5 : 1 }} disabled={!!busy} onClick={() => { void sendChat() }}>发送</button>
          </div>
        </div>
      ) : null}

      {mode === 'workflow' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 auto', minHeight: 520 }}>
          <div style={muted}>状态：{vueState}（ComfyUI 源码挂载，无 iframe）</div>
          <div ref={vueHost} id="vue-app"
            style={{ flex: '1 1 auto', minHeight: 460, position: 'relative', border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8, overflow: 'hidden' }} />
        </div>
      ) : null}

      {mode === 'image' ? (
        <>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} placeholder="画面描述（英文更稳）"
            style={{ ...field, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }} />
          <div style={row}>
            <label style={muted}>尺寸</label>
            <select value={size} onChange={(e) => setSize(Number(e.target.value))} style={field}>{SIZES.map((s) => <option key={s} value={s}>{s}×{s}</option>)}</select>
            <label style={muted}>步数</label>
            <select value={steps} onChange={(e) => setSteps(Number(e.target.value))} style={field}>{STEPS.map((s) => <option key={s} value={s}>{s}</option>)}</select>
            <label style={muted}>配方</label>
            <select value={recipe} onChange={(e) => setRecipe(e.target.value)} style={{ ...field, maxWidth: 160 }}>
              <option value="">不使用</option>
              {recipes.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
            </select>
            <button style={{ ...button, opacity: busy ? 0.5 : 1 }} disabled={!!busy} onClick={() => { void generateImage() }}>{busy ? '生成中… ' + elapsed + 's' : '生成'}</button>
          </div>
          <div style={row}>
            <label style={muted}>CFG</label>
            <input value={cfg} onChange={(e) => setCfg(e.target.value)} style={{ ...field, width: 64 }} />
            <label style={muted}>调度</label>
            <select value={scheduler} onChange={(e) => setScheduler(e.target.value)} style={field}>
              {['simple', 'normal', 'karras', 'exponential', 'sgm_uniform'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <label style={muted}>种子</label>
            <input value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="随机" style={{ ...field, width: 96 }} />
            {busy && queueText ? <span style={muted}>{queueText}</span> : null}
          </div>
        </>
      ) : null}

      {mode === 'video' ? (
        <>
          <textarea value={videoPrompt} onChange={(e) => setVideoPrompt(e.target.value)} rows={3} placeholder="运镜/动作描述"
            style={{ ...field, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }} />
          <div style={row}>
            <label style={muted}>首帧</label>
            <select value={firstFrame} onChange={(e) => setFirstFrame(e.target.value)} style={{ ...field, maxWidth: 200 }}>
              <option value="">自动生成首帧</option>
              {galleryImages.map((g, i) => <option key={(g.url ?? '') + i} value={g.url}>最近第 {i + 1} 张</option>)}
            </select>
            <button style={{ ...button, opacity: busy ? 0.5 : 1 }} disabled={!!busy} onClick={() => { void generateVideo() }}>{busy ? '生成中… ' + elapsed + 's' : '生成视频'}</button>
          </div>
          <div style={row}>
            <label style={muted}>步数</label>
            <input value={videoSteps} onChange={(e) => setVideoSteps(e.target.value)} style={{ ...field, width: 64 }} />
            <label style={muted}>采样器</label>
            <select value={videoSampler} onChange={(e) => setVideoSampler(e.target.value)} style={field}>
              {['res_multistep', 'euler', 'euler_ancestral', 'dpmpp_2m', 'uni_pc'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            {busy && queueText ? <span style={muted}>{queueText}</span> : null}
          </div>
        </>
      ) : null}

      {mode === 'set' ? (
        <>
          <input value={setName} onChange={(e) => setSetName(e.target.value)} placeholder="套装名" style={field} />
          <textarea value={setProduct} onChange={(e) => setSetProduct(e.target.value)} rows={2} placeholder="产品描述"
            style={{ ...field, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }} />
          <div style={row}>
            <button style={{ ...button, opacity: busy ? 0.5 : 1 }} disabled={!!busy} onClick={() => { void generateSet() }}>{busy ? '生成中… ' + elapsed + 's' : '生成整套 7 张（512/2 快检）'}</button>
          </div>
          {setItems.length ? (
            <div style={row}>
              <input value={setPrefix} onChange={(e) => setSetPrefix(e.target.value)} placeholder="配方前缀" style={{ ...field, flex: 1, minWidth: 120 }} />
              <button style={button} onClick={() => { void packSet() }}>整套存为配方</button>
              {setPacked ? <span style={{ color: '#30a46c', fontSize: 12 }}>{setPacked}</span> : null}
            </div>
          ) : null}
          {setItems.length ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {setItems.map((item, i) => (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <img src={pic(item.url)} alt={item.slot} style={{ width: '100%', borderRadius: 8, border: '1px solid rgba(127,127,127,0.25)' }} />
                  <span style={muted}>{item.slot}</span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {error ? <div style={{ color: '#e5484d', fontSize: 12 }}>{error}</div> : null}
      {saved ? <div style={{ color: '#30a46c', fontSize: 12 }}>{saved}</div> : null}

      {mode !== 'chat' && result?.url ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {isVideo(result.url)
            ? <video src={pic(result.url)} controls style={{ width: '100%', borderRadius: 10 }} />
            : <img src={pic(result.url)} alt="生成结果" style={{ width: '100%', borderRadius: 10, border: '1px solid rgba(127,127,127,0.25)' }} />}
          <div style={muted}>{(result.prompt_used ?? '').slice(0, 240)}</div>
          <div style={row}>
            <input value={recipeName} onChange={(e) => setRecipeName(e.target.value)} placeholder="配方名，如 亚马逊-主图-咖啡杯" style={{ ...field, flex: 1, minWidth: 140 }} />
            <button style={button} onClick={() => { void saveRecipe() }}>保存为配方</button>
          </div>
        </div>
      ) : null}

      {mode !== 'chat' ? (
        <div>
          <div style={{ ...muted, marginBottom: 6 }}>最近生成</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            {gallery.map((item, index) => (
              isVideo(item.url)
                ? <video key={index} src={pic(item.url)} muted controls style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 8, border: '1px solid rgba(127,127,127,0.25)' }} />
                : <img key={index} src={pic(item.url)} alt={item.prompt_original ?? ''} title={item.prompt_original ?? ''}
                    onClick={() => { setPrompt(item.prompt_original ?? ''); setResult({ url: item.url ?? '', prompt_used: item.prompt_original ?? '' }) }}
                    style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 8, cursor: 'pointer', border: '1px solid rgba(127,127,127,0.25)' }} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
