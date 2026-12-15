'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SECRET_KEY_RE = /pass(word)?|secret|token|cookie|authorization|api[-_]?key|private[-_]?key/i;

let consoleBroken = false;
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') {
    // Packaged Electron apps can be launched under a console whose pipe closes
    // while the app keeps running. A failed console write must never become an
    // uncaught exception; the file log below remains authoritative.
    stream.on('error', () => {
      consoleBroken = true;
    });
  }
}

function redact(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) {
        out[key] = item ? '***' : '';
      } else {
        out[key] = redact(item, depth + 1);
      }
    }
    return out;
  }
  return value;
}

class Logger {
  constructor(dir, { fileName = 'app.log', maxBytes = 2 * 1024 * 1024 } = {}) {
    this.dir = dir;
    this.fileName = fileName;
    this.maxBytes = maxBytes;
    this.filePath = path.join(dir, fileName);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // ignore
    }
  }

  #rotate() {
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.size < this.maxBytes) return;
      const old = `${this.filePath}.1`;
      fs.rmSync(old, { force: true });
      fs.renameSync(this.filePath, old);
    } catch {
      // no file yet
    }
  }

  write(level, message, meta) {
    const line = {
      time: new Date().toISOString(),
      level,
      message: String(message),
      ...(meta !== undefined ? { meta: redact(meta) } : {}),
    };
    const json = JSON.stringify(line);
    if (!process.env.MUSEDECK_QUIET && !consoleBroken) {
      try {
        const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
        fn(`[${level}] ${line.message}`, meta !== undefined ? redact(meta) : '');
      } catch {
        consoleBroken = true;
      }
    }
    try {
      this.#rotate();
      fs.appendFileSync(this.filePath, `${json}\n`, 'utf8');
    } catch {
      // logging must never crash the app
    }
  }

  info(message, meta) {
    this.write('info', message, meta);
  }

  warn(message, meta) {
    this.write('warn', message, meta);
  }

  error(message, meta) {
    this.write('error', message, meta);
  }
}

module.exports = { Logger, redact };
