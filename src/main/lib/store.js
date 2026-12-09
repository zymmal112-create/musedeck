'use strict';

const fs = require('node:fs');
const path = require('node:path');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Small synchronous JSON store with atomic writes and rotating backups.
 * Kept dependency-free so it can be unit tested outside Electron.
 */
class JsonStore {
  constructor(filePath, { defaults, normalize, backups = 4 } = {}) {
    if (!filePath) throw new Error('缺少存储路径');
    this.filePath = filePath;
    this.defaults = defaults || {};
    this.normalize = normalize || ((value) => value);
    this.backups = backups;
    this.lastRecoveredFrom = null;
  }

  #backupPath(index) {
    return `${this.filePath}.bak.${index}`;
  }

  load() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    this.lastRecoveredFrom = null;

    if (!fs.existsSync(this.filePath)) {
      const fresh = this.normalize(clone(this.defaults));
      this.save(fresh);
      return fresh;
    }

    try {
      return this.normalize(JSON.parse(fs.readFileSync(this.filePath, 'utf8')));
    } catch (err) {
      const corrupt = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        fs.copyFileSync(this.filePath, corrupt);
      } catch {
        // ignore
      }
      for (let i = 1; i <= this.backups; i += 1) {
        const candidate = this.#backupPath(i);
        if (!fs.existsSync(candidate)) continue;
        try {
          const data = this.normalize(JSON.parse(fs.readFileSync(candidate, 'utf8')));
          this.lastRecoveredFrom = candidate;
          return data;
        } catch {
          // try next backup
        }
      }
      const fresh = this.normalize(clone(this.defaults));
      this.save(fresh);
      const wrapped = new Error(`配置文件损坏，已重置为默认配置：${err.message}`);
      wrapped.recovered = true;
      throw wrapped;
    }
  }

  save(state) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(this.filePath)) {
      for (let i = this.backups - 1; i >= 1; i -= 1) {
        const from = this.#backupPath(i);
        const to = this.#backupPath(i + 1);
        if (!fs.existsSync(from)) continue;
        try {
          if (fs.existsSync(to)) fs.rmSync(to, { force: true });
          fs.renameSync(from, to);
        } catch {
          // best-effort rotation
        }
      }
      try {
        fs.copyFileSync(this.filePath, this.#backupPath(1));
      } catch {
        // best-effort backup
      }
    }

    const tmp = `${this.filePath}.${process.pid}.tmp`;
    const json = `${JSON.stringify(state, null, 2)}\n`;
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, this.filePath);
    return state;
  }
}

module.exports = { JsonStore, clone };
