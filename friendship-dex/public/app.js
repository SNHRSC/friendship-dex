// Friendship Dex — frontend (vanilla JS SPA)
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seg = window.Intl && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'grapheme' }) : null;
const initials = p => { const t = (p.nickname || p.name || '?').trim(); const g = seg ? [...seg.segment(t)][0]?.segment : t[0]; return esc((g || '?').toUpperCase()); };
const avatar = (p, cls = 'av') => p.photo
  ? `<div class="${cls}" style="background-image:url('${esc(p.photo)}')"></div>`
  : `<div class="${cls}">${initials(p)}</div>`;
let ME = null;
let scanner = null;

async function api(url, opt = {}) {
  const o = { credentials: 'same-origin', ...opt, headers: { ...(opt.headers || {}) } };
  if (o.body && typeof o.body === 'object' && !(o.body instanceof FormData)) { o.body = JSON.stringify(o.body); o.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(url, o);
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (r.status === 401 && !url.includes('/login')) { ME = null; go('#/login'); throw new Error('unauth'); }
  if (!r.ok) throw new Error((j && j.error) || 'เกิดข้อผิดพลาด');
  return j;
}
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); }
function go(h) { if (location.hash === h) route(); else location.hash = h; }
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="box">${html}</div>`; m.hidden = false; m.onclick = e => { if (e.target === m) closeModal(); }; return m; }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }

function chrome(on) {
  $('#topbar').hidden = !on; $('#tabbar').hidden = !on || (ME && !ME.is_player && location.hash.startsWith('#/admin'));
  $('#adminLink').hidden = !(ME && ME.is_admin);
  document.querySelectorAll('#tabbar a').forEach(a => a.classList.toggle('on', location.hash.startsWith('#/' + a.dataset.tab)));
}
$('#logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }); ME = null; go('#/login'); };

async function stopScanner() { if (scanner) { try { await scanner.stop(); } catch {} try { scanner.clear(); } catch {} scanner = null; } }

async function route() {
  await stopScanner();
  const h = location.hash || '#/dex';
  const [, page, arg] = h.split('/');
  if (page === 'collect' && arg) sessionStorage.setItem('pendingCollect', decodeURIComponent(arg));
  if (page !== 'login' && !ME) {
    try { ME = await api('/api/me'); } catch { return; }
  }
  if (page === 'login') { chrome(false); return renderLogin(); }
  const pending = sessionStorage.getItem('pendingCollect');
  if (pending) { sessionStorage.removeItem('pendingCollect'); chrome(true); return doCollect(pending); }
  chrome(true);
  window.scrollTo(0, 0);
  if (page === 'admin') return ME.is_admin ? renderAdmin(arg) : go('#/dex');
  if (!ME.is_player && ME.is_admin && page !== 'friend') return go('#/admin');
  if (page === 'me') return renderMe();
  if (page === 'scan') return renderScan();
  if (page === 'friend') return renderFriend(arg);
  return renderDex();
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- login
function renderLogin() {
  view.style.padding = 0;
  view.innerHTML = `<div class="login-wrap"><div class="login">
    <div class="ball bigball"></div>
    <h1>Friendship Dex</h1>
    <div class="muted small">DIT Boot Camp · ตามล่าเพื่อนให้ครบทุกคน!</div>
    <form id="lf">
      <label>ชื่อผู้ใช้ (SSO)</label><input name="username" autocomplete="username" required autofocus>
      <label>รหัสผ่าน</label><input name="password" type="password" autocomplete="current-password" required>
      <button>เข้าสู่ระบบ</button>
      <div class="err" id="lerr"></div>
    </form></div></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const b = e.target.querySelector('button'); b.disabled = true; b.textContent = 'กำลังตรวจสอบ...'; $('#lerr').textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      ME = await api('/api/me');
      view.style.padding = '';
      go(sessionStorage.getItem('pendingCollect') ? '#/dex' : (!ME.is_player && ME.is_admin ? '#/admin' : '#/dex'));
    } catch (err) { $('#lerr').textContent = err.message; b.disabled = false; b.textContent = 'เข้าสู่ระบบ'; }
  };
}

// ---------------------------------------------------------------- dex
let dexFilter = 'all';
async function renderDex() {
  const [me, list] = await Promise.all([api('/api/me'), api('/api/dex')]);
  ME = me;
  const pct = me.total ? Math.round(me.collected / me.total * 100) : 0;
  const teams = [...new Set(list.map(x => x.team).filter(Boolean))];
  const draw = () => {
    const items = list.filter(x => dexFilter === 'all' || (dexFilter === 'got' ? x.collected : dexFilter === 'miss' ? !x.collected : x.team === dexFilter));
    $('#dex').innerHTML = items.map(x => x.collected
      ? `<div class="mon" onclick="go('#/friend/${x.id}')"><span class="no">#${String(x.no).padStart(3, '0')}</span>${avatar(x)}<div class="nm">${esc(x.nickname || x.name)}</div><div class="tm">${esc(x.team || x.dept)}</div></div>`
      : `<div class="mon shadow" onclick="toast('ยังไม่ได้เจอเพื่อนคนนี้ ไปสแกน QR จากโปรไฟล์เพื่อนเลย!')"><span class="no">#${String(x.no).padStart(3, '0')}</span>${x.photo ? avatar(x) : '<div class="av none">?</div>'}<div class="nm">???</div><div class="tm">${esc(x.team)}</div></div>`
    ).join('') || '<div class="muted">ไม่มีรายการ</div>';
    document.querySelectorAll('.filters button').forEach(b => b.className = b.dataset.f === dexFilter ? '' : 'light');
  };
  view.innerHTML = `
    <div class="hero">
      <div class="row"><div class="grow"><div class="small" style="opacity:.8">สวัสดี ${esc(me.nickname || me.name)} 👋 เพื่อนที่สะสมได้</div>
      <div class="num">${me.collected}<span style="font-size:18px;opacity:.7"> / ${me.total}</span></div></div>
      <div class="num" style="font-size:26px">${pct}%</div></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      ${me.collected >= me.total && me.total > 0 ? '<div style="margin-top:10px">🏆 ยอดเยี่ยม! คุณรู้จักเพื่อนครบทุกคนแล้ว</div>' : ''}
    </div>
    <div class="filters">
      <button data-f="all">ทั้งหมด</button><button data-f="got">เจอแล้ว</button><button data-f="miss">ยังไม่เจอ</button>
      ${teams.map(t => `<button data-f="${esc(t)}">${esc(t)}</button>`).join('')}
    </div>
    <div class="dex" id="dex"></div>`;
  document.querySelectorAll('.filters button').forEach(b => b.onclick = () => { dexFilter = b.dataset.f; draw(); });
  draw();
}

// ---------------------------------------------------------------- friend
async function renderFriend(id) {
  let p;
  try { p = await api('/api/friend/' + id); } catch (e) { view.innerHTML = `<div class="card center">${esc(e.message)}<br><br><a href="#/dex">← กลับ</a></div>`; return; }
  view.innerHTML = `<div class="profile">
    <div class="row" style="margin-bottom:8px"><a href="javascript:history.back()">← กลับ</a></div>
    <div class="card">${profileBlock(p)}
    ${p.caught_at ? `<div class="muted small" style="margin-top:12px">🤝 เจอกันเมื่อ ${esc(p.caught_at)}</div>` : ''}</div></div>`;
}
function profileBlock(p) {
  return `${avatar(p)}
    <div class="nick">${esc(p.nickname || p.name)}</div>
    <div class="muted">${esc(p.name)}</div>
    <div style="margin-top:6px">${p.team ? `<span class="tag">👥 ${esc(p.team)}</span>` : ''}${p.dept ? `<span class="tag">🏢 ${esc(p.dept)}</span>` : ''}</div>
    <div class="facts">
      ${p.bio ? `<div><b>แนะนำตัว</b>${esc(p.bio)}</div>` : ''}
      ${p.hobby ? `<div><b>งานอดิเรก / สิ่งที่ชอบ</b>${esc(p.hobby)}</div>` : ''}
      ${p.contact ? `<div><b>ช่องทางติดต่อ</b>${esc(p.contact)}</div>` : ''}
    </div>`;
}

// ---------------------------------------------------------------- me
async function renderMe() {
  const me = ME = await api('/api/me');
  if (!me.is_player) return go('#/admin');
  view.innerHTML = `<div class="profile">
    <div class="card">
      <h3>QR ของฉัน</h3>
      <div class="muted small" style="margin-bottom:10px">ให้เพื่อนสแกนเพื่อเพิ่มคุณเข้า Dex ของเขา</div>
      <div class="qr"><img src="/api/me/qr.svg?t=${Date.now()}" alt="QR"></div>
      <div class="code">${esc(me.qr_token)}</div>
      <div class="muted small">หรือบอกรหัสนี้ให้เพื่อนพิมพ์เองก็ได้</div>
    </div>
    <div class="card" style="margin-top:14px" id="pv">${profileBlock(me)}</div>
    <div class="card" style="margin-top:14px;text-align:left">
      <h3>แก้ไขโปรไฟล์</h3>
      <form id="pf">
        <label>รูปโปรไฟล์</label><input type="file" name="photo" accept="image/*">
        <label>ชื่อเล่น</label><input name="nickname" value="${esc(me.nickname)}" maxlength="50">
        <label>แนะนำตัวสั้นๆ</label><textarea name="bio" rows="3" maxlength="300" placeholder="เช่น มาจากไหน ทำงานอะไร">${esc(me.bio)}</textarea>
        <label>งานอดิเรก / สิ่งที่ชอบ</label><input name="hobby" value="${esc(me.hobby)}" maxlength="100">
        <label>ช่องทางติดต่อ (LINE / IG)</label><input name="contact" value="${esc(me.contact)}" maxlength="100">
        <button style="width:100%;margin-top:14px">บันทึก</button>
      </form>
    </div></div>`;
  $('#pf').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target); const file = fd.get('photo');
    try {
      if (file && file.size) { const f = new FormData(); f.append('photo', await shrink(file)); await api('/api/me/photo', { method: 'POST', body: f }); }
      fd.delete('photo'); await api('/api/me', { method: 'PUT', body: Object.fromEntries(fd) });
      toast('บันทึกแล้ว ✅'); renderMe();
    } catch (err) { toast(err.message); }
  };
}
// ย่อรูปก่อนอัปโหลด (max 800px)
function shrink(file, max = 800) {
  return new Promise(res => {
    const img = new Image(); img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => res(new File([b], 'photo.jpg', { type: 'image/jpeg' })), 'image/jpeg', .85);
    }; img.onerror = () => res(file); img.src = URL.createObjectURL(file);
  });
}

// ---------------------------------------------------------------- scan
function renderScan() {
  view.innerHTML = `<div class="profile">
    <h1>สแกน QR เพื่อน</h1>
    <div id="reader"></div>
    <div class="muted small" id="scanMsg" style="margin:10px 0">กำลังเปิดกล้อง...</div>
    <div class="card" style="text-align:left">
      <h3>หรือพิมพ์รหัส 8 ตัวของเพื่อน</h3>
      <form id="cf" class="row"><input name="code" class="grow" placeholder="เช่น AB7KQ2XM" style="text-transform:uppercase;letter-spacing:3px;font-family:monospace" maxlength="12"><button>เพิ่ม</button></form>
    </div></div>`;
  $('#cf').onsubmit = e => { e.preventDefault(); const v = e.target.code.value.trim(); if (v) doCollect(v); };
  if (!window.Html5Qrcode) { $('#scanMsg').textContent = 'โหลดตัวสแกนไม่สำเร็จ ใช้การพิมพ์รหัสแทนได้'; return; }
  if (!window.isSecureContext) { $('#scanMsg').innerHTML = 'กล้องต้องใช้ HTTPS — ใช้แอปกล้องของมือถือสแกน QR ได้เลย หรือพิมพ์รหัสด้านล่าง'; return; }
  scanner = new Html5Qrcode('reader');
  let busy = false;
  scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 240, height: 240 } }, async text => {
    if (busy) return; busy = true;
    await stopScanner(); doCollect(text);
  }).then(() => { $('#scanMsg').textContent = 'เล็งกล้องไปที่ QR บนหน้าโปรไฟล์เพื่อน'; })
    .catch(() => { $('#scanMsg').textContent = 'เปิดกล้องไม่ได้ (ไม่ได้อนุญาตกล้อง?) ใช้แอปกล้องมือถือสแกน หรือพิมพ์รหัสแทน'; });
}

async function doCollect(token) {
  let r;
  try { r = await api('/api/collect', { method: 'POST', body: { token } }); }
  catch (e) { if (e.message === 'unauth') return; toast(e.message, 3500); return go('#/scan'); }
  ME.collected = r.collected;
  const f = r.friend;
  history.replaceState(null, '', '#/caught');
  chrome(true);
  view.innerHTML = `<div class="caught">
    <div class="muted">${r.isNew ? 'คุณได้รู้จักเพื่อนใหม่!' : 'คุณมีเพื่อนคนนี้ใน Dex แล้ว'}</div>
    ${avatar(f)}
    <div class="msg">${r.isNew ? '🎉 ' : ''}${esc(f.nickname || f.name)}</div>
    <div class="after">
      <div class="muted">${esc(f.name)} ${f.team ? '· ' + esc(f.team) : ''}</div>
      <div class="card" style="max-width:420px;margin:16px auto;text-align:left">
        <div class="row small"><span class="grow">ความคืบหน้า</span><b>${r.collected} / ${r.total}</b></div>
        <div class="bar dark"><i style="width:${r.total ? r.collected / r.total * 100 : 0}%"></i></div>
        ${f.bio ? `<p class="small">${esc(f.bio)}</p>` : ''}
      </div>
      <div class="row" style="justify-content:center">
        <button class="light" onclick="go('#/friend/${f.id}')">ดูโปรไฟล์</button>
        <button onclick="go('#/scan')">สแกนต่อ</button>
      </div>
    </div></div>`;
  if (r.isNew) confetti();
}
function confetti() {
  const c = document.createElement('canvas'); c.className = 'confetti'; document.body.appendChild(c);
  const x = c.getContext('2d'); c.width = innerWidth; c.height = innerHeight;
  const cols = ['#f5b700', '#0097e0', '#ef4444', '#16a34a', '#fff'];
  const ps = Array.from({ length: 140 }, () => ({ x: c.width / 2, y: c.height / 3, vx: (Math.random() - .5) * 14, vy: Math.random() * -14 - 2, s: Math.random() * 6 + 4, c: cols[Math.random() * 5 | 0], r: Math.random() * 6 }));
  let t = 0; (function f() {
    x.clearRect(0, 0, c.width, c.height);
    ps.forEach(p => { p.vy += .35; p.x += p.vx; p.y += p.vy; p.r += .1; x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); x.restore(); });
    if (++t < 160) requestAnimationFrame(f); else c.remove();
  })();
}

// ---------------------------------------------------------------- admin
let adminTimer = null;
window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/admin')) clearInterval(adminTimer); });
async function renderAdmin(tab = 'overview') {
  clearInterval(adminTimer);
  view.innerHTML = `<h1>Admin Dashboard</h1>
    <div class="tabs">
      <button data-t="overview">📊 ภาพรวม</button><button data-t="people">👥 ผู้เข้าร่วม</button><button data-t="import">📥 นำเข้า CSV</button>
      <a href="/admin/badges" target="_blank"><button class="light" style="height:100%">🖨️ พิมพ์ QR Badge</button></a>
    </div><div id="atab"></div>`;
  document.querySelectorAll('.tabs [data-t]').forEach(b => { b.classList.toggle('on', b.dataset.t === tab); b.onclick = () => go('#/admin/' + b.dataset.t); });
  if (tab === 'people') return adminPeople();
  if (tab === 'import') return adminImport();
  await adminOverview();
  adminTimer = setInterval(() => { if (location.hash.startsWith('#/admin') && (location.hash === '#/admin' || location.hash === '#/admin/overview') && $('#modal').hidden) adminOverview(true); }, 15000);
}

async function adminOverview(silent) {
  const s = await api('/api/admin/stats');
  const el = $('#atab'); if (!el) return;
  const maxT = Math.max(1, ...s.timeline.map(t => t.c));
  el.innerHTML = `
    <div class="kpis">
      ${kpi(s.players, 'ผู้เข้าร่วม')}${kpi(`${s.loggedIn}`, `เข้าระบบแล้ว (${s.players ? Math.round(s.loggedIn / s.players * 100) : 0}%)`)}
      ${kpi(s.pairs, 'การสแกนทั้งหมด')}${kpi(s.avgPct + '%', 'ความคืบหน้าเฉลี่ย')}
      ${kpi(s.complete, 'สะสมครบ 100%')}${kpi(s.crossTeam, 'สแกนข้ามทีม')}
    </div>
    <div class="muted small" style="margin-bottom:10px">อัปเดตอัตโนมัติทุก 15 วินาที · <a href="/api/admin/export.csv">⬇ สรุปรายคน (CSV)</a> · <a href="/api/admin/export-pairs.csv">⬇ ประวัติการสแกน (CSV)</a></div>
    <div class="grid2">
      <div class="card"><h3>🏆 Leaderboard</h3><div class="tbl"><table>
        <tr><th>#</th><th>ชื่อ</th><th>ทีม</th><th>สะสม</th><th></th></tr>
        ${s.leaderboard.slice(0, 15).map((p, i) => `<tr><td>${i + 1}</td><td>${avatar(p, 'pic')} ${esc(p.nickname || p.name)}</td><td class="small muted">${esc(p.team)}</td><td><b>${p.collected}</b></td><td><span class="mini"><i style="width:${p.pct}%"></i></span> <span class="small">${p.pct}%</span></td></tr>`).join('')}
      </table></div></div>
      <div class="card"><h3>👥 ความคืบหน้าตามทีม</h3>
        ${s.teams.map(t => `<div style="margin-bottom:10px"><div class="row small"><span class="grow">${esc(t.team)} <span class="muted">(${t.members} คน)</span></span><b>${t.avgPct}%</b></div><div class="bar dark"><i style="width:${t.avgPct}%"></i></div></div>`).join('') || '<div class="muted">-</div>'}
        <h3 style="margin-top:18px">⏱️ การสแกนรายชั่วโมง</h3>
        <div class="hbar">${s.timeline.map(t => `<i style="height:${t.c / maxT * 100}%" data-t="${esc(t.h.slice(5))}:00 · ${t.c}"></i>`).join('') || '<span class="muted small">ยังไม่มีข้อมูล</span>'}</div>
      </div>
      <div class="card"><h3>⚡ สแกนล่าสุด</h3><div class="feed">
        ${s.recent.map(r => `<div><b>${esc(r.a_nick || r.a_name)}</b> สแกน <b>${esc(r.b_nick || r.b_name)}</b> <span class="muted small">· ${esc(r.created_at.slice(11, 16))}</span></div>`).join('') || '<div class="muted">ยังไม่มี</div>'}
      </div></div>
      <div class="card"><h3>🌟 ถูกสแกนมากที่สุด</h3>
        ${s.popular.map(p => `<div class="row" style="padding:4px 0">${avatar(p, 'pic')}<span class="grow">${esc(p.nickname || p.name)} <span class="muted small">${esc(p.team)}</span></span><b>${p.collected_by}</b></div>`).join('')}
        <h3 style="margin-top:18px">🔔 ต้องติดตาม</h3>
        <div class="small muted">ยังไม่เคยเข้าระบบ (${s.neverLoggedIn.length})</div>
        <div class="small" style="margin-bottom:8px">${s.neverLoggedIn.map(p => esc(p.nickname || p.name)).join(', ') || '-'}</div>
        <div class="small muted">ยังไม่สแกนใคร หรือยังไม่มีใครสแกน (${s.lonely.length}) <span class="small">— ตัวเลข = สแกน/ถูกสแกน</span></div>
        <div class="small">${s.lonely.map(p => `${esc(p.nickname || p.name)} <span class="muted">(${p.collected}/${p.collected_by})</span>`).join(', ') || '-'}</div>
      </div>
    </div>`;
}
const kpi = (n, l) => `<div class="card kpi"><div class="num">${n}</div><div class="lb">${l}</div></div>`;

let peopleSort = { k: 'collected', d: -1 }, peopleQ = '';
async function adminPeople() {
  const list = await api('/api/admin/participants');
  const el = $('#atab');
  el.innerHTML = `<div class="card">
    <div class="row" style="margin-bottom:10px"><input id="pq" class="grow" placeholder="ค้นหาชื่อ / รหัส / ทีม" value="${esc(peopleQ)}"><button onclick="editPerson()">+ เพิ่มผู้เข้าร่วม</button></div>
    <div class="tbl"><table id="pt"></table></div></div>`;
  const cols = [['emp_id', 'รหัส'], ['name', 'ชื่อ'], ['team', 'ทีม'], ['collected', 'สะสม'], ['collected_by', 'ถูกสแกน'], ['last_login', 'เข้าระบบล่าสุด']];
  const draw = () => {
    const q = peopleQ.toLowerCase();
    const rows = list.filter(p => !q || [p.emp_id, p.name, p.nickname, p.team, p.dept].join(' ').toLowerCase().includes(q))
      .sort((a, b) => { const x = a[peopleSort.k] ?? '', y = b[peopleSort.k] ?? ''; return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * peopleSort.d; });
    $('#pt').innerHTML = `<tr>${cols.map(([k, l]) => `<th data-k="${k}">${l}${peopleSort.k === k ? (peopleSort.d > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}<th></th></tr>` +
      rows.map(p => `<tr>
        <td class="small">${esc(p.emp_id)}</td>
        <td>${avatar(p, 'pic')} ${esc(p.name)} ${p.nickname ? `<span class="muted small">(${esc(p.nickname)})</span>` : ''} ${p.is_admin ? '<span class="tag">admin</span>' : ''} ${!p.is_player ? '<span class="tag">staff</span>' : ''}</td>
        <td class="small">${esc(p.team)}</td>
        <td>${p.is_player ? `<b>${p.collected}</b>/${p.total} <span class="mini"><i style="width:${p.total ? p.collected / p.total * 100 : 0}%"></i></span>` : '-'}</td>
        <td>${p.collected_by}</td>
        <td class="small">${p.last_login ? esc(p.last_login) : '<span class="badge-no">ยังไม่เข้า</span>'}</td>
        <td style="white-space:nowrap"><button class="sm light" onclick="editPerson(${p.id})">แก้ไข</button> <button class="sm light" onclick="viewDex(${p.id})">Dex</button></td></tr>`).join('');
    $('#pt').querySelectorAll('th[data-k]').forEach(th => th.onclick = () => { const k = th.dataset.k; peopleSort = { k, d: peopleSort.k === k ? -peopleSort.d : (['collected', 'collected_by', 'last_login'].includes(k) ? -1 : 1) }; draw(); });
  };
  $('#pq').oninput = e => { peopleQ = e.target.value; draw(); };
  window._people = list;
  draw();
}
async function editPerson(id) {
  const p = id ? window._people.find(x => x.id === id) : { emp_id: '', name: '', nickname: '', dept: '', team: '', bio: '', hobby: '', contact: '', is_admin: 0, is_player: 1 };
  const f = (k, l, t = 'input') => `<label>${l}</label>${t === 'textarea' ? `<textarea name="${k}" rows="2">${esc(p[k])}</textarea>` : `<input name="${k}" value="${esc(p[k])}">`}`;
  modal(`<h3>${id ? 'แก้ไขผู้เข้าร่วม' : 'เพิ่มผู้เข้าร่วม'}</h3>
    <form id="ef">
      ${f('emp_id', 'รหัสพนักงาน / Username SSO *')}${f('name', 'ชื่อ-นามสกุล *')}
      <div class="grid2" style="gap:8px"><div>${f('nickname', 'ชื่อเล่น')}</div><div>${f('team', 'ทีม / กลุ่ม')}</div></div>
      ${f('dept', 'แผนก')}${f('bio', 'แนะนำตัว', 'textarea')}${f('hobby', 'งานอดิเรก')}${f('contact', 'ช่องทางติดต่อ')}
      <label>รูปโปรไฟล์</label><input type="file" name="photo" accept="image/*">
      <div class="row" style="margin-top:10px">
        <label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="is_player" style="width:auto" ${p.is_player ? 'checked' : ''}> อยู่ใน Dex (ผู้เล่น)</label>
        <label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="is_admin" style="width:auto" ${p.is_admin ? 'checked' : ''}> ผู้ดูแล (Admin)</label>
      </div>
      <div class="row" style="margin-top:16px">
        ${id ? `<button type="button" class="danger sm" id="delBtn">ลบ</button><button type="button" class="light sm" id="rqBtn">รีเซ็ต QR</button>` : ''}
        <span class="grow"></span><button type="button" class="light" onclick="closeModal()">ยกเลิก</button><button>บันทึก</button>
      </div>
    </form>`);
  $('#ef').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target); const file = fd.get('photo'); fd.delete('photo');
    const body = Object.fromEntries(fd); body.is_player = !!fd.get('is_player'); body.is_admin = !!fd.get('is_admin');
    try {
      const r = id ? (await api('/api/admin/participants/' + id, { method: 'PUT', body }), { id }) : await api('/api/admin/participants', { method: 'POST', body });
      if (file && file.size) { const x = new FormData(); x.append('photo', await shrink(file)); await api(`/api/admin/participants/${r.id}/photo`, { method: 'POST', body: x }); }
      closeModal(); toast('บันทึกแล้ว'); adminPeople();
    } catch (err) { toast(err.message); }
  };
  if (id) {
    $('#delBtn').onclick = async () => { if (!confirm(`ลบ ${p.name}? ข้อมูลการสแกนของคนนี้จะหายด้วย`)) return; try { await api('/api/admin/participants/' + id, { method: 'DELETE' }); closeModal(); adminPeople(); } catch (e) { toast(e.message); } };
    $('#rqBtn').onclick = async () => { if (!confirm('สร้าง QR ใหม่? QR เดิมจะใช้ไม่ได้ (ใช้กรณีรูป QR หลุดไปนอกกลุ่ม)')) return; await api(`/api/admin/participants/${id}/reset-qr`, { method: 'POST' }); toast('รีเซ็ต QR แล้ว'); };
  }
}
async function viewDex(id) {
  const p = window._people.find(x => x.id === id);
  const list = await api(`/api/admin/participants/${id}/dex`);
  modal(`<h3>Dex ของ ${esc(p.nickname || p.name)} (${list.length})</h3>
    <table>${list.map(f => `<tr><td>${esc(f.nickname || f.name)} <span class="muted small">${esc(f.team)}</span></td><td class="small muted">${esc(f.created_at)}</td><td><button class="sm danger" onclick="delPair(${f.fid},${id})">ลบ</button></td></tr>`).join('') || '<tr><td class="muted">ยังไม่ได้สแกนใคร</td></tr>'}</table>
    <div class="row" style="margin-top:14px"><span class="grow"></span><button class="light" onclick="closeModal()">ปิด</button></div>`);
}
async function delPair(fid, pid) { if (!confirm('ลบรายการสแกนนี้?')) return; await api('/api/admin/friendships/' + fid, { method: 'DELETE' }); window._people = await api('/api/admin/participants'); viewDex(pid); }

function adminImport() {
  $('#atab').innerHTML = `<div class="card">
    <h3>นำเข้ารายชื่อจาก CSV / Excel</h3>
    <p class="small muted">แถวแรกเป็นหัวคอลัมน์ ต้องมี <b>emp_id</b> และ <b>name</b> · คอลัมน์อื่นที่รองรับ: nickname, dept, team, bio, hobby, contact, is_admin, is_player (หัวคอลัมน์ภาษาไทย เช่น รหัสพนักงาน, ชื่อ, ชื่อเล่น, แผนก, ทีม ก็ได้)<br>
    ถ้า emp_id ซ้ำกับที่มีอยู่ ระบบจะอัปเดตข้อมูลแทน · คัดลอกจาก Excel แล้ววางในช่องด้านล่างได้เลย (รองรับ Tab)</p>
    <input type="file" id="csvFile" accept=".csv,.txt,.tsv">
    <label>หรือวางข้อมูล</label>
    <textarea id="csvText" rows="10" style="font-family:monospace;font-size:13px" placeholder="emp_id,name,nickname,dept,team&#10;D12345,สมชาย ใจดี,ชาย,IT,ทีม A"></textarea>
    <div class="row" style="margin-top:12px"><button id="impBtn">นำเข้า</button><a href="/sample-participants.csv" download class="small">⬇ ดาวน์โหลดไฟล์ตัวอย่าง</a></div>
    <div id="impRes" style="margin-top:12px"></div></div>`;
  $('#csvFile').onchange = async e => { const f = e.target.files[0]; if (f) $('#csvText').value = await f.text(); };
  $('#impBtn').onclick = async () => {
    try {
      const r = await api('/api/admin/import', { method: 'POST', body: { csv: $('#csvText').value } });
      $('#impRes').innerHTML = `<div class="badge-ok">✅ เพิ่มใหม่ ${r.created} · อัปเดต ${r.updated}</div>${r.errors.length ? `<div class="badge-no small">${r.errors.map(esc).join('<br>')}</div>` : ''}`;
    } catch (e) { $('#impRes').innerHTML = `<div class="badge-no">${esc(e.message)}</div>`; }
  };
}

route();
