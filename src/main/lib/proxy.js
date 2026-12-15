'use strict';

const net = require('node:net');
const tls = require('node:tls');
const https = require('node:https');

const IP_ENDPOINT = 'https://api.ipify.org/?format=json';
const TEST_HOST = 'api.ipify.org';

function isRemote(proxy) {
  return proxy && ['http', 'https', 'socks5'].includes(proxy.mode);
}

// Identity of the server a stored proxy credential is bound to. A password
// may only be reused when host, port and username are unchanged.
function proxyTargetKey(proxy) {
  if (!proxy || typeof proxy !== 'object') return '';
  const host = String(proxy.host || '').trim().toLowerCase();
  const port = Number(proxy.port) || 0;
  if (!host || !port) return '';
  return JSON.stringify([host, port, String(proxy.username || '')]);
}

function buildProxyConfig(proxy) {
  if (!proxy || proxy.mode === 'system') return { mode: 'system' };
  if (proxy.mode === 'direct') return { mode: 'direct' };
  const hostPort = `${proxy.host}:${proxy.port}`;
  const bypass = proxy.bypass || '<local>';
  if (proxy.mode === 'socks5') {
    return { mode: 'fixed_servers', proxyRules: `socks5://${hostPort}`, proxyBypassRules: bypass };
  }
  if (proxy.mode === 'https') {
    return {
      mode: 'fixed_servers',
      proxyRules: `http=https://${hostPort};https=https://${hostPort}`,
      proxyBypassRules: bypass,
    };
  }
  return {
    mode: 'fixed_servers',
    proxyRules: `http=${hostPort};https=${hostPort}`,
    proxyBypassRules: bypass,
  };
}

function describeProxy(proxy) {
  if (!proxy || proxy.mode === 'system') return '跟随系统';
  if (proxy.mode === 'direct') return '直连';
  const label = proxy.mode === 'socks5' ? 'SOCKS5' : proxy.mode === 'https' ? 'HTTPS' : 'HTTP';
  const auth = proxy.username ? ' · 需认证' : '';
  return `${label} ${proxy.host}:${proxy.port}${auth}`;
}

class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.pending = null;
    this.closed = false;
    this.error = null;
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.#pump();
    });
    socket.on('end', () => {
      this.closed = true;
      this.#pump();
    });
    socket.on('close', () => {
      this.closed = true;
      this.#pump();
    });
    socket.on('error', (err) => {
      this.error = err;
      this.closed = true;
      this.#pump();
    });
  }

  #pump() {
    const pending = this.pending;
    if (!pending) return;
    if (pending.type === 'exact' && this.buffer.length >= pending.size) {
      const out = this.buffer.subarray(0, pending.size);
      this.buffer = this.buffer.subarray(pending.size);
      this.pending = null;
      pending.resolve(out);
      return;
    }
    if (pending.type === 'until') {
      const idx = this.buffer.indexOf(pending.delimiter);
      if (idx >= 0) {
        const end = idx + pending.delimiter.length;
        const out = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        this.pending = null;
        pending.resolve(out);
        return;
      }
    }
    if (pending.type === 'any') {
      let best = -1;
      let bestEnd = -1;
      for (const delimiter of pending.delimiters) {
        const idx = this.buffer.indexOf(delimiter);
        if (idx >= 0 && (best < 0 || idx < best)) {
          best = idx;
          bestEnd = idx + delimiter.length;
        }
      }
      if (best >= 0) {
        const out = this.buffer.subarray(0, bestEnd);
        this.buffer = this.buffer.subarray(bestEnd);
        this.pending = null;
        pending.resolve(out);
        return;
      }
    }
    if (this.error) {
      this.pending = null;
      pending.reject(this.error);
      return;
    }
    if (this.closed) {
      this.pending = null;
      pending.reject(new Error('代理连接提前关闭'));
    }
  }

  read(size) {
    return new Promise((resolve, reject) => {
      this.pending = { type: 'exact', size, resolve, reject };
      this.#pump();
    });
  }

  readUntil(delimiter) {
    return new Promise((resolve, reject) => {
      this.pending = { type: 'until', delimiter, resolve, reject };
      this.#pump();
    });
  }

  readUntilAny(delimiters) {
    return new Promise((resolve, reject) => {
      this.pending = { type: 'any', delimiters, resolve, reject };
      this.#pump();
    });
  }

  readFailureBody(timeoutMs = 800) {
    if (this.buffer.length || this.closed) return Promise.resolve(this.buffer.toString('utf8'));
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.socket.removeListener('close', finish);
        this.socket.removeListener('end', finish);
        resolve(this.buffer.toString('utf8'));
      };
      const timer = setTimeout(finish, timeoutMs);
      this.socket.once('close', finish);
      this.socket.once('end', finish);
    });
  }
}

function timeoutPromise(ms, message = '连接超时') {
  let timer;
  const promise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

async function withTimeout(promise, ms, message) {
  const t = timeoutPromise(ms, message);
  try {
    return await Promise.race([promise, t.promise]);
  } finally {
    t.cancel();
  }
}

function connectSocket(options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(options);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('代理连接超时'));
    }, timeoutMs);
    timer.unref?.();
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function tlsUpgrade(socket, servername, timeoutMs) {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({ socket, servername, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error('TLS 握手超时'));
    }, timeoutMs);
    timer.unref?.();
    tlsSocket.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(tlsSocket);
    });
    tlsSocket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function proxyAuthHeader(proxy) {
  if (!proxy.username && !proxy.password) return '';
  const token = Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64');
  return `Proxy-Authorization: Basic ${token}\r\n`;
}

function proxyFailureReason(body) {
  const text = String(body || '').replace(/\r/g, '').trim();
  if (!text) return '';
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.find((item) => /^msg\s*:/i.test(item)) || lines[0] || '';
  return line.replace(/^msg\s*:\s*/i, '').replace(/\s+/g, ' ').slice(0, 240);
}

async function openHttpTunnel(proxy, host, port, timeoutMs) {
  const secureToProxy = proxy.mode === 'https';
  let socket;
  if (secureToProxy) {
    socket = await withTimeout(
      new Promise((resolve, reject) => {
        const s = tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host, ALPNProtocols: ['http/1.1'] });
        const timer = setTimeout(() => {
          s.destroy();
          reject(new Error('代理 TLS 握手超时'));
        }, timeoutMs);
        s.once('secureConnect', () => {
          clearTimeout(timer);
          resolve(s);
        });
        s.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      }),
      timeoutMs,
      '代理 TLS 握手超时',
    );
  } else {
    socket = await connectSocket({ host: proxy.host, port: proxy.port }, timeoutMs);
  }

  const reader = new SocketReader(socket);
  socket.write(
    `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${proxyAuthHeader(proxy)}Proxy-Connection: keep-alive\r\n\r\n`,
  );
  const headBuf = await withTimeout(
    reader.readUntilAny([Buffer.from('\r\n\r\n'), Buffer.from('\n\n')]),
    timeoutMs,
    '代理响应超时',
  );
  const head = headBuf.toString('latin1');
  const status = head.split(/\r?\n/)[0] || '';
  const match = status.match(/^HTTP\/1\.[01]\s+(\d{3})/);
  if (!match) throw new Error('代理返回了无法识别的响应');
  if (match[1] !== '200') {
    const reason = proxyFailureReason(await reader.readFailureBody());
    let label = `代理拒绝连接（HTTP ${match[1]}）`;
    if (match[1] === '407') label = '代理要求认证，请填写用户名和密码（HTTP 407）';
    else if (match[1] === '403' && /auth(?:entication)?\s+failed|password/i.test(reason)) {
      label = '代理用户名或密码不正确（HTTP 403）';
    } else if (match[1] === '403') {
      label = '代理拒绝了这次连接（HTTP 403）';
    }
    throw new Error(`${label}${reason ? `：${reason}` : ''}`);
  }
  return socket;
}

function socksAuth(reader, proxy, socket) {
  const user = Buffer.from(proxy.username || '', 'utf8');
  const pass = Buffer.from(proxy.password || '', 'utf8');
  if (user.length > 255 || pass.length > 255) throw new Error('SOCKS5 用户名或密码过长');
  socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
  return reader.read(2).then((res) => {
    if (res[1] !== 0x00) throw new Error('SOCKS5 认证失败，请检查用户名和密码');
  });
}

async function openSocksTunnel(proxy, host, port, timeoutMs) {
  const socket = await connectSocket({ host: proxy.host, port: proxy.port }, timeoutMs);
  const reader = new SocketReader(socket);
  const hasAuth = Boolean(proxy.username || proxy.password);
  socket.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
  const greeting = await withTimeout(reader.read(2), timeoutMs, 'SOCKS5 握手超时');
  if (greeting[0] !== 0x05) throw new Error('SOCKS5 代理响应格式不正确');
  if (greeting[1] === 0x02) {
    if (!hasAuth) throw new Error('SOCKS5 代理要求认证，请填写用户名和密码');
    await withTimeout(socksAuth(reader, proxy, socket), timeoutMs, 'SOCKS5 认证超时');
  } else if (greeting[1] === 0x00) {
    // no auth
  } else {
    throw new Error('SOCKS5 代理不支持当前认证方式');
  }

  const hostBuf = Buffer.from(host, 'utf8');
  if (hostBuf.length > 255) throw new Error('目标域名过长');
  const portBuf = Buffer.from([(port >> 8) & 0xff, port & 0xff]);
  socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
  const head = await withTimeout(reader.read(4), timeoutMs, 'SOCKS5 连接超时');
  if (head[0] !== 0x05) throw new Error('SOCKS5 代理响应格式不正确');
  if (head[1] !== 0x00) {
    const reasons = {
      1: '服务器故障',
      2: '规则不允许',
      3: '网络不可达',
      4: '主机不可达',
      5: '连接被拒绝',
      6: 'TTL 过期',
      7: '命令不支持',
      8: '地址类型不支持',
    };
    throw new Error(`SOCKS5 连接失败：${reasons[head[1]] || `错误码 ${head[1]}`}`);
  }
  if (head[3] === 0x01) await reader.read(4 + 2);
  else if (head[3] === 0x04) await reader.read(16 + 2);
  else if (head[3] === 0x03) {
    const len = await reader.read(1);
    await reader.read(len[0] + 2);
  } else {
    throw new Error('SOCKS5 返回了未知地址类型');
  }
  return socket;
}

function httpsGetJson(socket, host, path, timeoutMs) {
  return withTimeout(
    new Promise((resolve, reject) => {
      let raw = Buffer.alloc(0);
      socket.setTimeout(timeoutMs, () => {
        socket.destroy();
        reject(new Error('读取响应超时'));
      });
      socket.on('data', (chunk) => {
        raw = Buffer.concat([raw, chunk]);
        if (raw.length > 256 * 1024) {
          socket.destroy();
          reject(new Error('响应数据过大'));
        }
      });
      socket.on('end', () => {
        const text = raw.toString('utf8');
        const split = text.indexOf('\r\n\r\n');
        if (split < 0) return reject(new Error('响应格式不正确'));
        const head = text.slice(0, split);
        const body = text.slice(split + 4);
        if (!/^HTTP\/1\.[01]\s+200/.test(head)) return reject(new Error('代理出口请求失败'));
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('响应不是合法 JSON'));
        }
      });
      socket.on('error', reject);
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nAccept: application/json\r\nUser-Agent: MuseDeck/1.0\r\nConnection: close\r\n\r\n`,
      );
    }),
    timeoutMs,
    '读取响应超时',
  );
}

async function testDirect(timeoutMs) {
  return withTimeout(
    new Promise((resolve, reject) => {
      const req = https.get(IP_ENDPOINT, { headers: { Accept: 'application/json', 'User-Agent': 'MuseDeck/1.0' } }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy(new Error('响应数据过大'));
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('响应不是合法 JSON'));
          }
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('连接超时')));
      req.on('error', reject);
    }),
    timeoutMs,
    '连接超时',
  );
}

async function testProxy(proxy, { timeoutMs = 15000 } = {}) {
  const started = Date.now();
  if (!proxy || proxy.mode === 'system') {
    return { ok: false, error: '系统代理模式无法单独测速，请改成 HTTP/SOCKS5 或直连' };
  }
  let socket;
  try {
    if (proxy.mode === 'direct') {
      const data = await testDirect(timeoutMs);
      return { ok: true, ip: data.ip || '', latencyMs: Date.now() - started, via: '直连' };
    }
    if (!isRemote(proxy)) throw new Error('代理配置不完整');
    if (proxy.mode === 'socks5') {
      socket = await openSocksTunnel(proxy, TEST_HOST, 443, timeoutMs);
    } else {
      socket = await openHttpTunnel(proxy, TEST_HOST, 443, timeoutMs);
    }
    const tlsSocket = await tlsUpgrade(socket, TEST_HOST, timeoutMs);
    const data = await httpsGetJson(tlsSocket, TEST_HOST, '/?format=json', timeoutMs);
    tlsSocket.end();
    return { ok: true, ip: data.ip || '', latencyMs: Date.now() - started, via: describeProxy(proxy) };
  } catch (err) {
    if (socket) socket.destroy();
    return { ok: false, error: err.message || '代理测试失败', latencyMs: Date.now() - started };
  }
}

module.exports = {
  buildProxyConfig,
  describeProxy,
  isRemote,
  proxyTargetKey,
  testProxy,
};
