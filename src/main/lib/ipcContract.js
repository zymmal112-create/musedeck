'use strict';

const STRING = Object.freeze({ type: 'string' });
const OBJECT = Object.freeze({ type: 'object' });
const NUMBER = Object.freeze({ type: 'number' });
const BOOLEAN = Object.freeze({ type: 'boolean' });
const STRING_ARRAY = Object.freeze({ type: 'array', items: 'string' });
const OBJECT_ARRAY = Object.freeze({ type: 'array', items: 'object' });
const OPTIONAL_STRING = Object.freeze({ type: 'string', optional: true });
const OPTIONAL_STRING_OR_NULL = Object.freeze({ type: 'string', optional: true, nullable: true });
const ONLINE_SKILL_SOURCE = Object.freeze({ type: 'union', types: ['string', 'object'] });

// Runtime contract for every IPC channel. Handlers still validate domain
// fields, but this layer rejects missing, extra, or wrongly-typed arguments
// before any handler or filesystem side effect runs.
const IPC_CONTRACTS = Object.freeze({
  'state:get': [],
  'app:info': [],
  'update:status': [],
  'update:check': [],
  'update:download': [],
  'update:install': [],
  'account:create': [OBJECT],
  'account:update': [STRING, OBJECT],
  'chatgroup:create': [OBJECT],
  'chatgroup:update': [OBJECT],
  'chatgroup:delete': [STRING],
  'account:delete': [STRING],
  'account:reorder': [STRING_ARRAY],
  'account:open': [STRING, OPTIONAL_STRING],
  'account:close': [STRING],
  'account:close-all': [],
  'account:open-all': [],
  'account:focus': [STRING],
  'account:url': [STRING],
  'account:open-url': [STRING, STRING],
  'workspace:state': [],
  'window:minimize': [],
  'window:toggle-maximize': [],
  'window:close': [],
  'window:is-maximized': [],
  'workspace:back': [],
  'workspace:layout': [NUMBER],
  'workspace:overlay': [BOOLEAN],
  'workspace:sleep': [STRING],
  'workspace:sleep-background': [],
  'quota:refresh': [STRING],
  'quota:refresh-all': [],
  'quota:relay': [STRING],
  'chat:turn': [OBJECT],
  'muse:pick-references': [],
  'muse:generate': [OBJECT],
  'muse:stop': [STRING],
  'canvas:get': [],
  'canvas:save': [OBJECT],
  'canvas:import-media': [STRING_ARRAY],
  'agent:models': [OBJECT],
  'agent:create': [OBJECT],
  'agent:update': [STRING, OBJECT],
  'agent:delete': [STRING],
  'chat-history:get': [],
  'chat-history:apply': [OBJECT],
  'skill:create': [OBJECT],
  'skill:update': [STRING, OBJECT],
  'skill:delete': [STRING],
  'skill:media-pack': [],
  'skill:import': [],
  'skill:export': [STRING],
  'skill:online-search': [OBJECT],
  'skill:online-list': [OBJECT],
  'skill:online-import': [ONLINE_SKILL_SOURCE],
  'network:audit': [],
  'clipboard:write': [STRING],
  'proxy:test': [OBJECT],
  'dialog:avatar': [],
  'dialog:directory': [OPTIONAL_STRING_OR_NULL],
  'dialog:pick-backup': [],
  'backup:export': [STRING],
  'backup:import': [STRING, STRING],
  'settings:update': [OBJECT],
  'toonflow:status': [],
  'toonflow:connect': [],
  'toonflow:open-studio': [STRING],
  'toonflow:workspace-open': [],
  'toonflow:tools': [OBJECT_ARRAY, { type: 'object', optional: true }],
  'toonflow:open-project': [STRING],
  'toonflow:canvas': [STRING, OPTIONAL_STRING_OR_NULL],
  'media:open': [STRING],
  'shell:open-data-dir': [],
  'shell:open-logs': [],
  'shell:open-releases': [],
});

function valueMatches(rule, value) {
  if (value === null) return Boolean(rule.nullable);
  if (rule.type === 'object') return typeof value === 'object' && !Array.isArray(value);
  if (rule.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (rule.type === 'array') {
    if (!Array.isArray(value)) return false;
    if (!rule.items) return true;
    return value.every((item) => valueMatches({ type: rule.items }, item));
  }
  if (rule.type === 'union') {
    if (!Array.isArray(rule.types)) return false;
    return rule.types.some((type) => valueMatches({ type }, value));
  }
  return typeof value === rule.type;
}

function describeRule(rule) {
  if (rule.type === 'union') return `(${rule.types.join('|')})`;
  if (rule.type === 'array' && rule.items) return `${rule.items}[]`;
  return rule.nullable ? `${rule.type}|null` : rule.type;
}

function validateIpcArgs(channel, args) {
  const spec = IPC_CONTRACTS[channel];
  if (!spec) throw new Error(`未注册的 IPC 通道：${channel}`);
  const values = Array.isArray(args) ? args : [];
  if (values.length > spec.length) {
    throw new Error(`IPC ${channel} 参数数量过多`);
  }
  for (let index = 0; index < spec.length; index += 1) {
    const rule = spec[index];
    const value = values[index];
    if (value === undefined) {
      if (rule.optional) continue;
      throw new Error(`IPC ${channel} 缺少第 ${index + 1} 个参数`);
    }
    if (!valueMatches(rule, value)) {
      throw new Error(`IPC ${channel} 第 ${index + 1} 个参数应为 ${describeRule(rule)}`);
    }
  }
  return values;
}

module.exports = { IPC_CONTRACTS, validateIpcArgs };
