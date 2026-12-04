(function () {
  'use strict';

  var state = {
    user: null,
    convId: null,
    convs: [],
    images: [],
    streaming: false,
    controller: null,
    mode: 'login',
    trace: [],
    view: 'chat',
    workspaces: []
  };

  function el(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(text) {
    var box = el('toasts');
    var t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    box.appendChild(t);
    setTimeout(function () {
      t.style.opacity = '0';
      t.style.transition = 'opacity .2s';
      setTimeout(function () { t.remove(); }, 220);
    }, 2200);
  }

  async function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    var payload = opts.json !== undefined ? opts.json : opts.body;
    if (payload !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }
    var res = await fetch(path, init);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      var msg = (data && (data.detail || (data.error && data.error.message))) || ('请求失败 (' + res.status + ')');
      var err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ------------------------------------------------------------ markdown */
  var FENCE = /^\u0060{3}/;
  var TICKR = /\u0060([^\u0060]+)\u0060/g;

  function renderInline(escaped) {
    var codes = [];
    var text = escaped.replace(TICKR, function (_, c) {
      codes.push(c);
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+\.(?:mp4|webm|mov))\)/g, '<video src="$2" class="md-video" controls playsinline></video>');
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" class="md-img" loading="lazy">');
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    text = text.replace(/\u0001(\d+)\u0001/g, function (_, i) {
      return '<code>' + escapeHtml(codes[+i]) + '</code>';
    });
    return text;
  }

  function renderMarkdown(src) {
    var lines = String(src || '').split('\n');
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (FENCE.test(line)) {
        var buf = [];
        i++;
        while (i < lines.length && !FENCE.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push('<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (/^\s*$/.test(line)) { i++; continue; }
      var m = /^(#{1,4})\s+(.*)$/.exec(line);
      if (m) {
        var lv = m[1].length;
        out.push('<h' + lv + '>' + renderInline(escapeHtml(m[2])) + '</h' + lv + '>');
        i++; continue;
      }
      if (/^[-*+]\s+/.test(line)) {
        var items = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(escapeHtml(lines[i].replace(/^[-*+]\s+/, ''))) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }
      if (/^\d+[.)]\s+/.test(line)) {
        var oitems = [];
        while (i < lines.length && /^\d+[.)]\s+/.test(lines[i])) {
          oitems.push('<li>' + renderInline(escapeHtml(lines[i].replace(/^\d+[.)]\s+/, ''))) + '</li>');
          i++;
        }
        out.push('<ol>' + oitems.join('') + '</ol>');
        continue;
      }
      if (/^>\s?/.test(line)) {
        var q = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          q.push(escapeHtml(lines[i].replace(/^>\s?/, '')));
          i++;
        }
        out.push('<blockquote>' + renderInline(q.join('<br>')) + '</blockquote>');
        continue;
      }
      if (/^(---|\*\*\*)\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      var para = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !FENCE.test(lines[i]) &&
             !/^(#{1,4})\s+/.test(lines[i]) && !/^[-*+]\s+/.test(lines[i]) &&
             !/^\d+[.)]\s+/.test(lines[i]) && !/^>\s?/.test(lines[i])) {
        para.push(lines[i]); i++;
      }
      out.push('<p>' + renderInline(escapeHtml(para.join('\n')).replace(/\n/g, '<br>')) + '</p>');
    }
    return out.join('');
  }

  /* ------------------------------------------------------------ auth */
  function setMode(mode) {
    state.mode = mode;
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-mode') === mode);
    }
    el('authSubmit').textContent = mode === 'login' ? '登录' : '注册并进入';
    el('password').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    el('authError').hidden = true;
  }

  async function submitAuth(ev) {
    ev.preventDefault();
    var email = el('email').value.trim();
    var password = el('password').value;
    var btn = el('authSubmit');
    var errBox = el('authError');
    errBox.hidden = true;
    btn.disabled = true;
    try {
      var path = state.mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      var data = await api(path, { method: 'POST', body: { email: email, password: password } });
      state.user = data.user;
      enterApp();
    } catch (e) {
      errBox.textContent = e.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  function applyFeatureFlags(h) {
    var off = !!(h && h.comfy === false);
    document.body.classList.toggle('no-comfy', off);
    if (!off) return;
    var sw = el('setComfyOn');
    if (sw && sw.closest('label')) sw.closest('label').style.display = 'none';
    ['cfQueue', 'cfChip', 'comfyPanel', 'openComfy'].forEach(function (id) {
      var node = el(id);
      if (node) node.style.display = 'none';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.menu-item, .nav-item'), function (node) {
      if ((node.textContent || '').indexOf('ComfyUI') >= 0) node.style.display = 'none';
    });
  }

  async function checkHealth() {
    var text = el('brandStatusText');
    try {
      var h = await api('/health');
      applyFeatureFlags(h);
      if (h && h.llama && h.llama.ok) {
        text.textContent = '模型在线 · ' + h.model;
      } else {
        text.textContent = '模型离线';
      }
    } catch (e) {
      text.textContent = '模型状态未知';
    }
  }


  async function loadTrace(id) {
    try {
      var data = await api('/api/conversations/' + id + '/trace');
      state.trace = (data.items || []).map(function (item) {
        return { kind: 'tool', action: item.action, detail: item.summary || item.args || '' };
      });
      if (state.view === 'trace') renderTrace();
      updateStatus();
    } catch (e) { /* 老会话可能没有轨迹 */ }
  }

  /* ------------------------------------------------------------ drawer */
  function switchDrawerTab(name) {
    var tabs = document.querySelectorAll('.dtab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-dtab') === name);
    var panes = document.querySelectorAll('.dtab-pane');
    for (var j = 0; j < panes.length; j++) panes[j].hidden = panes[j].getAttribute('data-pane') !== name;
    if (name === 'kb') loadDrawerKb();
  }

  async function loadDrawerKb() {
    var box = el('drawerKb');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/knowledge');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">知识库还是空的，去「知识库」里添加文档。</div>';
        return;
      }
      data.items.forEach(function (doc) {
        var row = document.createElement('div');
        row.className = 'kb-row';
        var t = document.createElement('span');
        t.className = 'kbt';
        t.textContent = doc.title || '(无标题)';
        row.appendChild(t);
        row.addEventListener('click', async function () {
          try {
            var d = await api('/api/knowledge/' + doc.id);
            var pre = el('drawerKbText');
            pre.hidden = false;
            pre.textContent = d.text || '(空)';
            pre.scrollIntoView({ block: 'nearest' });
          } catch (e) { toast(e.message); }
        });
        box.appendChild(row);
      });
    } catch (e) { box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>'; }
  }

  function openDrawer(kind, url, title) {
    switchDrawerTab('preview');
    var body = el('previewPane');
    body.innerHTML = '';
    var open = el('drawerOpen');
    if (kind === 'image') {
      var img = document.createElement('img');
      img.src = url;
      body.appendChild(img);
      open.hidden = false;
      open.href = url;
    } else {
      var frame = document.createElement('iframe');
      frame.src = url;
      frame.setAttribute('referrerpolicy', 'no-referrer');
      body.appendChild(frame);
      open.hidden = false;
      open.href = url;
    }
    el('drawer').hidden = false;
    document.getElementById('app').classList.add('dock-open');
  }

  function showDockEmpty() {
    var pane = el('previewPane');
    if (pane && !pane.querySelector('img, pre')) {
      pane.innerHTML = '<div class="dock-empty"><b>预览面板</b><span>点开聊天里的图片，或切到「网页」输入网址。</span></div>';
    }
  }

  function closeDock() {
    el('drawer').hidden = true;
    document.getElementById('app').classList.remove('dock-open');
  }

  function setDockWidth(px) {
    var w = Math.max(340, Math.min(760, px));
    document.documentElement.style.setProperty('--dock-w', w + 'px');
    try { localStorage.setItem('hub-dock-w', String(w)); } catch (e) {}
  }



  /* ------------------------------------------------------------ views */
  function switchView(name) {
    state.view = name;
    var tabs = document.querySelectorAll('#mainTabs .mtab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-view') === name);
    el('messages').hidden = name !== 'chat';
    el('traceView').hidden = name !== 'trace';
    el('statsView').hidden = name !== 'stats';
    el('comfyView').hidden = name !== 'comfy';
    el('scrollBottom').hidden = name !== 'chat';
    var composer = document.querySelector('.composer-wrap');
    if (composer) composer.hidden = name === 'comfy';
    if (name === 'trace') renderTrace();
    if (name === 'stats') renderStats();
    if (name === 'comfy') openComfyFrame();
    if (el('openComfy')) el('openComfy').classList.toggle('is-active', name === 'comfy');
  }

  function pushTrace(kind, action, detail) {
    state.trace.push({ kind: kind, action: action, detail: detail || '' });
    updateStatus();
  }

  function renderTrace() {
    var box = el('traceList');
    box.innerHTML = '';
    if (!state.trace.length) {
      box.innerHTML = '<div class="trace-empty">这次对话还没有工具调用。开启「智能体」后，搜索、抓取、出图都会记录在这里。</div>';
      return;
    }
    state.trace.forEach(function (item, index) {
      var row = document.createElement('div');
      row.className = 'trace-row';
      var n = document.createElement('span');
      n.className = 'tn';
      n.textContent = String(index + 1);
      var a = document.createElement('span');
      a.className = 'ta';
      a.textContent = item.action;
      var d = document.createElement('span');
      d.className = 'tsum';
      d.textContent = item.detail;
      row.appendChild(n); row.appendChild(a); row.appendChild(d);
      box.appendChild(row);
    });
  }

  function conversationStats() {
    var msgs = el('messages').querySelectorAll('.msg');
    var chars = 0;
    for (var i = 0; i < msgs.length; i++) chars += (msgs[i].textContent || '').length;
    var tools = state.trace.filter(function (t) { return t.kind === 'tool'; }).length;
    return {
      messages: msgs.length,
      chars: chars,
      tokens: Math.round(chars / 1.7),
      tools: tools,
      context: Math.min(100, Math.round((chars / 1.7) / 32768 * 100))
    };
  }

  function renderStats() {
    var s = conversationStats();
    var cards = [
      ['消息', String(s.messages), '本轮对话累计'],
      ['估算 tokens', '~' + s.tokens.toLocaleString(), '按字符估算'],
      ['工具调用', String(s.tools), '搜索 / 抓取 / 出图'],
      ['上下文占用', s.context + '%', '以 32k 计']
    ];
    var box = el('statsGrid');
    box.innerHTML = '';
    cards.forEach(function (c) {
      var card = document.createElement('div');
      card.className = 'stat-card';
      card.innerHTML = '<div class="label">' + c[0] + '</div><div class="value">' + c[1] +
        '</div><div class="sub">' + c[2] + '</div>';
      box.appendChild(card);
    });
  }

  function updateStatus() {
    if (!el('statusBar')) return;
    var s = conversationStats();
    el('stMessages').textContent = s.messages + ' 条消息';
    el('stTokens').textContent = '~' + s.tokens.toLocaleString() + ' tokens';
    el('stTrace').textContent = s.tools + ' 次工具调用';
    el('stCtx').textContent = '上下文 ' + s.context + '%';
  }

  /* ------------------------------------------------------------ comfy workspace */
  var comfyFrameLoaded = false;

  function comfyUiUrl() {
    return location.protocol + '//' + location.hostname + ':8188/';
  }

  function openComfyFrame() {
    var frame = el('comfyFrame');
    if (!frame) return;
    var url = comfyUiUrl();
    el('comfyExternal').href = url;
    if (!comfyFrameLoaded) {
      syncComfyTheme(currentTheme());
      frame.src = url;
      comfyFrameLoaded = true;
    }
    syncComfySide();
  }

  async function loadGenerations() {
    var box = el('cfGens');
    if (!box) return;
    try {
      var data = await api('/api/generations?limit=12');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有生成记录</div>';
        return;
      }
      data.items.forEach(function (g) {
        var cell = document.createElement('div');
        cell.className = 'cf-gen';
        cell.title = (g.prompt_original || '') + ' · ' + g.width + '×' + g.height;
        if (g.kind === 'video') {
          var v = document.createElement('div');
          v.textContent = '▶';
          v.style.cssText = 'display:grid;place-items:center;height:100%;color:var(--muted);font-size:18px';
          cell.appendChild(v);
        } else {
          var img = document.createElement('img');
          img.src = g.url;
          img.loading = 'lazy';
          cell.appendChild(img);
        }
        cell.addEventListener('click', function () {
          if (g.kind === 'video') window.open(g.url, '_blank');
          else openDrawer('image', g.url, g.prompt_original || '最近生成');
        });
        box.appendChild(cell);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function queueToComfy() {
    var prompt = el('cfPrompt').value.trim();
    if (!prompt) return toast('先写一段提示词');
    var size = el('cfSize').value.split('x');
    var btn = el('cfQueue');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      var data = await api('/api/comfy/inject', {
        method: 'POST',
        json: {
          prompt: prompt,
          width: parseInt(size[0], 10),
          height: parseInt(size[1], 10),
          steps: parseInt(el('cfSteps').value, 10),
          style: el('cfStyle').value,
          enhance: el('cfEnhance').checked
        }
      });
      toast('已送入 ComfyUI：' + (data.filename || data.prompt_id).slice(0, 40));
      loadGenerations();
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '送入 ComfyUI 队列';
    }
  }

  function syncComfySide() {
    if (!comfyCfg) { loadComfyConfig(); return; }
    el('cfStyle').value = comfyCfg.style;
    el('cfSize').value = comfyCfg.width + 'x' + comfyCfg.height;
    el('cfSteps').value = comfyCfg.steps;
    el('cfStepsVal').textContent = comfyCfg.steps;
    el('cfEnhance').checked = !!comfyCfg.enhance;
    el('cfChip').textContent = (comfyCfg.enabled ? 'ComfyUI 开' : 'ComfyUI 关') + ' · ' + comfyCfg.width + '×' + comfyCfg.height + ' · ' + comfyCfg.steps + ' 步';
  }

  function openComfyView() {
    openComfyFrame();
    switchView('comfy');
    loadGenerations();
    el('comfyReload').addEventListener('click', function () {
      el('comfyFrame').src = comfyUiUrl();
    }, { once: true });
  }

  /* ------------------------------------------------------------ palette */
  var paletteState = { items: [], index: 0 };

  function paletteCommands() {
    return [
      { label: '新建对话', hint: 'Ctrl/⌘+Shift+O', run: newChat },
      { label: '搜索历史对话', hint: '对话全文检索', run: function () { el('openSearch').click(); } },
      { label: '技能', run: function () { el('openSkills').click(); } },
      { label: '插件', run: function () { el('openPlugins').click(); } },
      { label: '子代理', run: function () { el('openSubs').click(); } },
      { label: '定时任务', run: function () { el('openSched').click(); } },
      { label: '记忆', run: function () { el('openMem').click(); } },
      { label: '知识库', run: function () { el('openKb').click(); } },
      { label: 'API 密钥', run: function () { el('openKeys').click(); } },
      { label: '接入文档', run: function () { el('openDocs').click(); } },
      { label: '设置', run: openSettings },
      { label: '切换浅色 / 深色', run: toggleTheme },
      { label: '收起 / 展开侧栏', run: function () { setRail(!document.getElementById('app').classList.contains('rail')); } },
      { label: '打开 / 关闭面板', run: function () { el('drawerToggle').click(); } }
    ];
  }

  function renderPalette(query) {
    var q = (query || '').trim().toLowerCase();
    var cmds = paletteCommands().filter(function (c) { return !q || c.label.toLowerCase().indexOf(q) >= 0; });
    var convs = state.convs.filter(function (c) { return q && (c.title || '').toLowerCase().indexOf(q) >= 0; }).slice(0, 6);
    var items = [];
    if (cmds.length) {
      items.push({ group: '命令' });
      cmds.forEach(function (c) { items.push({ group: 'cmd', label: c.label, hint: c.hint || '', run: c.run }); });
    }
    if (convs.length) {
      items.push({ group: '对话' });
      convs.forEach(function (c) {
        items.push({ group: 'conv', label: c.title || '新对话', hint: c.workspace || '', run: function () { openConversation(c.id); } });
      });
    }
    paletteState.items = items.filter(function (i) { return i.group !== '命令' && i.group !== '对话'; });
    paletteState.index = 0;
    var box = el('paletteList');
    box.innerHTML = '';
    var activeIndex = 0;
    items.forEach(function (item) {
      if (item.group === '命令' || item.group === '对话') {
        var head = document.createElement('div');
        head.className = 'palette-group';
        head.textContent = item.group;
        box.appendChild(head);
        return;
      }
      var row = document.createElement('div');
      row.className = 'palette-item' + (activeIndex === 0 ? ' is-active' : '');
      row.setAttribute('data-index', String(activeIndex));
      row.innerHTML = '<span class="pi-icon">' + (item.group === 'conv' ? '💬' : '›') + '</span>' +
        '<span class="pi-label">' + escapeHtml(item.label) + '</span>' +
        '<span class="pi-hint">' + escapeHtml(item.hint) + '</span>';
      row.addEventListener('click', function () { runPaletteItem(activeIndex); });
      box.appendChild(row);
      activeIndex += 1;
    });
    if (!paletteState.items.length) {
      box.innerHTML = '<div class="conv-empty">没有匹配的命令或对话</div>';
    }
  }

  function runPaletteItem(index) {
    var item = paletteState.items[index];
    if (!item) return;
    closePalette();
    item.run();
  }

  function movePalette(delta) {
    if (!paletteState.items.length) return;
    paletteState.index = (paletteState.index + delta + paletteState.items.length) % paletteState.items.length;
    var rows = document.querySelectorAll('.palette-item');
    for (var i = 0; i < rows.length; i++) rows[i].classList.toggle('is-active', i === paletteState.index);
    if (rows[paletteState.index]) rows[paletteState.index].scrollIntoView({ block: 'nearest' });
  }

  function openPalette() {
    el('palette').hidden = false;
    el('paletteInput').value = '';
    renderPalette('');
    el('paletteInput').focus();
  }

  function closePalette() { el('palette').hidden = true; }

  async function exportConversation(id, title) {
    try {
      var data = await api('/api/conversations/' + id);
      var lines = ['# ' + (data.title || title || '对话'), ''];
      (data.messages || []).forEach(function (m) {
        lines.push('## ' + (m.role === 'user' ? '我' : 'Inkling'));
        lines.push('');
        lines.push(m.content || '');
        lines.push('');
        if (m.sources && m.sources.length) {
          lines.push('来源：');
          m.sources.forEach(function (s, i) { lines.push((i + 1) + '. ' + (s.title || '') + ' ' + (s.url || '')); });
          lines.push('');
        }
      });
      var blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (data.title || 'conversation').replace(/[\\/:*?"<>|]/g, '_') + '.md';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    } catch (e) { toast(e.message); }
  }

  function openConvMenu(anchor, conv) {
    var old = document.querySelector('.conv-menu');
    if (old) old.remove();
    var menu = document.createElement('div');
    menu.className = 'conv-menu';
    var rect = anchor.getBoundingClientRect();
    menu.style.left = rect.left + 'px';
    menu.style.top = (rect.bottom + 4) + 'px';
    var actions = [
      ['重命名', function () { var n = window.prompt('重命名对话', conv.title || ''); if (n && n.trim()) patchConversation(conv.id, { title: n.trim() }); }],
      [conv.pinned ? '取消置顶' : '置顶', function () { patchConversation(conv.id, { pinned: !conv.pinned }); }],
      ['移动到分组', function () { var ws = window.prompt('移动到分组（留空为默认）', conv.workspace || ''); if (ws !== null) patchConversation(conv.id, { workspace: ws.trim() }); }],
      ['导出 Markdown', function () { exportConversation(conv.id, conv.title); }],
      ['删除', function () { removeConversation(conv.id); }, 'danger']
    ];
    actions.forEach(function (a) {
      var btn = document.createElement('button');
      btn.textContent = a[0];
      if (a[2]) btn.className = a[2];
      btn.addEventListener('click', function () { menu.remove(); a[1](); });
      menu.appendChild(btn);
    });
    document.body.appendChild(menu);
    setTimeout(function () {
      document.addEventListener('click', function close(ev) {
        if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', close); }
      });
    }, 0);
  }

  /* ------------------------------------------------------------ conversations */
  async function loadWorkspaces() {
    try {
      var data = await api('/api/workspaces');
      state.workspaces = data.items || [];
      renderConvList();
    } catch (e) { state.workspaces = []; }
  }

  async function createWorkspace() {
    var name = window.prompt('新建分组名称');
    if (!name || !name.trim()) return;
    try {
      await api('/api/workspaces', { method: 'POST', body: { name: name.trim() } });
      await loadWorkspaces();
      toast('分组已创建');
    } catch (e) { toast(e.message); }
  }

  async function reorderWorkspaces(ids) {
    var byId = {};
    state.workspaces.forEach(function (w) { byId[w.id] = w; });
    state.workspaces = ids.map(function (id) { return byId[id]; }).filter(Boolean);
    renderConvList();
    try {
      await api('/api/workspaces/order', { method: 'PATCH', body: { ids: ids } });
    } catch (e) { toast(e.message); loadWorkspaces(); }
  }

  async function renameWorkspace(ws) {
    var name = window.prompt('重命名分组', ws.name);
    if (!name || !name.trim() || name.trim() === ws.name) return;
    try {
      await api('/api/workspaces/' + ws.id, { method: 'PATCH', body: { name: name.trim() } });
      await loadWorkspaces();
      await loadConversations();
    } catch (e) { toast(e.message); }
  }

  async function deleteWorkspace(ws) {
    if (!window.confirm('删除分组「' + ws.name + '」？组内对话会移到默认分组。')) return;
    try {
      await api('/api/workspaces/' + ws.id, { method: 'DELETE' });
      await loadWorkspaces();
      await loadConversations();
    } catch (e) { toast(e.message); }
  }

  function renderConvList() {
    var box = el('convList');
    box.innerHTML = '';
    if (!state.convs.length && !state.workspaces.length) {
      var empty = document.createElement('div');
      empty.className = 'conv-empty';
      empty.textContent = '还没有对话';
      box.appendChild(empty);
      return;
    }
    var pinned = state.convs.filter(function (c) { return c.pinned; });
    var rest = state.convs.filter(function (c) { return !c.pinned; });
    var groups = [];
    if (pinned.length) groups.push({ label: '置顶', items: pinned, ws: null });
    var byWs = {};
    rest.forEach(function (c) {
      var key = c.workspace || '';
      (byWs[key] = byWs[key] || []).push(c);
    });
    var ordered = {};
    state.workspaces.forEach(function (w) { ordered[w.name] = byWs[w.name] || []; });
    Object.keys(byWs).forEach(function (key) { if (!(key in ordered)) ordered[key] = byWs[key]; });
    Object.keys(ordered).forEach(function (key) {
      var ws = key ? state.workspaces.filter(function (w) { return w.name === key; })[0] : null;
      groups.push({ label: key || '对话', items: ordered[key], ws: ws });
    });
    groups.forEach(function (group) {
      var head = document.createElement('div');
      head.className = 'conv-group';
      var label = document.createElement('span');
      label.textContent = group.label;
      head.appendChild(label);
      if (group.ws) {
        var acts = document.createElement('span');
        acts.className = 'wg-actions';
        var ren = document.createElement('button');
        ren.textContent = '✎';
        ren.title = '重命名分组';
        ren.addEventListener('click', function (ev) { ev.stopPropagation(); renameWorkspace(group.ws); });
        var del = document.createElement('button');
        del.textContent = '×';
        del.title = '删除分组';
        del.addEventListener('click', function (ev) { ev.stopPropagation(); deleteWorkspace(group.ws); });
        acts.appendChild(ren); acts.appendChild(del);
        head.appendChild(acts);
      }
      if (group.ws) {
        head.draggable = true;
        head.addEventListener('dragstart', function (ev) {
          ev.dataTransfer.setData('text/plain', group.ws.id);
          head.classList.add('is-dragging');
        });
        head.addEventListener('dragend', function () { head.classList.remove('is-dragging'); });
        head.addEventListener('dragover', function (ev) { ev.preventDefault(); });
        head.addEventListener('drop', function (ev) {
          ev.preventDefault();
          var srcId = ev.dataTransfer.getData('text/plain');
          if (!srcId || srcId === group.ws.id) return;
          var ids = state.workspaces.map(function (w) { return w.id; });
          var from = ids.indexOf(srcId), to = ids.indexOf(group.ws.id);
          if (from < 0 || to < 0) return;
          ids.splice(to, 0, ids.splice(from, 1)[0]);
          reorderWorkspaces(ids);
        });
      }
      var collapsed = {};
      try { collapsed = JSON.parse(localStorage.getItem('hub-collapsed') || '{}'); } catch (e) {}
      var isCollapsed = !!collapsed[group.label];
      if (isCollapsed) head.classList.add('is-collapsed');
      var toggle = document.createElement('button');
      toggle.className = 'wg-toggle';
      toggle.type = 'button';
      toggle.title = '折叠 / 展开';
      toggle.textContent = isCollapsed ? '▸' : '▾';
      toggle.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var map = {};
        try { map = JSON.parse(localStorage.getItem('hub-collapsed') || '{}'); } catch (e) {}
        map[group.label] = !map[group.label];
        try { localStorage.setItem('hub-collapsed', JSON.stringify(map)); } catch (e) {}
        renderConvList();
      });
      head.insertBefore(toggle, head.firstChild);
      box.appendChild(head);
      group.items.forEach(function (c) {
        var row = convRow(c);
        if (isCollapsed) row.classList.add('is-hidden');
        box.appendChild(row);
      });
    });
  }

  function convRow(c) {
    var row = document.createElement('div');
    row.className = 'conv-item' + (c.id === state.convId ? ' is-active' : '') + (c.pinned ? ' is-pinned' : '');
    row.setAttribute('data-id', c.id);
    var t = document.createElement('span');
    t.className = 'ct';
    t.textContent = c.title || '新对话';
    t.title = (c.workspace ? c.workspace + ' / ' : '') + (c.title || '');
    var pin = document.createElement('button');
    pin.className = 'conv-pin';
    pin.type = 'button';
    pin.title = c.pinned ? '取消置顶' : '置顶';
    pin.textContent = c.pinned ? '★' : '☆';
    pin.addEventListener('click', function (ev) {
      ev.stopPropagation();
      patchConversation(c.id, { pinned: !c.pinned });
    });
    var del = document.createElement('button');
    del.className = 'conv-del';
    del.type = 'button';
    del.title = '删除对话';
    del.textContent = '×';
    del.addEventListener('click', function (ev) {
      ev.stopPropagation();
      removeConversation(c.id);
    });
    t.addEventListener('dblclick', function (ev) {
      ev.stopPropagation();
      var name = window.prompt('重命名对话', c.title || '');
      if (name && name.trim()) patchConversation(c.id, { title: name.trim() });
    });
    t.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      var ws = window.prompt('移动到分组（留空为默认）', c.workspace || '');
      if (ws !== null) patchConversation(c.id, { workspace: ws.trim() });
    });
    var more = document.createElement('button');
    more.className = 'conv-more';
    more.type = 'button';
    more.title = '更多操作';
    more.textContent = '⋯';
    more.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openConvMenu(more, c);
    });
    row.appendChild(pin);
    row.appendChild(t);
    row.appendChild(more);
    row.appendChild(del);
    row.addEventListener('click', function () { openConversation(c.id); });
    return row;
  }

  async function patchConversation(id, patch) {
    try {
      var data = await api('/api/conversations/' + id, { method: 'PATCH', body: patch });
      state.convs = state.convs.map(function (c) { return c.id === id ? data.conversation : c; });
      renderConvList();
    } catch (e) { toast(e.message); }
  }

  async function loadConversations() {
    try {
      var data = await api('/api/conversations');
      state.convs = data.items || [];
      renderConvList();
    } catch (e) {
      if (e.status === 401) return showAuth();
    }
  }

  async function removeConversation(id) {
    try {
      await api('/api/conversations/' + id, { method: 'DELETE' });
      state.convs = state.convs.filter(function (c) { return c.id !== id; });
      if (state.convId === id) newChat();
      renderConvList();
      toast('对话已删除');
    } catch (e) { toast(e.message); }
  }

  function clearMessages() {
    var box = el('messages');
    box.innerHTML = '';
  }

  function showEmptyState() {
    clearMessages();
    var div = document.createElement('div');
    div.className = 'empty';
    div.id = 'emptyState';
    div.innerHTML = '<div class="empty-mark"><svg viewBox="0 0 48 48" width="34" height="34"><rect x="3" y="3" width="42" height="42" rx="13" fill="none" stroke="currentColor" stroke-width="3"/><path d="M16 33V15m0 10 11-10m-11 10 12 8" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>' +
      '<h2>今天想做点什么？</h2>' +
      '<p>本地跑的 Inkling 2 Mini，能读文字、看图，也能直接调 ComfyUI 出图和出视频。</p>' +
      '<div class="suggests">' +
      '<button data-prompt="帮我画一张商品图：极简陶瓷咖啡杯放在胡桃木桌上，柔和窗光，商业产品摄影。" data-agent="1">画一张商品图</button>' +
      '<button data-prompt="1688 上手机挂绳的批发价大概多少？先联网查一下再回答。" data-agent="1">查一个品类的批发价</button>' +
      '<button data-prompt="把这段中文翻译成地道的英文商务邮件，语气礼貌简洁：我们这边已经完成打样，预计下周可以发出。">翻译一段商务邮件</button>' +
      '<button data-prompt="用 Python 写一个带重试的 HTTP GET，带超时和指数退避，并解释每个参数。">写一段带重试的请求</button>' +
      '</div>';
    el('messages').appendChild(div);
    bindSuggests(div);
  }

  function bindSuggests(root) {
    var btns = root.querySelectorAll('[data-prompt]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function (ev) {
        var p = ev.currentTarget.getAttribute('data-prompt');
        if (ev.currentTarget.getAttribute('data-agent') === '1' && el('agentMode')) {
          el('agentMode').checked = true;
        }
        el('input').value = p;
        autoGrow();
        sendMessage();
      });
    }
  }

  function newChat() {
    state.convId = null;
    state.trace = [];
    switchView('chat');
    state.images = [];
    renderThumbs();
    el('convTitle').textContent = '新对话';
    showEmptyState();
    if (window.innerWidth <= 900) el('sidebar').classList.remove('open');
    el('input').focus();
  }

  function sourcesNode(items) {
    var box = document.createElement('div');
    box.className = 'sources';
    items.forEach(function (s, index) {
      var a = document.createElement('a');
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = s.title || s.url;
      a.innerHTML = '<b>' + (index + 1) + '</b>' + escapeHtml(s.title || s.domain || s.url);
      box.appendChild(a);
    });
    return box;
  }

  function messageNode(role, content, images, reasoning, sources) {
    var wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    if (role === 'user') {
      if (images && images.length) {
        var ib = document.createElement('div');
        ib.className = 'msg images';
        images.forEach(function (u) {
          var img = document.createElement('img');
          img.src = u;
          img.alt = '附件图片';
          ib.appendChild(img);
        });
        wrap.appendChild(ib);
      }
      var b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = content;
      wrap.appendChild(b);
      return wrap;
    }
    var who = document.createElement('div');
    who.className = 'who';
    who.innerHTML = '<span class="dot"></span>Inkling 2 Mini · Uncensored AD';
    wrap.appendChild(who);
    if (reasoning) {
      var det = document.createElement('details');
      det.className = 'think';
      var sum = document.createElement('summary');
      sum.textContent = '思考过程';
      var pre = document.createElement('pre');
      pre.textContent = reasoning;
      det.appendChild(sum);
      det.appendChild(pre);
      wrap.appendChild(det);
    }
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    var mdBox = document.createElement('div');
    mdBox.className = 'md';
    mdBox.innerHTML = renderMarkdown(content || '');
    bubble.appendChild(mdBox);
    wrap.appendChild(bubble);
    if (sources && sources.length) wrap.appendChild(sourcesNode(sources));
    var copyBtn = document.createElement('button');
    copyBtn.className = 'copy-msg';
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.title = '复制这条回答';
    copyBtn.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(content || '').then(function () { toast('已复制'); })
          .catch(function () { toast('复制失败'); });
      } else {
        toast('浏览器不支持自动复制');
      }
    });
    wrap.appendChild(copyBtn);
    return wrap;
  }

  async function openConversation(id) {
    if (state.streaming) return toast('请先等待当前回复完成');
    try {
      var data = await api('/api/conversations/' + id);
      state.convId = id;
      state.trace = [];
      el('convTitle').textContent = data.title || '对话';
      clearMessages();
      (data.messages || []).forEach(function (m) {
        el('messages').appendChild(messageNode(m.role, m.content, m.images || [], m.reasoning || '', m.sources || []));
      });
      scrollToBottom(true);
      renderConvList();
      updateStatus();
      loadTrace(id);
      if (window.innerWidth <= 900) el('sidebar').classList.remove('open');
    } catch (e) { toast(e.message); }
  }

  /* ------------------------------------------------------------ composer */
  function autoGrow() {
    var ta = el('input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
  }

  function renderThumbs() {
    var box = el('thumbs');
    box.innerHTML = '';
    state.images.forEach(function (img, idx) {
      var d = document.createElement('div');
      d.className = 'thumb';
      var im = document.createElement('img');
      im.src = img.preview;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '×';
      btn.addEventListener('click', function () {
        state.images.splice(idx, 1);
        renderThumbs();
      });
      d.appendChild(im);
      d.appendChild(btn);
      box.appendChild(d);
    });
  }

  async function addFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (!/^image\//.test(f.type)) { toast('只能上传图片'); continue; }
      if (state.images.length >= 4) { toast('最多 4 张图片'); break; }
      if (f.size > 8 * 1024 * 1024) { toast('单张图片不能超过 8MB'); continue; }
      var preview = URL.createObjectURL(f);
      var fd = new FormData();
      fd.append('file', f);
      try {
        var res = await fetch('/api/uploads', { method: 'POST', body: fd, credentials: 'same-origin' });
        if (!res.ok) {
          var d = null;
          try { d = await res.json(); } catch (e) {}
          throw new Error((d && d.detail) || '上传失败');
        }
        var data = await res.json();
        state.images.push({ url: data.url, preview: preview });
        renderThumbs();
      } catch (e) {
        URL.revokeObjectURL(preview);
        toast(e.message);
      }
    }
  }

  function nearBottom() {
    var m = el('messages');
    return m.scrollHeight - m.scrollTop - m.clientHeight < 100;
  }

  function updateScrollButton() {
    var box = el('messages');
    if (!box) return;
    var hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 300;
    el('scrollBottom').hidden = hidden;
  }

  function scrollToBottom(force) {
    var m = el('messages');
    if (force || nearBottom()) m.scrollTop = m.scrollHeight;
  }

  function setStreaming(on) {
    state.streaming = on;
    el('send').hidden = on;
    el('stop').hidden = !on;
  }

  function stopStreaming() {
    if (state.controller) state.controller.abort();
  }

  async function sendMessage() {
    if (state.streaming) return;
    var input = el('input');
    var text = input.value.trim();
    var images = state.images.slice();
    if (!text && !images.length) return;

    var box = el('messages');
    var empty = el('emptyState');
    if (empty) empty.remove();
    box.appendChild(messageNode('user', text, images.map(function (i) { return i.preview; }), ''));
    input.value = '';
    autoGrow();
    state.images = [];
    renderThumbs();

    var useWeb = !!(el('webSearch') && el('webSearch').checked);
    var useAgent = !!(el('agentMode') && el('agentMode').checked);
    var assistant = document.createElement('div');
    assistant.className = 'msg assistant';
    assistant.innerHTML = '<div class="who"><span class="dot"></span>Inkling 2 Mini · Uncensored AD</div>' +
      '<div class="steps"></div>' +
      '<div class="bubble">' + (useAgent
        ? '<div class="searching">智能体规划中…</div>'
        : useWeb
          ? '<div class="searching">正在检索网页…</div>'
          : '<div class="typing"><i></i><i></i><i></i></div>') + '</div>';
    var stepsBox = assistant.querySelector('.steps');
    var sourcesBar = document.createElement('div');
    sourcesBar.className = 'sources';
    assistant.appendChild(sourcesBar);
    var ctxNote = document.createElement('div');
    ctxNote.className = 'ctxnote';
    assistant.appendChild(ctxNote);
    box.appendChild(assistant);
    scrollToBottom(true);

    var bubble = assistant.querySelector('.bubble');
    var content = '';
    var reasoning = '';
    var thinkPre = null;
    var thinkDet = null;
    var thread = null;

    function ensureThink() {
      if (thinkDet) return;
      thinkDet = document.createElement('details');
      thinkDet.className = 'think';
      var sum = document.createElement('summary');
      sum.textContent = '思考中…';
      thinkPre = document.createElement('pre');
      thinkDet.appendChild(sum);
      thinkDet.appendChild(thinkPre);
      assistant.insertBefore(thinkDet, bubble);
    }

    function paint() {
      if (!thread) {
        thread = window.requestAnimationFrame(function () {
          thread = null;
          if (reasoning && thinkPre) thinkPre.textContent = reasoning;
          bubble.innerHTML = '<div class="md">' + renderMarkdown(content) + '</div>';
          scrollToBottom(false);
        });
      }
    }

    setStreaming(true);
    state.controller = new AbortController();
    var payload = {
      conversation_id: state.convId,
      content: text,
      images: images.map(function (i) { return i.url; }),
      temperature: 0.7,
      max_tokens: 1600,
      thinking: el('thinking').checked,
      web: useWeb
    };

    try {
      var endpoint = useAgent ? '/api/agent' : '/api/chat';
      var res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
        signal: state.controller.signal
      });
      if (!res.ok) {
        var errData = null;
        try { errData = await res.json(); } catch (e) {}
        throw new Error((errData && errData.detail) || ('请求失败 (' + res.status + ')'));
      }
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          var raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          var line = null;
          var parts = raw.split('\n');
          for (var k = 0; k < parts.length; k++) {
            if (parts[k].indexOf('data:') === 0) { line = parts[k].slice(5).trim(); break; }
          }
          if (!line) continue;
          var evt = null;
          try { evt = JSON.parse(line); } catch (e) { continue; }
          if (evt.type === 'start') {
            if (!state.convId && evt.conversation_id) state.convId = evt.conversation_id;
          } else if (evt.type === 'sources') {
            sourcesBar.innerHTML = '';
            (evt.items || []).forEach(function (s, index) {
              var a = document.createElement('a');
              a.href = s.url;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              a.title = s.title || s.url;
              a.innerHTML = '<b>' + (index + 1) + '</b>' + escapeHtml(s.title || s.domain || s.url);
              sourcesBar.appendChild(a);
            });
            scrollToBottom(false);
          } else if (evt.type === 'step') {
            var row = document.createElement('div');
            row.className = 'agent-step';
            var argText = '';
            try { argText = JSON.stringify(evt.args || {}); } catch (e) { argText = ''; }
            row.innerHTML = '<span class="n">' + evt.n + '</span><span>' + escapeHtml(evt.action) + '</span>' +
              '<span class="st">' + escapeHtml(argText.slice(0, 90)) + '</span>';
            stepsBox.appendChild(row);
            stepsBox.dataset.last = String(evt.n);
            pushTrace('tool', evt.action, argText.slice(0, 120));
            scrollToBottom(false);
          } else if (evt.type === 'approval') {
            var arow = document.createElement('div');
            arow.className = 'agent-step approval';
            arow.innerHTML = '<span class="n">!</span><span>需要确认：' + escapeHtml(evt.tool) + '</span>' +
              '<span class="st">' + escapeHtml(JSON.stringify(evt.args || {}).slice(0, 120)) + '</span>';
            var acts = document.createElement('span');
            acts.className = 'approval-actions';
            var decide = function (decision, btn) {
              return async function () {
                btn.disabled = true;
                try {
                  await fetch('/api/approvals/' + evt.id, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ decision: decision }),
                    credentials: 'same-origin'
                  });
                } catch (e) { toast('审批提交失败'); }
                acts.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
              };
            };
            var allowBtn = document.createElement('button');
            allowBtn.className = 'allow';
            allowBtn.textContent = '允许';
            allowBtn.addEventListener('click', decide('allow', allowBtn));
            var denyBtn = document.createElement('button');
            denyBtn.textContent = '拒绝';
            denyBtn.addEventListener('click', decide('deny', denyBtn));
            acts.appendChild(allowBtn);
            acts.appendChild(denyBtn);
            arow.appendChild(acts);
            stepsBox.appendChild(arow);
            scrollToBottom(false);
          } else if (evt.type === 'observation') {
            var lastRow = stepsBox.lastElementChild;
            if (lastRow) {
              var st = document.createElement('span');
              st.className = 'st';
              st.textContent = '→ ' + (evt.summary || '');
              lastRow.appendChild(st);
              if (state.trace.length) state.trace[state.trace.length - 1].detail = (evt.summary || '');
            }
          } else if (evt.type === 'context') {
            var bits = [];
            if (evt.memories) bits.push('使用 <b>' + evt.memories + '</b> 条记忆');
            if (evt.knowledge && evt.knowledge.length) bits.push('参考 <b>' + evt.knowledge.length + '</b> 篇知识');
            ctxNote.innerHTML = bits.join(' · ');
          } else if (evt.type === 'reasoning') {
            reasoning += evt.text;
            ensureThink();
            paint();
          } else if (evt.type === 'delta') {
            content += evt.text;
            paint();
          } else if (evt.type === 'error') {
            throw new Error(evt.message || '模型返回错误');
          }
        }
      }
      if (thinkDet) {
        thinkDet.querySelector('summary').textContent = '思考过程（' + reasoning.length + ' 字）';
      }
      if (!content && reasoning) {
        content = '（模型只输出了思考过程，没有正文。可以关掉「深度思考」再试一次。）';
      }
      bubble.innerHTML = '<div class="md">' + renderMarkdown(content) + '</div>';
      scrollToBottom(false);
      updateScrollButton();
      updateStatus();
      await loadConversations();
      if (el('convTitle').textContent === '新对话') {
        var current = state.convs.filter(function (c) { return c.id === state.convId; })[0];
        if (current) el('convTitle').textContent = current.title;
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        bubble.innerHTML = '<div class="md">' + renderMarkdown(content || '（已停止）') + '</div>';
      } else {
        bubble.innerHTML = '<div class="md"><p style="color:#e07a7a">出错了：' + escapeHtml(e.message) + '</p></div>';
      }
    } finally {
      setStreaming(false);
      state.controller = null;
      if (el('input')) el('input').focus();
    }
  }

  /* ------------------------------------------------------------ keys */
  function fmtTime(ts) {
    if (!ts) return '从未使用';
    var d = new Date(ts * 1000);
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  async function loadKeys() {
    var box = el('keyList');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/keys');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有密钥，创建一个给本地工具用。</div>';
        return;
      }
      data.items.forEach(function (k) {
        var row = document.createElement('div');
        row.className = 'key-row' + (k.revoked ? ' is-revoked' : '');
        var name = document.createElement('span');
        name.className = 'kname';
        name.textContent = k.name;
        var pre = document.createElement('span');
        pre.className = 'kprefix';
        pre.textContent = k.prefix + '…';
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = '上次使用 ' + fmtTime(k.last_used_at) + (k.revoked ? ' · 已撤销' : '');
        row.appendChild(name); row.appendChild(pre); row.appendChild(meta);
        if (!k.revoked) {
          var btn = document.createElement('button');
          btn.textContent = '撤销';
          btn.addEventListener('click', async function () {
            try {
              await api('/api/keys/' + k.id, { method: 'DELETE' });
              toast('已撤销');
              loadKeys();
            } catch (e) { toast(e.message); }
          });
          row.appendChild(btn);
        }
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function createKey() {
    try {
      var data = await api('/api/keys', { method: 'POST', body: { name: el('keyName').value.trim() || '默认密钥' } });
      el('keyValue').textContent = data.key;
      el('keyNew').hidden = false;
      el('keyName').value = '';
      loadKeys();
      toast('密钥已创建，请复制保存');
    } catch (e) { toast(e.message); }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制'); }).catch(function () { toast('复制失败'); });
    } else {
      toast('浏览器不支持自动复制');
    }
  }

  /* ------------------------------------------------------------ docs */
  function fillDocs() {
    var base = window.location.origin + '/v1';
    el('docBase').textContent = base;
    el('docModel').textContent = 'inkling-2-mini-uncensored';
    var key = 'sk-ink-你的密钥';
    el('docCurl').textContent =
      'curl -s ' + base + '/chat/completions \\\n' +
      '  -H "Authorization: Bearer ' + key + '" \\\n' +
      '  -H "Content-Type: application/json" \\\n' +
      '  -d \'{"model":"inkling-2-mini-uncensored","messages":[{"role":"user","content":"你好"}]}\'';
    el('docPython').textContent =
      'from openai import OpenAI\n\n' +
      'client = OpenAI(\n' +
      '    base_url="' + base + '",\n' +
      '    api_key="' + key + '",\n' +
      ')\n\n' +
      'resp = client.chat.completions.create(\n' +
      '    model="inkling-2-mini-uncensored",\n' +
      '    messages=[{"role": "user", "content": "你好"}],\n' +
      ')\n' +
      'print(resp.choices[0].message.content)';
    var bs = String.fromCharCode(92);
    el('docSearch').textContent =
      'curl -s "' + base + '/search?q=phone+lanyard&n=5" ' + bs + '\n' +
      '  -H "Authorization: Bearer ' + key + '"' + '\n\n' +
      'curl -s "' + base + '/fetch?url=https%3A%2F%2Fwww.1688.com&max_chars=8000" ' + bs + '\n' +
      '  -H "Authorization: Bearer ' + key + '"';
  }


  /* ------------------------------------------------------------ memory + knowledge */
  async function loadMemories() {
    var box = el('memList');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/memories');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有记忆。随便聊几句，或手动添加一条。</div>';
        return;
      }
      data.items.forEach(function (m) {
        var row = document.createElement('div');
        row.className = 'key-row';
        var txt = document.createElement('span');
        txt.className = 'kname';
        txt.textContent = m.content;
        txt.title = m.content;
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = (m.source === 'manual' ? '手动' : '自动') + ' · ' + fmtTime(m.created_at);
        var del = document.createElement('button');
        del.textContent = '删除';
        del.addEventListener('click', async function () {
          try { await api('/api/memories/' + m.id, { method: 'DELETE' }); loadMemories(); }
          catch (e) { toast(e.message); }
        });
        row.appendChild(txt); row.appendChild(meta); row.appendChild(del);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addMemory() {
    var input = el('memInput');
    var text = input.value.trim();
    if (!text) return;
    try {
      await api('/api/memories', { method: 'POST', json: { content: text } });
      input.value = '';
      loadMemories();
      toast('已记住');
    } catch (e) { toast(e.message); }
  }

  async function loadKnowledge() {
    var box = el('kbList');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/knowledge');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">知识库是空的。贴一个链接，或粘贴文本。</div>';
        return;
      }
      data.items.forEach(function (k) {
        var row = document.createElement('div');
        row.className = 'key-row';
        var txt = document.createElement('span');
        txt.className = 'kname';
        txt.textContent = k.title;
        txt.title = k.url || k.title;
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = Math.round((k.bytes || 0) / 1000) + ' KB · 用过 ' + (k.use_count || 0) + ' 次';
        var del = document.createElement('button');
        del.textContent = '删除';
        del.addEventListener('click', async function () {
          try { await api('/api/knowledge/' + k.id, { method: 'DELETE' }); loadKnowledge(); }
          catch (e) { toast(e.message); }
        });
        row.appendChild(txt); row.appendChild(meta); row.appendChild(del);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addKbUrl() {
    var value = el('kbUrl').value.trim();
    if (!value) return;
    toast('正在抓取网页…');
    try {
      var data = await api('/api/knowledge', { method: 'POST', json: { url: value } });
      el('kbUrl').value = '';
      loadKnowledge();
      toast('已入库，' + data.chars + ' 字');
    } catch (e) { toast(e.message); }
  }

  async function addKbText() {
    var text = el('kbText').value.trim();
    if (!text) { toast('先粘贴内容'); return; }
    try {
      var data = await api('/api/knowledge', {
        method: 'POST',
        json: { text: text, title: el('kbTitle').value.trim() }
      });
      el('kbText').value = '';
      el('kbTitle').value = '';
      loadKnowledge();
      toast('已保存，' + data.chars + ' 字');
    } catch (e) { toast(e.message); }
  }


  async function runSessionSearch() {
    var q = el('searchInput').value.trim();
    var box = el('searchResults');
    if (q.length < 2) { box.innerHTML = '<div class="conv-empty">至少输入两个字</div>'; return; }
    box.innerHTML = '<div class="conv-empty">搜索中…</div>';
    try {
      var data = await api('/api/sessions/search?q=' + encodeURIComponent(q));
      box.innerHTML = '';
      if (!data.items.length) { box.innerHTML = '<div class="conv-empty">没有匹配的历史对话</div>'; return; }
      data.items.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'key-row';
        row.style.cursor = 'pointer';
        var txt = document.createElement('span');
        txt.className = 'kname';
        txt.innerHTML = escapeHtml(item.title || '对话') +
          '<br><span class="kmeta">' + escapeHtml(item.snippet || '') + '</span>';
        row.appendChild(txt);
        row.addEventListener('click', function () {
          el('searchModal').hidden = true;
          openConversation(item.conversation_id);
        });
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }


  async function loadSkills() {
    var box = el('skillList');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/skills');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有技能，写一个试试。</div>';
        return;
      }
      data.items.forEach(function (s) {
        var row = document.createElement('div');
        row.className = 'key-row';
        var txt = document.createElement('span');
        txt.className = 'kname';
        txt.textContent = s.name;
        txt.title = s.description || '';
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = s.when || '';
        var del = document.createElement('button');
        del.textContent = '删除';
        del.addEventListener('click', async function () {
          if (!confirm('删除技能「' + s.name + '」？')) return;
          try { await api('/api/skills/' + s.slug, { method: 'DELETE' }); loadSkills(); }
          catch (e) { toast(e.message); }
        });
        row.appendChild(txt); row.appendChild(meta); row.appendChild(del);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addSkill() {
    var name = el('skillName').value.trim();
    var body = el('skillBody').value.trim();
    if (name.length < 2 || body.length < 10) { toast('技能名至少 2 字、正文至少 10 字'); return; }
    try {
      await api('/api/skills', { method: 'POST', json: { name: name, when: el('skillWhen').value.trim(), body: body } });
      el('skillName').value = ''; el('skillWhen').value = ''; el('skillBody').value = '';
      loadSkills();
      toast('技能已保存');
    } catch (e) { toast(e.message); }
  }


  async function loadSubagents() {
    var box = el('subList');
    try {
      var data = await api('/api/subagents');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有子任务。</div>';
        return;
      }
      data.items.forEach(function (t) {
        var row = document.createElement('div');
        row.className = 'key-row';
        row.style.flexDirection = 'column';
        row.style.alignItems = 'stretch';
        var head = document.createElement('div');
        head.style.display = 'flex';
        head.style.gap = '8px';
        head.style.alignItems = 'center';
        var name = document.createElement('span');
        name.className = 'kname';
        name.textContent = t.prompt.slice(0, 40);
        var st = document.createElement('span');
        st.className = 'kmeta';
        st.textContent = t.status === 'running' ? '运行中…' : (t.status === 'done' ? '完成' : '失败');
        head.appendChild(name);
        head.appendChild(st);
        row.appendChild(head);
        if (t.result) {
          var det = document.createElement('details');
          det.className = 'think';
          var sum = document.createElement('summary');
          sum.textContent = '查看结论';
          var pre = document.createElement('pre');
          pre.textContent = t.result;
          det.appendChild(sum);
          det.appendChild(pre);
          row.appendChild(det);
        }
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addSubagent() {
    var prompt = el('subPrompt').value.trim();
    if (prompt.length < 4) { toast('任务描述太短'); return; }
    try {
      await api('/api/subagents', { method: 'POST', json: { prompt: prompt } });
      el('subPrompt').value = '';
      loadSubagents();
      toast('已派发');
    } catch (e) { toast(e.message); }
  }


  async function loadSchedules() {
    var box = el('schedList');
    try {
      var data = await api('/api/schedules');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有定时任务。</div>';
        return;
      }
      data.items.forEach(function (t) {
        var row = document.createElement('div');
        row.className = 'key-row';
        row.style.flexDirection = 'column';
        row.style.alignItems = 'stretch';
        var head = document.createElement('div');
        head.style.display = 'flex';
        head.style.gap = '8px';
        head.style.alignItems = 'center';
        var name = document.createElement('span');
        name.className = 'kname';
        name.textContent = t.name;
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = '每 ' + Math.round(t.interval_seconds / 60) + ' 分钟 · ' + (t.enabled ? '启用' : '暂停') +
          (t.last_status ? ' · 上次 ' + t.last_status : '');
        var toggle = document.createElement('button');
        toggle.textContent = t.enabled ? '暂停' : '启用';
        toggle.addEventListener('click', async function () {
          try { await api('/api/schedules/' + t.id, { method: 'PATCH', json: { enabled: !t.enabled } }); loadSchedules(); }
          catch (e) { toast(e.message); }
        });
        var del = document.createElement('button');
        del.textContent = '删除';
        del.addEventListener('click', async function () {
          try { await api('/api/schedules/' + t.id, { method: 'DELETE' }); loadSchedules(); }
          catch (e) { toast(e.message); }
        });
        head.appendChild(name); head.appendChild(meta); head.appendChild(toggle); head.appendChild(del);
        row.appendChild(head);
        if (t.last_result) {
          var det = document.createElement('details');
          det.className = 'think';
          var sum = document.createElement('summary');
          sum.textContent = '上次结果';
          var pre = document.createElement('pre');
          pre.textContent = t.last_result;
          det.appendChild(sum); det.appendChild(pre);
          row.appendChild(det);
        }
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addSchedule() {
    var prompt = el('schedPrompt').value.trim();
    if (prompt.length < 4) { toast('任务内容太短'); return; }
    try {
      await api('/api/schedules', { method: 'POST', json: { name: el('schedName').value.trim(), prompt: prompt, interval_minutes: Number(el('schedMin').value) || 60 } });
      el('schedName').value = ''; el('schedPrompt').value = '';
      loadSchedules();
      toast('已创建');
    } catch (e) { toast(e.message); }
  }


  async function loadPlugins() {
    var box = el('pluginList');
    box.innerHTML = '<div class="conv-empty">加载中…</div>';
    try {
      var data = await api('/api/plugins');
      box.innerHTML = '';
      if (!data.items.length) {
        box.innerHTML = '<div class="conv-empty">还没有插件。登记一个 HTTP 接口就能让智能体调用。</div>';
        return;
      }
      data.items.forEach(function (p) {
        var row = document.createElement('div');
        row.className = 'key-row';
        var txt = document.createElement('span');
        txt.className = 'kname';
        txt.textContent = p.name;
        txt.title = p.url;
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = p.method + ' · ' + (p.when || '未设触发词');
        var del = document.createElement('button');
        del.textContent = '删除';
        del.addEventListener('click', async function () {
          try { await api('/api/plugins/' + p.slug, { method: 'DELETE' }); loadPlugins(); }
          catch (e) { toast(e.message); }
        });
        row.appendChild(txt); row.appendChild(meta); row.appendChild(del);
        box.appendChild(row);
      });
    } catch (e) {
      box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>';
    }
  }

  async function addPlugin() {
    var name = el('pluginName').value.trim();
    var url = el('pluginUrl').value.trim();
    if (name.length < 2 || !/^https?:\/\//.test(url)) { toast('插件名至少 2 字，URL 需 http(s)'); return; }
    var args = {};
    var raw = el('pluginArgs').value.trim();
    if (raw) {
      try { args = JSON.parse(raw); } catch (e) { toast('参数说明不是合法 JSON'); return; }
    }
    try {
      await api('/api/plugins', {
        method: 'POST',
        json: {
          name: name, url: url, method: el('pluginMethod').value,
          when: el('pluginWhen').value.trim(), args: args, body: el('pluginBody').value.trim()
        }
      });
      el('pluginName').value = ''; el('pluginUrl').value = '';
      el('pluginWhen').value = ''; el('pluginArgs').value = ''; el('pluginBody').value = '';
      loadPlugins();
      toast('插件已保存');
    } catch (e) { toast(e.message); }
  }





  async function applyUserDefaults() {
    var data;
    try { data = await api('/api/settings'); } catch (e) { return; }
    var s = data.settings || {};
    el('webSearch').checked = !!s.default_web;
    el('agentMode').checked = !!s.default_agent;
    el('thinking').checked = s.default_thinking !== false;
    comfyThemeSync = s.comfy_theme_sync !== false;
    el('cfThemeSync').checked = comfyThemeSync;
    el('modelSel').value = s.model || 'inkling-2-mini-uncensored';
    el('approvalSel').value = s.approval_mode || 'write';
  }


  function setRail(rail) {
    if (window.innerWidth <= 900) rail = false;
    var app = document.getElementById('app');
    app.classList.toggle('rail', !!rail);
    try { localStorage.setItem('hub-sidebar', rail ? 'rail' : 'open'); } catch (e) {}
  }

  function restoreSidebar() {
    var rail = false, menu = 'open';
    try {
      rail = localStorage.getItem('hub-sidebar') === 'rail';
      menu = localStorage.getItem('hub-menu') || 'open';
    } catch (e) {}
    setRail(rail);
    if (menu === 'closed') {
      el('menuGrid').hidden = true;
      el('menuToggle').classList.add('is-closed');
    }
  }

  /* ------------------------------------------------------------ settings */
  var userSettings = null;

  function switchTab(root, name) {
    var tabs = root.querySelectorAll('.settings-tabs .tab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-tab') === name);
    var panes = root.querySelectorAll('.settings-pane');
    for (var j = 0; j < panes.length; j++) panes[j].hidden = panes[j].getAttribute('data-pane') !== name;
  }

  async function loadPromptMemory() {
    var box = el('pmList');
    try {
      var data = await api('/api/prompt-memory');
      box.innerHTML = '';
      if (!data.items.length) { box.innerHTML = '<div class="conv-empty">还没有记录，先去生成一张图。</div>'; return; }
      data.items.slice(0, 6).forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'key-row';
        var name = document.createElement('span');
        name.className = 'kname';
        name.textContent = item.original;
        name.title = item.enhanced;
        var meta = document.createElement('span');
        meta.className = 'kmeta';
        meta.textContent = (item.kind === 'video' ? '视频' : '图片') + ' · 用过 ' + item.uses + ' 次';
        row.appendChild(name); row.appendChild(meta);
        box.appendChild(row);
      });
    } catch (e) { box.innerHTML = '<div class="conv-empty">' + escapeHtml(e.message) + '</div>'; }
  }

  async function openSettings() {
    try {
      var data = await api('/api/settings');
      userSettings = data.settings;
    } catch (e) { userSettings = null; }
    el('setEmail').textContent = state.user ? state.user.email : '';
    el('setCreated').textContent = (state.user && state.user.created_at) ? new Date(state.user.created_at * 1000).toLocaleDateString() : '—';
    if (userSettings) {
      el('setWeb').checked = !!userSettings.default_web;
      el('setAgent').checked = !!userSettings.default_agent;
      el('setThinking').checked = !!userSettings.default_thinking;
      el('setComfyOn').checked = !!userSettings.comfy_default_on;
      el('setExamples').value = String(userSettings.prompt_examples || 0);
      el('cfThemeSync').checked = userSettings.comfy_theme_sync !== false;
      el('modelSel').value = userSettings.model || 'inkling-2-mini-uncensored';
      el('approvalSel').value = userSettings.approval_mode || 'write';
    }
    var saved = null;
    try { saved = localStorage.getItem('hub-theme-mode'); } catch (e) {}
    el('setTheme').value = saved || 'system';
    switchTab(el('settingsModal'), 'account');
    el('settingsModal').hidden = false;
    loadPromptMemory();
  }

  async function patchSettings(patch) {
    try {
      var data = await api('/api/settings', { method: 'PATCH', json: patch });
      userSettings = data.settings;
      toast('已保存');
    } catch (e) { toast(e.message); }
  }

  function applyThemeChoice(mode) {
    try { localStorage.setItem('hub-theme-mode', mode); } catch (e) {}
    if (mode === 'system') {
      var sys = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      applyTheme(sys);
    } else {
      applyTheme(mode);
    }
  }

  /* ------------------------------------------------------------ comfy config */
  var comfyCfg = null;

  async function loadComfyConfig() {
    try {
      var data = await api('/api/comfy/config');
      comfyCfg = data.config;
      renderComfyConfig();
    } catch (e) { /* 未登录时忽略 */ }
  }

  function renderComfyConfig() {
    if (!comfyCfg || !el('comfyOn')) return;
    el('comfyOn').checked = !!comfyCfg.enabled;
    el('comfyStyle').value = comfyCfg.style;
    el('comfySize').value = comfyCfg.width + 'x' + comfyCfg.height;
    el('comfySteps').value = comfyCfg.steps;
    el('comfyStepsVal').textContent = comfyCfg.steps;
    el('comfyEnhance').checked = !!comfyCfg.enhance;
    var wrap = el('comfyGear') && el('comfyGear').closest('.composer-meta');
    if (wrap) wrap.querySelector('.comfy-toggle').classList.toggle('is-off', !comfyCfg.enabled);
  }

  async function patchComfy(patch) {
    try {
      var data = await api('/api/comfy/config', { method: 'PATCH', json: patch });
      comfyCfg = data.config;
      renderComfyConfig();
    } catch (e) { toast(e.message); }
  }

  function comfySummary() {
    if (!comfyCfg) return '';
    var styles = { product: '电商产品', lifestyle: '生活场景', cinematic: '电影感', minimal: '极简', poster: '海报' };
    return (styles[comfyCfg.style] || comfyCfg.style) + ' · ' + comfyCfg.width + '×' + comfyCfg.height
      + ' · ' + comfyCfg.steps + ' 步' + (comfyCfg.enhance ? ' · 提示词优化' : '');
  }

  /* ------------------------------------------------------------ theme */
  var THEME_KEY = 'hub-theme';

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  var comfyThemeSync = true;

  function syncComfyTheme(mode) {
    if (!comfyThemeSync) return;
    try {
      fetch('/api/comfy/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ theme: mode })
      }).catch(function () {});
    } catch (e) {}
  }

  function applyTheme(mode) {
    document.documentElement.setAttribute('data-theme', mode);
    try { localStorage.setItem(THEME_KEY, mode); } catch (e) {}
    var icon = mode === 'dark' ? '☾' : '☀';
    var label = mode === 'dark' ? '切换到浅色' : '切换到深色';
    ['themeToggle', 'themeToggleAuth'].forEach(function (id) {
      var btn = el(id);
      if (btn) { btn.textContent = icon; btn.title = label; }
    });
    if (!el('auth') || el('auth').hidden) {
      syncComfyTheme(mode);
      if (typeof comfyFrameLoaded !== 'undefined' && comfyFrameLoaded && el('comfyFrame')) {
        el('comfyFrame').src = comfyUiUrl();
      }
    }
  }

  function toggleTheme() {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  }

  /* ------------------------------------------------------------ app */
  function showAuth() {
    if (el('themeToggleAuth')) el('themeToggleAuth').hidden = false;
    state.user = null;
    el('app').hidden = true;
    el('auth').hidden = false;
    setMode('login');
    checkHealth();
  }

  function enterApp() {
    el('auth').hidden = true;
    el('app').hidden = false;
    if (el('themeToggleAuth')) el('themeToggleAuth').hidden = true;
    el('userEmail').textContent = state.user.email;
    el('openSettings').textContent = (state.user.email || '?').charAt(0).toUpperCase();
    el('userEmail').title = state.user.email;
    fillDocs();
    showEmptyState();
    loadConversations();
    loadWorkspaces();
    loadComfyConfig();
    applyUserDefaults();
    restoreSidebar();
    el('input').focus();
    if (window.innerWidth > 900) el('input').focus();
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) {}
    state.user = null;
    state.convs = [];
    state.convId = null;
    showAuth();
  }

  /* ------------------------------------------------------------ bind */
  function bind() {
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function (ev) {
        setMode(ev.currentTarget.getAttribute('data-mode'));
      });
    }
    el('authForm').addEventListener('submit', submitAuth);
    el('newChat').addEventListener('click', newChat);
    el('logout').addEventListener('click', logout);
    el('composer').addEventListener('submit', function (ev) { ev.preventDefault(); sendMessage(); });
    el('stop').addEventListener('click', stopStreaming);
    el('attach').addEventListener('click', function () { el('fileInput').click(); });
    el('fileInput').addEventListener('change', function (ev) {
      addFiles(ev.target.files);
      ev.target.value = '';
    });
    el('input').addEventListener('input', autoGrow);
    el('input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        sendMessage();
      }
    });
    el('input').addEventListener('paste', function (ev) {
      var items = (ev.clipboardData && ev.clipboardData.items) || [];
      var files = [];
      for (var k = 0; k < items.length; k++) {
        if (items[k].kind === 'file' && /^image\//.test(items[k].type)) {
          var f = items[k].getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) { ev.preventDefault(); addFiles(files); }
    });
    el('messages').addEventListener('scroll', function () {});

    el('menuBtn').addEventListener('click', function () { el('sidebar').classList.add('open'); });
    el('sideClose').addEventListener('click', function () { el('sidebar').classList.remove('open'); });

    el('openSched').addEventListener('click', function () {
      el('schedModal').hidden = false;
      loadSchedules();
    });
    el('addSched').addEventListener('click', addSchedule);
    el('openSubs').addEventListener('click', function () {
      el('subsModal').hidden = false;
      loadSubagents();
      if (window.__subTimer) clearInterval(window.__subTimer);
      window.__subTimer = setInterval(function () {
        if (el('subsModal').hidden) { clearInterval(window.__subTimer); return; }
        loadSubagents();
      }, 8000);
    });
    el('addSub').addEventListener('click', addSubagent);
    var viewTabs = document.querySelectorAll('#mainTabs .mtab');
    for (var vt = 0; vt < viewTabs.length; vt++) {
      viewTabs[vt].addEventListener('click', function (ev) {
        switchView(ev.currentTarget.getAttribute('data-view'));
      });
    }
    document.addEventListener('click', function (ev) {
      var img = ev.target && ev.target.closest ? ev.target.closest('.md img, .msg.images img') : null;
      if (img && img.src && !ev.target.closest('a')) {
        ev.preventDefault();
        openDrawer('image', img.src, img.alt || '图片预览');
      }
    });
    el('drawerClose').addEventListener('click', closeDock);
    el('drawerToggle').addEventListener('click', function () {
      if (el('drawer').hidden) {
        el('drawer').hidden = false;
        document.getElementById('app').classList.add('dock-open');
        showDockEmpty();
      }
      else closeDock();
    });
    (function initDockWidth() {
      var saved = null;
      try { saved = localStorage.getItem('hub-dock-w'); } catch (e) {}
      if (saved) setDockWidth(parseInt(saved, 10));
    })();
    (function initDockResize() {
      var handle = el('dockResize');
      if (!handle) return;
      var dragging = false;
      handle.addEventListener('mousedown', function (ev) {
        dragging = true;
        handle.classList.add('is-dragging');
        ev.preventDefault();
      });
      window.addEventListener('mousemove', function (ev) {
        if (!dragging) return;
        setDockWidth(window.innerWidth - ev.clientX);
      });
      window.addEventListener('mouseup', function () {
        if (!dragging) return;
        dragging = false;
        handle.classList.remove('is-dragging');
      });
    })();
    var dtabs = document.querySelectorAll('.dtab');
    for (var dt = 0; dt < dtabs.length; dt++) {
      dtabs[dt].addEventListener('click', function (ev) { switchDrawerTab(ev.currentTarget.getAttribute('data-dtab')); });
    }
    el('drawerGo').addEventListener('click', function () {
      var u = el('drawerUrl').value.trim();
      if (!u) return;
      if (!/^https?:\/\//.test(u)) u = 'https://' + u;
      el('drawerFrame').src = u;
      el('drawerOpen').hidden = false;
      el('drawerOpen').href = u;
    });
    el('addWorkspace').addEventListener('click', createWorkspace);
    el('drawerSave').addEventListener('click', async function () {
      var u = el('drawerUrl').value.trim();
      if (!u) return toast('先填一个网址');
      if (!/^https?:\/\//.test(u)) u = 'https://' + u;
      var btn = el('drawerSave');
      btn.disabled = true;
      btn.textContent = '抓取中…';
      try {
        var data = await api('/api/knowledge', { method: 'POST', body: { url: u } });
        toast('已入库：' + data.title + '（' + data.chars + ' 字）');
        switchDrawerTab('kb');
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '存入知识库';
      }
    });
    el('modelSel').addEventListener('change', function () { patchSettings({ model: el('modelSel').value }); });
    el('approvalSel').addEventListener('change', function () { patchSettings({ approval_mode: el('approvalSel').value }); });
    el('openComfy').addEventListener('click', openComfyView);
    el('comfyBack').addEventListener('click', function () { switchView('chat'); });
    el('comfyReload').addEventListener('click', function () { el('comfyFrame').src = comfyUiUrl(); });
    el('cfStyle').addEventListener('change', function () { patchComfy({ style: el('cfStyle').value }).then(syncComfySide); });
    el('cfSize').addEventListener('change', function () {
      var parts = el('cfSize').value.split('x');
      patchComfy({ width: parseInt(parts[0], 10), height: parseInt(parts[1], 10) }).then(syncComfySide);
    });
    el('cfSteps').addEventListener('input', function () { el('cfStepsVal').textContent = el('cfSteps').value; });
    el('cfSteps').addEventListener('change', function () { patchComfy({ steps: parseInt(el('cfSteps').value, 10) }).then(syncComfySide); });
    el('cfEnhance').addEventListener('change', function () { patchComfy({ enhance: el('cfEnhance').checked }); });
    el('cfThemeSync').addEventListener('change', function () {
      comfyThemeSync = el('cfThemeSync').checked;
      patchSettings({ comfy_theme_sync: comfyThemeSync });
      if (comfyThemeSync) syncComfyTheme(currentTheme());
    });
    el('cfToChat').addEventListener('click', function () {
      var text = el('cfPrompt').value.trim();
      if (!text) return toast('先写一段提示词');
      el('input').value = text;
      if (el('agentMode')) el('agentMode').checked = true;
      switchView('chat');
      autoGrow();
      el('input').focus();
    });
    el('cfCopy').addEventListener('click', function () { copyText(el('cfPrompt').value); });
    el('cfQueue').addEventListener('click', queueToComfy);
    el('cfRefreshGen').addEventListener('click', loadGenerations);
    el('sideCollapse').addEventListener('click', function () { setRail(true); });
    el('brandBtn').addEventListener('click', function () { setRail(!document.getElementById('app').classList.contains('rail')); });
    el('menuToggle').addEventListener('click', function () {
      var grid = el('menuGrid');
      if (document.getElementById('app').classList.contains('rail')) { setRail(false); return; }
      grid.hidden = !grid.hidden;
      el('menuToggle').classList.toggle('is-closed', grid.hidden);
      try { localStorage.setItem('hub-menu', grid.hidden ? 'closed' : 'open'); } catch (e) {}
    });
    el('scrollBottom').addEventListener('click', function () {
      el('messages').scrollTo({ top: el('messages').scrollHeight, behavior: 'smooth' });
    });
    el('messages').addEventListener('scroll', updateScrollButton);
    var dragDepth = 0;
    document.addEventListener('dragenter', function (ev) {
      if (!ev.dataTransfer || Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') < 0) return;
      ev.preventDefault();
      dragDepth += 1;
      if (!el('app').hidden) el('dropHint').hidden = false;
    });
    document.addEventListener('dragover', function (ev) {
      if (ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') >= 0) ev.preventDefault();
    });
    document.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el('dropHint').hidden = true;
    });
    document.addEventListener('drop', function (ev) {
      dragDepth = 0;
      el('dropHint').hidden = true;
      if (!ev.dataTransfer || !ev.dataTransfer.files || !ev.dataTransfer.files.length) return;
      ev.preventDefault();
      if (el('app').hidden) return;
      addFiles(ev.dataTransfer.files);
    });
    document.addEventListener('keydown', function (ev) {
      var mod = ev.metaKey || ev.ctrlKey;
      var key = (ev.key || '').toLowerCase();
      if (mod && key === 'k') { ev.preventDefault(); openPalette(); return; }
      if (mod && ev.shiftKey && key === 'o') { ev.preventDefault(); newChat(); return; }
      if (el('palette').hidden) return;
      if (ev.key === 'Escape') { ev.preventDefault(); closePalette(); }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); movePalette(1); }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); movePalette(-1); }
      if (ev.key === 'Enter') { ev.preventDefault(); runPaletteItem(paletteState.index); }
    });
    el('paletteInput').addEventListener('input', function () { renderPalette(el('paletteInput').value); });
    el('palette').addEventListener('click', function (ev) {
      if (ev.target === el('palette')) closePalette();
    });
    el('comfyGear').addEventListener('click', function (ev) {
      ev.stopPropagation();
      var panel = el('comfyPanel');
      panel.hidden = !panel.hidden;
      if (!panel.hidden) el('comfyNote').textContent = comfyCfg && comfyCfg.enabled
        ? '当前：' + comfySummary() + '。生成时会先停 llama 腾显存，完成后再拉起来。'
        : 'ComfyUI 已关闭。打开上面的开关后，智能体就能在对话里出图 / 出视频。';
    });
    el('comfyPanelClose').addEventListener('click', function () { el('comfyPanel').hidden = true; });
    el('comfyOn').addEventListener('change', function () {
      var on = el('comfyOn').checked;
      patchComfy({ enabled: on }).then(function () {
        toast(on ? 'ComfyUI 已开启' : 'ComfyUI 已关闭');
        el('comfyNote').textContent = on ? '当前：' + comfySummary() : 'ComfyUI 已关闭。';
      });
    });
    el('comfyStyle').addEventListener('change', function () { patchComfy({ style: el('comfyStyle').value }); });
    el('comfySize').addEventListener('change', function () {
      var parts = el('comfySize').value.split('x');
      patchComfy({ width: parseInt(parts[0], 10), height: parseInt(parts[1], 10) });
    });
    el('comfySteps').addEventListener('input', function () { el('comfyStepsVal').textContent = el('comfySteps').value; });
    el('comfySteps').addEventListener('change', function () { patchComfy({ steps: parseInt(el('comfySteps').value, 10) }); });
    el('comfyEnhance').addEventListener('change', function () { patchComfy({ enhance: el('comfyEnhance').checked }); });
    document.addEventListener('click', function (ev) {
      var panel = el('comfyPanel');
      if (!panel || panel.hidden) return;
      if (!panel.contains(ev.target) && !el('comfyGear').contains(ev.target)) panel.hidden = true;
    });
    el('openSettings').addEventListener('click', openSettings);
    var setTabs = el('settingsModal').querySelectorAll('.settings-tabs .tab');
    for (var st = 0; st < setTabs.length; st++) {
      setTabs[st].addEventListener('click', function (ev) {
        switchTab(el('settingsModal'), ev.currentTarget.getAttribute('data-tab'));
      });
    }
    el('setWeb').addEventListener('change', function () { patchSettings({ default_web: el('setWeb').checked }); });
    el('setAgent').addEventListener('change', function () { patchSettings({ default_agent: el('setAgent').checked }); });
    el('setThinking').addEventListener('change', function () { patchSettings({ default_thinking: el('setThinking').checked }); });
    el('setComfyOn').addEventListener('change', function () { patchSettings({ comfy_default_on: el('setComfyOn').checked }); });
    el('setExamples').addEventListener('change', function () { patchSettings({ prompt_examples: parseInt(el('setExamples').value, 10) }); });
    el('setTheme').addEventListener('change', function () { applyThemeChoice(el('setTheme').value); });
    el('pmClear').addEventListener('click', async function () {
      if (!confirm('清空所有提示词记忆？')) return;
      try { await api('/api/prompt-memory', { method: 'DELETE' }); loadPromptMemory(); toast('已清空'); }
      catch (e) { toast(e.message); }
    });
    el('pwSave').addEventListener('click', async function () {
      var oldPw = el('pwOld').value, newPw = el('pwNew').value;
      if (newPw.length < 8) { toast('新密码至少 8 位'); return; }
      try {
        await api('/api/auth/password', { method: 'POST', json: { old: oldPw, new: newPw } });
        toast('密码已改，请重新登录');
        el('settingsModal').hidden = true;
        state.user = null;
        showAuth();
      } catch (e) { toast(e.message); }
    });
    el('exportData').addEventListener('click', async function () {
      try {
        var data = await api('/api/export');
        var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'inkling-hub-export.json';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      } catch (e) { toast(e.message); }
    });
    el('clearData').addEventListener('click', async function () {
      try {
        await api('/api/data/clear', { method: 'POST', json: { confirm: el('clearConfirm').value } });
        toast('已清空');
        el('clearConfirm').value = '';
        el('settingsModal').hidden = true;
        newChat();
        loadConversations();
      } catch (e) { toast(e.message); }
    });
    el('themeToggle').addEventListener('click', toggleTheme);
    el('themeToggleAuth').addEventListener('click', toggleTheme);
    el('openPlugins').addEventListener('click', function () {
      el('pluginsModal').hidden = false;
      loadPlugins();
    });
    el('addPlugin').addEventListener('click', addPlugin);
    el('openSkills').addEventListener('click', function () {
      el('skillsModal').hidden = false;
      loadSkills();
    });
    el('addSkill').addEventListener('click', addSkill);
    el('openSearch').addEventListener('click', function () {
      el('searchModal').hidden = false;
      el('searchResults').innerHTML = '';
      el('searchInput').focus();
    });
    el('runSearch').addEventListener('click', runSessionSearch);
    el('searchInput').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); runSessionSearch(); }
    });
    el('openMem').addEventListener('click', function () {
      el('memModal').hidden = false;
      loadMemories();
    });
    el('openKb').addEventListener('click', function () {
      el('kbModal').hidden = false;
      loadKnowledge();
    });
    el('addMem').addEventListener('click', addMemory);
    el('memInput').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); addMemory(); }
    });
    el('addKbUrl').addEventListener('click', addKbUrl);
    el('kbUrl').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); addKbUrl(); }
    });
    el('addKbText').addEventListener('click', addKbText);
    el('openKeys').addEventListener('click', function () {
      el('keysModal').hidden = false;
      el('keyNew').hidden = true;
      loadKeys();
    });
    el('openDocs').addEventListener('click', function () {
      fillDocs();
      el('docsModal').hidden = false;
    });
    var closes = document.querySelectorAll('[data-close]');
    for (var j = 0; j < closes.length; j++) {
      closes[j].addEventListener('click', function (ev) {
        var id = ev.currentTarget.getAttribute('data-close');
        el(id).hidden = true;
      });
    }
    var modals = document.querySelectorAll('.modal');
    for (var m = 0; m < modals.length; m++) {
      modals[m].addEventListener('click', function (ev) {
        if (ev.target === ev.currentTarget) ev.currentTarget.hidden = true;
      });
    }
    el('createKey').addEventListener('click', createKey);
    el('copyKey').addEventListener('click', function () { copyText(el('keyValue').textContent); });
    var copyBtns = document.querySelectorAll('[data-copy]');
    for (var c = 0; c < copyBtns.length; c++) {
      copyBtns[c].addEventListener('click', function (ev) {
        var id = ev.currentTarget.getAttribute('data-copy');
        copyText(el(id).textContent);
      });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        el('keysModal').hidden = true;
        el('docsModal').hidden = true;
        el('memModal').hidden = true;
        el('kbModal').hidden = true;
        el('searchModal').hidden = true;
        el('skillsModal').hidden = true;
        el('subsModal').hidden = true;
        el('pluginsModal').hidden = true;
        el('schedModal').hidden = true;
        if (el('moreMenu')) el('moreMenu').hidden = true;
        if (el('comfyPanel')) el('comfyPanel').hidden = true;
      }
    });
  }

  async function boot() {
    bind();
    applyTheme(currentTheme());
    checkHealth();
    try {
      var me = await api('/api/auth/me');
      if (me.user) { state.user = me.user; enterApp(); return; }
    } catch (e) {}
    showAuth();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
