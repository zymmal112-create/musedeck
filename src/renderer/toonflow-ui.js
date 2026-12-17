'use strict';

/**
 * Toonflow workbench launcher / fallback page.
 *
 * The real workbench is Toonflow's official web UI embedded inside the
 * MuseDeck main window by the main process (no second app window). This pane
 * only shows while that view is starting or when startup fails, so the user
 * never has to click through project lists or canvases manually.
 */
(function initToonflowUi() {
  const root = () => document.getElementById('toonflow-root');
  const state = {
    status: null,
    busy: false,
    error: '',
    smoke: false,
    message: '',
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
    if (state.busy) return '正在启动…';
    if (s.connected) return '已连接';
    if (s.running) return '端口在线，握手中';
    return '后台未运行';
  }

  function statusKind(s) {
    if (!s) return '';
    if (s.connected) return 'ok';
    if (s.running) return 'warn';
    return '';
  }

  async function refreshStatus() {
    const api = window.musedeck;
    if (!api || !api.toonflowStatus) return;
    try {
      state.status = await api.toonflowStatus();
    } catch (err) {
      state.message = err && err.message ? err.message : String(err);
    }
    render();
  }

  async function open() {
    if (state.busy) return;
    const api = window.musedeck;
    if (!api || !api.toonflowOpenWorkspace) return;
    state.busy = true;
    state.error = '';
    state.smoke = false;
    state.message = '正在启动 Toonflow 并进入项目画布…';
    render();
    try {
      const result = await api.toonflowOpenWorkspace();
      if (result && result.smoke) {
        state.smoke = true;
        state.message = '冒烟测试模式：已跳过启动 Toonflow 工作台。';
      } else if (result && result.external) {
        state.message = '当前为多窗口模式，已在系统浏览器打开 Toonflow 工作台。';
      } else {
        state.message = result && result.directory
          ? '已直接进入 Toonflow 项目画布。'
          : 'Toonflow 工作台已嵌入当前窗口。';
      }
    } catch (err) {
      state.error = err && err.message ? err.message : String(err);
      state.message = '';
    } finally {
      state.busy = false;
      await refreshStatus();
    }
  }

  function showError(message) {
    state.error = message || 'Toonflow 工作台加载失败';
    state.message = '';
    refreshStatus();
  }

  function render() {
    const host = root();
    if (!host) return;
    const s = state.status;
    const rows = [];
    rows.push(h('div', { class: 'tf-row' },
      h('span', { class: 'tf-key' }, '状态'),
      h('span', { class: 'tf-val' },
        pill(statusText(s), statusKind(s)),
        state.smoke ? pill('冒烟跳过', 'warn') : null,
        s && s.pageConnected ? pill('工作台已连接', 'ok') : null)));
    if (s && s.mobileLink && s.mobileLink.enabled) {
      rows.push(h('div', { class: 'tf-row' },
        h('span', { class: 'tf-key' }, '后台宿主'),
        h('span', { class: 'tf-val' }, 'Toonflow 在本机后台运行，窗口自动隐藏')));
    }
    if (state.error) {
      rows.push(h('div', { class: 'tf-row' },
        h('span', { class: 'tf-key' }, '问题'),
        h('span', { class: 'tf-val tf-err' }, state.error)));
    }
    if (s && s.error && !state.error) {
      rows.push(h('div', { class: 'tf-row' },
        h('span', { class: 'tf-key' }, '提示'),
        h('span', { class: 'tf-val tf-err' }, s.error)));
    }

    const card = h('section', { class: 'tf-card' },
      h('div', { class: 'tf-card-title' }, 'Toonflow 工作台'),
      h('div', { class: 'tf-rows' }, rows),
      state.message ? h('p', { class: 'tf-msg' }, state.message) : null,
      h('div', { class: 'tf-actions' },
        h('button', {
          class: 'btn primary',
          type: 'button',
          disabled: state.busy,
          onclick: () => open(),
        }, state.busy ? '正在打开…' : '连接 Toonflow'),
        h('button', {
          class: 'btn ghost',
          type: 'button',
          disabled: state.busy,
          onclick: () => refreshStatus(),
        }, '刷新状态')));

    host.replaceChildren(h('div', { class: 'tf-page' },
      h('div', { class: 'main-head tf-head' },
        h('div', {},
          h('div', { class: 't' }, 'Toonflow 画布工作台'),
          h('div', { class: 's' }, '内嵌在 MuseDeck 当前窗口，直接进入项目画布；Muse 自动驱动项目、画布、节点与媒体，不弹独立应用。'))),
      card));
  }

  window.MuseDeckToonflowUI = {
    open,
    refresh: refreshStatus,
    showError,
  };
})();
