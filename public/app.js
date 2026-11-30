'use strict';

/* ============================== 工具 ============================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

async function api(method, path, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch((store.settings.backendUrl || '') + path, opt);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }
    return data;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

function mediaUrl(p) {
  return (store.settings.backendUrl || '') + p;
}

function isNative() {
  return /Capacitor/i.test(navigator.userAgent || '');
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('读取文件失败'));
    r.readAsDataURL(file);
  });
}

/* ============================== 状态 ============================== */

const store = {
  tab: 'video',
  auth: { loggedIn: false },
  account: null,
  models: { image: [], video: [], audio: [] },
  canvas: { projectId: '' },
  settings: loadSettings(),
  polls: [],
};

function loadSettings() {
  try {
    return Object.assign({
      ttsKey: '',
      arkKey: '',
      textKey: '',
      textBaseUrl: 'https://api.deepseek.com',
      textModel: 'deepseek-v4-flash',
      backendUrl: '',
    }, JSON.parse(localStorage.getItem('fm-settings') || '{}'));
  } catch (_) {
    return { ttsKey: '', arkKey: '', textKey: '', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-v4-flash', backendUrl: '' };
  }
}
function saveSettings() {
  localStorage.setItem('fm-settings', JSON.stringify(store.settings));
}

/* ============================== 初始化 ============================== */

async function init() {
  bindChrome();
  render();
  await refreshStatus();
  Promise.all([loadModels('image'), loadModels('video'), ensureCanvas()]).catch(() => {});
}

async function refreshStatus() {
  try {
    const [auth, account, canvas] = await Promise.all([
      api('GET', '/api/auth/status'),
      api('GET', '/api/auth/account').catch(() => null),
      api('GET', '/api/canvas/current').catch(() => null),
    ]);
    store.auth = { loggedIn: !!(auth.data && auth.data.loggedIn) };
    store.account = account ? account.data : null;
    if (canvas) store.canvas.projectId = canvas.data.projectId;
    updateAuthUi();
  } catch (e) {
    store.auth = { loggedIn: false };
    updateAuthUi();
    $('#auth-line').textContent = '后端未连接';
  }
}

function updateAuthUi() {
  const line = $('#auth-line');
  const chip = $('#account-chip');
  const loginBtn = $('#login-btn');
  if (isNative() && !store.settings.backendUrl) {
    line.textContent = '未设置后端地址（去“设置”填写）';
    line.className = 'brand-sub err';
    chip.hidden = true;
    loginBtn.textContent = '⚠';
    return;
  }
  if (store.auth.loggedIn && store.account) {
    const credits = store.account.availableCredits != null ? store.account.availableCredits : '';
    line.textContent = `${store.account.displayName || '已登录'} · ${credits} 积分`;
    line.className = 'brand-sub ok';
    chip.hidden = false;
    chip.textContent = credits !== '' ? `🪙 ${credits}` : '';
    loginBtn.textContent = '✓';
  } else if (store.auth.loggedIn) {
    line.textContent = '已登录';
    line.className = 'brand-sub ok';
    chip.hidden = true;
    loginBtn.textContent = '✓';
  } else {
    line.textContent = '未登录 · 视频/图片需登录即梦';
    line.className = 'brand-sub warn';
    chip.hidden = true;
    loginBtn.textContent = '👤';
  }
  if (store.tab === 'video' || store.tab === 'image') render();
}

async function loadModels(type) {
  try {
    const r = await api('GET', '/api/models?type=' + type);
    store.models[type] = (r.data && r.data.items) || [];
    if (store.tab === 'video' || store.tab === 'image') render();
  } catch (_) { /* 忽略，保持默认 */ }
}

async function ensureCanvas() {
  try {
    const r = await api('GET', '/api/canvas/current');
    store.canvas.projectId = r.data.projectId;
  } catch (_) {}
}

/* ============================== 模型辅助 ============================== */

function modelById(list, id) { return list.find((m) => m.model === id); }

function modeOf(model) {
  if (!model || !model.modes || !model.modes.length) return null;
  return model.modes[0];
}

function flagOf(mode, name) {
  if (!mode) return null;
  return (mode.flags || []).find((f) => f.flag === name);
}

function valuesOf(mode, name) {
  const f = flagOf(mode, name);
  return (f && f.values) || [];
}

function defaultOf(mode, name) {
  const f = flagOf(mode, name);
  return (f && f.defaultValue) || (valuesOf(mode, name)[0] || '');
}

function maxCount(mode) {
  const f = flagOf(mode, '--count');
  return (f && f.max) || 1;
}

/* ============================== 渲染 ============================== */

function render() {
  switch (store.tab) {
    case 'video': renderVideo(); break;
    case 'image': renderImage(); break;
    case 'audio': renderAudio(); break;
    case 'assets': renderAssets(); break;
    case 'settings': renderSettings(); break;
  }
}

function bindChrome() {
  $$('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      store.tab = btn.dataset.tab;
      render();
    });
  });
  $('#login-btn').addEventListener('click', openLogin);
  $('#account-chip').addEventListener('click', () => { store.tab = 'settings'; $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'settings')); render(); });
  $('#login-start').addEventListener('click', () => beginLogin());
  $('#copy-code').addEventListener('click', () => {
    const code = $('#login-code').textContent;
    if (!code) return;
    navigator.clipboard?.writeText(code).then(() => toast('已复制 ' + code)).catch(() => toast('用户码：' + code));
  });
  $$('[data-close]').forEach((el) => el.addEventListener('click', () => {
    $('#' + el.dataset.close).hidden = true;
  }));
}

/* ============================== 登录 ============================== */

let loginTimer = null;

function openLogin() {
  $('#login-sheet').hidden = false;
  $('#login-hint').hidden = false;
  $('#login-link').hidden = true;
  $('#login-code-row').hidden = true;
  $('#login-spinner').hidden = true;
  $('#login-status').textContent = '';
}

async function beginLogin() {
  const btn = $('#login-start');
  btn.disabled = true;
  $('#login-status').textContent = '正在获取授权…';
  try {
    const r = await api('POST', '/api/auth/login', {});
    if (r.data && r.data.reused) {
      $('#login-status').textContent = '已保持登录状态';
      await refreshStatus();
      $('#login-sheet').hidden = true;
      btn.disabled = false;
      return;
    }
    const c = r.data;
    $('#login-link').href = c.url;
    $('#login-link').textContent = c.url;
    $('#login-link').hidden = false;
    $('#login-code').textContent = c.userCode || '';
    $('#login-code-row').hidden = !c.userCode;
    $('#login-hint').hidden = true;
    // 尝试直接打开授权页
    try { window.open(c.url, '_blank'); } catch (_) {}
    $('#login-status').textContent = '等待在授权页完成登录…';
    pollLogin(c.deviceCode);
  } catch (e) {
    $('#login-status').textContent = e.message;
    toast('登录失败：' + e.message);
    btn.disabled = false;
  }
}

function pollLogin(deviceCode) {
  clearInterval(loginTimer);
  const spinner = $('#login-spinner');
  spinner.hidden = false;
  let tries = 0;
  loginTimer = setInterval(async () => {
    tries++;
    try {
      const r = await api('POST', '/api/auth/wait', { deviceCode, seconds: 15 });
      if (r.data && r.data.loggedIn) {
        clearInterval(loginTimer);
        spinner.hidden = true;
        $('#login-status').textContent = '授权成功 ✓';
        await refreshStatus();
        setTimeout(() => { $('#login-sheet').hidden = true; }, 600);
      } else if (tries > 20) {
        clearInterval(loginTimer);
        spinner.hidden = true;
        $('#login-status').textContent = '授权超时，请重试';
        $('#login-start').disabled = false;
      }
    } catch (e) {
      if (tries > 20) {
        clearInterval(loginTimer);
        spinner.hidden = true;
        $('#login-status').textContent = e.message;
        $('#login-start').disabled = false;
      }
    }
  }, 17000);
}

/* ============================== 视频页 ============================== */

const videoState = {
  model: '',
  mode: '',
  ratio: '16:9',
  resolution: '720p',
  duration: 5,
  count: 1,
  prompt: '',
  refs: [],
  running: false,
  node: null,
  files: [],
  history: [],
  historyLoaded: false,
  historyLoading: false,
};

/* ---------- 批量生成（对齐 Android v2.1.x）---------- */

const batchState = {
  groups: [],      // [{ index:1, refs:[{dataUrl,name,resourceId?}] }]
  running: false,
  cancel: false,
  done: 0,
  total: 0,
  label: '',
  files: [],
};

const BATCH_TAG_RE = /(?:【\s*批量\s*(\d*)\s*】|\[\s*批量\s*(\d*)\s*\])/g;

function stripBatchTags(text) {
  return String(text || '')
    .replace(BATCH_TAG_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function batchTag(idx) {
  return '【批量' + idx + '】';
}

// 有素材但提示词里缺标签的批次
function batchMissingTags() {
  const text = String(videoState.prompt || '');
  return batchState.groups
    .filter((g) => g.refs.length && !text.includes(batchTag(g.index)))
    .map((g) => g.index);
}

// 回填/重写提示词后，把已有批次的标签补回来
function withBatchTags(text) {
  let out = String(text || '');
  batchState.groups.slice().sort((a, b) => a.index - b.index).forEach((g) => {
    if (!g.refs.length) return;
    const tag = batchTag(g.index);
    if (!out.includes(tag)) out = (out.trim() ? out.trimEnd() + '\n' : '') + tag;
  });
  return out;
}

function batchRuns() {
  const gs = batchState.groups;
  if (!gs.length || gs.some((g) => !g.refs.length)) return 0;
  return Math.min(...gs.map((g) => g.refs.length));
}

function nextBatchIndex() {
  const used = new Set(batchState.groups.map((g) => g.index));
  for (let i = 1; i <= 9; i++) if (!used.has(i)) return i;
  return 0;
}

function addBatchGroup() {
  if (batchState.running) { toast('批量生成进行中'); return; }
  const idx = nextBatchIndex();
  if (!idx) { toast('最多 9 个批次'); return; }
  batchState.groups.push({ index: idx, refs: [] });
  batchState.groups.sort((a, b) => a.index - b.index);
  render();
}

function removeBatchGroup(idx) {
  if (batchState.running) { toast('批量生成进行中'); return; }
  batchState.groups = batchState.groups.filter((g) => g.index !== idx);
  render();
}

function clearBatchGroup(idx) {
  if (batchState.running) { toast('批量生成进行中'); return; }
  const g = batchState.groups.find((x) => x.index === idx);
  if (g) g.refs = [];
  render();
}

function insertBatchTag(idx) {
  if (batchState.running) { toast('批量生成进行中'); return; }
  const tag = batchTag(idx);
  if (videoState.prompt.includes(tag)) { toast(tag + ' 已在提示词中'); return; }
  videoState.prompt = (videoState.prompt.trim() ? videoState.prompt.trimEnd() + '\n' : '') + tag;
  render();
  toast('已插入 ' + tag);
}

function pickBatchRefs(idx) {
  if (batchState.running) { toast('批量生成进行中'); return; }
  const g = batchState.groups.find((x) => x.index === idx);
  if (!g) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = async () => {
    for (const file of Array.from(input.files || [])) {
      const dataUrl = await readFileAsDataUrl(file);
      g.refs.push({ dataUrl, name: file.name });
    }
    // 选完素材后自动补插标签，避免输入法提交旧文本后标签丢失
    if (g.refs.length && !videoState.prompt.includes(batchTag(idx))) {
      videoState.prompt = (videoState.prompt.trim() ? videoState.prompt.trimEnd() + '\n' : '') + batchTag(idx);
    }
    toast('批量' + idx + ' 已选 ' + g.refs.length + ' 个素材');
    render();
  };
  input.click();
}

function batchGroupsHtml() {
  const running = batchState.running;
  const missing = new Set(batchMissingTags());
  return batchState.groups.length
    ? batchState.groups.map((g) => {
        const thumbs = g.refs.map((r, i) => `<div class="ref-item"><img src="${esc(r.dataUrl)}" alt=""><span class="del" data-del-batch="${g.index}" data-del-i="${i}">✕</span></div>`).join('');
        const isMissing = missing.has(g.index);
        return `<div class="batch-group">
          <div class="row-between">
            <span class="row" style="gap:8px">
              <button class="batch-tag ${isMissing ? 'missing' : ''}" data-tag-batch="${g.index}" title="点击插入提示词" ${running ? 'disabled' : ''}>【批量${g.index}】</button>
              <span class="batch-hint muted small" id="v-batch-hint-${g.index}">${isMissing ? '未插入提示词 · 点左侧标签插入' : ''}</span>
            </span>
            <span class="row">
              <button class="ghost-btn" style="padding:5px 9px;font-size:12px" data-clear-batch="${g.index}" ${running ? 'disabled' : ''}>清空</button>
              <button class="ghost-btn danger-btn" style="padding:5px 9px;font-size:12px" data-remove-batch="${g.index}" ${running ? 'disabled' : ''}>删除</button>
            </span>
          </div>
          <div class="refs" style="margin-top:6px">
            ${thumbs}
            <button class="ref-add" data-add-batch="${g.index}" ${running ? 'disabled' : ''}>+</button>
          </div>
        </div>`;
      }).join('')
    : '<div class="muted small">还没有批次，点右上角「＋ 批次」添加。</div>';
}

function batchSummaryText() {
  const runs = batchRuns();
  const missing = batchMissingTags();
  if (!batchState.groups.length) return '';
  if (missing.length) return `批次 ${missing.join('、')} 未插入提示词，点标签补插`;
  if (!runs) return '有批次还没有素材，批量素材未选全';
  return `将生成 ${runs} 条（各批次最少 ${runs} 个素材）`;
}

// 输入提示词时只刷新批量卡片的状态，不整页重绘以免打断输入
function refreshBatchGate() {
  const btn = document.getElementById('v-batch-run');
  if (!btn) return;
  const runs = batchRuns();
  const missing = batchMissingTags();
  if (batchState.running) {
    btn.disabled = false;
    btn.textContent = '停止批量';
    return;
  }
  btn.disabled = !batchState.groups.length || !runs || missing.length > 0 || videoState.running;
  btn.textContent = missing.length ? '批量标签未插入' : (runs ? `批量生成 ${runs} 条` : (batchState.groups.length ? '批量素材未选全' : '批量生成'));
  const sum = document.getElementById('v-batch-summary');
  if (sum) sum.textContent = batchSummaryText();
  const text = String(videoState.prompt || '');
  batchState.groups.forEach((g) => {
    const hasTag = text.includes(batchTag(g.index));
    const chip = document.querySelector(`[data-tag-batch="${g.index}"].batch-tag`);
    if (chip) chip.classList.toggle('missing', !hasTag && !!g.refs.length);
    const hint = document.getElementById('v-batch-hint-' + g.index);
    if (hint) hint.textContent = (!hasTag && g.refs.length) ? '未插入提示词 · 点左侧标签插入' : '';
  });
}

function batchCardHtml() {
  const running = batchState.running;
  const runs = batchRuns();
  const missing = batchMissingTags();
  return `<div class="card">
    <div class="row-between">
      <h4 style="margin:0">批量生成</h4>
      <button class="ghost-btn" id="v-batch-add" ${running || batchState.groups.length >= 9 ? 'disabled' : ''}>＋ 批次</button>
    </div>
    <div class="muted small" style="margin:6px 0 10px">每轮从各批次各取 1 个素材，生成「最少批次素材数」条视频；提示词可插入【批量N】做标记（提交前自动去除）。</div>
    <div id="v-batch-groups">${batchGroupsHtml()}</div>
    <div class="muted small mt" id="v-batch-summary">${batchSummaryText()}</div>
    <div class="section" id="v-batch-progress" ${(running || batchState.label) ? '' : 'hidden'}>
      <div class="progress"><div class="progress-bar"><i></i></div></div>
      <div class="muted small" id="v-batch-status">${esc(batchState.label || '')}</div>
    </div>
    <button class="primary-btn mt" id="v-batch-run" ${(!batchState.groups.length || !running && (!runs || missing.length || videoState.running)) ? 'disabled' : ''}>${running ? '停止批量' : (missing.length ? '批量标签未插入' : (runs ? `批量生成 ${runs} 条` : (batchState.groups.length ? '批量素材未选全' : '批量生成')))}</button>
    <div class="result-grid cols-2 mt" id="v-batch-files"></div>
  </div>`;
}

function bindBatchGroups() {
  $$('[data-add-batch]').forEach((b) => b.addEventListener('click', () => pickBatchRefs(parseInt(b.dataset.addBatch, 10))));
  $$('[data-tag-batch]').forEach((b) => b.addEventListener('click', () => insertBatchTag(parseInt(b.dataset.tagBatch, 10))));
  $$('[data-clear-batch]').forEach((b) => b.addEventListener('click', () => clearBatchGroup(parseInt(b.dataset.clearBatch, 10))));
  $$('[data-remove-batch]').forEach((b) => b.addEventListener('click', () => removeBatchGroup(parseInt(b.dataset.removeBatch, 10))));
  $$('[data-del-batch]').forEach((b) => b.addEventListener('click', () => {
    const idx = parseInt(b.dataset.delBatch, 10);
    const i = parseInt(b.dataset.delI, 10);
    const g = batchState.groups.find((x) => x.index === idx);
    if (g) { g.refs.splice(i, 1); render(); }
  }));
}

function bindBatch() {
  const add = $('#v-batch-add');
  if (add) add.addEventListener('click', addBatchGroup);
  bindBatchGroups();
  const run = $('#v-batch-run');
  if (run) run.onclick = () => (batchState.running ? stopBatchVideo() : runBatchVideo());
  const filesBox = $('#v-batch-files');
  if (filesBox && batchState.files.length) renderFiles('v-batch-files', batchState.files, 'video');
}

function videoModels() {
  return store.models.video || [];
}

function renderVideo() {
  const models = videoModels();
  if (!videoState.model && models.length) {
    const def = models.find((m) => m.model === 'seedance_2.5') || models[0];
    setVideoModel(def.model);
  }
  const model = modelById(models, videoState.model);
  const mode = modeOf(model);

  const view = $('#view');
  view.innerHTML = `
    <div class="section">
      <div class="section-title">生成视频</div>
      <div class="card">
        <h4>提示词</h4>
        <div class="prompt-wrap">
          <textarea id="v-prompt" placeholder="描述你要生成的视频内容…">${esc(videoState.prompt)}</textarea>
          <span class="fullscreen-ico" id="v-full" title="全屏编辑">⤢</span>
        </div>
        <label class="field-label">参考素材（可多选，自动上传）</label>
        <div class="refs" id="v-refs"></div>
      </div>

      <div class="card">
        <h4>模型与参数</h4>
        <label class="field-label">模型</label>
        <select id="v-model">${models.map((m) => `<option value="${esc(m.model)}" ${m.model === videoState.model ? 'selected' : ''}>${esc(m.displayName)}</option>`).join('')}</select>
        <label class="field-label">模式</label>
        <div class="seg" id="v-modes"></div>
        <div class="grid cols-2">
          <div><label class="field-label">比例</label><select id="v-ratio"></select></div>
          <div><label class="field-label">分辨率</label><select id="v-resolution"></select></div>
        </div>
        <div class="grid cols-2">
          <div><label class="field-label">时长(秒)</label><input type="number" id="v-duration" min="1" max="30" value="${videoState.duration}"></div>
          <div><label class="field-label">数量</label><input type="number" id="v-count" min="1" max="${maxCount(mode) || 4}" value="${videoState.count}"></div>
        </div>
      </div>

      ${batchCardHtml()}

      <div class="card">
        <div class="row-between">
          <h4 style="margin:0">历史视频 · 复用</h4>
          <button class="ghost-btn" id="v-history-refresh">刷新</button>
        </div>
        <div class="list" id="v-history-list"></div>
      </div>

      <div class="section" id="v-progress" ${videoState.running || videoState.node ? '' : 'hidden'}>
        <div class="card">
          <div class="row-between"><span id="v-status"></span><span class="muted small" id="v-credit"></span></div>
          <div class="progress"><div class="progress-bar"><i></i></div></div>
        </div>
      </div>

      <div class="section" id="v-result" ${videoState.files.length ? '' : 'hidden'}>
        <div class="card">
          <h4>成片</h4>
          <div class="result-grid cols-1" id="v-files"></div>
        </div>
      </div>

      <button class="primary-btn" id="v-run" ${(videoState.running || batchState.running) ? 'disabled' : ''}>${videoState.running ? '生成中…' : (batchState.running ? '批量进行中…' : '生成视频')}</button>
    </div>
  `;

  $('#v-prompt').addEventListener('input', (e) => {
    const prev = videoState.prompt;
    const val = e.target.value;
    videoState.prompt = val;
    if (prev.trim() && !val.trim() && batchState.groups.some((g) => g.refs.length)) {
      batchState.groups.forEach((g) => { g.refs = []; });
      batchState.label = '';
      const box = document.getElementById('v-batch-groups');
      if (box) { box.innerHTML = batchGroupsHtml(); bindBatchGroups(); }
      toast('提示词已清空，批次素材已同步清空', 2500);
    }
    refreshBatchGate();
  });
  $('#v-full').addEventListener('click', () => {
    const ta = $('#v-prompt');
    ta.style.minHeight = ta.style.minHeight === '240px' ? '96px' : '240px';
    ta.focus();
  });
  $('#v-model').addEventListener('change', (e) => setVideoModel(e.target.value));
  $('#v-ratio').addEventListener('change', (e) => { videoState.ratio = e.target.value; });
  $('#v-resolution').addEventListener('change', (e) => { videoState.resolution = e.target.value; });
  $('#v-duration').addEventListener('input', (e) => { videoState.duration = parseInt(e.target.value || '5', 10); });
  $('#v-count').addEventListener('input', (e) => { videoState.count = parseInt(e.target.value || '1', 10); });
  $('#v-run').addEventListener('click', runVideo);
  $('#v-history-refresh').addEventListener('click', () => {
    videoState.historyLoaded = false;
    loadVideoHistory(true);
  });
  renderRefs('v-refs', 'video');
  renderModes('v-modes', model, videoState.mode, (m) => { videoState.mode = m; });
  renderOptions('v-ratio', mode, '--ratio', videoState.ratio);
  renderOptions('v-resolution', mode, '--resolution', videoState.resolution);
  if (videoState.files.length) renderFiles('v-files', videoState.files, 'video');
  renderVideoHistory();
  if (!videoState.historyLoaded && store.auth.loggedIn) loadVideoHistory();
  bindBatch();
}

function setVideoModel(id) {
  const model = modelById(videoModels(), id);
  if (!model) return;
  videoState.model = id;
  const mode = modeOf(model);
  if (mode) {
    videoState.mode = mode.name;
    const ratio = defaultOf(mode, '--ratio');
    const res = defaultOf(mode, '--resolution');
    const dur = flagOf(mode, '--duration');
    if (ratio) videoState.ratio = ratio;
    if (res) videoState.resolution = res;
    if (dur && dur.defaultValue) videoState.duration = parseInt(dur.defaultValue, 10);
  }
}

function renderModes(sel, model, current, onChange) {
  const box = $('#' + sel);
  if (!box || !model) return;
  const names = [...new Set(model.modes.map((m) => m.name))];
  box.innerHTML = names.map((n) => `<button data-mode="${esc(n)}" class="${n === current ? 'on' : ''}">${esc(modeLabel(n))}</button>`).join('');
  $$('button', box).forEach((b) => b.addEventListener('click', () => {
    $$('button', box).forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    onChange(b.dataset.mode);
  }));
}

function modeLabel(name) {
  return { t2v: '文生视频', m2v: '图生视频', first_last_frame: '首尾帧', i2v: '图生视频', t2i: '文生图', i2i: '图生图' }[name] || name;
}

function renderOptions(sel, mode, flag, current) {
  const box = $('#' + sel);
  if (!box) return;
  const values = valuesOf(mode, flag);
  if (!values.length) { box.parentElement.style.display = 'none'; return; }
  box.innerHTML = values.map((v) => `<option ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function renderRefs(sel, kind) {
  const box = $('#' + sel);
  if (!box) return;
  const refs = kind === 'video' ? videoState.refs : imageState.refs;
  box.innerHTML = '';
  refs.forEach((r, i) => {
    const div = document.createElement('div');
    div.className = 'ref-item';
    const preview = r.preview || '/icon.svg';
    div.innerHTML = `<img src="${esc(preview)}" alt=""><span class="del">✕</span>`;
    div.querySelector('.del').addEventListener('click', () => {
      refs.splice(i, 1);
      render();
    });
    box.appendChild(div);
  });
  const add = document.createElement('button');
  add.className = 'ref-add';
  add.textContent = '+';
  add.title = '添加参考图/视频';
  add.addEventListener('click', () => pickRefs(kind));
  box.appendChild(add);
}

function pickRefs(kind) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*,video/*';
  input.multiple = true;
  input.onchange = async () => {
    const files = Array.from(input.files || []);
    const refs = kind === 'video' ? videoState.refs : imageState.refs;
    for (const file of files) {
      const dataUrl = await readFileAsDataUrl(file);
      refs.push({ dataUrl, name: file.name, preview: dataUrl });
    }
    render();
  };
  input.click();
}

async function uploadRefs(refs) {
  const ids = [];
  for (let i = 0; i < refs.length; i++) {
    const r = refs[i];
    if (r.resourceId) { ids.push(r.resourceId); continue; }
    const up = await api('POST', '/api/upload', { base64: r.dataUrl, name: r.name || 'ref.jpg', projectId: store.canvas.projectId });
    r.resourceId = up.data.resourceId;
    ids.push(up.data.resourceId);
  }
  return ids;
}

async function runVideo() {
  if (videoState.running || batchState.running) return;
  if (!store.auth.loggedIn) { openLogin(); toast('请先登录即梦'); return; }
  if (!videoState.prompt.trim()) { toast('请输入提示词'); return; }
  videoState.running = true;
  videoState.node = null;
  videoState.files = [];
  render();
  const box = $('#v-status');
  try {
    box.textContent = '上传参考素材…';
    const refIds = await uploadRefs(videoState.refs);
    box.textContent = '提交生成任务…';
    const r = await api('POST', '/api/node/video', {
      projectId: store.canvas.projectId,
      model: videoState.model,
      mode: videoState.mode,
      prompt: videoState.prompt,
      ratio: videoState.ratio,
      resolution: videoState.resolution,
      duration: videoState.duration,
      count: videoState.count,
      refs: refIds,
    });
    videoState.node = r.data;
    await pollNode('video', r.data, box);
  } catch (e) {
    box.textContent = '';
    toast('生成失败：' + e.message, 4000);
  } finally {
    videoState.running = false;
    videoState.historyLoaded = false;
    render();
  }
}

/* ---------- 批量生成执行 ---------- */

async function runBatchVideo() {
  if (batchState.running) return;
  if (videoState.running) { toast('单条生成进行中'); return; }
  if (!store.auth.loggedIn) { openLogin(); toast('请先登录即梦'); return; }
  const runs = batchRuns();
  if (!runs) { toast('先给每个批次选素材'); return; }
  const promptClean = stripBatchTags(videoState.prompt);
  if (!promptClean) { toast('先写提示词'); return; }
  const missing = batchMissingTags();
  if (missing.length) { toast('批次 ' + missing.join('、') + ' 未插入提示词，先点标签插入'); return; }

  const model = modelById(videoModels(), videoState.model);

  batchState.running = true;
  batchState.cancel = false;
  batchState.done = 0;
  batchState.total = runs;
  batchState.files = [];
  batchState.label = `准备提交 ${runs} 条`;
  render();

  // 素材多的批次随机抽到 runs 个（对齐 Android：多出的随机抽取）
  const sampled = batchState.groups.map((g) => {
    const arr = g.refs.slice();
    if (arr.length > runs) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr.slice(0, runs);
    }
    return arr;
  });

  let done = 0, failed = 0;
  try {
    for (let i = 0; i < runs; i++) {
      setBatchStatus(`第 ${i + 1}/${runs} 条 · 上传素材`);
      const roundRefs = sampled.map((arr) => arr[i]).filter(Boolean);
      const allRefs = [...roundRefs, ...videoState.refs];
      const refCount = allRefs.length;
      const mode = refCount > 2 ? 'm2v' : (refCount > 0 ? 'first_last_frame' : 't2v');
      const modeObj = model ? model.modes.find((m) => m.name === mode) : null;
      const maxRefs = (modeObj && modeObj.references && modeObj.references.max) || refCount || 1;
      const limitedRefs = allRefs.slice(0, maxRefs);
      const refIds = [];
      for (const r of limitedRefs) {
        if (r.resourceId) { refIds.push(r.resourceId); continue; }
        if (!r.dataUrl) continue;
        const up = await api('POST', '/api/upload', { base64: r.dataUrl, name: r.name || 'ref.jpg', projectId: store.canvas.projectId });
        r.resourceId = up.data.resourceId;
        refIds.push(r.resourceId);
      }
      const finalRefs = refIds;
      const sub = await api('POST', '/api/node/video', {
        projectId: store.canvas.projectId,
        model: videoState.model,
        mode,
        prompt: promptClean,
        ratio: videoState.ratio,
        resolution: videoState.resolution,
        duration: videoState.duration,
        count: 1,
        refs: finalRefs,
      });
      const files = await pollRoundFiles(sub.data, (msg) => setBatchStatus(`第 ${i + 1}/${runs} 条 · ${msg}`));
      batchState.files.push(...files);
      done += 1;
      batchState.done = done;
      setBatchStatus(`第 ${i + 1}/${runs} 条 · 完成 ✓`);
      if (batchState.cancel) { batchState.label = `已停止：完成 ${done} 条`; break; }
      if (i < runs - 1) await sleep(4000);
    }
    if (!batchState.cancel) batchState.label = `完成：成功 ${done} 条` + (failed ? ` · 失败 ${failed} 条` : '');
  } catch (e) {
    failed += 1;
    batchState.label = `已中断：成功 ${done} 条${failed ? ' · 失败 ' + failed : ''}（${e.message}）`;
    toast('批量中断：' + e.message, 4000);
  } finally {
    batchState.running = false;
    batchState.cancel = false;
    videoState.historyLoaded = false;
    render();
    toast(batchState.label, 4500);
  }
}

function stopBatchVideo() {
  if (!batchState.running) return;
  batchState.cancel = true;
  setBatchStatus('当前这条完成后停止…');
  refreshBatchGate();
}

function setBatchStatus(msg) {
  const el = document.getElementById('v-batch-status');
  if (el) el.textContent = msg;
}

async function pollRoundFiles(submission, onStatus) {
  const { projectId, nodeId } = submission;
  let elapsed = 0;
  while (true) {
    await sleep(4000);
    elapsed += 4;
    let st;
    try {
      const r = await api('GET', `/api/node/status?projectId=${encodeURIComponent(projectId)}&nodeId=${encodeURIComponent(nodeId)}`);
      st = r.data;
    } catch (e) {
      onStatus(e.message);
      continue;
    }
    const resources = st.resources || [];
    const doneCount = resources.filter((x) => ['success', 'succeeded'].includes(String(x.status).toLowerCase())).length;
    const failCount = resources.filter((x) => ['failed', 'canceled', 'cancelled'].includes(String(x.status).toLowerCase())).length;
    onStatus(`生成中 ${elapsed}s · 完成 ${doneCount}`);
    if (failCount && doneCount === 0) throw new Error('生成失败，请检查提示词或账号状态');
    if (doneCount >= 1) break;
    if (elapsed > 1800) throw new Error('等待结果超时');
  }
  onStatus('取回成片…');
  const dl = await api('POST', '/api/node/download', { projectId, nodeId, preferType: 'video' });
  return (dl.data && dl.data.files) || [];
}

function renderVideoHistory() {
  const box = $('#v-history-list');
  if (!box) return;
  if (videoState.historyLoading) {
    box.innerHTML = '<div class="muted small">加载中…</div>';
    return;
  }
  const items = videoState.history || [];
  if (!items.length) {
    box.innerHTML = '<div class="muted small">暂无历史视频，生成成功后会自动出现在这里</div>';
    return;
  }
  box.innerHTML = items.map((h) => {
    const title = h.title || ('视频 ' + String(h.nodeId || '').slice(-6));
    const sub = (h.createdAt && new Date(h.createdAt).getFullYear() > 1970)
      ? new Date(h.createdAt).toLocaleString()
      : (h.nodeId || '');
    return `<div class="list-item">
      <div class="thumb">🎬</div>
      <div class="meta"><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div>
      <button class="ghost-btn" data-reuse="${esc(h.nodeId)}">复用</button>
    </div>`;
  }).join('');
  $$('button[data-reuse]', box).forEach((b) => {
    b.addEventListener('click', () => reuseVideoNode(b.dataset.reuse));
  });
}

async function loadVideoHistory(force) {
  if (videoState.historyLoading || !store.auth.loggedIn) return;
  videoState.historyLoading = true;
  renderVideoHistory();
  try {
    const r = await api('GET', '/api/node/history?limit=10');
    videoState.history = (r.data && r.data.items) || [];
    videoState.historyLoaded = true;
  } catch (e) {
    if (force) toast('历史视频加载失败：' + e.message, 3000);
  } finally {
    videoState.historyLoading = false;
    renderVideoHistory();
  }
}

async function reuseVideoNode(nodeId) {
  if (!store.auth.loggedIn) { openLogin(); return; }
  toast('正在读取历史参数…');
  try {
    const r = await api('POST', '/api/node/params', {
      projectId: store.canvas.projectId,
      nodeId,
    });
    const d = r.data || {};
    if (!d.prompt && !(d.references || []).length) throw new Error('没有可复用的参数');
    videoState.prompt = withBatchTags(d.prompt || '');
    const models = videoModels();
    const model = models.find((m) => m.model === d.model);
    if (model) {
      videoState.model = d.model;
      const names = [...new Set((model.modes || []).map((m) => m.name))];
      videoState.mode = (d.mode && names.includes(d.mode)) ? d.mode : (names[0] || videoState.mode);
      const modeObj = (model.modes || []).find((m) => m.name === videoState.mode) || model.modes[0];
      const ratios = valuesOf(modeObj, '--ratio');
      const reses = valuesOf(modeObj, '--resolution');
      if (d.ratio && (!ratios.length || ratios.includes(d.ratio))) videoState.ratio = d.ratio;
      if (d.resolution && (!reses.length || reses.includes(d.resolution))) videoState.resolution = d.resolution;
    }
    if (d.duration > 0) videoState.duration = Math.min(30, Math.max(1, Math.floor(d.duration)));
    videoState.refs = (d.references || []).map((ref, i) => ({
      resourceId: ref.resourceId,
      name: ref.name || ('ref_' + (i + 1) + '.png'),
      preview: ref.url,
    }));
    videoState.files = [];
    render();
    toast('已载入历史参数' + (videoState.refs.length ? ('，' + videoState.refs.length + ' 张参考图') : ''), 3000);
  } catch (e) {
    toast('复用失败：' + e.message, 4000);
  }
}

/* ============================== 图片页 ============================== */

const imageState = {
  model: '',
  mode: '',
  ratio: '1:1',
  resolution: '2K',
  count: 1,
  prompt: '',
  refs: [],
  running: false,
  node: null,
  files: [],
};

function imageModels() { return store.models.image || []; }

function renderImage() {
  const models = imageModels();
  if (!imageState.model && models.length) {
    const def = models.find((m) => m.model === 'seedream_5.5') || models.find((m) => m.model === 'seedream_5.0_lite') || models[0];
    setImageModel(def.model);
  }
  const model = modelById(models, imageState.model);
  const mode = modeOf(model);

  $('#view').innerHTML = `
    <div class="section">
      <div class="section-title">生成图片</div>
      <div class="card">
        <h4>提示词</h4>
        <textarea id="i-prompt" placeholder="描述你要生成的图片…">${esc(imageState.prompt)}</textarea>
        <label class="field-label">参考图（图生图模式）</label>
        <div class="refs" id="i-refs"></div>
      </div>
      <div class="card">
        <h4>模型与参数</h4>
        <label class="field-label">模型</label>
        <select id="i-model">${models.map((m) => `<option value="${esc(m.model)}" ${m.model === imageState.model ? 'selected' : ''}>${esc(m.displayName)}</option>`).join('')}</select>
        <label class="field-label">模式</label>
        <div class="seg" id="i-modes"></div>
        <div class="grid cols-2">
          <div><label class="field-label">比例</label><select id="i-ratio"></select></div>
          <div><label class="field-label">分辨率</label><select id="i-resolution"></select></div>
        </div>
        <label class="field-label">数量</label>
        <input type="number" id="i-count" min="1" max="${maxCount(mode) || 4}" value="${imageState.count}">
      </div>
      <div class="section" id="i-progress" ${imageState.running || imageState.node ? '' : 'hidden'}>
        <div class="card"><div class="row-between"><span id="i-status"></span></div><div class="progress"><div class="progress-bar"><i></i></div></div></div>
      </div>
      <div class="section" id="i-result" ${imageState.files.length ? '' : 'hidden'}>
        <div class="card"><h4>结果</h4><div class="result-grid cols-2" id="i-files"></div></div>
      </div>
      <button class="primary-btn" id="i-run">${imageState.running ? '生成中…' : '生成图片'}</button>
    </div>
  `;

  $('#i-prompt').addEventListener('input', (e) => { imageState.prompt = e.target.value; });
  $('#i-model').addEventListener('change', (e) => setImageModel(e.target.value));
  $('#i-ratio').addEventListener('change', (e) => { imageState.ratio = e.target.value; });
  $('#i-resolution').addEventListener('change', (e) => { imageState.resolution = e.target.value; });
  $('#i-count').addEventListener('input', (e) => { imageState.count = parseInt(e.target.value || '1', 10); });
  $('#i-run').addEventListener('click', runImage);
  renderRefs('i-refs', 'image');
  renderModes('i-modes', model, imageState.mode, (m) => { imageState.mode = m; });
  renderOptions('i-ratio', mode, '--ratio', imageState.ratio);
  renderOptions('i-resolution', mode, '--resolution', imageState.resolution);
  if (imageState.files.length) renderFiles('i-files', imageState.files, 'image');
}

function setImageModel(id) {
  const model = modelById(imageModels(), id);
  if (!model) return;
  imageState.model = id;
  const mode = modeOf(model);
  if (mode) {
    imageState.mode = mode.name;
    const ratio = defaultOf(mode, '--ratio');
    const res = defaultOf(mode, '--resolution');
    if (ratio) imageState.ratio = ratio;
    if (res) imageState.resolution = res;
  }
}

async function runImage() {
  if (imageState.running) return;
  if (!store.auth.loggedIn) { openLogin(); toast('请先登录即梦'); return; }
  if (!imageState.prompt.trim()) { toast('请输入提示词'); return; }
  imageState.running = true;
  imageState.node = null;
  imageState.files = [];
  render();
  const box = $('#i-status');
  try {
    box.textContent = '上传参考图…';
    const refIds = await uploadRefs(imageState.refs);
    box.textContent = '提交生成任务…';
    const r = await api('POST', '/api/node/image', {
      projectId: store.canvas.projectId,
      model: imageState.model,
      mode: imageState.mode,
      prompt: imageState.prompt,
      ratio: imageState.ratio,
      resolution: imageState.resolution,
      count: imageState.count,
      refs: refIds,
    });
    imageState.node = r.data;
    await pollNode('image', r.data, box);
  } catch (e) {
    box.textContent = '';
    toast('生成失败：' + e.message, 4000);
  } finally {
    imageState.running = false;
    render();
  }
}

/* ============================== 轮询节点 ============================== */

async function pollNode(kind, submission, statusEl) {
  const { projectId, nodeId, count } = submission;
  const expected = count || 1;
  let done = 0;
  let fail = 0;
  let elapsed = 0;
  while (true) {
    await sleep(4000);
    elapsed += 4;
    let st;
    try {
      const r = await api('GET', `/api/node/status?projectId=${encodeURIComponent(projectId)}&nodeId=${encodeURIComponent(nodeId)}`);
      st = r.data;
    } catch (e) {
      statusEl.textContent = e.message;
      continue;
    }
    const resources = st.resources || [];
    done = resources.filter((r) => ['success', 'succeeded'].includes(String(r.status).toLowerCase())).length;
    fail = resources.filter((r) => ['failed', 'canceled', 'cancelled'].includes(String(r.status).toLowerCase())).length;
    statusEl.textContent = `生成中 · 已等待 ${elapsed}s · 完成 ${done}/${expected}`;
    if (fail && done + fail >= expected) {
      throw new Error('生成失败，请检查提示词或账号状态');
    }
    if (done >= expected) break;
    if (elapsed > 1800) throw new Error('等待结果超时');
  }
  statusEl.textContent = '生成完成，正在取回…';
  const dl = await api('POST', '/api/node/download', { projectId, nodeId, preferType: kind === 'video' ? 'video' : 'image' });
  const files = (dl.data && dl.data.files) || [];
  const state = kind === 'video' ? videoState : imageState;
  state.files = files.map((f) => ({ ...f, url: f.url }));
  statusEl.textContent = '完成 ✓';
}

function renderFiles(sel, files, kind) {
  const box = $('#' + sel);
  if (!box) return;
  box.className = 'result-grid ' + (kind === 'video' || files.length === 1 ? 'cols-1' : 'cols-2');
  box.innerHTML = files.map((f) => {
    const media = kind === 'video'
      ? `<video src="${esc(mediaUrl(f.url))}" controls playsinline></video>`
      : `<a href="${esc(mediaUrl(f.url))}" target="_blank" rel="noopener"><img src="${esc(mediaUrl(f.url))}" loading="lazy" alt=""></a>`;
    return `<div class="result-item">${media}<div class="bar"><span>${esc(f.type || kind)}</span>${f.width ? `<span>${f.width}×${f.height}</span>` : ''}<a href="${esc(mediaUrl(f.url))}" download>保存</a></div></div>`;
  }).join('');
}

/* ============================== 音频页 ============================== */

const audioState = { text: '', voice: 'multi_female_mizai_v3_uranus_bigtts', style: 'bestie', speed: 1.0, busy: false, url: '' };

const VOICES = [
  ['multi_female_mizai_v3_uranus_bigtts', '咪仔 3.0（默认）'],
  ['multi_female_tuanzi_v3_uranus_bigtts', '团子 3.0'],
  ['multi_male_taocheng_v3_uranus_bigtts', '小天 3.0'],
  ['multi_male_m191_v3_uranus_bigtts', '云舟 3.0'],
  ['multi_female_zhixingnv_v3_uranus_bigtts', '知性女声 3.0'],
  ['multi_female_wenrouxiaoya_v3_uranus_bigtts', '温柔小雅 3.0'],
  ['multi_male_yangguangqingnian_v3_uranus_bigtts', '阳光青年 3.0'],
  ['multi_female_huoliyingxiao_nv_v3_uranus_bigtts', '活力小满 3.0'],
  ['multi_male_xuanyijieshuo_v3_uranus_bigtts', '悬疑解说 3.0'],
  ['multi_male_shenyeboke_v3_uranus_bigtts', '深夜播客 3.0'],
  ['multi_female_tvbnv_v3_uranus_bigtts', 'TVB女声 3.0'],
  ['multi_male_sunwukong_v3_uranus_bigtts', '猴哥 3.0'],
  ['multi_female_peiqi_v3_uranus_bigtts', '佩奇猪 3.0'],
];

const STYLES = [
  ['bestie', '闺蜜种草'],
  ['natural', '自然分享'],
  ['excited', '兴奋安利'],
  ['soft', '温柔质感'],
];

function renderAudio() {
  $('#view').innerHTML = `
    <div class="section">
      <div class="section-title">智能配音（豆包语音 3.0）</div>
      <div class="card">
        <h4>口播文案</h4>
        <textarea id="a-text" placeholder="输入要合成的口播文案…">${esc(audioState.text)}</textarea>
        <label class="field-label">音色</label>
        <select id="a-voice">${VOICES.map(([id, name]) => `<option value="${esc(id)}" ${id === audioState.voice ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
        <div class="grid cols-2">
          <div><label class="field-label">风格</label><select id="a-style">${STYLES.map(([k, n]) => `<option value="${esc(k)}" ${k === audioState.style ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
          <div><label class="field-label">语速</label><input type="number" id="a-speed" step="0.1" min="0.5" max="2" value="${audioState.speed}"></div>
        </div>
      </div>
      ${audioState.url ? `<div class="card"><h4>结果</h4><audio class="audio-player" controls src="${esc(audioState.url)}"></audio></div>` : ''}
      <button class="primary-btn" id="a-run">${audioState.busy ? '合成中…' : '合成配音'}</button>
    </div>
  `;
  $('#a-text').addEventListener('input', (e) => { audioState.text = e.target.value; });
  $('#a-voice').addEventListener('change', (e) => { audioState.voice = e.target.value; });
  $('#a-style').addEventListener('change', (e) => { audioState.style = e.target.value; });
  $('#a-speed').addEventListener('input', (e) => { audioState.speed = parseFloat(e.target.value || '1'); });
  $('#a-run').addEventListener('click', runTts);
}

async function runTts() {
  if (audioState.busy) return;
  if (!store.settings.ttsKey) { store.tab = 'settings'; $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'settings')); render(); toast('请先在设置里填写豆包语音 API Key'); return; }
  if (!audioState.text.trim()) { toast('请输入口播文案'); return; }
  audioState.busy = true;
  render();
  try {
    const style = STYLES.find(([k]) => k === audioState.style) || STYLES[0];
    const instructions = {
      bestie: '像闺蜜种草，真诚自然，有一点分享欲，不要播音腔',
      natural: '像自然分享，语气平和真诚，不要播音腔',
      excited: '像兴奋安利，语气明亮有感染力，节奏轻快，不要播音腔',
      soft: '温柔细腻，语速舒缓，有质感，不要播音腔',
    }[style[0]] || style[1];
    const res = await api('POST', '/api/ark/tts', {
      apiKey: store.settings.ttsKey,
      text: audioState.text,
      voiceId: audioState.voice,
      instructions: [instructions],
      speed: audioState.speed,
    });
    const blob = await res.blob();
    if (audioState.url) URL.revokeObjectURL(audioState.url);
    audioState.url = URL.createObjectURL(blob);
    toast('配音完成');
  } catch (e) {
    toast('合成失败：' + e.message, 4000);
  } finally {
    audioState.busy = false;
    render();
  }
}

/* ============================== 资产页 ============================== */

async function renderAssets() {
  $('#view').innerHTML = `<div class="empty"><span class="ico">📁</span>正在加载云端画布…</div>`;
  try {
    const [canvases, account] = await Promise.all([
      api('GET', '/api/canvas/ls'),
      store.account ? Promise.resolve({ data: store.account }) : api('GET', '/api/auth/account'),
    ]);
    const items = (canvases.data && canvases.data.items) || [];
    const name = account.data.displayName || '即梦';
    $('#view').innerHTML = `
      <div class="section">
        <div class="section-title">云端画布 · ${esc(name)}</div>
        <div class="list">
          ${items.length
            ? items.map((c) => `<div class="list-item"><div class="thumb">🖼️</div><div class="meta"><div class="t">${esc(c.name || '未命名画布')}</div><div class="s">${esc(c.projectId || '')}</div></div><a href="${esc(c.webUrl || '#')}" target="_blank" rel="noopener" class="ghost-btn" style="padding:6px 10px;font-size:12px">打开</a></div>`).join('')
            : `<div class="empty"><span class="ico">🗂️</span>还没有画布，生成一条视频/图片后会自动创建</div>`}
        </div>
      </div>
      <div class="card"><p class="muted small">说明：资产页读取的是即梦云端画布列表。已生成的成品可在对应画布中查看，或用“打开”跳到即梦网页。</p></div>
    `;
  } catch (e) {
    $('#view').innerHTML = `<div class="empty"><span class="ico">⚠️</span>${esc(e.message)}</div>`;
  }
}

/* ============================== 设置页 ============================== */

function renderSettings() {
  const s = store.settings;
  $('#view').innerHTML = `
    <div class="section">
      <div class="section-title">账号</div>
      <div class="card">
        <div class="row-between">
          <div>
            <div>${store.auth.loggedIn ? '已登录' : '未登录'}</div>
            <div class="muted small">${store.account ? esc(store.account.displayName) + ' · ' + store.account.availableCredits + ' 积分' : '视频/图片需登录即梦'}</div>
          </div>
          <button class="ghost-btn" id="s-login">${store.auth.loggedIn ? '重新登录' : '登录'}</button>
        </div>
        <div class="mt row">
          <button class="ghost-btn danger-btn" id="s-logout" ${store.auth.loggedIn ? '' : 'hidden'}>退出登录</button>
        </div>
      </div>
    </div>

    <div class="section">
      <div class="section-title">后端地址（原生 App 必填）</div>
      <div class="card">
        <label class="field-label">后端地址（运行 server.js 的电脑局域网 IP，或公网域名）</label>
        <input type="text" id="s-backend" value="${esc(s.backendUrl)}" placeholder="http://192.168.1.23:8787">
        <div class="muted small mt">原生 App 通过局域网访问电脑后端。留空表示与网页同源（仅 PWA 浏览器模式可用）。</div>
      </div>
    </div>

    <div class="section">
      <div class="section-title">API Key（可选，仅本地保存）</div>
      <div class="card">
        <label class="field-label">豆包语音 API Key（配音用）</label>
        <input type="password" id="s-tts" value="${esc(s.ttsKey)}" placeholder="火山引擎 语音技术 API Key">
        <label class="field-label">方舟 API Key（旧版生图/生视频）</label>
        <input type="password" id="s-ark" value="${esc(s.arkKey)}" placeholder="火山方舟 API Key">
        <label class="field-label">文案模型 Key（DeepSeek 等）</label>
        <input type="password" id="s-textkey" value="${esc(s.textKey)}" placeholder="文案模型 API Key">
        <label class="field-label">文案 Base URL</label>
        <input type="text" id="s-texturl" value="${esc(s.textBaseUrl)}" placeholder="https://api.deepseek.com">
        <label class="field-label">文案模型</label>
        <input type="text" id="s-textmodel" value="${esc(s.textModel)}" placeholder="deepseek-v4-flash">
        <button class="primary-btn mt" id="s-save">保存设置</button>
      </div>
    </div>

    <div class="section">
      <div class="section-title">关于</div>
      <div class="card">
        <div class="muted small">锋芒Agent · iOS/Web 版（无 Mac 方案）</div>
        <div class="muted small">后端复用本机 dreamina-canvas CLI，前端为 PWA，可添加到 iPhone 主屏幕。</div>
      </div>
    </div>
  `;
  $('#s-login').addEventListener('click', openLogin);
  $('#s-logout').addEventListener('click', async () => {
    if (!confirm('确认退出即梦登录？')) return;
    try { await api('POST', '/api/auth/logout', {}); } catch (e) { toast(e.message); }
    await refreshStatus();
  });
  $('#s-save').addEventListener('click', () => {
    store.settings.backendUrl = $('#s-backend').value.trim().replace(/\/+$/, '');
    store.settings.ttsKey = $('#s-tts').value.trim();
    store.settings.arkKey = $('#s-ark').value.trim();
    store.settings.textKey = $('#s-textkey').value.trim();
    store.settings.textBaseUrl = $('#s-texturl').value.trim();
    store.settings.textModel = $('#s-textmodel').value.trim();
    saveSettings();
    toast('已保存');
    updateAuthUi();
    refreshStatus();
  });
}

/* ============================== 辅助 ============================== */

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ============================== 启动 ============================== */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

init();
