/**
 * admin.js — 审核台
 *
 * 它解决的不是「怎么审」，是「审的东西从哪来」。
 * 站内草稿存在投稿人自己的浏览器里，维护者收不到；这个页面把三件事接起来：
 *
 *   1. 收：投稿人点「复制给维护者」得到一段 JSON，用微信/邮件发给你；你粘进来，
 *      或者直接把本机草稿取进来。
 *   2. 审：一条一条看标题、年份、说明、出处、图片，通过或驳回，驳回要留一句理由。
 *   3. 落：通过的条目转成符合 data/schema 的 event，导出成一个文件，合并进 data/ 才算上线。
 *
 * 为什么不做成联机后台：数据只有 Git 里一处（ADR-001）。任何「后台里已经发布了」的
 * 中间状态都会制造第二份真相。所以这里的队列是暂存区，不是数据库——它不假装已经上线。
 *
 * 状态只在本机 localStorage（hg.review.v1），导出的文件才是凭据。
 */

import {
  REGION, STATE_LABEL, CAT_ZH, normalize, parseAny, toEvent, blockOf, warnOf, today, slugFor,
} from './review.js?v=27';

const KEY = 'hg.review.v1';
const DRAFT_KEY = 'hg.drafts.v1';
const OBS_KEY = 'hg.observer.v1';

const $ = (id) => document.getElementById(id);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

let state = { items: [], nextId: 900001, cursor: null };
/** 扫描 data/ 期间先别让人点通过，否则会发到临时编号上 */
let scanning = false;
/** 驳回时展开的理由输入 */
let rejecting = null;

/* ---------------- 存 ---------------- */

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    state.items = Array.isArray(d.items) ? d.items : [];
    state.nextId = Number(d.nextId) || 900001;
    // 刷新后还停在原来那条，不用重新找
    state.cursor = typeof d.cursor === 'string' ? d.cursor : null;
  } catch {
    state.items = [];
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ items: state.items, nextId: state.nextId, cursor: state.cursor }));
  } catch {
    toast('本机存不下了，先把已通过的导出，再清掉队列');
  }
}

/* ---------------- 编号 ---------------- */

/**
 * 现有条目的最大编号。拿不到 data/（比如 file:// 直接打开）就从 900001 起，
 * 那个号段留给人审投稿，不会和 E000xxx 的正式条目撞。
 */
async function scanMaxId() {
  try {
    const topics = await (await fetch('../data/topics.json', { cache: 'no-store' })).json();
    let max = 0;
    for (const t of topics) {
      const res = await fetch(`../data/topics/${t.id}/events.json`, { cache: 'no-store' });
      if (!res.ok) continue;
      const d = await res.json();
      for (const e of d.events || []) {
        const m = /^E(\d+)$/.exec(e.id || '');
        if (m) max = Math.max(max, Number(m[1]));
      }
    }
    return max;
  } catch {
    return 0;
  }
}

/* ---------------- 队列 ---------------- */

function addItems(list) {
  const seen = new Set(state.items.map((i) => `${i.obs}|${i.title}|${i.at}`));
  let n = 0;
  for (const d of list) {
    const k = `${d.obs}|${d.title}|${d.at}`;
    if (seen.has(k)) continue;
    seen.add(k);
    state.items.push(d);
    n += 1;
  }
  save();
  render();
  return n;
}

/* ---------------- 通过 / 驳回 ---------------- */

function approve(item) {
  if (blockOf(item)) return;
  if (!item._eid) {
    item._eid = `E${String(state.nextId).padStart(6, '0')}`;
    item._slug = slugFor(item._eid);
    state.nextId += 1;
  }
  item._state = 'approved';
  item._decidedAt = today();
  item._reason = '';
  rejecting = null;
  save();
  render();
}

function reject(item, reason) {
  item._state = 'rejected';
  item._decidedAt = today();
  item._reason = String(reason || '').trim().slice(0, 120);
  rejecting = null;
  save();
  render();
}

function reopen(item) {
  item._state = 'pending';
  item._reason = '';
  item._decidedAt = '';
  save();
  render();
}

/* ---------------- 导出 ---------------- */

function exportApproved() {
  const ok = state.items.filter((i) => i._state === 'approved');
  if (!ok.length) {
    toast('还没有通过的条目');
    return;
  }
  const payload = {
    note: '审核台导出。events 合并进 data/topics/submitted/events.json；images 里的 dataURL 要落成 data/media/ 下的文件，并把 src 改成相对 data/ 的路径',
    exported_at: new Date().toISOString(),
    count: ok.length,
    events: ok.map(toEvent),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `approved-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`已导出 ${ok.length} 条`);
}

/* ---------------- 渲染 ---------------- */

function render() {
  const n = { pending: 0, approved: 0, rejected: 0 };
  for (const i of state.items) n[i._state || 'pending'] += 1;
  $('s-pending').textContent = n.pending;
  $('s-ok').textContent = n.approved;
  $('s-no').textContent = n.rejected;
  renderList();
  renderDetail();
}

function renderList() {
  const order = { pending: 0, approved: 1, rejected: 2 };
  const sorted = state.items.slice().sort((a, b) => (
    order[a._state || 'pending'] - order[b._state || 'pending']
    || String(b.at).localeCompare(String(a.at))
  ));

  if (!sorted.length) {
    $('list').innerHTML = `<div class="list-empty">
      <b>还没有待审的提交</b>
      投稿人在「参与」里点「复制给维护者」，把那段 JSON 用微信或邮件发给你，你在右上角「粘贴导入」贴进来。<br><br>
      这台设备上自己提交过的草稿，点「取本机草稿」就能直接进来试一遍。
    </div>`;
    return;
  }

  $('list').innerHTML = sorted.map((i) => {
    const st = i._state || 'pending';
    const cls = st === 'approved' ? 'done' : st === 'rejected' ? 'rej' : '';
    return `<button class="q ${cls} ${state.cursor === i._addedAt ? 'on' : ''}" data-pick="${esc(i._addedAt)}">
        <span class="q-t">${esc(i.title)}</span>
        <span class="q-m">
          <span class="tag">${STATE_LABEL[st]}</span>
          <span>${i.year != null ? esc(i.year) : '无年份'}</span>
          <span>${esc(REGION[i.region] || i.region)}</span>
          <span>${(i.images || []).length ? `${i.images.length} 图` : ''}</span>        </span>
      </button>`;
  }).join('');
}

function renderDetail() {
  const item = state.items.find((i) => i._addedAt === state.cursor);
  if (!item) {
    const hasPending = state.items.some((i) => (i._state || 'pending') === 'pending');
    $('detail').innerHTML = `<div class="d-empty">${
      hasPending ? '左边选一条看。' : '队列是空的。别处交来的内容要先到你手里，才进得了这里。'
    }</div>`;
    return;
  }

  const st = item._state || 'pending';
  const block = blockOf(item);
  const warns = warnOf(item);
  const imgs = item.images || [];

  const imgHtml = imgs.length
    ? `<div class="d-field"><i>图片（${imgs.length}）</i>
         <div class="thumbs">${imgs.map((src, k) => `<img src="${src}" alt="配图 ${k + 1}" data-zoom="${k}" />`).join('')}</div>
       </div>`
    : '';

  const actions = st === 'pending'
    ? `<div class="d-actions">
         <button class="ok" data-act="approve" ${block || scanning ? 'disabled' : ''}>通过${scanning ? '（正在读编号…）' : ''}</button>
         <button class="no" data-act="ask-reject">驳回</button>
         <span class="spacer"></span>
         <span class="hint">${block ? esc(block) : '通过后才会分配编号与 slug'}</span>
       </div>
       ${rejecting === item._addedAt ? `<div class="reason-line">
          <input id="reason" placeholder="一句理由，留在队列里（可留空）" maxlength="120" />
          <button class="no" data-act="confirm-reject">确认驳回</button>
        </div>` : ''}`
    : `<div class="d-actions">
         <button data-act="reopen">放回待审</button>
         <span class="spacer"></span>
         <span class="hint">${esc(item._decidedAt || '')} ${item._reason ? ` · ${esc(item._reason)}` : ''}</span>
       </div>`;

  const result = st === 'approved'
    ? `<div class="result ok">
         <b>${esc(item._eid)}</b> · <span class="mono">${esc(item._slug)}</span> ·
         ${item.url ? 'published' : 'draft（没有出处，不进统计）'}
         <details style="margin-top:10px"><summary style="cursor:pointer;color:var(--dim2)">看导出的 event</summary>
           <pre class="mono" style="white-space:pre-wrap;font-size:12px;line-height:1.6;color:var(--dim);margin:10px 0 0">${esc(JSON.stringify(toEvent(item), null, 1))}</pre>
         </details>
       </div>`
    : st === 'rejected'
      ? `<div class="result no"><b>已驳回</b>${item._reason ? ` · ${esc(item._reason)}` : ''}。驳回不扣分，也不必主动通知——除非他问。</div>`
      : '';

  $('detail').innerHTML = `
    <div class="d-kicker">${STATE_LABEL[st]} · ${item.kind === 'fix' ? '补出处 / 纠错' : '新条目'}</div>
    <h2 class="d-title">${esc(item.title)}</h2>
    <div class="d-meta">
      <span>${item.year != null ? `${esc(item.year)} 年` : '无年份'}</span>
      <span>${esc(REGION[item.region] || item.region)}</span>
      ${item.categories?.length
        ? `<span>${item.categories.map((c) => esc(CAT_ZH[c] || c)).join(' · ')}</span>`
        : '<span style="color:var(--no)">无分类</span>'}
      <span>提交 ${esc(item.at)}</span>
      <span>署名 ${esc(item.name || '匿名')}</span>
      ${item.obs ? `<span class="mono">${esc(item.obs)}</span>` : '<span style="color:var(--no)">无观测者 id</span>'}
    </div>

    ${item.note
      ? `<div class="d-body"><p>${esc(item.note)}</p></div>`
      : '<div class="d-body"><p style="color:var(--dim2)">（没有说明）</p></div>'}

    <div class="d-field">
      <i>出处</i>
      <div class="val">${item.url
        ? `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.url)}</a>`
        : '<span style="color:var(--no)">未提供</span>'}</div>
    </div>
    ${imgHtml}

    ${warns.length ? `<div class="result">${warns.map((w) => `· ${esc(w)}`).join('<br>')}</div>` : ''}

    ${actions}
    ${result}
  `;
}

/* ---------------- 顶栏动作 ---------------- */

function pullDrafts() {
  let items = [];
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}');
    items = Array.isArray(d.items) ? d.items : [];
  } catch {
    items = [];
  }
  if (!items.length) {
    toast('这台设备上没有站内草稿');
    return;
  }
  // 草稿里没有 obs 字段，从本机身份补——否则通过后记不到任何人的分
  let obs = '';
  try {
    obs = JSON.parse(localStorage.getItem(OBS_KEY) || '{}').id || '';
  } catch {
    obs = '';
  }
  const n = addItems(items.map((d) => normalize({ ...d, obs: d.obs || obs })));
  toast(n ? `取进 ${n} 条` : '都已在队列里');
}

function toast(msg) {
  let box = $('toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast';
    box.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:60;'
      + 'padding:10px 18px;background:var(--ink-2);border:1px solid var(--line-strong);'
      + 'color:var(--brass-hi);font-size:14px;letter-spacing:.03em;pointer-events:none;';
    document.body.appendChild(box);
  }
  box.textContent = msg;
  box.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { box.hidden = true; }, 2800);
}

/* ---------------- 绑定 ---------------- */

function bind() {
  $('list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    state.cursor = b.dataset.pick;
    rejecting = null;
    save();
    render();
    $('detail').scrollTop = 0;
  });

  $('detail').addEventListener('click', (e) => {
    const img = e.target.closest('[data-zoom]');
    if (img) {
      $('lightbox-img').src = img.src;
      $('lightbox').hidden = false;
      return;
    }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const item = state.items.find((i) => i._addedAt === state.cursor);
    if (!item) return;
    const a = act.dataset.act;
    if (a === 'approve') approve(item);
    else if (a === 'ask-reject') { rejecting = item._addedAt; render(); setTimeout(() => $('reason')?.focus(), 30); }
    else if (a === 'confirm-reject') reject(item, $('reason')?.value || '');
    else if (a === 'reopen') reopen(item);
  });

  $('detail').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'reason') {
      const item = state.items.find((i) => i._addedAt === state.cursor);
      if (item) reject(item, e.target.value);
    }
  });

  $('lightbox').onclick = () => { $('lightbox').hidden = true; };

  $('btn-pull').onclick = pullDrafts;

  $('btn-import').onclick = () => {
    $('import-text').value = '';
    $('import-msg').textContent = '';
    $('import-box').hidden = false;
    setTimeout(() => $('import-text').focus(), 30);
  };
  $('import-cancel').onclick = () => { $('import-box').hidden = true; };
  $('import-box').onclick = (e) => { if (e.target === $('import-box')) $('import-box').hidden = true; };

  $('import-ok').onclick = () => {
    const msg = $('import-msg');
    let list;
    try {
      list = parseAny($('import-text').value);
    } catch {
      msg.textContent = '这段读不出来：检查是不是完整的 JSON（结尾的 ] 或 } 漏了）';
      return;
    }
    if (!list.length) {
      msg.textContent = '没解析出条目。粘 JSON 数组，或者「复制成提交文本」那一整段';
      return;
    }
    const n = addItems(list);
    $('import-box').hidden = true;
    toast(n ? `导入 ${n} 条` : '都已在队列里，没有新增');
  };

  $('btn-export').onclick = exportApproved;

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('lightbox').hidden) { $('lightbox').hidden = true; return; }
    if (!$('import-box').hidden) { $('import-box').hidden = true; }
  });
}

/* ---------------- 启动 ---------------- */

async function boot() {
  load();
  // 先置 scanning：否则首帧到 scanMaxId 返回之间点「通过」，会拿到 900001 这种临时编号
  scanning = true;
  bind();
  render();

  const max = await scanMaxId();
  scanning = false;
  if (max) {
    state.nextId = Math.max(state.nextId, max + 1);
    save();
    render();
  } else {
    toast('没读到 data/，编号从 900001 起（用本地服务器打开这个页面才读得到）');
  }
}

boot();
