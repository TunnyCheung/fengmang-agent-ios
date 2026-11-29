#!/usr/bin/env node
/**
 * 锋芒Agent · iOS/Web 后端
 *
 * 无 Mac 的个人自用 iOS 方案：本机（或任意一台装好即梦 CLI 的机器）跑这个
 * Node 后端，复用已经登录好的 `dreamina-canvas` CLI 完成即梦画布的视频/图片
 * 生成，并把火山方舟的 TTS / 生图 / 生视频 / 文案接口透传给 iPhone 上的 PWA。
 *
 * 零第三方依赖，只用 Node 内置模块。启动：
 *   node server.js            # 默认 0.0.0.0:8787
 * 或   PORT=8788 node server.js
 */

'use strict';

const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const CLI = process.env.DREAMINA_CLI ||
  (process.platform === 'win32'
    ? 'C:\\Users\\Administrator\\bin\\dreamina-canvas.exe'
    : 'dreamina-canvas');

const PORT = parseInt(process.env.PORT || '8787', 10);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(ROOT, 'outputs'));
const TMP_DIR = path.join(ROOT, 'tmp');
const MAX_CLI_CHARS = 4 * 1024 * 1024;

for (const d of [PUBLIC_DIR, OUT_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------------------------------------------------------------- CLI 执行

function extractRoot(text) {
  const tryParse = (s) => {
    try { return JSON.parse(s); } catch (_) { return null; }
  };
  const whole = tryParse(text);
  if (whole && (typeof whole.ok === 'boolean' || whole.schemaVersion)) return whole;
  const lines = text.split(/\r?\n/).reverse();
  for (const line of lines) {
    const value = line.trim();
    if (!value.startsWith('{') || !value.endsWith('}')) continue;
    const parsed = tryParse(value);
    if (parsed && (typeof parsed.ok === 'boolean' || parsed.schemaVersion)) return parsed;
  }
  return null;
}

/**
 * 执行 dreamina-canvas CLI，返回 `data` 字段；失败抛 Error。
 * 自动补 --format json / --non-interactive。
 */
function runCli(args, { timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const argv = [...args];
    if (!argv.includes('--format')) argv.push('--format', 'json');
    if (!argv.includes('--non-interactive')) argv.push('--non-interactive');

    const child = spawn(CLI, argv, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { NO_COLOR: '1', FORCE_COLOR: '0' }),
    });

    let out = '';
    let overflow = false;
    const onData = (chunk) => {
      if (out.length >= MAX_CLI_CHARS) { overflow = true; return; }
      out += chunk.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) { finished = true; child.kill('SIGKILL'); }
    }, timeoutMs);

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new Error('即梦组件启动失败：' + (err.message || '未知错误')));
    });

    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const text = out.trim();
      const root = extractRoot(text);
      if (!root) {
        reject(new Error(text.slice(0, 320) || `即梦没有返回结果（退出码 ${code}）`));
        return;
      }
      if (root.ok === false) {
        const e = root.error || {};
        const msg = e.message || '即梦调用失败';
        const diag = Array.isArray(e.diagnostics)
          ? e.diagnostics.map((d) => d && (d.detail || '')).filter(Boolean).join('；')
          : '';
        reject(new Error(diag && !msg.includes(diag) ? `${msg}（${diag}）` : msg));
        return;
      }
      resolve(root.data !== undefined ? root.data : root);
    });
  });
}

function normalizePrompt(prompt) {
  return String(prompt || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('')
    .filter((c) => c === '\n' || c === '\t' || c >= ' ')
    .join('');
}

// ---------------------------------------------------------------- HTTP 透传

function httpRequest(method, url, { headers = {}, body = null, timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers,
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('上游请求超时')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// ---------------------------------------------------------------- Ark 透传

const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/v3';
const TTS_ENDPOINT = 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech';

async function arkTts(body) {
  const apiKey = String(body.apiKey || '').replace(/\s+/g, '');
  if (!apiKey) throw new Error('请先填写豆包语音 API Key');
  const text = String(body.text || '').trim();
  if (!text) throw new Error('缺少要合成的文案');
  const voiceId = body.voiceId || 'multi_female_mizai_v3_uranus_bigtts';
  const modelId = body.modelId || 'doubao-seed-tts-3.0';
  const speed = Math.min(2.0, Math.max(0.5, Number(body.speed || 1.0) || 1.0));
  const instructions = Array.isArray(body.instructions) ? body.instructions.filter(Boolean) : [];

  const payload = JSON.stringify({
    text,
    model_id: modelId,
    language_code: 'zh',
    output_format: { format: 'mp3', sample_rate: 24000, bit_rate: 64000 },
    voice_settings: Object.assign({ speed, volume: 1.0, pitch: 0 },
      instructions.length ? { instructions } : {}),
  });

  const url = `${TTS_ENDPOINT}/${encodeURIComponent(voiceId)}/streaming`;
  const res = await httpRequest('POST', url, {
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
      'X-Request-Id': crypto.randomUUID(),
    },
    body: payload,
    timeoutMs: 120000,
  });
  if (res.status >= 400) {
    throw new Error(arkErrorMessage(res.body) || `语音合成失败：HTTP ${res.status}`);
  }
  const text2 = res.body.toString('utf8');
  const audio = Buffer.from(
    text2.split(/\r?\n/)
      .map((l) => l.trim()).filter((l) => l.startsWith('{'))
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } })
      .filter((e) => e && e.event === 'audio' && e.audio)
      .map((e) => e.audio).join(''),
    'base64',
  );
  if (!audio.length) throw new Error('语音合成没有返回音频');
  return { contentType: 'audio/mpeg', bytes: audio };
}

function arkErrorMessage(buf) {
  const text = buf.toString('utf8');
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const e = JSON.parse(t);
      const m = e && e.error && e.error.message;
      if (m) return m;
    } catch (_) { /* ignore */ }
  }
  return '';
}

function arkBearer(headers, key) {
  return Object.assign({ 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' }, headers);
}

// ---------------------------------------------------------------- HTTP 服务

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendBytes(res, status, contentType, bytes, extraHeaders = {}) {
  res.writeHead(status, Object.assign({ 'Content-Type': contentType, 'Cache-Control': 'no-store' }, extraHeaders));
  res.end(bytes);
}

function sendError(res, err) {
  const message = (err && err.message) || '未知错误';
  sendJson(res, 500, { ok: false, error: { message } });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname.replace(/^\/+/, ''));
  if (rel === '') rel = 'index.html';
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    sendJson(res, 403, { ok: false, error: { message: '禁止访问' } });
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      // SPA fallback：未知路径回落到 index.html
      const idx = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(idx, (err2, buf) => {
        if (err2) { sendJson(res, 404, { ok: false, error: { message: 'Not found' } }); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(buf);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

function serveMedia(res, name) {
  const safe = path.basename(decodeURIComponent(name));
  const filePath = path.join(OUT_DIR, safe);
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { ok: false, error: { message: '文件不存在' } });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

// ---------------------------------------------------------------- 画布

let canvasCache = { projectId: '', at: 0 };

async function ensureCanvas() {
  if (canvasCache.projectId && Date.now() - canvasCache.at < 60 * 60 * 1000) {
    return canvasCache.projectId;
  }
  try {
    const cur = await runCli(['canvas', 'current'], { timeoutMs: 45000 });
    const id = cur && cur.currentCanvas && cur.currentCanvas.canvas && cur.currentCanvas.canvas.projectId;
    if (id) { canvasCache = { projectId: id, at: Date.now() }; return id; }
  } catch (_) { /* fallthrough */ }
  try {
    const list = await runCli(['canvas', 'ls'], { timeoutMs: 45000 });
    const items = (list && list.items) || [];
    const found = items.find((it) => it && it.projectId);
    if (found) {
      await runCli(['canvas', 'use', found.projectId], { timeoutMs: 30000 });
      canvasCache = { projectId: found.projectId, at: Date.now() };
      return found.projectId;
    }
  } catch (_) { /* fallthrough */ }
  const created = await runCli(['canvas', 'create', '锋芒Agent', '--use'], { timeoutMs: 90000 });
  const id = created && created.project && created.project.projectId;
  if (!id) throw new Error('创建即梦画布失败');
  canvasCache = { projectId: id, at: Date.now() };
  return id;
}

// ---------------------------------------------------------------- 节点解析

function parseNodeShow(data) {
  const nodes = (data && data.nodes) || [];
  const entry = nodes[0] || null;
  const node = (entry && entry.node) || (data && data.node) || null;
  const result = entry && entry.result;
  const status = (node && node.status) || '';
  const resources = (node && Array.isArray(node.resources) && node.resources) || [];
  const generation = (node && node.generation) || {};
  const items = resources.map((r) => {
    const media = r.video || r.image || {};
    return {
      resourceId: r.resourceId || '',
      type: r.type || '',
      status: r.status || '',
      width: media.width || 0,
      height: media.height || 0,
      fileSize: media.fileSize || r.fileSize || 0,
      creditsAmount: r.creditsAmount || 0,
    };
  });
  return {
    result: result || '',
    nodeId: (node && node.nodeId) || '',
    title: (node && node.title) || '',
    type: (node && node.type) || '',
    status,
    generation: {
      prompt: generation.prompt || '',
      mode: generation.mode || '',
      model: generation.model || '',
      ratio: generation.ratio || '',
      resolution: generation.resolution || '',
      durationSeconds: generation.durationSeconds || 0,
      outputCount: generation.outputCount || 0,
      references: Array.isArray(generation.references)
        ? generation.references.map((r) => ({
            kind: (r && r.kind) || '',
            id: (r && r.id) || '',
            type: (r && r.type) || '',
          }))
        : [],
    },
    resources: items,
  };
}

async function nodeStatus(projectId, nodeId) {
  const args = ['node', 'show'];
  if (projectId) args.push('--project-id', projectId);
  args.push('--node-id', nodeId);
  const data = await runCli(args, { timeoutMs: 60000 });
  return parseNodeShow(data);
}

function isValidMedia(filePath, isVideo) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size <= 1024) return false;
  return true;
}

async function downloadResource(projectId, resourceId, ext) {
  const target = path.join(OUT_DIR, `${resourceId}.${ext}`);
  if (isValidMedia(target, ext === 'mp4')) return target;
  if (fs.existsSync(target)) fs.unlinkSync(target);
  for (const flag of ['-o', '--output']) {
    try {
      const data = await runCli(
        ['resource', 'download', resourceId, '--project-id', projectId, flag, target],
        { timeoutMs: 600000 },
      );
      const reported = data && data.path;
      const file = reported ? path.resolve(reported) : target;
      if (isValidMedia(file, ext === 'mp4')) return file;
      if (fs.existsSync(target) && isValidMedia(target, ext === 'mp4')) return target;
    } catch (e) {
      if (isValidMedia(target, ext === 'mp4')) return target;
      const lastErr = e;
    }
  }
  throw new Error('素材已生成，但取回文件失败');
}

// ---------------------------------------------------------------- 路由

const routes = {
  'GET /api/health': async () => {
    let auth = { loggedIn: false };
    let version = '';
    try { version = (await runCli(['version'], { timeoutMs: 30000 })).version || ''; } catch (_) {}
    try { auth = await runCli(['auth', 'status'], { timeoutMs: 30000 }); } catch (_) {}
    return { ok: true, cli: CLI, version, auth: { loggedIn: !!auth.loggedIn } };
  },

  'GET /api/version': async () => ({ ok: true, data: await runCli(['version'], { timeoutMs: 30000 }) }),

  'GET /api/auth/status': async () => ({
    ok: true,
    data: await runCli(['auth', 'status'], { timeoutMs: 30000 }),
  }),

  'GET /api/auth/account': async () => {
    const data = await runCli(['auth', 'account'], { timeoutMs: 45000 });
    const credits = data && data.credits && data.credits.available;
    return {
      ok: true,
      data: {
        displayName: data.displayName || '',
        availableCredits: data.availableCredits != null ? data.availableCredits : (credits || 0),
        isVip: !!data.isVip,
        vipLevel: data.vipLevel || '',
        userId: data.userId || '',
      },
    };
  },

  'POST /api/auth/login': async () => {
    const data = await runCli(['auth', 'login', '--force'], { timeoutMs: 60000 });
    const challenge = data && data.challenge;
    if (!challenge) {
      const state = data && data.state;
      if (data && (data.status === 'reused' || (state && state.loggedIn))) return { ok: true, data: { reused: true } };
      throw new Error('即梦没有返回登录地址（' + ((data && data.status) || '未知状态') + '）');
    }
    return {
      ok: true,
      data: {
        deviceCode: challenge.deviceCode || '',
        userCode: challenge.userCode || '',
        url: challenge.verificationUriComplete || challenge.verificationUri || '',
        expiresAt: challenge.expiresAt || '',
      },
    };
  },

  'POST /api/auth/wait': async (body) => {
    const deviceCode = body.deviceCode;
    if (!deviceCode) throw new Error('缺少 deviceCode');
    const seconds = Math.max(1, Math.min(60, parseInt(body.seconds || '15', 10) || 15));
    await runCli(['auth', 'wait', '--device-code', deviceCode, '--timeout', `${seconds}s`], { timeoutMs: 90000 });
    const status = await runCli(['auth', 'status'], { timeoutMs: 20000 });
    return { ok: true, data: { loggedIn: !!status.loggedIn } };
  },

  'POST /api/auth/logout': async () => {
    await runCli(['auth', 'logout', '--yes'], { timeoutMs: 30000 });
    return { ok: true, data: { loggedOut: true } };
  },

  'GET /api/models': async (body, query) => {
    const type = query.get('type') || 'image';
    if (!['image', 'video', 'audio'].includes(type)) throw new Error('type 必须是 image/video/audio');
    const data = await runCli(['model', 'ls', '--type', type], { timeoutMs: 60000 });
    return { ok: true, data: { items: (data && data.items) || [] } };
  },

  'GET /api/canvas/current': async () => {
    const projectId = await ensureCanvas();
    return { ok: true, data: { projectId } };
  },

  'GET /api/canvas/ls': async () => {
    const data = await runCli(['canvas', 'ls'], { timeoutMs: 45000 });
    return { ok: true, data: { items: (data && data.items) || [] } };
  },

  'POST /api/canvas/reset': async () => {
    canvasCache = { projectId: '', at: 0 };
    return { ok: true, data: { reset: true } };
  },

  'POST /api/upload': async (body) => {
    const projectId = body.projectId || (await ensureCanvas());
    const b64 = String(body.base64 || '');
    const name = String(body.name || 'ref.jpg').slice(0, 80);
    if (!b64) throw new Error('缺少文件内容');
    const m = b64.match(/^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,(.*)$/s);
    const raw = m ? m[2] : b64;
    const bytes = Buffer.from(raw, 'base64');
    const ext = (m ? m[1].split('/')[1] : 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5);
    const tmp = path.join(TMP_DIR, `${crypto.randomUUID()}.${ext || 'jpg'}`);
    fs.writeFileSync(tmp, bytes);
    try {
      const data = await runCli(
        ['resource', 'upload', '--project-id', projectId, '--file', tmp, '--name', name],
        { timeoutMs: 300000 },
      );
      const resourceId = (data && data.resourceId) || '';
      if (!resourceId) throw new Error('参考素材上传失败');
      return { ok: true, data: { resourceId } };
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  },

  'POST /api/node/image': async (body) => {
    const projectId = body.projectId || (await ensureCanvas());
    const prompt = normalizePrompt(body.prompt);
    if (!prompt) throw new Error('缺少提示词');
    const args = [
      'node', 'create', 'image',
      '--project-id', projectId,
      '--mode', body.mode || 't2i',
      '--model', body.model,
      '--prompt', prompt,
      '--ratio', body.ratio || '1:1',
      '--resolution', body.resolution || '2K',
      '--count', String(body.count || 1),
      '--title', '锋芒_' + String(Date.now()).slice(-6),
    ];
    (Array.isArray(body.refs) ? body.refs : []).forEach((r) => args.push('--ref', `res:${r}`));
    args.push('--run', '--credit-ceiling', String(body.creditCeiling || 120), '--yes');
    const data = await runCli(args, { timeoutMs: 300000 });
    const nodeId = (data && data.node && data.node.nodeId) || (data && data.nodeId) || '';
    if (!nodeId) throw new Error('即梦没有返回节点');
    return { ok: true, data: { projectId, nodeId, count: parseInt(body.count || '1', 10) || 1 } };
  },

  'POST /api/node/video': async (body) => {
    const projectId = body.projectId || (await ensureCanvas());
    const prompt = normalizePrompt(body.prompt);
    if (!prompt) throw new Error('缺少提示词');
    const args = [
      'node', 'create', 'video',
      '--project-id', projectId,
      '--mode', body.mode || 't2v',
      '--model', body.model,
      '--prompt', prompt,
      '--ratio', body.ratio || '16:9',
      '--resolution', body.resolution || '720p',
      '--duration', String(body.duration || 5),
      '--count', String(body.count || 1),
      '--title', '锋芒视频_' + String(Date.now()).slice(-6),
    ];
    (Array.isArray(body.refs) ? body.refs : []).forEach((r) => args.push('--ref', `res:${r}`));
    args.push('--run', '--credit-ceiling', String(body.creditCeiling || 1200), '--yes');
    const data = await runCli(args, { timeoutMs: 300000 });
    const nodeId = (data && data.node && data.node.nodeId) || (data && data.nodeId) || '';
    if (!nodeId) throw new Error('即梦没有返回节点');
    return { ok: true, data: { projectId, nodeId, count: parseInt(body.count || '1', 10) || 1 } };
  },

  'GET /api/node/status': async (body, query) => {
    const projectId = query.get('projectId') || '';
    const nodeId = query.get('nodeId') || '';
    if (!nodeId) throw new Error('缺少 nodeId');
    const status = await nodeStatus(projectId, nodeId);
    return { ok: true, data: status };
  },

  'POST /api/node/download': async (body) => {
    const projectId = body.projectId || '';
    const nodeId = body.nodeId || '';
    const preferType = body.preferType || '';
    if (!nodeId) throw new Error('缺少 nodeId');
    const status = await nodeStatus(projectId, nodeId);
    const resources = status.resources || [];
    const succeeded = resources.filter((r) => ['success', 'succeeded'].includes(String(r.status).toLowerCase()));
    let typed = succeeded;
    if (preferType) {
      const filtered = succeeded.filter((r) => String(r.type).toLowerCase() === preferType.toLowerCase());
      if (filtered.length) typed = filtered;
    }
    typed = typed.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    const files = [];
    for (const r of typed) {
      if (!r.resourceId) continue;
      const isVideo = String(r.type).toLowerCase() === 'video';
      const ext = isVideo ? 'mp4' : 'png';
      try {
        const file = await downloadResource(projectId, r.resourceId, ext);
        files.push({
          url: '/media/' + path.basename(file),
          name: path.basename(file),
          type: r.type,
          width: r.width,
          height: r.height,
        });
      } catch (_) { /* 单张失败不阻断其它张 */ }
    }
    if (!files.length) throw new Error('即梦返回成功但没有可下载文件');
    return { ok: true, data: { files } };
  },

  /* 历史视频列表：当前画布下已成功生成的视频节点（复用入口）。 */
  'GET /api/node/history': async (body, query) => {
    const projectId = query.get('projectId') || (await ensureCanvas());
    const limit = Math.min(Math.max(parseInt(query.get('limit') || '10', 10) || 10, 1), 50);
    const data = await runCli(
      ['node', 'ls', '--project-id', projectId, '--type', 'video', '--status', 'success', '--limit', String(limit)],
      { timeoutMs: 60000 },
    );
    const items = ((data && data.items) || []).map((n) => ({
      nodeId: (n && n.nodeId) || '',
      title: (n && n.title) || '',
      type: (n && n.type) || 'video',
      status: (n && n.status) || '',
      createdAt: (n && n.createdAt) || 0,
    })).filter((n) => n.nodeId);
    return { ok: true, data: { items } };
  },

  /* 读取一条历史视频的生成参数，并把参考图取回到 /media 供前端直接预览/复用。 */
  'POST /api/node/params': async (body) => {
    const projectId = body.projectId || (await ensureCanvas());
    const nodeId = body.nodeId || '';
    if (!nodeId) throw new Error('缺少 nodeId');
    const status = await nodeStatus(projectId, nodeId);
    const generation = status.generation || {};
    if (!generation.prompt && !(generation.references || []).length) {
      throw new Error('这条素材没有可复用的生成参数');
    }
    const references = [];
    for (const ref of generation.references || []) {
      if (String(ref.kind).toLowerCase() !== 'resource') continue;
      if (String(ref.type).toLowerCase() !== 'image') continue;
      try {
        const file = await downloadResource(projectId, ref.id, 'png');
        references.push({
          resourceId: ref.id,
          name: path.basename(file),
          url: '/media/' + path.basename(file),
        });
      } catch (_) { /* 单张参考图失败不阻断参数复用 */ }
    }
    return {
      ok: true,
      data: {
        prompt: generation.prompt || '',
        model: generation.model || '',
        mode: generation.mode || '',
        ratio: generation.ratio || '',
        resolution: generation.resolution || '',
        duration: generation.durationSeconds || 0,
        references,
      },
    };
  },

  'POST /api/ark/tts': async (body) => {
    const { contentType, bytes } = await arkTts(body);
    return { raw: true, contentType, bytes };
  },

  'POST /api/ark/image': async (body) => {
    const apiKey = String(body.apiKey || '').replace(/\s+/g, '');
    if (!apiKey) throw new Error('请先填写方舟 API Key');
    const payload = JSON.stringify({
      model: body.model || 'doubao-seedream-4-0-250828',
      prompt: String(body.prompt || '').trim(),
      size: body.size || '2K',
      response_format: 'url',
      watermark: false,
    });
    const res = await httpRequest('POST', `${ARK_BASE}/images/generations`, {
      headers: arkBearer({}, apiKey),
      body: payload,
      timeoutMs: 180000,
    });
    if (res.status >= 400) throw new Error(arkErrorMessage(res.body) || `生图失败：HTTP ${res.status}`);
    let parsed;
    try { parsed = JSON.parse(res.body.toString('utf8')); } catch (_) { throw new Error('生图返回格式无法解析'); }
    const item = parsed && parsed.data && parsed.data[0];
    const url = item && item.url;
    if (!url) throw new Error('生图接口没有返回图片地址');
    return { ok: true, data: { url } };
  },

  'POST /api/ark/video': async (body) => {
    const apiKey = String(body.apiKey || '').replace(/\s+/g, '');
    if (!apiKey) throw new Error('请先填写方舟 API Key');
    const content = [{ type: 'text', text: String(body.prompt || '').trim() }];
    const payload = JSON.stringify({
      model: body.model || 'doubao-seedance-1-0-pro-250528',
      content,
      ratio: body.ratio || '16:9',
      resolution: body.resolution || '720p',
      duration: parseInt(body.duration || '5', 10) || 5,
      watermark: false,
    });
    const res = await httpRequest('POST', `${ARK_BASE}/contents/generations/tasks`, {
      headers: arkBearer({}, apiKey),
      body: payload,
      timeoutMs: 60000,
    });
    if (res.status >= 400) throw new Error(arkErrorMessage(res.body) || `生视频失败：HTTP ${res.status}`);
    let parsed;
    try { parsed = JSON.parse(res.body.toString('utf8')); } catch (_) { throw new Error('生视频返回格式无法解析'); }
    const id = parsed && parsed.id;
    if (!id) throw new Error('任务提交后没有返回 id');
    return { ok: true, data: { id } };
  },

  'GET /api/ark/video': async (body, query) => {
    const apiKey = String(query.get('apiKey') || '').replace(/\s+/g, '');
    const id = query.get('id') || '';
    if (!apiKey) throw new Error('缺少方舟 API Key');
    if (!id) throw new Error('缺少任务 id');
    const res = await httpRequest('GET', `${ARK_BASE}/contents/generations/tasks/${id}`, {
      headers: { 'Authorization': `Bearer ${apiKey}` },
      timeoutMs: 60000,
    });
    if (res.status >= 400) throw new Error(arkErrorMessage(res.body) || `查询视频失败：HTTP ${res.status}`);
    let parsed;
    try { parsed = JSON.parse(res.body.toString('utf8')); } catch (_) { throw new Error('查询视频返回格式无法解析'); }
    const content = parsed && parsed.content;
    return {
      ok: true,
      data: {
        status: parsed.status || 'unknown',
        videoUrl: (content && content.video_url) || '',
        message: parsed.error && parsed.error.message ? parsed.error.message : '',
      },
    };
  },

  'POST /api/ark/chat': async (body) => {
    const apiKey = String(body.apiKey || '').replace(/\s+/g, '');
    const baseUrl = String(body.baseUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
    if (!apiKey) throw new Error('请先填写文案模型 Key');
    if (!baseUrl) throw new Error('请先填写 Base URL');
    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (!messages.length) throw new Error('缺少对话内容');
    const payload = JSON.stringify({
      model: body.model || 'deepseek-v4-flash',
      temperature: Number(body.temperature != null ? body.temperature : 0.7) || 0.7,
      max_tokens: parseInt(body.maxTokens || '4096', 10) || 4096,
      messages,
    });
    const urls = [baseUrl + '/chat/completions', baseUrl + '/v1/chat/completions'];
    let lastErr = null;
    for (const url of urls) {
      try {
        const res = await httpRequest('POST', url, {
          headers: arkBearer({}, apiKey),
          body: payload,
          timeoutMs: 120000,
        });
        if (res.status >= 400) {
          lastErr = new Error(arkErrorMessage(res.body) || `文案模型失败：HTTP ${res.status}`);
          continue;
        }
        let parsed;
        try { parsed = JSON.parse(res.body.toString('utf8')); } catch (_) { lastErr = new Error('文案返回格式无法解析'); continue; }
        const choice = parsed && parsed.choices && parsed.choices[0];
        let text = '';
        const msg = choice && choice.message;
        if (typeof msg === 'string') text = msg;
        else if (msg) text = msg.content || msg.reasoning_content || '';
        if (typeof text !== 'string') text = Array.isArray(msg && msg.content)
          ? msg.content.map((p) => p && p.text).filter(Boolean).join('\n') : '';
        if (!text) text = choice && choice.text ? choice.text : '';
        return { ok: true, data: { text: String(text).trim() } };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('文案模型不可用');
  },
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const pathname = u.pathname;
  const method = req.method.toUpperCase();

  // 静态资源
  if (pathname.startsWith('/media/')) { serveMedia(res, pathname.slice('/media/'.length)); return; }
  if (method === 'GET' && !pathname.startsWith('/api/')) { serveStatic(req, res, pathname); return; }

  const key = `${method} ${pathname}`;
  const handler = routes[key];
  if (!handler) { sendJson(res, 404, { ok: false, error: { message: `未知接口 ${key}` } }); return; }

  let body = {};
  if (method === 'POST') {
    try {
      const buf = await readBody(req);
      if (buf.length) body = JSON.parse(buf.toString('utf8'));
    } catch (e) {
      sendJson(res, 400, { ok: false, error: { message: '请求体解析失败：' + e.message } });
      return;
    }
  }

  try {
    const result = await handler(body, u.searchParams);
    if (result && result.raw) {
      sendBytes(res, 200, result.contentType, result.bytes);
    } else {
      sendJson(res, 200, result);
    }
  } catch (e) {
    sendError(res, e);
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60000;
server.keepAliveTimeout = 5000;

server.listen(PORT, HOST, () => {
  console.log('锋芒Agent 后端已启动');
  console.log(`  CLI      : ${CLI}`);
  console.log(`  本机     : http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`  局域网   : http://${net.address}:${PORT}`);
      }
    }
  }
  console.log('  iPhone   : Safari 打开上面的局域网地址 → 分享 → 添加到主屏幕');
});
