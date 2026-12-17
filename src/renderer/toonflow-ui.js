'use strict';

/**
 * Toonflow direct-connection page (thin surface).
 * Talks to the official local MCP server through MuseDeck's IPC bridge.
 * No exchange folders, no role cards, no task cards: just connect, list
 * projects and open/read canvases.
 */
(function initToonflowUi() {
  const root = () => document.getElementById('toonflow-root');
  const state = {
    status: null,
    busy: false,
    message: '',
    canvas: null,
    canvasFor: '',
    openedProject: '',
  };

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key === 'disabled') node.disabled = Boolean(value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function pill(label, kind) {
    return h('span', { class: `tf-pill ${kind || ''}`.trim() }, label);
  }

  function statusText(s) {
    if (!s) return '读取中…';
    if (!s.running) return '未运行';
    if (s.connected) return '已连接';
    return '端口在线，但握手失败';
  }

  function statusKind(s) {
    if (!s) return '';
    if (s.connected) return 'ok';
    if (s.running) return 'warn';
    return '';
  }

  async function refresh() {
    const api = window.musedeck;
    if (!api || !api.toonflowStatus) return;
    try {
      state.status = await api.toonflowStatus();
    } catch (err) {
      state.message = err && err.message ? err.message : String(err);
    }
    render();
  }

  async function connect() {
    if (state.busy) return;
    const api = window.musedeck;
    if (!api || !api.toonflowConnect) return;
    state.busy = true;
    state.message = '正在连接 Toonflow（若未运行会自动启动，最多等待 30 秒）…';
    render();
    try {
      const s = await api.toonflowConnect();
      state.status = s;
      state.message = s.pageConnected
        ? '已通过本地 MCP 直连 Toonflow。'
        : '已通过本地 MCP 直连 Toonflow（页面尚未进入项目；打开一个项目后即可操作画布）。';
    } catch (err) {
      state.message = `连接失败：${err && err.message ? err.message : String(err)}`;
      try { state.status = await api.toonflowStatus(); } catch { /* keep previous */ }
    } finally {
      state.busy = false;
      render();
    }
  }

  async function openProject(directory, withCanvas) {
    const api = window.musedeck;
    if (!api || !api.toonflowOpenProject || state.busy) return;
    state.busy = true;
    state.message = withCanvas ? '正在读取画布…' : '正在 Toonflow 中打开项目…';
    render();
    try {
      const s = await api.toonflowOpenProject(directory);
      state.status = s;
      state.openedProject = directory;
      if (withCanvas) {
        const canvas = await api.toonflowCanvas(directory, s.canvasId || '');
        state.canvas = canvas;
        state.canvasFor = directory;
        state.message = `已读取画布 ${canvas.canvasId || '（无）'}：${canvas.nodeCount} 个节点 / ${canvas.edgeCount} 条连线。`;
      } else {
        state.message = `已在 Toonflow 中打开：${directory}`;
      }
    } catch (err) {
      state.message = `操作失败：${err && err.message ? err.message : String(err)}`;
    } finally {
      state.busy = false;
      render();
    }
  }

  async function refreshCanvas(directory) {
    const api = window.musedeck;
    if (!api || !api.toonflowCanvas || state.busy) return;
    state.busy = true;
    state.message = '正在读取画布…';
    render();
    try {
      const canvas = await api.toonflowCanvas(directory, (state.status && state.status.canvasId) || '');
      state.canvas = canvas;
      state.canvasFor = directory;
      state.message = `已读取画布 ${canvas.canvasId || '（无）'}：${canvas.nodeCount} 个节点 / ${canvas.edgeCount} 条连线。`;
    } catch (err) {
      state.message = `读取画布失败：${err && err.message ? err.message : String(err)}`;
    } finally {
      state.busy = false;
      render();
    }
  }

  function render() {
    const host = root();
    if (!host) return;
    const s = state.status;
    const cards = [];

    // Header
    cards.push(h('div', { class: 'main-head tf-head' },
      h('div', {},
        h('div', { class: 't' }, 'Toonflow 直连'),
        h('div', { class: 's' }, '通过 Toonflow 官方本地 MCP 直接操作项目与画布，不需要中转文件夹'),
      ),
      h('div', { class: 'tf-head-actions' },
        h('button', { class: 'btn primary', type: 'button', disabled: state.busy, onclick: connect }, state.busy ? '连接中…' : '连接 Toonflow'),
        h('button', { class: 'btn ghost', type: 'button', disabled: state.busy, onclick: refresh }, '刷新状态'),
      ),
    ));

    // Status card
    const rows = [];
    rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '状态'), h('span', { class: 'tf-val' },
      pill(statusText(s), statusKind(s)),
      s && s.pageConnected ? pill('页面已连接', 'ok') : (s && s.running ? pill('页面未进入项目', 'warn') : null),
    )));
    if (s) {
      rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, 'MCP 地址'), h('span', { class: 'tf-val mono' }, s.url || '—')));
      rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '访问凭证'), h('span', { class: 'tf-val' }, s.tokenPresent ? '已从本机配置读取' : '未找到（请在 Toonflow 设置 → MCP 打开开关）')));
      if (s.directory) rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '当前项目'), h('span', { class: 'tf-val mono' }, s.directory)));
      if (s.canvasId) rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '当前画布'), h('span', { class: 'tf-val mono' }, s.canvasId)));
      if (s.mobileLink && s.mobileLink.enabled) {
        rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '设备互联'), h('span', { class: 'tf-val' },
          `已开启 · 端口 ${s.mobileLink.port || '—'} · 已配对 ${s.mobileLink.devices || 0} 台`)));
      }
      if (s.error) rows.push(h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '错误'), h('span', { class: 'tf-val tf-err' }, s.error)));
    }
    cards.push(h('section', { class: 'tf-card' },
      h('div', { class: 'tf-card-title' }, '连接'),
      h('div', { class: 'tf-rows' }, rows),
      state.message ? h('p', { class: 'tf-msg' }, state.message) : null,
    ));

    // Projects
    const projects = (s && Array.isArray(s.projects)) ? s.projects : [];
    const projectItems = projects.map((p) => h('div', { class: 'tf-project' },
      h('div', { class: 'tf-project-info' },
        h('div', { class: 'tf-project-name' }, p.name || p.directory),
        h('div', { class: 'tf-project-dir mono' }, p.directory),
      ),
      h('div', { class: 'tf-project-actions' },
        h('button', { class: 'btn ghost small', type: 'button', disabled: state.busy || !s.connected, onclick: () => openProject(p.directory, false) }, '打开项目'),
        h('button', { class: 'btn ghost small', type: 'button', disabled: state.busy || !s.connected, onclick: () => openProject(p.directory, true) }, '读画布'),
      ),
    ));
    cards.push(h('section', { class: 'tf-card' },
      h('div', { class: 'tf-card-title' }, `项目${projects.length ? `（${projects.length}）` : ''}`),
      projectItems.length
        ? h('div', { class: 'tf-projects' }, projectItems)
        : h('p', { class: 'hint' }, s && s.connected ? 'Toonflow 中还没有最近项目。' : '连接 Toonflow 后这里会列出最近项目。'),
    ));

    // Canvas detail
    if (state.canvas && state.canvasFor) {
      const c = state.canvas;
      cards.push(h('section', { class: 'tf-card' },
        h('div', { class: 'tf-card-title' }, '画布'),
        h('div', { class: 'tf-rows' },
          h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '项目'), h('span', { class: 'tf-val mono' }, state.canvasFor)),
          h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '画布'), h('span', { class: 'tf-val mono' }, c.canvasId || '—')),
          h('div', { class: 'tf-row' }, h('span', { class: 'tf-key' }, '内容'), h('span', { class: 'tf-val' }, `${c.nodeCount} 个节点 · ${c.edgeCount} 条连线`)),
        ),
        c.nodes && c.nodes.length
          ? h('div', { class: 'tf-nodes' }, c.nodes.map((n) => h('span', { class: 'tf-node' }, `${n.label || n.id} · ${n.type || '节点'}`)))
          : h('p', { class: 'hint' }, '画布为空。'),
      ));
    }

    host.replaceChildren(h('div', { class: 'tf-page' }, cards));
  }

  window.MuseDeckToonflowUI = {
    open() {
      const host = root();
      if (host) host.replaceChildren(h('div', { class: 'tf-page' }, h('div', { class: 'main-head' }, h('div', {}, h('div', { class: 't' }, 'Toonflow 直连'), h('div', { class: 's' }, '读取中…')))));
      refresh();
    },
    refresh,
  };
})();
