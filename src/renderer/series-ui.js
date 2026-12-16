'use strict';

// Full-series (全系列) thin control plane UI. Kept in its own file so the
// existing dashboard / chat / skills UI in app.js stays untouched apart from
// the navigation hook. All project data is read through MuseDeck IPC; the
// renderer never touches the filesystem directly.
(function initSeriesUi() {
  const api = window.musedeck;
  if (!api) return;

  const state = {
    catalog: null,
    list: [],
    selectedId: null,
    pendingDir: '',
    addTrack: 'motion_comic',
    addGroup: '',
    taskDraft: {
      roleKey: 'writer',
      task: '',
      extra: '',
      lockedAnchors: '',
      secondaryAnchors: '',
      handoff: '',
      memberName: '',
      compact: false,
    },
    taskCard: null,
    gateDraft: {},
    inboxDraft: { name: '', content: '' },
    attachDraft: {},
    reviewDraft: { shotId: '', verdict: 'pass', roleKey: 'review', note: '' },
    loaded: false,
    loading: false,
  };

  function toast(kind, message) {
    const toasts = document.getElementById('toasts');
    if (!toasts) return;
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    const msg = document.createElement('div');
    msg.className = 'toast-msg';
    msg.textContent = message;
    node.append(msg);
    toasts.append(node);
    while (toasts.children.length > 4) toasts.firstElementChild.remove();
    requestAnimationFrame(() => node.classList.add('show'));
    setTimeout(() => {
      node.classList.remove('show');
      setTimeout(() => node.remove(), 260);
    }, 4600);
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key === 'checked') node.checked = Boolean(value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    const append = (item) => {
      if (item === undefined || item === null || item === false) return;
      if (Array.isArray(item)) item.forEach(append);
      else if (item instanceof Node) node.append(item);
      else node.append(document.createTextNode(String(item)));
    };
    children.forEach(append);
    return node;
  }

  const icon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  };

  function field(label, control, hint) {
    return h('label', { class: 'series-field' },
      h('span', { class: 'series-field-label', text: label }),
      control,
      hint ? h('span', { class: 'hint', text: hint }) : null);
  }

  function selectEl(value, options, onChange, props) {
    const select = h('select', { ...(props || {}) },
      ...options.map((opt) => h('option', { value: opt.value, text: opt.label })));
    select.value = options.some((opt) => opt.value === value) ? value : (options[0] ? options[0].value : '');
    if (onChange) select.addEventListener('change', () => onChange(select.value));
    return select;
  }

  function formatBytes(size) {
    if (!Number.isFinite(size)) return '';
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(2)} MB`;
  }

  function currentSeries() {
    return state.list.find((item) => item.entry.id === state.selectedId) || null;
  }

  function currentTrack(series) {
    if (!series || !state.catalog) return null;
    return state.catalog.tracks.find((track) => track.id === series.entry.trackId) || null;
  }

  function currentEpisodeInfo(series) {
    if (!series || !series.project) return null;
    const ep = series.entry.activeEpisode || (series.project.episodes[0] && series.project.episodes[0].episode) || '';
    return series.project.episodes.find((item) => item.episode === ep) || null;
  }

  async function guard(fn, okMessage) {
    try {
      const result = await fn();
      if (okMessage) toast('success', okMessage);
      return result;
    } catch (err) {
      toast('error', err && err.message ? err.message : '操作失败');
      return null;
    }
  }

  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    try {
      state.list = await api.seriesList();
      if (!state.list.some((item) => item.entry.id === state.selectedId)) {
        state.selectedId = state.list.length ? state.list[0].entry.id : null;
      }
    } catch (err) {
      toast('error', `加载系列失败：${err.message}`);
    } finally {
      state.loading = false;
    }
    render();
  }

  async function open() {
    const root = document.getElementById('series-root');
    if (!root) return;
    if (!state.catalog) {
      try {
        state.catalog = await api.seriesCatalog();
      } catch (err) {
        root.replaceChildren(h('div', { class: 'series-empty', text: `无法加载片型/岗位卡：${err.message}` }));
        return;
      }
    }
    state.loaded = true;
    await refresh();
  }

  function renderSidebar() {
    const tracks = state.catalog.tracks;
    const listNode = h('div', { class: 'series-list' },
      state.list.length
        ? state.list.map((item) => {
          const entry = item.entry;
          const track = state.catalog.tracks.find((t) => t.id === entry.trackId);
          return h('button', {
            type: 'button',
            class: `series-list-item${entry.id === state.selectedId ? ' active' : ''}`,
            onclick: () => {
              state.selectedId = entry.id;
              state.taskCard = null;
              state.gateDraft = {};
              render();
            },
          },
          h('div', { class: 'series-list-title', text: entry.title }),
          h('div', { class: 'series-list-meta', text: `${track ? track.name : entry.trackId} · ${entry.activeEpisode || '未选集'}` }),
          item.error ? h('div', { class: 'series-list-error', text: '项目目录异常' }) : null);
        })
        : h('p', { class: 'hint', text: '还没有登记系列。先用 short-drama 的 project_tool.py 建项目，再在右侧选择目录登记。' }));

    const addBox = h('div', { class: 'series-card series-add' },
      h('div', { class: 'series-card-title', text: '登记已有 short-drama 项目' }),
      field('项目目录', h('input', {
        type: 'text',
        readonly: true,
        placeholder: '点下方按钮选择项目根目录',
        value: state.pendingDir,
      })),
      h('div', { class: 'series-row' },
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: async () => {
            const dir = await guard(() => api.pickDirectory(state.pendingDir || ''));
            if (dir) {
              state.pendingDir = dir;
              render();
            }
          },
        }, '选择项目目录'),
        h('button', {
          type: 'button',
          class: 'btn small primary',
          disabled: !state.pendingDir,
          onclick: async () => {
            const result = await guard(() => api.seriesAdd({
              projectDir: state.pendingDir,
              trackId: state.addTrack,
            }));
            if (result) {
              state.pendingDir = '';
              state.selectedId = result.entry.id;
              toast('success', `已登记：${result.entry.title}`);
              await refresh();
            }
          },
        }, '登记系列')),
      field('片型', selectEl(state.addTrack, tracks.map((t) => ({ value: t.id, label: `${t.name}（${t.status}）` })), (value) => {
        state.addTrack = value;
      })),
      h('p', { class: 'hint', text: '只读取现有目录与 short-drama.json；不会改写项目文档。' }));

    return h('div', { class: 'series-sidebar' },
      h('div', { class: 'series-sidebar-head' },
        h('h3', { text: '全系列工作台' }),
        h('p', { class: 'hint', text: '控制面：片型卡 / 岗位卡 / 人工派工 / 闸门审片 / exchange 文件桥。' })),
      h('div', { class: 'series-card series-tools' },
        h('div', { class: 'series-card-title', text: '生产面：Toonflow' }),
        h('div', { class: 'series-row' },
          h('button', {
            type: 'button',
            class: 'btn small primary',
            onclick: async () => {
              const result = await guard(() => api.seriesOpenToonflow());
              if (result) toast('success', '已启动/打开 Toonflow');
            },
          }, '打开 Toonflow'),
          h('button', {
            type: 'button',
            class: 'btn small ghost',
            onclick: async () => {
              const picked = await guard(() => api.seriesPickToonflow());
              if (picked) {
                await guard(() => api.updateSettings({ toonflowPath: picked }));
                toast('success', '已保存 Toonflow 启动路径');
              }
            },
          }, '设置路径'))),
      addBox,
      h('div', { class: 'series-card-title series-list-head', text: `已登记系列（${state.list.length}）` }),
      listNode);
  }

  function renderHeader(series) {
    const tracks = state.catalog.tracks;
    const project = series.project;
    const episodes = project ? project.episodes.map((ep) => ep.episode) : [];
    return h('div', { class: 'series-detail-head' },
      h('div', { class: 'series-detail-title' },
        h('div', { class: 't', text: series.entry.title }),
        h('div', { class: 's', text: `${series.entry.id} · ${series.entry.projectDir}` })),
      h('div', { class: 'series-detail-actions' },
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: async () => { await guard(() => api.seriesOpenProject(series.entry.id)); },
        }, '打开项目目录'),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: () => refresh(),
        }, '刷新'),
        h('button', {
          type: 'button',
          class: 'btn small danger ghost',
          onclick: async () => {
            if (!window.confirm(`移除系列登记「${series.entry.title}」？\n只移除索引，不删除项目文件。`)) return;
            const result = await guard(() => api.seriesRemove(series.entry.id));
            if (result) {
              state.selectedId = null;
              await refresh();
            }
          },
        }, '移除登记')),
      h('div', { class: 'series-header-fields' },
        field('片型', selectEl(series.entry.trackId, tracks.map((t) => ({ value: t.id, label: `${t.name}（${t.id}）` })), async (value) => {
          await guard(() => api.seriesUpdate({ id: series.entry.id, patch: { trackId: value } }), '片型已更新');
          await refresh();
        })),
        field('当前分集', selectEl(series.entry.activeEpisode || '', episodes.map((ep) => ({ value: ep, label: ep })), async (value) => {
          await guard(() => api.seriesUpdate({ id: series.entry.id, patch: { activeEpisode: value } }), '当前分集已更新');
          state.taskCard = null;
          await refresh();
        }), episodes.length ? null : '项目里没有 剧集/EPxxx 目录'),
        series.error ? h('div', { class: 'series-alert', text: `项目目录不可用：${series.error}` }) : null));
  }

  function renderOverview(series) {
    const project = series.project;
    if (!project) return h('div', { class: 'series-alert', text: `无法读取项目：${series.error}` });
    const cards = [];
    if (project.sidecarError) {
      cards.push(h('div', { class: 'series-alert', text: `sidecar 异常：${project.sidecarError}。已禁止写入以避免覆盖人工数据，请手动修复或移走 .musedeck/state.json。` }));
    }
    cards.push(h('div', { class: 'series-card' },
      h('div', { class: 'series-card-title', text: '项目只读投影' }),
      h('div', { class: 'series-kv' },
        h('span', { text: '格式' }), h('span', { text: `${project.format.aspectRatio || '未填'} · 目标 ${project.format.targetSeconds || '未填'} 秒/集 · 计划 ${project.format.episodeCount || '未填'} 集` }),
        h('span', { text: '分集' }), h('span', { text: project.episodes.length ? project.episodes.map((ep) => `${ep.episode}（${ep.docs['剧本.md'] && ep.docs['剧本.md'].exists ? '有剧本' : '无剧本'} · ${ep.shots.length} 镜）`).join('；') : '暂无 剧集/EPxxx 目录' })),
      h('p', { class: 'hint', text: '分镜.md 中的 SHOT-xxx 与视觉设定/提示词中的 CHR-/SCN-/PROP-/VOICE-/IMG-/MOTION- 会被识别为可挂接 ID；没有稳定 ID 的内容不会被猜测。' })));

    const roleBox = h('div', { class: 'series-card' },
      h('div', { class: 'series-card-head' },
        h('div', { class: 'series-card-title', text: '片型卡与岗位卡' }),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: async () => {
            const result = await guard(() => api.seriesInstallRoles({ all: true }));
            if (result) {
              const skipped = result.skipped ? result.skipped.length : 0;
              toast(result.installed.length ? 'success' : 'info', `已安装 ${result.installed.length} 张岗位卡${skipped ? `，已存在 ${skipped} 张` : ''}（技能库「全系列」分组）`);
            }
          },
        }, '安装全部岗位卡到技能库')),
      h('div', { class: 'series-track-card' },
        h('strong', { text: `${currentTrack(series) ? currentTrack(series).name : series.entry.trackId}` }),
        h('p', { text: currentTrack(series) ? currentTrack(series).detail : '' })),
      h('div', { class: 'series-role-grid' },
        ...state.catalog.roles.map((role) => h('details', { class: 'series-role' },
          h('summary', {},
            h('span', { class: 'series-role-name', text: role.name }),
            h('code', { class: 'series-role-key', text: role.roleKey }),
            role.optional ? h('em', { class: 'series-role-optional', text: '可选' }) : null),
          h('p', { class: 'hint', text: role.description }),
          h('pre', { class: 'series-role-content', text: role.content })))));
    cards.push(roleBox);
    return cards;
  }

  function renderGates(series) {
    const sidecar = series.project && series.project.sidecar;
    const track = currentTrack(series);
    if (!track) return h('p', { class: 'hint', text: '未知片型，无法显示闸门。' });
    const gates = sidecar && sidecar.gates ? sidecar.gates : {};
    const rows = track.gates.map((gate) => {
      const entry = gates[gate] || { status: 'pending', note: '' };
      const draft = state.gateDraft[gate] || { status: entry.status, note: entry.note || '' };
      state.gateDraft[gate] = draft;
      const statusLabel = { pending: '待定', approved: '通过', changes: '退回修改' }[draft.status] || '待定';
      return h('div', { class: 'series-gate-row' },
        h('div', { class: 'series-gate-name' },
          h('strong', { text: state.catalog.gates[gate] || gate }),
          h('span', { class: `series-badge ${draft.status}`, text: statusLabel })),
        selectEl(draft.status, [
          { value: 'pending', label: '待定' },
          { value: 'approved', label: '通过' },
          { value: 'changes', label: '退回修改' },
        ], (value) => { draft.status = value; render(); }),
        h('input', {
          type: 'text',
          placeholder: '备注（可选）',
          value: draft.note,
          maxlength: 300,
          oninput: (event) => { draft.note = event.target.value; },
        }),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          disabled: Boolean(series.project.sidecarError),
          onclick: async () => {
            const result = await guard(() => api.seriesSetGate({
              id: series.entry.id,
              gate,
              status: draft.status,
              note: draft.note,
            }));
            if (result) {
              delete state.gateDraft[gate];
              toast('success', `闸门已更新：${state.catalog.gates[gate] || gate}`);
              await refresh();
            }
          },
        }, '保存'));
    });
    return h('div', { class: 'series-card' },
      h('div', { class: 'series-card-title', text: '人工闸门（唯一判定来自人点按，落盘到项目 sidecar）' }),
      series.project.sidecarError ? h('div', { class: 'series-alert', text: 'sidecar 异常，闸门写入已禁用。' }) : null,
      ...rows);
  }

  function appendAnchorLine(draftKey, id) {
    const current = state.taskDraft[draftKey] || '';
    const lines = current.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.some((line) => line === id || line.startsWith(`${id}：`))) lines.push(id);
    state.taskDraft[draftKey] = lines.join('\n');
  }

  function renderTaskCard(series) {
    const draft = state.taskDraft;
    const epInfo = currentEpisodeInfo(series);
    const roles = state.catalog.roles.map((role) => ({ value: role.roleKey, label: `${role.name}（${role.roleKey}）${role.optional ? ' · 可选' : ''}` }));
    const limit = state.catalog.limits;
    const quickIds = [];
    if (epInfo) {
      for (const shot of epInfo.shots) quickIds.push(shot.id);
      for (const id of epInfo.anchors) quickIds.push(id);
    }
    const card = state.taskCard;
    return h('div', { class: 'series-card' },
      h('div', { class: 'series-card-title', text: `岗位任务卡生成器（硬上限 ${limit.max} 字；紧凑 ${limit.compact} 字）` }),
      h('div', { class: 'series-form-grid' },
        field('岗位 roleKey', selectEl(draft.roleKey, roles, (value) => { draft.roleKey = value; })),
        field('执行账号名（可选）', h('input', {
          type: 'text', placeholder: '如：阿帧（用于 @ 提示）', value: draft.memberName, maxlength: 40,
          oninput: (event) => { draft.memberName = event.target.value; },
        })),
      ),
      field('本棒只做一件事（当前任务，不可截断）', h('textarea', {
        rows: 2, maxlength: 1200, placeholder: '示例：为 SHOT-EP001-001 出首帧候选并给出首帧关建议',
        value: draft.task,
        oninput: (event) => { draft.task = event.target.value; },
      })),
      field('补充要求（可选）', h('input', {
        type: 'text', maxlength: 600, placeholder: '如：只做 4 张候选；不改台词',
        value: draft.extra,
        oninput: (event) => { draft.extra = event.target.value; },
      })),
      h('div', { class: 'series-form-grid' },
        field('锁定锚点（每行一条，原文保留）', h('textarea', {
          rows: 3, placeholder: 'CHR-001：黑发短发·深蓝外套·左眉疤',
          value: draft.lockedAnchors,
          oninput: (event) => { draft.lockedAnchors = event.target.value; },
        })),
        field('次要资产（可截断，每行一条）', h('textarea', {
          rows: 3, placeholder: 'SCN-001：旧城区天台，黄昏逆光',
          value: draft.secondaryAnchors,
          oninput: (event) => { draft.secondaryAnchors = event.target.value; },
        })),
      ),
      quickIds.length ? h('div', { class: 'series-quick' },
        h('span', { class: 'hint', text: '点击加入锁定锚点：' }),
        ...quickIds.slice(0, 24).map((id) => h('button', {
          type: 'button',
          class: 'series-chip',
          text: `+ ${id}`,
          onclick: () => { appendAnchorLine('lockedAnchors', id); render(); },
        }))) : null,
      field('上一棒交接摘要（可截断，建议带【交接】块）', h('textarea', {
        rows: 2, maxlength: 900, placeholder: '【交接】结论：… 下一棒：@…',
        value: draft.handoff,
        oninput: (event) => { draft.handoff = event.target.value; },
      })),
      h('label', { class: 'series-check' },
        h('input', {
          type: 'checkbox', checked: draft.compact,
          onchange: (event) => { draft.compact = event.target.checked; },
        }),
        h('span', { text: `紧凑模式（≤${limit.compact} 字，高于 3200 时按 旧交接→次要资产→片型细节 截断）` })),
      h('div', { class: 'series-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          onclick: async () => {
            const result = await guard(() => api.seriesTaskCard({
              id: series.entry.id,
              episode: series.entry.activeEpisode,
              ...draft,
            }));
            if (result) {
              state.taskCard = result;
              render();
              if (result.truncated.length) toast('info', `已按预算截断：${result.truncated.join('、')}`);
            }
          },
        }, '生成任务卡'),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          disabled: !card,
          onclick: async () => {
            if (!card) return;
            await guard(() => api.copyText(card.text), '任务卡已复制到剪贴板');
          },
        }, '复制'),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          disabled: !card,
          onclick: async () => {
            if (!card) return;
            const result = await guard(() => api.seriesInboxTaskCard({
              id: series.entry.id,
              text: card.text,
              roleKey: card.roleKey,
              episode: card.episode,
            }));
            if (result) {
              toast('success', `已写入 inbox/${result.file}`);
              await refresh();
            }
          },
        }, '写入 exchange/inbox')),
      card ? h('div', { class: 'series-output' },
        h('div', { class: 'series-output-meta', text: `${card.roleName} · ${card.length}/${card.limit} 字${card.truncated.length ? ` · 已截断：${card.truncated.join('、')}` : ' · 未截断'}` }),
        h('textarea', { rows: 10, readonly: true, value: card.text })) : null);
  }

  function renderExchange(series) {
    const project = series.project;
    const exchange = project.exchange || { inbox: [], outbox: [], pending: [] };
    const sidecar = project.sidecar || { attachments: [], selections: [] };
    const knownIds = project.knownIds || [];
    const draft = state.inboxDraft;
    const attachNode = h('div', { class: 'series-exchange-col' },
      h('h5', { text: `inbox（MuseDeck → Toonflow）· ${exchange.inbox.length} 个文件` }),
      h('div', { class: 'series-inbox-form' },
        field('文件名（.md/.txt/.csv/.json）', h('input', {
          type: 'text', placeholder: 'EP001_预演单.md', value: draft.name,
          oninput: (event) => { draft.name = event.target.value; },
        })),
        field('内容', h('textarea', {
          rows: 4, placeholder: '写预演单、镜头表 CSV 或说明，交给 Toonflow/人工使用',
          value: draft.content,
          oninput: (event) => { draft.content = event.target.value; },
        })),
        h('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: async () => {
            const result = await guard(() => api.seriesInboxWrite({
              id: series.entry.id,
              name: draft.name,
              content: draft.content,
            }), '已写入 exchange/toonflow/inbox');
            if (result) {
              state.inboxDraft = { name: '', content: '' };
              await refresh();
            }
          },
        }, '写入 inbox')),
      exchange.inbox.length ? h('ul', { class: 'series-file-list' },
        ...exchange.inbox.slice(-12).reverse().map((file) => h('li', {},
          h('span', { text: file.name }),
          h('em', { text: formatBytes(file.size) })))) : null);

    const datalist = h('datalist', { id: 'series-known-ids' }, ...knownIds.map((id) => h('option', { value: id })));
    const outboxRows = exchange.pending.map((file) => {
      const ad = state.attachDraft[file.name] || { targetType: file.hintId.startsWith('SHOT-') ? 'shot' : 'asset', targetId: file.hintKnown ? file.hintId : '', note: '' };
      state.attachDraft[file.name] = ad;
      return h('div', { class: 'series-outbox-row' },
        h('div', { class: 'series-outbox-meta' },
          h('strong', { text: file.name }),
          h('span', { class: 'hint', text: `${formatBytes(file.size)}${file.hintId ? ` · 文件名提示 ${file.hintId}${file.hintKnown ? '（已识别）' : '（不在项目文档中）'}` : ' · 无稳定 ID 提示'}` })),
        h('div', { class: 'series-outbox-controls' },
          selectEl(ad.targetType, [
            { value: 'shot', label: '挂到镜头' },
            { value: 'asset', label: '挂到资产' },
            { value: 'episode', label: '挂到分集' },
          ], (value) => { ad.targetType = value; }),
          h('input', {
            type: 'text', list: 'series-known-ids', placeholder: '目标 ID（人工填写/选择）',
            value: ad.targetId, maxlength: 60,
            oninput: (event) => { ad.targetId = event.target.value; },
          }),
          h('input', {
            type: 'text', placeholder: '备注（可选）', value: ad.note, maxlength: 200,
            oninput: (event) => { ad.note = event.target.value; },
          }),
          h('button', {
            type: 'button',
            class: 'btn small primary',
            onclick: async () => {
              const result = await guard(() => api.seriesAttach({
                id: series.entry.id,
                file: file.name,
                targetType: ad.targetType,
                targetId: ad.targetId,
                note: ad.note,
              }));
              if (result) {
                delete state.attachDraft[file.name];
                toast(result.duplicate ? 'info' : 'success', result.duplicate ? '相同文件已挂接到该目标' : `已归档并挂接到 ${result.attachment.targetId}`);
                await refresh();
              }
            },
          }, '确认归档挂接')));
    });
    const attachments = sidecar.attachments.slice(-30).reverse();
    const attachmentsNode = h('div', { class: 'series-exchange-col' },
      h('h5', { text: `outbox 待归档（${exchange.pending.length}）` }),
      outboxRows.length ? h('div', { class: 'series-outbox-list' }, ...outboxRows)
        : h('p', { class: 'hint', text: 'outbox 中没有待归档文件。把 Toonflow/人工导出的文件放进 exchange/toonflow/outbox/ 后点刷新。' }),
      h('h5', { text: `已归档附件（${sidecar.attachments.length}）` }),
      attachments.length ? h('ul', { class: 'series-file-list' },
        ...attachments.map((item) => h('li', {},
          h('span', { text: `${item.file} → ${item.targetType}:${item.targetId}${item.note ? `（${item.note}）` : ''}` }),
          h('span', { class: 'series-file-actions' },
            item.targetType === 'shot' ? h('button', {
              type: 'button', class: 'btn small ghost',
              onclick: async () => {
                const result = await guard(() => api.seriesSelectTake({
                  id: series.entry.id,
                  episode: series.entry.activeEpisode,
                  shotId: item.targetId,
                  file: item.file,
                }), `已选定 ${item.targetId} 的 take：${item.file}`);
                if (result) await refresh();
              },
            }, '设为选定 take') : null,
            h('button', {
              type: 'button', class: 'btn small danger ghost',
              onclick: async () => {
                if (!window.confirm(`移除归档记录「${item.file}」？（不删除文件）`)) return;
                const result = await guard(() => api.seriesDetach({ id: series.entry.id, attachmentId: item.id }));
                if (result) await refresh();
              },
            }, '解除')))))
        : h('p', { class: 'hint', text: '还没有归档附件。' }),
      sidecar.selections.length ? h('div', {},
        h('h5', { text: '选定 take' }),
        h('ul', { class: 'series-file-list' },
          ...sidecar.selections.map((item) => h('li', {},
            h('span', { text: `${item.shotId} → ${item.file}${item.episode ? `（${item.episode}）` : ''}` }))))) : null);

    return h('div', { class: 'series-card' },
      h('div', { class: 'series-card-title', text: 'exchange 文件桥（零耦合：exchange/toonflow/inbox ⇄ outbox）' }),
      datalist,
      h('div', { class: 'series-exchange' }, attachNode, attachmentsNode));
  }

  function renderReviews(series) {
    const sidecar = series.project && series.project.sidecar;
    const epInfo = currentEpisodeInfo(series);
    const episode = series.entry.activeEpisode || (epInfo && epInfo.episode) || '';
    const draft = state.reviewDraft;
    const shots = epInfo ? epInfo.shots : [];
    const roles = state.catalog.roles.map((role) => ({ value: role.roleKey, label: `${role.name}（${role.roleKey}）` }));
    if (draft.episode !== episode) {
      draft.episode = episode;
      draft.shotId = '';
    }
    if (draft.shotId && !shots.some((shot) => shot.id === draft.shotId)) draft.shotId = '';
    const reviews = sidecar && Array.isArray(sidecar.reviews) ? sidecar.reviews.slice().reverse().slice(0, 30) : [];
    return h('div', { class: 'series-card' },
      h('div', { class: 'series-card-title', text: '审片记录（人点按结论落盘；通过/不过/退回修改）' }),
      h('div', { class: 'series-form-grid' },
        field('分集', h('input', { type: 'text', value: episode || '—', readonly: true })),
        field('镜头（可选）', selectEl(draft.shotId, [{ value: '', label: '整集 / 不入镜号' }, ...shots.map((shot) => ({ value: shot.id, label: `${shot.id}${shot.title ? ` · ${shot.title}` : ''}` }))], (value) => { draft.shotId = value; })),
        field('结论', selectEl(draft.verdict, [
          { value: 'pass', label: '通过' },
          { value: 'fail', label: '不通过（列必改项）' },
          { value: 'changes', label: '退回修改' },
        ], (value) => { draft.verdict = value; })),
        field('审片岗位', selectEl(draft.roleKey, roles, (value) => { draft.roleKey = value; })),
      ),
      field('审片意见（必填，写到镜号/具体现象/修改动作）', h('textarea', {
        rows: 3, maxlength: 1000, placeholder: '示例：SHOT-EP001-001 第 2 帧外套颜色偏红，必改。',
        value: draft.note,
        oninput: (event) => { draft.note = event.target.value; },
      })),
      h('button', {
        type: 'button',
        class: 'btn primary',
        disabled: Boolean(series.project.sidecarError),
        onclick: async () => {
          const result = await guard(() => api.seriesReviewAdd({
            id: series.entry.id,
            episode,
            shotId: draft.shotId,
            verdict: draft.verdict,
            roleKey: draft.roleKey,
            note: draft.note,
          }), draft.shotId ? `已记录 ${draft.shotId} 审片结论` : '已记录审片结论');
          if (result) {
            draft.note = '';
            await refresh();
          }
        },
      }, '保存审片记录'),
      reviews.length ? h('ul', { class: 'series-review-list' },
        ...reviews.map((review) => h('li', {},
          h('div', { class: 'series-review-head' },
            h('span', { class: `series-badge ${review.verdict}`, text: { pass: '通过', fail: '不通过', changes: '退回修改' }[review.verdict] || review.verdict }),
            h('strong', { text: `${review.episode || ''}${review.shotId ? ` · ${review.shotId}` : ''}` }),
            h('span', { class: 'hint', text: `${review.roleKey || '—'} · ${String(review.createdAt || '').slice(0, 16).replace('T', ' ')}` })),
          h('p', { text: review.note })))) : h('p', { class: 'hint', text: '还没有审片记录。' }));
  }

  function renderDetail() {
    const series = currentSeries();
    if (!state.catalog) return h('div', { class: 'series-empty', text: '加载中…' });
    if (!series) {
      return h('div', { class: 'series-empty' },
        h('h3', { text: '尚未登记系列' }),
        h('p', { class: 'hint', text: '左侧选择已有 short-drama 项目目录并登记片型。全系列工作台不会创建数据库，也不会改写项目五份文档。' }));
    }
    const main = h('div', { class: 'series-detail' }, renderHeader(series));
    if (!series.project) {
      main.append(h('div', { class: 'series-alert', text: `项目目录不可用：${series.error}` }));
      return main;
    }
    main.append(
      h('div', { class: 'series-main-scroll' },
        ...renderOverview(series),
        renderGates(series),
        renderTaskCard(series),
        renderExchange(series),
        renderReviews(series)));
    return main;
  }

  function render() {
    const root = document.getElementById('series-root');
    if (!root || !state.loaded) return;
    root.replaceChildren(renderSidebar(), h('div', { class: 'series-main' }, renderDetail()));
  }

  window.MuseDeckSeriesUI = { open, refresh };
})();
