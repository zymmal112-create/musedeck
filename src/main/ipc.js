'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const { dialog, shell, nativeImage, clipboard } = require('electron');
const { createAccount, updateAccount, deleteAccount, reorderAccounts, touchOpened, findAccount } = require('./lib/accounts');
const { normalizeProxy, normalizeProxyPool, normalizeSettings, normalizeAgent, MAX_AVATAR_BYTES } = require('./lib/validation');
const { testProxy, describeProxy, isRemote, proxyTargetKey } = require('./lib/proxy');
const {
  normalizeSkill,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  renderSkillContent,
  MAX_SKILLS,
  MAX_ONLINE_SKILL_BYTES,
  parseGitHubSource,
  isAllowedSkillUrl,
  MEDIA_SKILL_TEMPLATES,
  syncMediaSkillPack,
  buildRepoSearchUrl,
} = require('./lib/skills');
const {
  buildTurnPrompt,
  buildSkillInstallPrompt,
  updateBriefFromReply,
  stageForSkill,
  STAGE_ORDER,
  clamp: clampChatText,
  MAX_NOTICE,
  MAX_MEMBERS,
} = require('./lib/chatroom');
const { resolveMediaFile } = require('./lib/mediaProtocol');
const { executeAgentTurn } = require('./lib/agentProvider');
const { suggestionFromGeo } = require('./lib/fingerprint');
const { buildPoolProxy, pickState, pickCity, poolAppliesTo, timezoneForState, geoForCity, poolLocale } = require('./lib/proxypool');
const { summarizeAudit } = require('./lib/network');
const { exportBackup, importBackup, mergeBackupData, remapChatHistory } = require('./backup');
const { isMuseUrl } = require('./windows');
const { chooseBestAccount, isExhausted } = require('./lib/quota');
const { publicState, publicAccount, publicSettings, publicAgent, appInfo } = require('./view');
const { validateIpcArgs } = require('./lib/ipcContract');
const {
  TRACK_CARDS,
  ROLE_CARDS,
  ROLE_BY_KEY,
  GATE_LABELS,
  normalizeRoleKey,
  normalizeTrackId,
  resolveRoleKey,
  buildRoleTaskCard,
  MAX_TASK_CARD,
  COMPACT_TASK_CARD,
} = require('./lib/series');
const seriesProject = require('./lib/seriesProject');

async function fetchGeoForIp(ip) {
  try {
    const fields = 'status,message,country,countryCode,regionName,city,lat,lon,timezone,isp,proxy,hosting,query';
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${fields}`, {
      headers: { 'User-Agent': 'MuseDeck' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.status !== 'success') return null;
    const lat = Number(data.lat);
    const lon = Number(data.lon);
    return {
      country: String(data.country || ''),
      countryCode: String(data.countryCode || ''),
      regionName: String(data.regionName || ''),
      city: String(data.city || ''),
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      timezone: String(data.timezone || ''),
      isp: String(data.isp || ''),
      hosting: Boolean(data.hosting),
      proxy: Boolean(data.proxy),
    };
  } catch {
    return null;
  }
}

async function readResponseTextLimited(res, maxBytes) {
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('文件过大（超过 256 KB）');
    return text;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new Error('文件过大（超过 256 KB）');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseStickyMinutes(username) {
  const match = /-t-(\d+)(?:-|$)/.exec(String(username || ''));
  return match ? Number(match[1]) : null;
}

async function enrichAuditGeo(accounts, results, settings) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const uniqueIps = [...new Set(results.filter((item) => item.ok && item.ip).map((item) => item.ip))];
  const geoByIp = new Map();
  await Promise.all(uniqueIps.map(async (ip) => {
    geoByIp.set(ip, await fetchGeoForIp(ip));
  }));
  for (const item of results) {
    const account = byId.get(item.id);
    item.currentTimezone = account ? account.timezone || '' : '';
    item.currentLocale = account ? account.locale || '' : '';
    item.currentGeoLat = account && Number.isFinite(account.geoLat) ? account.geoLat : null;
    item.currentGeoLon = account && Number.isFinite(account.geoLon) ? account.geoLon : null;
    item.fingerprintSpoof = !settings || settings.fingerprintSpoof !== false;
    item.stickyMinutes = account ? parseStickyMinutes(account.proxy && account.proxy.username) : null;
    item.proxyBypass = account && account.proxy ? String(account.proxy.bypass || '') : '';
    const geo = item.ok && item.ip ? geoByIp.get(item.ip) || null : null;
    item.geo = geo;
    item.suggestion = geo ? suggestionFromGeo(geo) : null;
  }
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

// Stable identity of the Muse conversation page a skill was installed into.
// When the user switches to another chat in Muse the URL path changes and the
// skill is installed there once more.
function conversationKey(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return raw.slice(0, 300);
    return `${parsed.origin}${parsed.pathname}`.slice(0, 300);
  } catch {
    return raw.slice(0, 300);
  }
}

function skillSyncHash({ skill, notice, page }) {
  return createHash('sha256')
    .update(JSON.stringify({
      skillId: skill ? skill.id || '' : '',
      skillName: skill ? skill.name || '' : '',
      skillContent: skill ? skill.content || '' : '',
      notice: notice || '',
      page: page || '',
    }))
    .digest('hex')
    .slice(0, 32);
}

function registerIpc(ctx) {
  const { ipcMain, app, logger, windows } = ctx;

  function assertTrusted(event) {
    const url = (event.senderFrame && event.senderFrame.url) || '';
    if (!url.startsWith('file://') || !url.includes('/renderer/index.html')) {
      throw new Error('非法请求来源');
    }
  }

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        assertTrusted(event);
        const data = await fn(...validateIpcArgs(channel, args));
        return { ok: true, data };
      } catch (err) {
        logger.warn(`IPC ${channel} 失败：${err.message}`);
        return { ok: false, error: err.message || '操作失败' };
      }
    });
  }

  function persist(reason) {
    ctx.persist(reason);
  }

  function chatHistoryValidKeys() {
    const validKeys = new Set();
    for (const account of ctx.state.accounts || []) validKeys.add(`s:${account.id}`);
    for (const agent of ctx.state.agents || []) validKeys.add(`s:${agent.id}`);
    for (const group of ctx.state.groups || []) validKeys.add(`g:${group.id}`);
    return validKeys;
  }

  function pruneChatHistory() {
    if (typeof ctx.pruneChatHistory !== 'function') return;
    try {
      ctx.pruneChatHistory(chatHistoryValidKeys());
    } catch (err) {
      logger.warn('清理失效聊天历史失败', { error: err.message });
    }
  }

  function requireAccount(id) {
    if (typeof id !== 'string') throw new Error('账号参数无效');
    const account = findAccount(ctx.state, id);
    if (!account) throw new Error('账号不存在或已被删除');
    return account;
  }

  function duplicateProxyOwner(proxy, excludeId) {
    if (!proxy || !['http', 'https', 'socks5'].includes(proxy.mode)) return null;
    const username = String(proxy.username || '').trim();
    if (!username) return null;
    const host = String(proxy.host || '').trim().toLowerCase();
    const port = Number(proxy.port) || 0;
    return ctx.state.accounts.find((other) => other.id !== excludeId
      && other.proxy && other.proxy.mode === proxy.mode
      && String(other.proxy.host || '').trim().toLowerCase() === host
      && (Number(other.proxy.port) || 0) === port
      && String(other.proxy.username || '').trim() === username) || null;
  }

  function skillById(id) {
    if (!id) return null;
    return ctx.state.skills.find((skill) => skill.id === id) || null;
  }

  function proxyPoolTargetKey(pool) {
    const normalized = normalizeProxyPool(pool);
    return proxyTargetKey({
      host: normalized.host,
      port: normalized.port,
      username: normalized.usernameTemplate,
    });
  }

  handle('state:get', () => publicState(ctx.state, windows.listOpen()));

  handle('app:info', () => appInfo({ app, paths: ctx.paths, version: app.getVersion() }));

  handle('update:status', () => (ctx.updater ? ctx.updater.snapshot() : null));

  handle('update:check', async () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    return ctx.updater.check({ manual: true });
  });

  handle('update:download', async () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    return ctx.updater.download();
  });

  handle('update:install', () => {
    if (!ctx.updater) throw new Error('更新模块尚未就绪');
    setTimeout(() => {
      if (ctx.updater) ctx.updater.install();
    }, 80);
    return { started: true };
  });

  handle('account:create', (payload) => {
    const account = createAccount(ctx.state, payload || {});
    try {
      const pool = ctx.state.settings.proxyPool;
      if (pool && pool.enabled && poolAppliesTo(account.proxy)) {
        const index = ctx.state.accounts.length - 1;
        const st = pickState(pool.states, index);
        const city = pickCity(pool.cities, index);
        const proxy = buildPoolProxy(pool, { st, city });
        if (proxy) {
          account.proxy = normalizeProxy(proxy);
          // Match fingerprint defaults to the assigned egress so a fresh
          // account does not inherit the system timezone/locale/geo.
          if (!account.timezone) account.timezone = timezoneForState(st);
          if (!account.locale) account.locale = poolLocale(pool);
          if (!Number.isFinite(account.geoLat) || !Number.isFinite(account.geoLon)) {
            const geo = geoForCity(city);
            if (geo) {
              account.geoLat = geo.lat;
              account.geoLon = geo.lon;
            }
          }
        }
      }
      const duplicate = duplicateProxyOwner(account.proxy, account.id);
      if (duplicate) {
        throw new Error(`该代理出口已分配给账号「${duplicate.name}」，每个账号需要独立出口`);
      }
    } catch (err) {
      // Do not leave a half-created account in memory when proxy assignment
      // or duplicate validation fails.
      ctx.state.accounts = ctx.state.accounts.filter((entry) => entry.id !== account.id);
      throw err;
    }
    persist('account-created');
    return publicAccount(account);
  });

  handle('account:update', async (id, payload) => {
    const existing = requireAccount(id);
    const patch = { ...(payload || {}) };
    delete patch.id;
    delete patch.createdAt;
    delete patch.hasPassword;
    if (patch.proxy) {
      const proxy = patch.proxy && typeof patch.proxy === 'object' && !Array.isArray(patch.proxy)
        ? { ...patch.proxy }
        : {};
      delete proxy.hasPassword;
      const passwordProvided = typeof proxy.password === 'string';
      if (passwordProvided) {
        // A new (or intentionally empty) password supersedes ciphertext left
        // behind by a failed DPAPI decrypt; otherwise keep both halves of the
        // stored credential so an unrelated edit cannot destroy it.
        proxy.passwordEnc = '';
      } else {
        proxy.password = existing.proxy.password;
        if (!proxy.passwordEnc && existing.proxy.passwordEnc) {
          proxy.passwordEnc = existing.proxy.passwordEnc;
        }
      }
      const candidate = normalizeProxy({ ...existing.proxy, ...proxy });
      const duplicate = duplicateProxyOwner(candidate, id);
      if (duplicate) {
        throw new Error(`该代理出口已分配给账号「${duplicate.name}」，每个账号需要独立出口`);
      }
      const hasStoredSecret = Boolean(existing.proxy.password || existing.proxy.passwordEnc);
      if (!passwordProvided && hasStoredSecret && isRemote(candidate)
        && proxyTargetKey(existing.proxy) !== proxyTargetKey(candidate)) {
        throw new Error('修改代理地址、端口或用户名后，请重新填写代理密码');
      }
      patch.proxy = candidate;
    }
    const updated = updateAccount(ctx.state, id, patch);
    const proxyChanged = JSON.stringify(existing.proxy) !== JSON.stringify(updated.proxy);
    const opening = typeof windows.isOpening === 'function' && windows.isOpening(id);
    if (proxyChanged && (windows.has(id) || opening)) {
      try {
        await windows.applyProxy(id, updated.proxy);
      } catch (err) {
        logger.warn('运行中的账号切换代理失败', { id, error: err.message });
      }
    }
    if (existing.timezone !== updated.timezone || existing.locale !== updated.locale
      || existing.geoLat !== updated.geoLat || existing.geoLon !== updated.geoLon) {
      windows.refreshFingerprint(id);
    }
    windows.updateTitle(id, updated.name);
    persist('account-updated');
    return publicAccount(updated);
  });

  handle('chatgroup:create', (payload) => {
    if (!Array.isArray(ctx.state.groups)) ctx.state.groups = [];
    if (ctx.state.groups.length >= 24) throw new Error('群聊数量已达上限');
    const name = String((payload && payload.name) || '').trim().slice(0, 40) || '群聊';
    const wanted = Array.isArray(payload && payload.memberIds) ? payload.memberIds : [];
    const memberIds = [...new Set(wanted.filter((id) => ctx.state.accounts.some((a) => a.id === id) || (ctx.state.agents || []).some((a) => a.id === id)))].slice(0, MAX_MEMBERS);
    if (memberIds.length < 2) throw new Error('至少选择 2 个账号建群');
    const group = { id: randomUUID(), name, memberIds, createdAt: new Date().toISOString() };
    ctx.state.groups.push(group);
    persist('chatgroup-created');
    return group;
  });

  handle('chatgroup:update', (payload) => {
    const group = (ctx.state.groups || []).find((entry) => entry.id === (payload && payload.id));
    if (!group) throw new Error('群聊不存在或已被删除');
    if (payload && typeof payload.name === 'string') {
      const nextName = payload.name.trim().slice(0, 40);
      if (nextName) group.name = nextName;
    }
    if (payload && typeof payload.notice === 'string') {
      group.notice = payload.notice.trim().slice(0, MAX_NOTICE);
    }
    if (payload && Array.isArray(payload.memberIds)) {
      const memberIds = [...new Set(payload.memberIds.filter((id) => ctx.state.accounts.some((a) => a.id === id) || (ctx.state.agents || []).some((a) => a.id === id)))].slice(0, MAX_MEMBERS);
      if (memberIds.length < 2) throw new Error('群里至少保留 2 个成员');
      group.memberIds = memberIds;
    }
    persist('chatgroup-updated');
    return group;
  });

  handle('chatgroup:delete', (id) => {
    const groups = ctx.state.groups || [];
    const index = groups.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error('群聊不存在或已被删除');
    const [removed] = groups.splice(index, 1);
    pruneChatHistory();
    persist('chatgroup-deleted');
    return { id: removed.id, name: removed.name };
  });

  handle('account:delete', async (id) => {
    const account = requireAccount(id);
    // Let the window layer wait for a pending open and actual window closure;
    // the account record is removed only after partition data is cleared.
    await windows.removeAccount(id);
    deleteAccount(ctx.state, id);
    if (Array.isArray(ctx.state.groups)) {
      ctx.state.groups = ctx.state.groups
        .map((group) => ({ ...group, memberIds: group.memberIds.filter((mid) => mid !== id) }))
        .filter((group) => group.memberIds.length >= 2);
    }
    if (typeof ctx.onAccountRemoved === 'function') {
      try {
        ctx.onAccountRemoved(id);
      } catch (err) {
        logger.warn('清理账号运行态失败', { id, error: err.message });
      }
    }
    pruneChatHistory();
    persist('account-deleted');
    return { id, name: account.name };
  });

  handle('account:reorder', (ids) => {
    reorderAccounts(ctx.state, ids);
    persist('account-reordered');
    return ctx.state.accounts.map((account) => account.id);
  });

  handle('account:open', (id, url) => {
    return ctx.openAccountById(id, url);
  });

  handle('account:close', (id) => {
    const closed = windows.close(id);
    persist('account-closed');
    return { closed };
  });

  handle('account:close-all', () => {
    const count = windows.size;
    windows.closeAll();
    persist('account-closed-all');
    return { count };
  });

  handle('account:open-all', async () => {
    let opened = 0;
    let failed = 0;
    const errors = [];
    const max = ctx.state.settings.maxOpenWindows;
    for (const account of ctx.state.accounts) {
      if (windows.isLive(account.id)) continue;
      if (windows.liveCount >= max) break;
      try {
        const result = await ctx.openAccountById(account.id, '', { activate: !windows.isEmbeddedMode() });
        if (result && result.cancelled) continue;
        opened += 1;
      } catch (err) {
        failed += 1;
        errors.push(`${account.name}: ${err.message}`);
      }
    }
    return { opened, failed, errors, limit: max };
  });

  handle('account:focus', async (id) => {
    requireAccount(id);
    return { focused: await windows.focus(id) };
  });

  handle('account:url', (id) => {
    requireAccount(id);
    return { url: windows.getUrl(id) };
  });

  handle('account:open-url', (id, url) => {
    requireAccount(id);
    if (!isMuseUrl(url)) throw new Error('只能接力打开 muse.ai 页面');
    return ctx.openAccountById(id, url);
  });

  handle('workspace:state', () => windows.workspaceState());

  handle('window:minimize', () => {
    const win = ctx.dashboard();
    if (win && !win.isDestroyed()) win.minimize();
    return true;
  });

  handle('window:toggle-maximize', () => {
    const win = ctx.dashboard();
    if (!win || win.isDestroyed()) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });

  handle('window:close', () => {
    const win = ctx.dashboard();
    if (win && !win.isDestroyed()) win.close();
    return true;
  });

  handle('window:is-maximized', () => {
    const win = ctx.dashboard();
    return Boolean(win && !win.isDestroyed() && win.isMaximized());
  });

  handle('workspace:back', () => {
    windows.hideWorkspace();
    persist('workspace-back');
    return windows.workspaceState();
  });

  handle('workspace:layout', (width) => {
    windows.setLayout(width);
    return windows.workspaceState();
  });

  handle('workspace:overlay', (value) => {
    windows.setOverlay(value);
    return { overlay: Boolean(value) };
  });

  handle('workspace:sleep', (id) => {
    requireAccount(id);
    const slept = windows.sleep(id);
    persist('workspace-sleep');
    return { slept };
  });

  handle('workspace:sleep-background', () => {
    const count = windows.sleepAll({ includeActive: false });
    persist('workspace-sleep-background');
    return { count };
  });

  handle('quota:refresh', async (id) => {
    requireAccount(id);
    if (!ctx.quota) throw new Error('额度模块尚未就绪');
    return ctx.quota.refresh(id, { force: true });
  });

  handle('quota:refresh-all', async () => {
    if (!ctx.quota) throw new Error('额度模块尚未就绪');
    return ctx.quota.refreshAll();
  });

  handle('quota:relay', async (id) => {
    const source = requireAccount(id);
    const target = chooseBestAccount(ctx.state.accounts, id);
    if (!target || isExhausted(target.quota)) throw new Error('没有其它账号可以接力');
    const url = windows.getUrl(id);
    await ctx.openAccountById(target.id, isMuseUrl(url) ? url : '');
    return {
      target: { id: target.id, name: target.name },
      source: { id: source.id, name: source.name },
      url: isMuseUrl(url) ? url : '',
    };
  });

  handle('chat:turn', async (payload) => {
    if (!ctx.group) throw new Error('群聊模块尚未就绪');
    const agent = payload && payload.memberKind === 'agent'
      ? (ctx.state.agents || []).find((entry) => entry.id === payload.id) || null
      : null;
    if (payload && payload.memberKind === 'agent' && !agent) throw new Error('Agent 不存在或已被删除');
    const account = agent ? null : requireAccount(payload && payload.id);
    const memberName = agent ? agent.name : account.name;
    const boundSkillId = agent ? agent.skillId : account.skillId;
    // roleKey is a skill id chosen in the UI; empty means the account's
    // bound default skill. Roles come from the user's own skill library.
    const chosenSkill = payload && payload.roleKey ? skillById(payload.roleKey) : null;
    const baseSkill = chosenSkill || skillById(boundSkillId);
    const skill = baseSkill ? {
      ...baseSkill,
      content: renderSkillContent(baseSkill.content, {
        topic: payload.userMessage || payload.topic || '',
        account: memberName,
        date: new Date().toISOString().slice(0, 10),
      }),
    } : null;
    const messages = Array.isArray(payload.messages) ? payload.messages.slice(-80) : [];
    if (agent) {
      const prompt = buildTurnPrompt({
        mode: payload.mode,
        topic: payload.topic,
        notice: payload.notice,
        userMessage: payload.userMessage,
        member: { id: payload.id, name: memberName },
        skill,
        transcript: messages,
        round: payload.round,
        rounds: payload.rounds,
        single: Boolean(payload && payload.single),
      });
      const result = await executeAgentTurn({
        agent,
        skill,
        mode: payload.mode,
        topic: payload.topic,
        notice: payload.notice,
        userMessage: payload.userMessage,
        transcript: messages,
        round: payload.round,
        rounds: payload.rounds,
        single: Boolean(payload && payload.single),
        timeoutMs: payload.timeoutMs,
      });
      return { prompt, result };
    }
    const single = Boolean(payload && payload.single);
    const noticeText = single ? '' : clampChatText(payload && payload.notice, MAX_NOTICE);
    const group = !single
      ? (ctx.state.groups || []).find((entry) => entry.id === (payload && payload.groupId)) || null
      : null;
    // A new user task starts a fresh shared brief; handoff turns continue the
    // current one. The brief is the only cross-account context sent to Muse,
    // so raw chat history never has to be pasted again.
    const taskStart = Boolean(payload && payload.taskStart);
    const sharedBrief = group && !taskStart ? group.brief : undefined;
    // Each Muse account installs its own bound skill once (and again only if
    // the skill, workflow notice or conversation page changes). Routine
    // turns send only a compact handoff card instead of repeating the full
    // skill text, announcement and transcript every time.
    const pageBefore = conversationKey(typeof windows.getUrl === 'function' ? windows.getUrl(account.id) : '');
    const syncHashFor = (page) => skillSyncHash({ skill: baseSkill, notice: noticeText, page });
    const canInstall = Boolean(skill && String(skill.content || '').trim());
    // Install the generic rule, not the first task's rendered topic: the
    // per-task values live in the compact card that follows.
    const installSkill = baseSkill ? {
      ...baseSkill,
      content: renderSkillContent(baseSkill.content, {
        topic: '任务卡给出的主题',
        account: memberName,
        date: '当天日期',
      }),
    } : null;
    const alreadySynced = Boolean(canInstall && account.skillSync && account.skillSync.hash === syncHashFor(pageBefore));
    const installNeeded = canInstall && !alreadySynced;
    const taskPrompt = buildTurnPrompt({
      mode: payload.mode,
      topic: payload.topic,
      notice: canInstall ? '' : noticeText,
      userMessage: payload.userMessage,
      member: { id: payload.id, name: memberName },
      skill: canInstall ? null : skill,
      skillName: baseSkill ? baseSkill.name : '',
      transcript: messages,
      round: payload.round,
      rounds: payload.rounds,
      single,
      skillInstalled: canInstall,
      sharedBrief,
      handoff: Boolean(payload && payload.handoff),
      taskStart,
    });
    const prompt = installNeeded
      ? `${buildSkillInstallPrompt({
        member: { name: memberName },
        skill: installSkill,
        notice: noticeText,
        single,
      })}\n\n${taskPrompt}`
      : taskPrompt;
    const onSent = installNeeded ? () => {
      const page = conversationKey(typeof windows.getUrl === 'function' ? windows.getUrl(account.id) : '') || pageBefore;
      account.skillSync = {
        hash: syncHashFor(page),
        skillId: baseSkill.id,
        name: baseSkill.name,
        page,
        installedAt: new Date().toISOString(),
      };
      persist('skill-installed');
    } : undefined;
    const result = await ctx.group.turn({
      id: account.id,
      prompt,
      timeoutMs: payload.timeoutMs,
      onSent,
      expectHandoff: Boolean(group && canInstall),
    });
    if (group && result && result.ok) {
      const stage = stageForSkill(baseSkill && baseSkill.name, memberName);
      const index = stage ? STAGE_ORDER.findIndex((entry) => entry.key === stage.key) : -1;
      const fallbackNext = index >= 0 ? STAGE_ORDER[(index + 1) % STAGE_ORDER.length].key : '';
      const replyText = String(result.text || '').trim()
        || (Array.isArray(result.media) && result.media.length ? '（已生成成片，未附【交接】）' : '');
      if (replyText) {
        group.brief = updateBriefFromReply(sharedBrief, {
          text: replyText,
          memberName,
          skillName: baseSkill ? baseSkill.name : '',
          fallbackNext,
        });
        persist('chat-brief');
      }
    }
    return { prompt, result, installed: installNeeded };
  });

  handle('agent:models', async (payload) => {
    const baseUrl = String((payload && payload.baseUrl) || '').trim().replace(/\/+$/, '');
    if (!baseUrl) throw new Error('请先填写接口地址');
    const endpoint = baseUrl.endsWith('/chat/completions')
      ? `${baseUrl.slice(0, -'/chat/completions'.length)}/models`
      : `${baseUrl}/models`;
    const headers = {};
    const apiKey = String((payload && payload.apiKey) || '').trim();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    let res;
    try {
      res = await fetch(endpoint, { headers, signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error('连接失败（地址不对或服务未启动）');
    }
    if (!res.ok) throw new Error(`接口返回 ${res.status}，请检查地址和密钥`);
    const data = await res.json().catch(() => null);
    const list = data && Array.isArray(data.data) ? data.data : [];
    const models = list.map((item) => item && item.id).filter((id) => typeof id === 'string' && id);
    if (!models.length) throw new Error('接口没有返回可用模型');
    return { models };
  });

  handle('agent:create', (payload) => {
    if (!Array.isArray(ctx.state.agents)) ctx.state.agents = [];
    if (ctx.state.agents.length >= 32) throw new Error('Agent 数量已达上限');
    if (!String((payload && payload.name) || '').trim()) throw new Error('请填写 Agent 名称');
    const agent = normalizeAgent({ ...(payload || {}), id: '' });
    if (!agent.baseUrl) throw new Error('请填写连接地址');
    if (agent.kind === 'openai' && !agent.model) throw new Error('OpenAI 兼容接口请填写模型名');
    if (agent.skillId && !skillById(agent.skillId)) agent.skillId = '';
    ctx.state.agents.push(agent);
    persist('agent-created');
    return publicAgent(agent);
  });

  handle('agent:update', (id, payload) => {
    const agent = (ctx.state.agents || []).find((entry) => entry.id === id);
    if (!agent) throw new Error('Agent 不存在或已被删除');
    const patch = payload || {};
    const next = {
      name: agent.name,
      kind: agent.kind,
      baseUrl: agent.baseUrl,
      model: agent.model,
      skillId: agent.skillId,
      apiKey: agent.apiKey,
      apiKeyEnc: agent.apiKeyEnc,
    };
    if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim().slice(0, 40);
    if (['openai', 'opencode', 'webhook'].includes(patch.kind)) next.kind = patch.kind;
    if (typeof patch.baseUrl === 'string') next.baseUrl = patch.baseUrl.trim().slice(0, 500);
    if (typeof patch.model === 'string') next.model = patch.model.trim().slice(0, 120);
    if (typeof patch.skillId === 'string') next.skillId = skillById(patch.skillId) ? patch.skillId : '';
    const keyProvided = typeof patch.apiKey === 'string' && Boolean(patch.apiKey);
    if (keyProvided) {
      next.apiKey = patch.apiKey.slice(0, 500);
      next.apiKeyEnc = '';
    }
    const hasStoredKey = Boolean(agent.apiKey || agent.apiKeyEnc);
    if (!keyProvided && hasStoredKey && typeof patch.baseUrl === 'string'
      && next.baseUrl !== agent.baseUrl) {
      throw new Error('修改 Agent 接口地址后，请重新填写 API 密钥');
    }
    if (next.kind === 'openai' && !next.model) throw new Error('OpenAI 兼容接口请填写模型名');
    Object.assign(agent, next);
    agent.updatedAt = new Date().toISOString();
    persist('agent-updated');
    return publicAgent(agent);
  });

  handle('agent:delete', (id) => {
    const agents = ctx.state.agents || [];
    const index = agents.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error('Agent 不存在或已被删除');
    const [removed] = agents.splice(index, 1);
    if (Array.isArray(ctx.state.groups)) {
      ctx.state.groups = ctx.state.groups
        .map((group) => ({ ...group, memberIds: group.memberIds.filter((mid) => mid !== id) }))
        .filter((group) => group.memberIds.length >= 2);
    }
    pruneChatHistory();
    persist('agent-deleted');
    return { id, name: removed.name };
  });

  handle('chat-history:get', () => (ctx.getChatHistory ? ctx.getChatHistory() : {}));

  handle('chat-history:apply', (patch) => {
    if (!ctx.applyChatHistory) throw new Error('聊天历史存储未就绪');
    const validKeys = chatHistoryValidKeys();
    const incoming = patch && patch.upsert && typeof patch.upsert === 'object' && !Array.isArray(patch.upsert)
      ? patch.upsert
      : {};
    const upsert = {};
    const rejected = [];
    for (const [key, list] of Object.entries(incoming)) {
      if (validKeys.has(key)) upsert[key] = list;
      else rejected.push(key);
    }
    const remove = new Set(Array.isArray(patch && patch.remove)
      ? patch.remove.filter((key) => typeof key === 'string')
      : []);
    for (const key of rejected) remove.add(key);
    const result = ctx.applyChatHistory({ upsert, remove: [...remove] });
    return { ...(result || {}), rejected };
  });

  handle('skill:create', (payload) => {
    if (ctx.state.skills.length >= MAX_SKILLS) throw new Error(`技能数量已达上限（${MAX_SKILLS} 个）`);
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const skill = normalizeSkill({ ...raw, id: '', createdAt: '', updatedAt: '' });
    if (!skill.content.trim()) throw new Error('技能内容不能为空');
    ctx.state.skills.push(skill);
    persist('skill-created');
    return skill;
  });

  handle('skill:update', (id, payload) => {
    const index = ctx.state.skills.findIndex((skill) => skill.id === id);
    if (index < 0) throw new Error('技能不存在或已被删除');
    const current = ctx.state.skills[index];
    const next = normalizeSkill({
      ...current,
      ...(payload || {}),
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    });
    if (!next.content.trim()) throw new Error('技能内容不能为空');
    ctx.state.skills[index] = next;
    persist('skill-updated');
    return next;
  });

  handle('skill:delete', (id) => {
    const index = ctx.state.skills.findIndex((skill) => skill.id === id);
    if (index < 0) throw new Error('技能不存在或已被删除');
    const [removed] = ctx.state.skills.splice(index, 1);
    for (const account of ctx.state.accounts) {
      if (account.skillId === id) account.skillId = '';
    }
    for (const agent of ctx.state.agents || []) {
      if (agent.skillId === id) agent.skillId = '';
    }
    persist('skill-deleted');
    return { id: removed.id, name: removed.name };
  });

  handle('skill:media-pack', () => {
    const created = [];
    const upgraded = syncMediaSkillPack(ctx.state);
    let skipped = 0;
    for (const template of MEDIA_SKILL_TEMPLATES) {
      const existing = ctx.state.skills.find((entry) => entry.name === template.name);
      if (existing) {
        // syncMediaSkillPack upgrades our own cards in place. A card with the
        // same name but a user-written description is left untouched.
        skipped += 1;
        continue;
      }
      if (ctx.state.skills.length >= MAX_SKILLS) {
        skipped += 1;
        continue;
      }
      const skill = normalizeSkill(template);
      ctx.state.skills.push(skill);
      created.push(skill);
    }
    if (created.length || upgraded.length) persist('skill-media-pack');
    return { created, upgraded, skipped };
  });

  handle('skill:import', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '导入技能（Markdown）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return { imported: 0, skipped: 0 };
    let imported = 0;
    let skipped = 0;
    for (const filePath of result.filePaths) {
      if (ctx.state.skills.length >= MAX_SKILLS) {
        skipped += 1;
        continue;
      }
      try {
        const content = fs.readFileSync(filePath, 'utf8');
        const skill = parseSkillMarkdown(path.basename(filePath), content);
        if (!skill.content.trim()) {
          skipped += 1;
          continue;
        }
        const sameName = ctx.state.skills.filter((entry) => entry.name === skill.name).length;
        if (sameName) skill.name = `${skill.name} (${sameName + 1})`.slice(0, 40);
        ctx.state.skills.push(skill);
        imported += 1;
      } catch {
        skipped += 1;
      }
    }
    if (imported) persist('skill-imported');
    return { imported, skipped };
  });

  handle('skill:export', async (id) => {
    const skill = skillById(id);
    if (!skill) throw new Error('技能不存在或已被删除');
    const win = ctx.dashboard();
    const safeName = String(skill.name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'skill';
    const options = {
      title: '导出技能',
      defaultPath: path.join(app.getPath('documents'), `${safeName}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, serializeSkillMarkdown(skill), 'utf8');
    return { filePath: result.filePath };
  });

  handle('skill:online-search', async (payload) => {
    const url = buildRepoSearchUrl(payload && payload.query);
    if (!url) throw new Error('请输入搜索关键词');
    const res = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MuseDeck' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 403 || res.status === 429) throw new Error('GitHub 搜索太频繁，请稍候再试');
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}，请稍后重试`);
    const data = await res.json();
    const items = (Array.isArray(data && data.items) ? data.items : [])
      .filter((item) => item && typeof item.full_name === 'string')
      .map((item) => ({
        fullName: item.full_name,
        description: String(item.description || '').slice(0, 200),
        stars: Number(item.stargazers_count) || 0,
        url: String(item.html_url || ''),
      }));
    return { items };
  });

  handle('skill:online-list', async (payload) => {
    const parsed = parseGitHubSource(payload && payload.source, (payload && payload.path) || 'skills');
    if (!parsed) throw new Error('无法识别的来源，请填写 owner/repo 或 GitHub 链接');
    if (parsed.type === 'raw') {
      if (!isAllowedSkillUrl(parsed.url)) throw new Error('只允许从 GitHub 导入技能');
      const fileName = decodeURIComponent(new URL(parsed.url).pathname.split('/').filter(Boolean).pop() || 'skill.md');
      return {
        source: parsed,
        items: [{ type: 'file', name: fileName.replace(/\.[^.]+$/, ''), path: fileName, downloadUrl: parsed.url, size: 0 }],
      };
    }
    const encodedPath = parsed.path.split('/').map(encodeURIComponent).join('/');
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/contents/${encodedPath}`
      + (parsed.ref ? `?ref=${encodeURIComponent(parsed.ref)}` : '');
    const res = await fetch(apiUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MuseDeck' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) throw new Error('未找到该目录，请确认仓库是公开的且路径正确');
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}，请稍后重试`);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('该路径不是目录，单个文件请使用文件链接');
    const items = data
      .filter((entry) => entry && (entry.type === 'dir' || (entry.type === 'file'
        && /\.(md|markdown|txt)$/i.test(entry.name || '')
        && Number(entry.size || 0) <= MAX_ONLINE_SKILL_BYTES
        && typeof entry.download_url === 'string' && entry.download_url)))
      .map((entry) => (entry.type === 'dir'
        ? {
          type: 'dir',
          name: String(entry.name),
          path: String(entry.path || entry.name),
          downloadUrl: null,
          size: 0,
        }
        : {
          type: 'file',
          name: String(entry.name).replace(/\.[^.]+$/, ''),
          path: String(entry.path || entry.name),
          downloadUrl: entry.download_url,
          size: Number(entry.size || 0),
        }))
      .sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : (a.type === 'dir' ? -1 : 1)));
    return { source: parsed, items };
  });

  handle('skill:online-import', async (payload) => {
    const previewOnly = Boolean(payload && typeof payload === 'object' && payload.preview === true);
    if (!previewOnly && ctx.state.skills.length >= MAX_SKILLS) throw new Error(`技能数量已达上限（${MAX_SKILLS} 个）`);
    const target = typeof payload === 'string' ? payload.trim() : String((payload && payload.downloadUrl) || '').trim();
    if (!isAllowedSkillUrl(target)) throw new Error('只允许从 GitHub 导入技能');
    const res = await fetch(target, {
      headers: { 'User-Agent': 'MuseDeck' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`下载失败：GitHub 返回 ${res.status}`);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_ONLINE_SKILL_BYTES) throw new Error('文件过大（超过 256 KB）');
    const text = await readResponseTextLimited(res, MAX_ONLINE_SKILL_BYTES);
    let fileName = 'skill.md';
    try {
      fileName = decodeURIComponent(new URL(target).pathname.split('/').filter(Boolean).pop() || fileName);
    } catch {
      // keep fallback name
    }
    const skill = parseSkillMarkdown(fileName, text);
    if (!skill.content.trim()) throw new Error('文件里没有可用的技能指令');
    skill.source = target;
    if (previewOnly) return { preview: skill };
    const existingIndex = ctx.state.skills.findIndex((entry) => entry.source && entry.source === target);
    if (existingIndex >= 0) {
      const current = ctx.state.skills[existingIndex];
      const updated = normalizeSkill({
        ...current,
        name: skill.name,
        description: skill.description,
        content: skill.content,
        source: target,
        updatedAt: new Date().toISOString(),
      });
      ctx.state.skills[existingIndex] = updated;
      persist('skill-online-updated');
      return { ...updated, updated: true };
    }
    const sameName = ctx.state.skills.filter((entry) => entry.name === skill.name).length;
    if (sameName) skill.name = `${skill.name} (${sameName + 1})`.slice(0, 40);
    ctx.state.skills.push(skill);
    persist('skill-online-imported');
    return skill;
  });

  handle('network:audit', async () => {
    const accounts = ctx.state.accounts;
    const results = [];
    const directAccounts = accounts.filter((account) => account.proxy.mode === 'direct');
    let directResult = null;
    if (directAccounts.length) {
      directResult = await testProxy({ mode: 'direct' }, { timeoutMs: 12000 });
    }
    const remoteAccounts = accounts.filter((account) => isRemote(account.proxy));
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, remoteAccounts.length) }, async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= remoteAccounts.length) return;
        const account = remoteAccounts[index];
        const res = await testProxy(account.proxy, { timeoutMs: 12000 });
        results.push({
          id: account.id,
          name: account.name,
          mode: account.proxy.mode,
          proxy: describeProxy(account.proxy),
          ok: Boolean(res.ok),
          ip: res.ok ? res.ip || '' : '',
          latencyMs: res.latencyMs || 0,
          error: res.ok ? '' : res.error || '检测失败',
        });
      }
    });
    await Promise.all(workers);
    for (const account of accounts) {
      if (account.proxy.mode === 'system') {
        results.push({
          id: account.id,
          name: account.name,
          mode: 'system',
          proxy: '跟随系统',
          ok: false,
          unknown: true,
          ip: '',
          latencyMs: 0,
          error: '跟随系统代理，无法单独检测出口',
        });
      } else if (account.proxy.mode === 'direct') {
        const ok = Boolean(directResult && directResult.ok);
        results.push({
          id: account.id,
          name: account.name,
          mode: 'direct',
          proxy: '直连',
          ok,
          ip: ok ? directResult.ip || '' : '',
          latencyMs: ok ? directResult.latencyMs || 0 : 0,
          error: ok ? '' : (directResult && directResult.error) || '直连检测失败',
        });
      }
    }
    const order = new Map(accounts.map((account, index) => [account.id, index]));
    results.sort((a, b) => (order.get(a.id) || 0) - (order.get(b.id) || 0));
    await enrichAuditGeo(accounts, results, ctx.state.settings);
    return { checkedAt: new Date().toISOString(), results, ...summarizeAudit(results) };
  });

  handle('clipboard:write', (text) => {
    if (typeof text !== 'string' || !text.length) throw new Error('没有可复制的内容');
    clipboard.writeText(text.slice(0, 200000));
    return true;
  });

  handle('proxy:test', async (payload) => {
    const proxy = normalizeProxy(payload);
    // The editor leaves the password blank to mean "keep the saved one";
    // testing with an empty password always 403s. Reuse a stored password
    // only for the exact host/port/username it belongs to, never for a new
    // target the renderer just pointed the test at.
    if (!proxy.password && payload && typeof payload === 'object') {
      const byId = payload.accountId
        ? (ctx.state.accounts || []).find((entry) => entry.id === payload.accountId)
        : null;
      const byUsername = !byId && proxy.username
        ? (ctx.state.accounts || []).find((entry) => entry.proxy
          && proxyTargetKey(entry.proxy) === proxyTargetKey(proxy))
        : null;
      const owner = byId || byUsername;
      const stored = owner && owner.proxy && proxyTargetKey(owner.proxy) === proxyTargetKey(proxy)
        ? owner.proxy.password || ''
        : '';
      if (stored) proxy.password = stored;
    }
    return testProxy(proxy, { timeoutMs: 15000 });
  });

  handle('dialog:avatar', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '选择头像',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const image = nativeImage.createFromPath(result.filePaths[0]);
    if (image.isEmpty()) throw new Error('无法读取该图片');
    let dataUrl = image.resize({ width: 128, height: 128, quality: 'good' }).toDataURL();
    if (dataUrl.length > MAX_AVATAR_BYTES) {
      dataUrl = image.resize({ width: 96, height: 96, quality: 'good' }).toDataURL();
    }
    if (dataUrl.length > MAX_AVATAR_BYTES) throw new Error('图片过大，请换一张');
    return dataUrl;
  });

  handle('dialog:directory', async (current) => {
    const win = ctx.dashboard();
    const options = {
      title: '选择下载目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: typeof current === 'string' && fs.existsSync(current) ? current : app.getPath('downloads'),
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('dialog:pick-backup', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '选择 MuseDeck 备份',
      properties: ['openFile'],
      filters: [{ name: 'MuseDeck 备份', extensions: ['musedeck', 'bin'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('backup:export', async (password) => {
    if (!ctx.state.accounts.length) throw new Error('还没有账号可以导出');
    const win = ctx.dashboard();
    const options = {
      title: '导出加密备份',
      defaultPath: path.join(app.getPath('documents'), `MuseDeck-backup-${timestamp()}.musedeck`),
      filters: [{ name: 'MuseDeck 备份', extensions: ['musedeck'] }],
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    return exportBackup({
      accounts: ctx.state.accounts,
      settings: ctx.state.settings,
      skills: ctx.state.skills,
      agents: ctx.state.agents || [],
      groups: ctx.state.groups,
      chatHistory: ctx.getChatHistory ? ctx.getChatHistory() : {},
      password,
      filePath: result.filePath,
      appVersion: app.getVersion(),
    });
  });

  handle('backup:import', async (filePath, password) => {
    const result = await importBackup({ filePath, password });
    const merged = mergeBackupData(ctx.state, result);
    ctx.state.skills.push(...merged.skillsToAppend);
    ctx.state.accounts.push(...merged.accountsToAppend);
    if (!Array.isArray(ctx.state.agents)) ctx.state.agents = [];
    ctx.state.agents.push(...(merged.agentsToAppend || []));
    if (!Array.isArray(ctx.state.groups)) ctx.state.groups = [];
    ctx.state.groups.push(...merged.groupsToAppend);
    const remappedChatHistory = remapChatHistory(result.chatHistory, {
      accountIdMap: merged.accountIdMap,
      agentIdMap: merged.agentIdMap,
      groupIdMap: merged.groupIdMap,
    });
    if (ctx.mergeChatHistory && Object.keys(remappedChatHistory).length) {
      ctx.mergeChatHistory(remappedChatHistory);
    }
    persist('backup-imported');
    return {
      imported: result.accounts.length,
      skillsImported: merged.skillsToAppend.length,
      groupsImported: merged.groupsToAppend.length,
      skipped: result.skipped.length,
      cookiesRestored: result.cookiesRestored,
      cookiesFailed: result.cookiesFailed,
      exportedAt: result.exportedAt,
      chatHistory: remappedChatHistory,
    };
  });

  handle('settings:update', (patch) => {
    const previousSpoof = ctx.state.settings.fingerprintSpoof !== false;
    const incoming = { ...(patch || {}) };
    const currentPool = ctx.state.settings.proxyPool || {};
    if (incoming.proxyPool && typeof incoming.proxyPool === 'object' && !Array.isArray(incoming.proxyPool)) {
      const pool = { ...incoming.proxyPool };
      const passwordProvided = typeof pool.password === 'string' && Boolean(pool.password);
      if (passwordProvided) {
        // A newly entered pool password must not be shadowed by stale
        // ciphertext if DPAPI encryption fails on the next save.
        pool.passwordEnc = '';
      } else if (currentPool.password) {
        pool.password = currentPool.password;
      } else if (!pool.passwordEnc && currentPool.passwordEnc) {
        pool.passwordEnc = currentPool.passwordEnc;
      }
      const hasStoredSecret = Boolean(currentPool.password || currentPool.passwordEnc);
      if (!passwordProvided && hasStoredSecret
        && proxyPoolTargetKey(currentPool) !== proxyPoolTargetKey(pool)) {
        throw new Error('修改代理池地址、端口或用户名模板后，请重新填写代理池密码');
      }
      incoming.proxyPool = pool;
    }
    const next = normalizeSettings({ ...ctx.state.settings, ...incoming });
    ctx.state.settings = next;
    if (previousSpoof !== (next.fingerprintSpoof !== false)) {
      windows.refreshAllFingerprints();
    }
    ctx.applySettings();
    persist('settings-updated');
    return publicSettings(next);
  });

  // ---------------------------------------------------------------------------
  // Full-series (全系列) thin control plane. Project files stay authoritative;
  // only the schema-validated sidecar inside each project is written.
  // ---------------------------------------------------------------------------
  function seriesList() {
    if (!Array.isArray(ctx.state.series)) ctx.state.series = [];
    return ctx.state.series;
  }

  function requireSeries(id) {
    const entry = seriesList().find((item) => item.id === id);
    if (!entry) throw new Error('系列不存在或尚未登记');
    return entry;
  }

  function inspectSeries(entry) {
    try {
      return { entry, project: seriesProject.inspectProject(entry.projectDir), error: '' };
    } catch (err) {
      return { entry, project: null, error: err.message };
    }
  }

  handle('series:catalog', () => ({
    tracks: TRACK_CARDS,
    roles: ROLE_CARDS,
    gates: GATE_LABELS,
    limits: { max: MAX_TASK_CARD, compact: COMPACT_TASK_CARD },
  }));

  handle('series:add', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const projectDir = typeof raw.projectDir === 'string' ? raw.projectDir.trim() : '';
    if (!projectDir) throw new Error('请选择 short-drama 项目目录');
    const inspected = seriesProject.inspectProject(projectDir);
    if (inspected.sidecarError) {
      throw new Error(`${inspected.sidecarError}；为避免覆盖人工数据，请先手动处理 .musedeck/state.json`);
    }
    const trackId = normalizeTrackId(raw.trackId);
    if (!trackId) throw new Error('请选择有效的片型');
    const list = seriesList();
    const dirKey = inspected.projectDir.toLowerCase();
    let entry = list.find((item) => item.projectDir.toLowerCase() === dirKey);
    const groupId = typeof raw.groupId === 'string' && (ctx.state.groups || []).some((g) => g.id === raw.groupId)
      ? raw.groupId
      : '';
    const requestedEpisode = typeof raw.activeEpisode === 'string' ? raw.activeEpisode.trim().toUpperCase() : '';
    const episodes = inspected.episodes.map((ep) => ep.episode);
    const activeEpisode = episodes.includes(requestedEpisode)
      ? requestedEpisode
      : (episodes.includes(entry && entry.activeEpisode) ? entry.activeEpisode : (episodes[0] || ''));
    seriesProject.configureProject(inspected.projectDir, {
      seriesId: inspected.seriesId,
      trackId,
      activeEpisode,
    });
    if (entry) {
      entry.title = inspected.title;
      entry.trackId = trackId;
      entry.activeEpisode = activeEpisode;
      if (raw.groupId !== undefined) entry.groupId = groupId;
    } else {
      let id = inspected.seriesId;
      if (list.some((item) => item.id === id)) id = `${id}-${list.length + 1}`;
      entry = {
        id,
        title: inspected.title,
        projectDir: inspected.projectDir,
        trackId,
        groupId,
        activeEpisode,
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
    }
    persist('series-added');
    return inspectSeries(entry);
  });

  handle('series:list', () => seriesList().map(inspectSeries));

  handle('series:update', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const patch = raw.patch && typeof raw.patch === 'object' && !Array.isArray(raw.patch) ? raw.patch : {};
    let inspected = null;
    try {
      inspected = seriesProject.inspectProject(entry.projectDir);
    } catch (err) {
      if (patch.trackId !== undefined || patch.activeEpisode !== undefined) {
        throw new Error(`项目目录不可用：${err.message}`);
      }
    }
    const episodes = inspected ? inspected.episodes.map((ep) => ep.episode) : [];
    let nextTrack = entry.trackId;
    if (patch.trackId !== undefined) {
      nextTrack = normalizeTrackId(patch.trackId);
      if (!nextTrack) throw new Error('片型无效');
    }
    let nextEpisode = entry.activeEpisode;
    if (patch.activeEpisode !== undefined) {
      const ep = typeof patch.activeEpisode === 'string' ? patch.activeEpisode.trim().toUpperCase() : '';
      if (ep && !episodes.includes(ep)) throw new Error(`分集不存在：${ep}`);
      nextEpisode = ep;
    }
    if (inspected) {
      // Write the sidecar first: a corrupt sidecar throws here and must leave
      // the in-memory registry untouched.
      seriesProject.configureProject(entry.projectDir, {
        seriesId: inspected.seriesId,
        trackId: nextTrack,
        activeEpisode: nextEpisode,
      });
    }
    entry.trackId = nextTrack;
    entry.activeEpisode = nextEpisode;
    if (patch.groupId !== undefined) {
      const groupId = typeof patch.groupId === 'string' ? patch.groupId : '';
      entry.groupId = (ctx.state.groups || []).some((g) => g.id === groupId) ? groupId : '';
    }
    persist('series-updated');
    return inspectSeries(entry);
  });

  handle('series:remove', (id) => {
    const list = seriesList();
    const index = list.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('系列不存在或尚未登记');
    const [removed] = list.splice(index, 1);
    persist('series-removed');
    return { id: removed.id, title: removed.title, projectDir: removed.projectDir };
  });

  handle('series:task-card', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const roleKey = normalizeRoleKey(raw.roleKey);
    if (!roleKey) throw new Error('请选择有效的岗位 roleKey');
    const inspected = seriesProject.inspectProject(entry.projectDir);
    const episodes = inspected.episodes.map((ep) => ep.episode);
    const episode = (typeof raw.episode === 'string' && raw.episode.trim().toUpperCase()) || entry.activeEpisode || episodes[0] || 'EP001';
    const epInfo = inspected.episodes.find((ep) => ep.episode === episode) || null;
    const toLines = (value) => (Array.isArray(value) ? value : String(value || '').split(/\r?\n/))
      .map((item) => (typeof item === 'string' ? item.trim() : item))
      .filter(Boolean);
    const shotIds = toLines(raw.shotIds).map((item) => String(item).toUpperCase());
    if (epInfo) {
      for (const shotId of shotIds) {
        if (!epInfo.shots.some((shot) => shot.id === shotId)) {
          throw new Error(`镜头 ${shotId} 不在 ${episode} 的分镜.md 中`);
        }
      }
    } else if (shotIds.length) {
      throw new Error(`分集不存在：${episode}`);
    }
    const episodeShotLines = epInfo ? epInfo.shots.map((shot) => `${shot.id}${shot.title ? `：${shot.title}` : ''}`) : [];
    const autoLocked = shotIds.length
      ? shotIds.map((shotId) => ({ id: shotId, text: '本镜已选入任务卡，镜号原文锁定' }))
      : [];
    const lockedAnchors = raw.lockedAnchors !== undefined && String(raw.lockedAnchors || '').trim()
      ? toLines(raw.lockedAnchors)
      : autoLocked;
    const secondaryAnchors = raw.secondaryAnchors !== undefined && String(raw.secondaryAnchors || '').trim()
      ? toLines(raw.secondaryAnchors)
      : (epInfo && !shotIds.length ? epInfo.anchors.slice(0, 8).map((id) => ({ id })) : []);
    const result = buildRoleTaskCard({
      trackId: entry.trackId,
      roleKey,
      seriesTitle: entry.title,
      seriesId: entry.id,
      episode,
      memberName: raw.memberName,
      task: raw.task,
      extra: raw.extra,
      handoff: raw.handoff,
      lockedAnchors,
      secondaryAnchors,
      nextRole: raw.nextRole,
      budgetNote: raw.budgetNote,
      compact: Boolean(raw.compact),
      storyBible: raw.storyBible,
    });
    return { ...result, episode, episodeShotLines, roleName: ROLE_BY_KEY[roleKey].name };
  });

  handle('series:inbox-write', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const written = seriesProject.writeInboxFile(entry.projectDir, { name: raw.name, content: raw.content });
    return { file: written.file, path: written.path };
  });

  handle('series:inbox-task-card', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const text = typeof raw.text === 'string' ? raw.text : '';
    if (!text.trim()) throw new Error('任务卡内容不能为空');
    if (text.length > MAX_TASK_CARD) throw new Error(`任务卡超过 ${MAX_TASK_CARD} 字上限`);
    const role = normalizeRoleKey(raw.roleKey) || 'task';
    const episode = (typeof raw.episode === 'string' && raw.episode.trim().toUpperCase()) || entry.activeEpisode || 'EP001';
    const name = raw.name || `task-${episode}-${role}.md`;
    const written = seriesProject.writeInboxFile(entry.projectDir, { name, content: text });
    return { file: written.file, path: written.path };
  });

  handle('series:attach', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const result = seriesProject.attachOutboxFile(entry.projectDir, {
      file: raw.file,
      targetType: raw.targetType,
      targetId: raw.targetId,
      note: raw.note,
    });
    return { attachment: result.attachment, duplicate: result.duplicate };
  });

  handle('series:detach', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const result = seriesProject.detachAttachment(entry.projectDir, raw.attachmentId);
    return { removed: result.removed };
  });

  handle('series:set-gate', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const result = seriesProject.setGate(entry.projectDir, {
      gate: raw.gate,
      status: raw.status,
      note: raw.note,
      trackId: entry.trackId,
    });
    return { gate: result.gate, entry: result.entry };
  });

  handle('series:review-add', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const result = seriesProject.addReview(entry.projectDir, {
      episode: raw.episode || entry.activeEpisode,
      shotId: raw.shotId,
      verdict: raw.verdict,
      roleKey: raw.roleKey,
      note: raw.note,
    });
    return { review: result.review };
  });

  handle('series:select-take', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const entry = requireSeries(raw.id);
    const result = seriesProject.selectTake(entry.projectDir, {
      episode: raw.episode || entry.activeEpisode,
      shotId: raw.shotId,
      file: raw.file,
    });
    return { selection: result.selection };
  });

  handle('series:install-roles', (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const requested = raw.all === true
      ? ROLE_CARDS.map((role) => role.roleKey)
      : (Array.isArray(raw.roleKeys) ? raw.roleKeys : [raw.roleKey]).map(normalizeRoleKey).filter(Boolean);
    if (!requested.length) throw new Error('请指定要安装的岗位 roleKey');
    const unique = [...new Set(requested)];
    for (const key of unique) {
      if (!ROLE_BY_KEY[key]) throw new Error(`未知 roleKey：${key}`);
    }
    const skillIdByRole = (list) => {
      const map = new Map();
      for (const skill of list) {
        const key = resolveRoleKey(skill);
        if (key && !map.has(key)) map.set(key, skill);
      }
      return map;
    };
    const existing = skillIdByRole(ctx.state.skills);
    const missing = unique.filter((key) => !existing.has(key));
    if (ctx.state.skills.length + missing.length > MAX_SKILLS) {
      throw new Error(`技能总数上限 ${MAX_SKILLS}，当前已安装 ${ctx.state.skills.length}，还需 ${missing.length} 个位置`);
    }
    const installed = [];
    const skipped = [];
    for (const key of unique) {
      if (existing.has(key)) {
        skipped.push({ roleKey: key, skillId: existing.get(key).id });
        continue;
      }
      const role = ROLE_BY_KEY[key];
      const skill = normalizeSkill({
        name: `全系列·${role.name}`.slice(0, 40),
        description: role.description,
        group: '全系列',
        content: role.content,
        roleKey: key,
      });
      ctx.state.skills.push(skill);
      installed.push(skill);
    }
    if (installed.length) persist('skill-created');
    return { installed, skipped };
  });

  handle('series:open-project', async (id) => {
    const entry = requireSeries(id);
    if (!fs.existsSync(entry.projectDir)) throw new Error('项目目录不存在');
    const err = await shell.openPath(entry.projectDir);
    if (err) throw new Error(err);
    return true;
  });

  handle('series:pick-toonflow', async () => {
    const current = ctx.state.settings && typeof ctx.state.settings.toonflowPath === 'string'
      ? ctx.state.settings.toonflowPath
      : '';
    const options = {
      title: '选择 Toonflow 启动程序（startupLauncher.exe / Toonflow.exe）',
      properties: ['openFile'],
      filters: [{ name: 'Toonflow 启动程序', extensions: ['exe'] }],
    };
    if (current && fs.existsSync(path.dirname(current))) options.defaultPath = path.dirname(current);
    const win = ctx.dashboard();
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  handle('series:open-toonflow', async () => {
    const configured = ctx.state.settings && typeof ctx.state.settings.toonflowPath === 'string'
      ? ctx.state.settings.toonflowPath.trim()
      : '';
    const localAppData = process.env.LOCALAPPDATA || '';
    const candidates = [
      configured,
      localAppData ? path.join(localAppData, 'local.toonflow.desktop', 'stable', 'app', 'Resources', 'app', 'startupLauncher.exe') : '',
    ].filter(Boolean);
    const target = candidates.find((candidate) => fs.existsSync(candidate));
    if (!target) {
      throw new Error('未找到 Toonflow 启动程序，请先点击“设置 Toonflow 路径”选择 startupLauncher.exe');
    }
    const err = await shell.openPath(target);
    if (err) throw new Error(err);
    return { target };
  });

  handle('media:open', async (url) => {
    const resolved = resolveMediaFile(ctx.paths && ctx.paths.mediaDir, url);
    if (!resolved || !fs.existsSync(resolved.filePath)) throw new Error('本地媒体文件不存在');
    const err = await shell.openPath(resolved.filePath);
    if (err) throw new Error(err);
    return true;
  });

  handle('shell:open-data-dir', async () => {
    const err = await shell.openPath(ctx.paths.dataDir);
    if (err) throw new Error(err);
    return true;
  });

  handle('shell:open-logs', async () => {
    const err = await shell.openPath(ctx.paths.logDir);
    if (err) throw new Error(err);
    return true;
  });

  handle('shell:open-releases', async () => {
    const info = appInfo({ app, paths: ctx.paths, version: app.getVersion() });
    if (!info.releasesUrl) throw new Error('尚未配置发布地址');
    await shell.openExternal(info.releasesUrl);
    return true;
  });
}

module.exports = { registerIpc };
