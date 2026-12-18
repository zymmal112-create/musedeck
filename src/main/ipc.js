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
const { resolveMediaFile, mediaUrlFor, MEDIA_FILE_RE } = require('./lib/mediaProtocol');
const { emptyCanvas } = require('./lib/canvas');
const { executeAgentTurn } = require('./lib/agentProvider');
const { suggestionFromGeo } = require('./lib/fingerprint');
const { buildPoolProxy, pickState, pickCity, poolAppliesTo, timezoneForState, geoForCity, poolLocale } = require('./lib/proxypool');
const { summarizeAudit } = require('./lib/network');
const { exportBackup, importBackup, mergeBackupData, remapChatHistory } = require('./backup');
const { isMuseUrl } = require('./windows');
const { chooseBestAccount, isExhausted } = require('./lib/quota');
const { publicState, publicAccount, publicSettings, publicAgent, appInfo } = require('./view');
const { validateIpcArgs } = require('./lib/ipcContract');
const { discoverConfig: discoverToonflowConfig, ToonflowMcpClient, buildStatus: buildToonflowStatus, webUrlFor: toonflowWebUrl, readDesktopRuntime: readToonflowDesktopRuntime, pickConnection: pickToonflowConnection, buildToolCall: buildToonflowToolCall } = require('./lib/toonflowMcp');
const { TOONFLOW_GUIDE_FULL, TOONFLOW_GUIDE_COMPACT, composeAccountDrivePrompt } = require('./lib/toonflowGuide');
const { createToonflowBridge } = require('./lib/toonflowBridge');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const TOONFLOW_VIEW_ID = 'toonflow-workspace';
const TOONFLOW_BLOCK_RE = /```toonflow[\s\S]*?```/gi;

function stripToonflowBlocks(text) {
  return String(text || '').replace(TOONFLOW_BLOCK_RE, '').trim();
}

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
    const agent = payload && payload.memberKind === 'agent'
      ? (ctx.state.agents || []).find((entry) => entry.id === payload.id) || null
      : null;
    if (payload && payload.memberKind === 'agent' && !agent) throw new Error('Agent 不存在或已被删除');
    if (!agent && !ctx.group) throw new Error('群聊模块尚未就绪');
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
    const drive = Boolean(payload && payload.toonflowDrive === true);
    // Full tool results come back through a dedicated field instead of being
    // squeezed into the 1500-char user message, so the agent can read node
    // IDs, configs and errors and decide the next call.
    const toolResult = drive && typeof (payload && payload.toolResult) === 'string'
      ? payload.toolResult.slice(0, 16000)
      : '';
    if (agent) {
      let prompt = buildTurnPrompt({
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
      if (drive) prompt = `${prompt}\n\n${TOONFLOW_GUIDE_FULL}`;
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
        toolResult,
        toolGuide: drive ? TOONFLOW_GUIDE_FULL : '',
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
    const basePrompt = installNeeded
      ? `${buildSkillInstallPrompt({
        member: { name: memberName },
        skill: installSkill,
        notice: noticeText,
        single,
      })}\n\n${taskPrompt}`
      : taskPrompt;
    // Browser accounts go through group.turn, which clamps prompts to 6000
    // chars. Compose the compact guide and full tool results under that
    // ceiling instead of letting the tail (the guide) be cut off.
    const prompt = drive
      ? composeAccountDrivePrompt(basePrompt, { guide: TOONFLOW_GUIDE_COMPACT, toolResult })
      : basePrompt;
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
      const replyText = stripToonflowBlocks(result.text) || String(result.text || '').trim()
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

  // ---- Muse 创作：直接输入提示词 + 参考素材，由 Muse 网页版完成生成 ----
  // No third-party workbench or paid model is involved: references are
  // injected into Muse's own composer file input and the prompt is typed into
  // the same Remy chat, then the reply text and generated media are collected.
  const MUSE_MAX_REFS = 8;
  const MUSE_MAX_PROMPT = 6000;
  const MUSE_MAX_REF_BYTES = 200 * 1024 * 1024;
  const MUSE_GENERATE_TIMEOUT_MS = 20 * 60 * 1000;
  const MUSE_REF_EXTS = {
    image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'],
    video: ['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'],
  };

  function museRefKind(filePath) {
    const ext = path.extname(String(filePath || '')).toLowerCase();
    if (MUSE_REF_EXTS.image.includes(ext)) return 'image';
    if (MUSE_REF_EXTS.video.includes(ext)) return 'video';
    return '';
  }

  function describeMuseReference(filePath) {
    const raw = String(filePath || '').trim();
    if (!raw) throw new Error('参考素材路径无效');
    let stat;
    try {
      stat = fs.statSync(raw);
    } catch {
      throw new Error(`参考素材不存在：${path.basename(raw)}`);
    }
    if (!stat.isFile()) throw new Error(`参考素材不是文件：${path.basename(raw)}`);
    const kind = museRefKind(raw);
    if (!kind) throw new Error(`不支持的参考素材格式：${path.basename(raw)}（仅支持图片或视频）`);
    if (stat.size > MUSE_MAX_REF_BYTES) throw new Error(`参考素材过大：${path.basename(raw)}（单个不超过 200 MB）`);
    return { path: raw, name: path.basename(raw), size: stat.size, kind };
  }

  // Canvas edges reference Muse output through its local custom-scheme URL.
  // Resolve those back to the media file on disk before attaching, so the
  // same validation (type, size, existence) applies to manual and linked refs.
  function resolveMuseReferencePath(item) {
    const raw = String(item || '').trim();
    if (!/^musedeck-media:\/\//i.test(raw)) return raw;
    const resolved = resolveMediaFile(ctx.paths && ctx.paths.mediaDir, raw);
    if (!resolved) throw new Error('参考素材链接无效或已失效');
    if (!fs.existsSync(resolved.filePath)) throw new Error('参考素材不存在或已失效（画布媒体文件未找到）');
    return resolved.filePath;
  }

  function normalizeMuseReferences(input) {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new Error('参考素材列表格式无效');
    if (input.length > MUSE_MAX_REFS) throw new Error(`参考素材最多 ${MUSE_MAX_REFS} 个`);
    const seen = new Set();
    const list = [];
    for (const item of input) {
      if (typeof item !== 'string') throw new Error('参考素材路径格式无效');
      const ref = describeMuseReference(resolveMuseReferencePath(item));
      const key = ref.path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(ref);
    }
    return list;
  }

  handle('muse:pick-references', async () => {
    const win = ctx.dashboard();
    const options = {
      title: '选择参考素材（图片或视频，可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '图片和视频', extensions: [...MUSE_REF_EXTS.image, ...MUSE_REF_EXTS.video].map((ext) => ext.slice(1)) },
        { name: '图片', extensions: MUSE_REF_EXTS.image.map((ext) => ext.slice(1)) },
        { name: '视频', extensions: MUSE_REF_EXTS.video.map((ext) => ext.slice(1)) },
      ],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !Array.isArray(result.filePaths) || !result.filePaths.length) return [];
    if (result.filePaths.length > MUSE_MAX_REFS) throw new Error(`一次最多选择 ${MUSE_MAX_REFS} 个参考素材`);
    return result.filePaths.map(describeMuseReference);
  });

  handle('muse:generate', async (payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const account = requireAccount(data.id);
    if (!ctx.group) throw new Error('群聊模块尚未就绪');
    const prompt = String(data.prompt || '').replace(/\u0000/g, '').trim();
    if (!prompt) throw new Error('请输入提示词');
    if (prompt.length > MUSE_MAX_PROMPT) throw new Error(`提示词不能超过 ${MUSE_MAX_PROMPT} 字`);
    const references = normalizeMuseReferences(data.references);
    const timeoutMs = Number.isFinite(Number(data.timeoutMs)) && Number(data.timeoutMs) > 0
      ? Number(data.timeoutMs)
      : MUSE_GENERATE_TIMEOUT_MS;
    const result = await ctx.group.turn({
      id: account.id,
      prompt,
      timeoutMs,
      attachments: references.map((ref) => ref.path),
    });
    return { id: account.id, prompt, references, result };
  });

  handle('muse:stop', async (id) => {
    const account = requireAccount(id);
    if (!ctx.group) throw new Error('群聊模块尚未就绪');
    if (typeof ctx.group.stop !== 'function') return { stopped: false, reason: 'unsupported' };
    const result = await ctx.group.stop(account.id);
    return { stopped: Boolean(result && result.ok), reason: (result && result.reason) || '' };
  });

  // ---- 无限画布：节点/连线/视口由主进程校验并落盘到 canvas.json ----
  handle('canvas:get', () => {
    if (!ctx.canvasStore) return emptyCanvas();
    return ctx.canvasStore.load();
  });

  handle('canvas:save', (payload) => {
    if (!ctx.canvasStore) throw new Error('画布存储未就绪');
    return ctx.canvasStore.save(payload);
  });

  // 画布素材节点：把用户选中的本地图片/视频复制进受控媒体目录，返回 musedeck-media:// 地址，
  // 这样素材节点可以直接预览，也能像生成结果一样再次作为 Muse 参考素材。
  handle('canvas:import-media', async (paths) => {
    if (!Array.isArray(paths)) throw new Error('素材列表格式无效');
    if (!paths.length) return [];
    if (paths.length > MUSE_MAX_REFS) throw new Error(`一次最多导入 ${MUSE_MAX_REFS} 个素材`);
    const mediaDir = ctx.paths && ctx.paths.mediaDir;
    if (!mediaDir) throw new Error('媒体目录未就绪');
    fs.mkdirSync(mediaDir, { recursive: true });
    const root = path.resolve(mediaDir);
    const imported = [];
    for (const input of paths) {
      if (typeof input !== 'string') throw new Error('素材路径格式无效');
      const ref = describeMuseReference(input);
      if (!path.isAbsolute(ref.path)) throw new Error('素材路径无效');
      const sourcePath = path.resolve(ref.path);
      const ext = path.extname(sourcePath).toLowerCase();
      const inMediaDir = path.dirname(sourcePath).toLowerCase() === root.toLowerCase()
        && MEDIA_FILE_RE.test(path.basename(sourcePath));
      let filename = path.basename(sourcePath);
      if (!inMediaDir) {
        filename = `canvas-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}${ext}`;
        fs.copyFileSync(sourcePath, path.join(root, filename));
      }
      const url = mediaUrlFor(filename);
      if (!url) throw new Error('素材文件名无效');
      imported.push({ kind: ref.kind, src: url, name: ref.name, size: ref.size });
    }
    return imported;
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

  // ---- Toonflow 内嵌工作台 + 官方本地 MCP（Streamable HTTP） ----
  // Single-window design: MuseDeck starts the Toonflow host in the background
  // (its own window is hidden), embeds its official web workbench inside the
  // MuseDeck main window, and lets Muse agents drive it through MCP tool calls.

  let toonflowClient = null;
  let toonflowClientKey = '';
  let toonflowTools = null;
  let toonflowToolsKey = '';
  let toonflowStarting = null;
  let toonflowOwnedPid = 0;
  let toonflowHideWatcher = null;
  let toonflowQueue = Promise.resolve();
  // The desktop host has its own hidden page connected over MCP, and the
  // embedded workbench registers a second connection. Remember which one is
  // the visible workbench so agent tool calls drive the page the user sees.
  let toonflowViewConnectionId = '';
  const toonflowHostConnectionIds = new Set();
  // Last project canvas opened in the embedded view; used to land back on
  // it after an in-place reload or renderer crash.
  let toonflowLastDirectory = '';
  let toonflowViewReady = false;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isPortListening(url) {
    if (!url) return Promise.resolve(false);
    let parsed;
    try { parsed = new URL(url); } catch { return Promise.resolve(false); }
    const port = Number(parsed.port) || 80;
    return new Promise((resolve) => {
      const socket = net.connect({ host: parsed.hostname, port });
      const done = (value) => { socket.destroy(); resolve(value); };
      socket.setTimeout(900);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });
  }

  function toonflowClientFor(config) {
    const key = `${config.url}|${config.token}`;
    if (!toonflowClient || toonflowClientKey !== key) {
      toonflowClient = new ToonflowMcpClient({ url: config.url, token: config.token, timeoutMs: 20000 });
      toonflowClientKey = key;
      toonflowTools = null;
      toonflowToolsKey = '';
    }
    return toonflowClient;
  }

  function summarizeToonflowStatus(status) {
    return {
      dataDir: status.dataDir,
      url: status.url,
      enabled: status.enabled,
      tokenPresent: status.tokenPresent,
      launcherPath: status.launcherPath,
      mobileLink: status.mobileLink,
      connected: status.connected,
      pageConnected: status.pageConnected,
      panel: status.panel || '',
      directory: status.directory || '',
      canvasId: status.canvasId || '',
      projects: status.projects || [],
      error: status.error || '',
    };
  }

  // Hide the Toonflow desktop host window on Windows: its web workbench is
  // embedded in MuseDeck, so a second visible window would break single-window.
  // The page and MCP server keep working while hidden (verified live).
  // On a fresh launch Toonflow first shows a splash window and only later the
  // main window, so the watcher keeps running for a while after the first hide
  // instead of exiting immediately.
  function hideToonflowHostWindow({ watch = false } = {}) {
    if (process.platform !== 'win32' || ctx.isSmoke) return;
    if (toonflowHideWatcher) return;
    const maxIterations = watch ? 120 : 4;
    const lingerAfterHide = watch ? 40 : 0;
    const script = [
      "Add-Type @'",
      'using System;',
      'using System.Runtime.InteropServices;',
      'public class MuseDeckToonflowWin {',
      '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
      '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
      '}',
      "'@",
      `$max = ${maxIterations}`,
      `$linger = ${lingerAfterHide}`,
      '$lastHid = -1',
      'for ($i = 0; $i -lt $max; $i++) {',
      '  $hid = $false',
      '  foreach ($p in (Get-Process bun, Toonflow, startupLauncher -ErrorAction SilentlyContinue)) {',
      '    try {',
      "      if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -like '*Toonflow*') {",
      '        if ([MuseDeckToonflowWin]::IsWindowVisible($p.MainWindowHandle)) {',
      '          [MuseDeckToonflowWin]::ShowWindow($p.MainWindowHandle, 0) | Out-Null',
      '          $hid = $true',
      '        }',
      '      }',
      '    } catch {}',
      '  }',
      '  if ($hid) { $lastHid = $i; if ($linger -le 0) { exit 2 } }',
      '  if ($lastHid -ge 0 -and ($i - $lastHid) -ge $linger) { exit 2 }',
      '  Start-Sleep -Milliseconds 500',
      '}',
      'if ($lastHid -ge 0) { exit 2 }',
      'exit 0',
    ].join('\n');
    try {
      const startedAt = Date.now();
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
        windowsHide: true,
        stdio: 'ignore',
      });
      toonflowHideWatcher = child;
      const clear = () => { if (toonflowHideWatcher === child) toonflowHideWatcher = null; };
      child.on('exit', (code) => {
        logger.info('Toonflow 窗口隐藏脚本结束', { code, ms: Date.now() - startedAt });
        clear();
      });
      child.on('error', (err) => {
        logger.warn('Toonflow 窗口隐藏脚本失败', { error: err.message });
        clear();
      });
      child.unref?.();
    } catch (err) {
      logger.warn('Toonflow 窗口隐藏脚本无法启动', { error: err.message });
    }
  }

  async function toonflowWaitWeb(dataDir, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    let url = toonflowWebUrl(dataDir);
    while (Date.now() < deadline) {
      url = toonflowWebUrl(dataDir);
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (res.ok) return url;
      } catch {
        // not ready yet
      }
      await sleep(500);
    }
    return '';
  }

  function connectionList(state) {
    return ((state && state.connections) || []).filter((c) => c && c.id);
  }

  // Resolve the connection that belongs to the embedded workbench. Connections
  // present before the view was mounted belong to the host's own hidden page.
  function toonflowViewConnection(state) {
    const list = connectionList(state);
    if (toonflowViewConnectionId && list.some((c) => c.id === toonflowViewConnectionId)) {
      return toonflowViewConnectionId;
    }
    toonflowViewConnectionId = '';
    const candidates = list.filter((c) => !toonflowHostConnectionIds.has(c.id));
    if (!candidates.length) return '';
    // The newest page registers last; a reloaded workbench replaces its old id.
    toonflowViewConnectionId = candidates[candidates.length - 1].id;
    return toonflowViewConnectionId;
  }

  function rememberHostConnections(state) {
    for (const conn of connectionList(state)) {
      if (conn.id !== toonflowViewConnectionId) toonflowHostConnectionIds.add(conn.id);
    }
  }

  async function openToonflowView(config, { activate = false } = {}) {
    const webUrl = await toonflowWaitWeb(config.dataDir, 15000);
    if (!webUrl || !ctx.dashboard || !ctx.dashboard()) return '';
    await windows.openExtraView({
      id: TOONFLOW_VIEW_ID,
      url: webUrl,
      title: 'Toonflow 工作台',
      partition: 'persist:musedeck-toonflow',
      activate,
    });
    return webUrl;
  }

  // Canvas tools need a Toonflow page connected over MCP. Muse agents must be
  // able to work without the user opening anything first, so when the embedded
  // workbench is not mounted we mount it and wait for its page connection.
  // Tool calls then target that page, so the workbench keeps showing the
  // project/canvas the agents operate on.
  //
  // The Toonflow SPA only finishes rendering its workspace route (home ->
  // project canvas) while the view is actually shown: a hidden view accepts
  // tool calls once a canvas is open, but a hidden home -> workspace transition
  // never settles and the MCP call times out. So the view is brought to the
  // front on first mount, when the agent opens/switches projects, and whenever
  // the workbench is still sitting on the home screen.
  async function toonflowEnsurePage(config, client, { activate = false } = {}) {
    let state = await client.getAppState();
    const mounted = typeof windows.hasExtraView === 'function' && windows.hasExtraView(TOONFLOW_VIEW_ID);
    if (!mounted) {
      rememberHostConnections(state);
      toonflowViewConnectionId = '';
      try {
        await openToonflowView(config, { activate: true });
      } catch (err) {
        logger.warn('自动打开 Toonflow 工作台失败', { error: err.message });
      }
      for (let i = 0; i < 24; i += 1) {
        await sleep(500);
        state = await client.getAppState();
        if (toonflowViewConnection(state)) return state;
      }
      return state;
    }
    const viewId = toonflowViewConnection(state);
    const viewConn = viewId ? connectionList(state).find((c) => c.id === viewId) : null;
    const atHome = !viewConn || !(viewConn.state && viewConn.state.directory);
    const activeId = typeof windows.workspaceState === 'function' ? windows.workspaceState().activeId : '';
    if ((activate || atHome) && activeId !== TOONFLOW_VIEW_ID) {
      try {
        const webUrl = toonflowWebUrl(config.dataDir);
        if (webUrl && ctx.dashboard && ctx.dashboard()) {
          await windows.openExtraView({
            id: TOONFLOW_VIEW_ID,
            url: webUrl,
            title: 'Toonflow 工作台',
            partition: 'persist:musedeck-toonflow',
            activate: true,
          });
        }
      } catch (err) {
        logger.warn('切换 Toonflow 工作台失败', { error: err.message });
      }
    }
    return state;
  }

  // Runs inside the embedded workbench once a project canvas is on screen:
  // drop the "awaiting project" veil and dismiss Toonflow's own assistant
  // overlay so the canvas (driven by Muse) is what the user sees.
  const TOONFLOW_AWAIT_SCRIPT = "(() => { document.documentElement.classList.add('musedeck-awaiting-project'); return true; })()";
  const TOONFLOW_SHOW_HOME_SCRIPT = "(() => { document.documentElement.classList.remove('musedeck-awaiting-project'); return true; })()";
  const TOONFLOW_REVEAL_SCRIPT = `(() => {
    const ws = document.querySelector('main.workspacePage');
    if (!ws) return 'waiting';
    document.documentElement.classList.remove('musedeck-awaiting-project');
    const aside = document.querySelector('aside.floatingAgent');
    const visible = aside && getComputedStyle(aside).display !== 'none' && aside.getBoundingClientRect().width > 0;
    if (!visible) return 'ready';
    const closeBtn = document.querySelector('button[aria-label="关闭对话"]');
    if (closeBtn) { closeBtn.click(); return 'closed'; }
    return 'visible';
  })()`;

  async function toonflowRunInView(code) {
    if (typeof windows.runInExtra !== 'function') return undefined;
    try {
      return await windows.runInExtra(TOONFLOW_VIEW_ID, code);
    } catch {
      return undefined;
    }
  }

  async function toonflowRevealWorkspace({ timeoutMs = 8000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let readyAt = 0;
    while (Date.now() < deadline) {
      const result = await toonflowRunInView(TOONFLOW_REVEAL_SCRIPT);
      if (result === 'closed') return true;
      if (result === 'ready' || result === 'visible') {
        if (!readyAt) readyAt = Date.now();
        // Give Toonflow's assistant overlay a moment to appear so it can be
        // dismissed too; never leave it covering the canvas.
        if (Date.now() - readyAt > 1200) return true;
      }
      await sleep(250);
    }
    await toonflowRunInView(TOONFLOW_SHOW_HOME_SCRIPT);
    return Boolean(readyAt);
  }

  // Most recently used existing project, or a fresh default project when
  // Toonflow has none yet, so the workbench always lands on a usable canvas.
  function toonflowPickOpenTarget(state, viewId) {
    const list = connectionList(state);
    const viewConn = viewId ? list.find((c) => c.id === viewId) : null;
    const source = (viewConn && viewConn.state)
      || (list.find((c) => c.state && Array.isArray(c.state.projectList)) || {}).state
      || {};
    const projectList = Array.isArray(source.projectList) ? source.projectList : [];
    const existing = projectList
      .filter((p) => p && p.directory && fs.existsSync(p.directory))
      .sort((a, b) => (Number(b.lastOpenedAt) || 0) - (Number(a.lastOpenedAt) || 0));
    if (existing.length) return existing[0].directory;
    const root = (projectList[0] && projectList[0].directory ? path.dirname(projectList[0].directory) : '')
      || state.workspaceRoot || '';
    if (!root) return '';
    try {
      fs.mkdirSync(root, { recursive: true });
      let dir = path.join(root, '我的项目');
      let n = 2;
      while (fs.existsSync(dir)) {
        dir = path.join(root, `我的项目${n}`);
        n += 1;
      }
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return '';
    }
  }

  async function toonflowOpenProjectInView(client, directory) {
    const before = await client.getAppState();
    const viewId = toonflowViewConnection(before);
    const conn = (viewId && connectionList(before).find((c) => c.id === viewId))
      || pickToonflowConnection(before, '', viewId);
    if (!conn) throw new Error('Toonflow 页面尚未连接：请先打开 Toonflow 工作台');
    await toonflowRunInView(TOONFLOW_AWAIT_SCRIPT);
    try {
      await client.callTool('openProject', { target: { connectionId: conn.id }, args: { directory } });
      toonflowLastDirectory = directory;
      for (let i = 0; i < 12; i += 1) {
        await sleep(300);
        const next = await client.getAppState();
        const cur = connectionList(next).find((c) => c.id === conn.id) || pickToonflowConnection(next, directory);
        if (cur && cur.state && cur.state.directory === directory) {
          await toonflowRevealWorkspace();
          return { state: next, connectionId: cur.id };
        }
      }
      const state = await client.getAppState();
      await toonflowRevealWorkspace({ timeoutMs: 2500 });
      return { state, connectionId: conn.id };
    } catch (err) {
      await toonflowRunInView(TOONFLOW_SHOW_HOME_SCRIPT);
      throw err;
    }
  }

  // After an in-place reload / renderer crash the embedded page boots back on
  // Toonflow's home (hidden by CSS); put the user straight back on the canvas.
  async function toonflowAutoReopen() {
    if (!toonflowViewReady || ctx.isSmoke) return;
    const activeId = typeof windows.workspaceState === 'function' ? windows.workspaceState().activeId : '';
    if (activeId !== TOONFLOW_VIEW_ID) return;
    try {
      const { client } = await toonflowClientReady();
      let state = await client.getAppState();
      for (let i = 0; i < 20 && !toonflowViewConnection(state); i += 1) {
        await sleep(500);
        state = await client.getAppState();
      }
      const viewId = toonflowViewConnection(state);
      if (!viewId) return;
      const viewConn = connectionList(state).find((c) => c.id === viewId);
      const current = (viewConn && viewConn.state && viewConn.state.directory) || '';
      if (current) {
        await toonflowRevealWorkspace({ timeoutMs: 3000 });
        return;
      }
      const target = toonflowLastDirectory && fs.existsSync(toonflowLastDirectory)
        ? toonflowLastDirectory
        : toonflowPickOpenTarget(state, viewId);
      if (!target) return;
      await toonflowOpenProjectInView(client, target);
    } catch (err) {
      logger.warn('Toonflow 页面重载后回到画布失败', { error: err.message });
    }
  }

  async function toonflowStartHost(config) {
    const child = spawn(config.launcherPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    hideToonflowHostWindow({ watch: true });
    for (let i = 0; i < 40; i += 1) {
      await sleep(1000);
      const next = discoverToonflowConfig();
      if (await isPortListening(next.url)) {
        // Wait for the web workbench too: desktopRuntime.json is written by
        // the same host process, so its pid is trustworthy only once the web
        // port answers (a stale file from a previous run may still be there).
        const webUrl = await toonflowWaitWeb(next.dataDir, 12000);
        const rt = readToonflowDesktopRuntime(next.dataDir);
        toonflowOwnedPid = rt && webUrl ? rt.pid : 0;
        return { config: next, started: true };
      }
    }
    throw new Error('已尝试启动 Toonflow，但 40 秒内未检测到 MCP 端口（请确认 Toonflow 设置→MCP 已开启）');
  }

  async function toonflowEnsureRunning() {
    if (toonflowStarting) return toonflowStarting;
    toonflowStarting = (async () => {
      let config = discoverToonflowConfig();
      if (await isPortListening(config.url)) {
        hideToonflowHostWindow();
        return { config, started: false };
      }
      if (!config.launcherPath) {
        throw new Error('未找到 Toonflow 启动程序（startupLauncher.exe），请确认 Toonflow 已正确安装');
      }
      return toonflowStartHost(config);
    })();
    try {
      return await toonflowStarting;
    } finally {
      toonflowStarting = null;
    }
  }

  async function toonflowAutoStart() {
    if (ctx.isSmoke) return { running: false, skipped: true };
    try {
      const { config, started } = await toonflowEnsureRunning();
      const webUrl = await toonflowWaitWeb(config.dataDir, 20000);
      logger.info('Toonflow 后台已就绪', { started, webUrl, ready: Boolean(webUrl) });
      return { running: true, webUrl, ready: Boolean(webUrl), started };
    } catch (err) {
      logger.warn('Toonflow 后台自启动失败', { error: err.message });
      return { running: false, error: err.message || String(err) };
    }
  }

  function toonflowShutdownIfOwned() {
    if (!toonflowOwnedPid) return;
    const pid = toonflowOwnedPid;
    toonflowOwnedPid = 0;
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // best effort
    }
  }

  async function toonflowClientReady() {
    const { config } = await toonflowEnsureRunning();
    const client = toonflowClientFor(config);
    await client.initialize();
    return { client, config };
  }

  async function toonflowSchemas(client, config, { refresh = false } = {}) {
    const key = `${config.url}|${config.token}`;
    if (refresh || !toonflowTools || toonflowToolsKey !== key) {
      const list = await client.listTools();
      toonflowTools = Array.isArray(list) ? list : [];
      toonflowToolsKey = key;
    }
    return toonflowTools;
  }

  // Bridge-only helper: create a fresh project folder, then let Toonflow's
  // openProject initialize the workspace (first canvas, project list entry).
  async function toonflowCreateProject(client, rawArgs) {
    const name = String((rawArgs && (rawArgs.name || rawArgs.title)) || '').trim();
    if (!name) throw new Error('createProject 需要 name（项目名）');
    const state = await client.getAppState();
    const viewId = toonflowViewConnection(state);
    const conn = (viewId && connectionList(state).find((c) => c.id === viewId)) || pickToonflowConnection(state);
    if (!conn) throw new Error('Toonflow 页面尚未连接：请先打开 Toonflow 工作台');
    let directory = typeof (rawArgs && rawArgs.directory) === 'string' ? rawArgs.directory.trim() : '';
    if (!directory) {
      const list = (conn.state && conn.state.projectList) || [];
      const root = list.length && list[0].directory
        ? path.dirname(list[0].directory)
        : (state.workspaceRoot || '');
      if (!root) throw new Error('找不到 Toonflow 项目根目录，请在 createProject 里传入 directory');
      const safe = name.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 60) || `project-${Date.now()}`;
      directory = path.join(root, safe);
    }
    fs.mkdirSync(directory, { recursive: true });
    await toonflowOpenProjectInView(client, directory);
    const next = await client.getAppState();
    const cur = connectionList(next).find((c) => c.id === conn.id) || pickToonflowConnection(next, directory);
    return { directory, name, canvasId: (cur && cur.state && cur.state.directory === directory && cur.state.canvasId) || '', connectionId: conn.id };
  }

  // Schema-aware single tool call with the embedded workbench's connection
  // injected. Used by the composite bridge tools and by generic calls.
  async function toonflowInvoke(client, config, tool, rawArgs) {
    if (tool === 'getAppState') {
      const { data, text } = await client.callTool('getAppState', {});
      return data !== null ? data : text;
    }
    let schemas = await toonflowSchemas(client, config);
    if (!schemas.some((entry) => entry && entry.name === tool)) {
      schemas = await toonflowSchemas(client, config, { refresh: true });
    }
    if (!schemas.some((entry) => entry && entry.name === tool)) {
      throw new Error(`未知的 Toonflow 工具：${tool}`);
    }
    const state = await client.getAppState();
    const call = buildToonflowToolCall(tool, rawArgs, { tools: schemas, state, preferConnectionId: toonflowViewConnection(state) });
    const { data, text } = await client.callTool(call.name, call.args);
    return data !== null ? data : text;
  }

  async function toonflowExecuteOne(client, config, action, context = {}) {
    const tool = String((action && action.tool) || '').trim();
    if (!tool) throw new Error('缺少工具名');
    const rawArgs = action && action.arguments && typeof action.arguments === 'object' && !Array.isArray(action.arguments)
      ? action.arguments
      : {};
    if (tool === 'createProject') return toonflowCreateProject(client, rawArgs);
    // Composite bridge tools save the agent several round trips: one call
    // returns the project/canvas/node digest, creates a media node with prompt
    // and config, imports Muse-generated media, or submits and polls a generation.
    const bridge = createToonflowBridge({
      call: (name, args) => toonflowInvoke(client, config, name, args),
      preferConnectionId: toonflowViewConnectionId,
      mediaDir: ctx.paths && ctx.paths.mediaDir,
      turnMedia: context.turnMedia,
    });
    if (tool === 'museStatus') return bridge.museStatus(rawArgs);
    if (tool === 'addMediaNode') return bridge.addMediaNode(rawArgs);
    if (tool === 'importMuseMedia') return bridge.importMuseMedia(rawArgs);
    if (tool === 'generateNode') return bridge.generateNode(rawArgs);
    return toonflowInvoke(client, config, tool, rawArgs);
  }

  async function toonflowRunActions(actions, context = {}) {
    const list = Array.isArray(actions) ? actions.slice(0, 24) : [];
    if (!list.length) throw new Error('没有可执行的 Toonflow 工具调用');
    const turnMedia = Array.isArray(context && context.turnMedia)
      ? context.turnMedia.filter((item) => item && typeof item.src === 'string' && item.src).slice(0, 24)
      : [];
    const { client, config } = await toonflowClientReady();
    const opensProject = list.some((action) => action && (action.tool === 'createProject' || action.tool === 'openProject'));
    await toonflowEnsurePage(config, client, { activate: opensProject });
    const results = [];
    for (const action of list) {
      const tool = String((action && action.tool) || '').trim();
      try {
        const value = await toonflowExecuteOne(client, config, action, { turnMedia });
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        results.push({ tool, ok: true, result: value, text: String(text || '').slice(0, 12000) });
      } catch (err) {
        results.push({ tool, ok: false, error: err.message || String(err) });
      }
    }
    return results;
  }

  // Re-enter the project canvas whenever the embedded workbench finishes a
  // full page load (reload, renderer crash recovery) while it is on screen.
  windows.onExtraLoaded = (id) => {
    if (id !== TOONFLOW_VIEW_ID) return;
    toonflowAutoReopen().catch(() => {});
  };

  handle('toonflow:status', async () => {
    const config = discoverToonflowConfig();
    const running = await isPortListening(config.url);
    if (!running) {
      return {
        ...summarizeToonflowStatus({
          dataDir: config.dataDir,
          url: config.url,
          enabled: config.enabled,
          tokenPresent: Boolean(config.token),
          launcherPath: config.launcherPath,
          mobileLink: config.mobileLink,
          connected: false,
          pageConnected: false,
          projects: [],
          error: config.token ? '' : '未找到 MCP 访问凭证（请在 Toonflow 设置→MCP 打开开关）',
        }),
        running: false,
      };
    }
    let status;
    try {
      const client = toonflowClientFor(config);
      await client.initialize();
      const state = await client.getAppState();
      const viewId = toonflowViewConnection(state);
      status = await buildToonflowStatus({ client, config, state, preferConnectionId: viewId || '' });
    } catch (err) {
      status = {
        dataDir: config.dataDir,
        url: config.url,
        enabled: config.enabled,
        tokenPresent: Boolean(config.token),
        launcherPath: config.launcherPath,
        mobileLink: config.mobileLink,
        connected: false,
        pageConnected: false,
        projects: [],
        error: err.message || String(err),
      };
    }
    return { ...summarizeToonflowStatus(status), running: true };
  });

  handle('toonflow:connect', async () => {
    const { config, started } = await toonflowEnsureRunning();
    const client = toonflowClientFor(config);
    await client.initialize();
    const state = await client.getAppState();
    const viewId = toonflowViewConnection(state);
    const status = await buildToonflowStatus({ client, config, state, preferConnectionId: viewId || '' });
    return { ...summarizeToonflowStatus(status), running: true, started };
  });

  handle('toonflow:workspace-open', async () => {
    if (ctx.isSmoke) return { available: false, smoke: true };
    const { config, started } = await toonflowEnsureRunning();
    const webUrl = await toonflowWaitWeb(config.dataDir, 20000);
    if (!webUrl) throw new Error('Toonflow 网页工作台尚未就绪，请稍后重试');
    hideToonflowHostWindow();
    const win = ctx.dashboard();
    if (!win || win.isDestroyed()) throw new Error('MuseDeck 主窗口不可用');
    const mounted = typeof windows.hasExtraView === 'function' && windows.hasExtraView(TOONFLOW_VIEW_ID);
    if (!mounted) {
      try {
        const client = toonflowClientFor(config);
        await client.initialize();
        rememberHostConnections(await client.getAppState());
      } catch {
        // tracking the view connection is best-effort
      }
      toonflowViewConnectionId = '';
    }
    const opened = await windows.openExtraView({
      id: TOONFLOW_VIEW_ID,
      url: webUrl,
      title: 'Toonflow 工作台',
      partition: 'persist:musedeck-toonflow',
    });
    if (opened.mode === 'unavailable') {
      await shell.openExternal(webUrl);
      return { available: false, external: true, url: webUrl, started };
    }
    const client = toonflowClientFor(config);
    await client.initialize();
    if (!mounted || !opened.reused) {
      for (let i = 0; i < 16; i += 1) {
        await sleep(500);
        if (toonflowViewConnection(await client.getAppState())) break;
      }
    }
    // Land straight on the active project's canvas: never make the user
    // click through Toonflow's marketing home or project cards.
    let directory = '';
    let pageConnected = false;
    try {
      const state = await client.getAppState();
      const viewId = toonflowViewConnection(state);
      pageConnected = Boolean(viewId);
      const viewConn = viewId ? connectionList(state).find((c) => c.id === viewId) : null;
      directory = (viewConn && viewConn.state && viewConn.state.directory) || '';
      if (!viewId) {
        await toonflowRunInView(TOONFLOW_SHOW_HOME_SCRIPT);
      } else if (directory) {
        await toonflowRevealWorkspace({ timeoutMs: 2500 });
      } else {
        const target = toonflowPickOpenTarget(state, viewId);
        if (target) {
          await toonflowOpenProjectInView(client, target);
          directory = target;
        } else {
          await toonflowRunInView(TOONFLOW_SHOW_HOME_SCRIPT);
        }
      }
    } catch (err) {
      logger.warn('自动进入 Toonflow 项目画布失败', { error: err.message });
      await toonflowRunInView(TOONFLOW_SHOW_HOME_SCRIPT);
    }
    toonflowViewReady = pageConnected;
    return { available: true, url: webUrl, started, reused: Boolean(opened.reused), directory, pageConnected };
  });

  handle('toonflow:tools', (actions, context) => {
    const run = toonflowQueue.then(() => toonflowRunActions(actions, context || {}));
    toonflowQueue = run.catch(() => {});
    return run;
  });

  handle('toonflow:open-project', async (directory) => {
    const dir = String(directory || '').trim();
    if (!dir || !fs.existsSync(dir)) throw new Error('项目目录不存在');
    const { client, config } = await toonflowClientReady();
    await toonflowEnsurePage(config, client, { activate: true });
    const opened = await toonflowOpenProjectInView(client, dir);
    const status = await buildToonflowStatus({ client, config, pageConnected: true });
    const cur = connectionList(opened.state).find((c) => c.id === opened.connectionId) || pickToonflowConnection(opened.state, dir);
    return {
      ...summarizeToonflowStatus(status),
      connectionId: opened.connectionId,
      directory: (cur && cur.state && cur.state.directory) || dir,
      running: true,
    };
  });

  handle('toonflow:canvas', async (directory, canvasId) => {
    const dir = String(directory || '').trim();
    if (!dir) throw new Error('缺少项目目录');
    const { client } = await toonflowClientReady();
    const { canvas, nodes } = await client.readCanvas(dir, canvasId ? String(canvasId) : '');
    return {
      canvasId: canvas.canvasId || canvas.id || canvasId || '',
      nodeCount: Number(canvas.nodeCount) || 0,
      edgeCount: Number(canvas.edgeCount) || 0,
      nodes: (Array.isArray(nodes) ? nodes : []).map((node) => ({
        id: node.id || node.nodeId || '',
        label: node.label || node.name || '',
        type: node.type || '',
      })),
    };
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

  return {
    toonflowAutoStart,
    toonflowShutdownIfOwned,
    toonflowEnsureRunning,
  };
}

module.exports = { registerIpc };
