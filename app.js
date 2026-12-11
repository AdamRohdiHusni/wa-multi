// WA Multi v2.0 — renderer UI
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

let state = { accounts: [], pinnedId: null, tabMode: 'dual', layoutMode: 'full', activeAccountId: null, theme: 'dark', dailyCap: 40, schedules: [], blasting: false, history: [] }
const unreadMap = new Map()          // accountId -> unread count
let currentView = 'chat'             // chat | blast | schedule

// blast form state
let targetKind = 'personal'
let targets = []                     // [{name, phone}] | [{name, jid}]
let media = null
let mediaMode = 'image'              // image files: image preview or document attachment
let blastSel = new Set()             // accountIds checked for blast
let ctxMenu = null

// ── licensing ─────────────────────────────────────────────────
function renderLicense (lic) {
  const b = $('licenseBadge')
  if (!b) return
  const f = lic.features || {}
  const featTxt = f.noBlast ? 'MULTI-AKUN' : f.noSchedule ? 'PRO*' : 'PRO'
  const map = {
    pro: { t: featTxt, cls: 'lic-pro', tip: `Lisensi ${lic.tier || ''} aktif${Object.keys(f).length ? ' · batasan: ' + Object.entries(f).map(([k, v]) => k + '=' + v).join(', ') : ' · semua fitur'}` },
    trial: { t: 'TRIAL ' + (lic.daysLeft ?? '?') + 'd', cls: 'lic-trial', tip: 'Masa coba — blast & jadwal digembok' },
    expired: { t: 'TRIAL HABIS', cls: 'lic-bad', tip: 'Masa coba habis — aktifin lisensi buat lanjut' },
    locked: { t: 'LOCKED', cls: 'lic-bad', tip: 'Lisensi dicabut / gak valid — hubungi penjual' }
  }
  if (lic.outdated) {
    map.pro = { t: 'UPDATE DIPERLUKAN', cls: 'lic-bad', tip: `Versi app lu (${lic.minAppVer ? 'di bawah ' + lic.minAppVer : 'lama'}) gak valid lagi — download versi terbaru dari penjual. Lisensi lu tetep aman.` }
  }
  const m = map[lic.mode] || map.trial
  b.textContent = m.t
  b.className = 'ver ' + m.cls
  b.title = m.tip
  // lock the pro-only actions visually
  const canPro = lic.mode === 'pro' && !f.noBlast
  const canSched = canPro && !f.noSchedule
  for (const [id, ok] of [['btnStart', canPro], ['btnSchedule', canSched]]) {
    const el = $(id)
    if (el) { el.classList.toggle('locked', !ok); el.title = ok ? '' : 'gak termasuk paket lisensi lu' }
  }
  if (lic.mode === 'expired' || lic.mode === 'locked') {
    const dlg = $('licenseDlg')
    if (dlg && !dlg.open && !sessionStorage.getItem('licPrompted')) {
      sessionStorage.setItem('licPrompted', '1')
      openLicenseDialog()
    }
  }
}

function openLicenseDialog () {
  const lic = state.license || {}
  const hint = $('licHint')
  const body = $('licBody')
  const deact = $('licDeactRow')
  if (lic.mode === 'pro') {
    const f = lic.features || {}
    const lims = []
    if (f.noBlast) lims.push('tanpa blast')
    if (f.noSchedule) lims.push('tanpa jadwal')
    if (f.maxWa) lims.push(`max ${f.maxWa} akun WA`)
    const exp = lic.licExp ? `berlaku s.d. <b>${new Date(lic.licExp).toLocaleDateString('id-ID')}</b>` : '_lifetime_'
    hint.innerHTML = `Lisensi <b>AKTIF</b> (${esc(lic.tier || 'pro')})<br>${exp}<br>Key: <code>${esc(lic.key || '-')}</code>${lims.length ? `<br>Batasan paket: <b>${esc(lims.join(', '))}</b>` : ''}`
    $('licKey').classList.add('hidden')
    $('licActivate').classList.add('hidden')
    deact.classList.remove('hidden')
  } else if (lic.mode === 'trial') {
    hint.innerHTML = `Masa coba: <b>${lic.daysLeft} hari</b> lagi.<br>Selama trial: <b>1 akun</b> WA + blast & jadwal digembok.<br>Aktifin lisensi buat buka semua fitur.`
    deact.classList.add('hidden')
  } else if (lic.mode === 'expired') {
    hint.innerHTML = `Masa coba <b>udah habis</b>.<br>Beli lisensi → aktifin key di bawah buat lanjut.`
    deact.classList.add('hidden')
  } else if (lic.outdated) {
    hint.innerHTML = `⚠️ <b>Versi app lu udah gak valid</b> (min. versi ${esc(lic.minAppVer || '?')}).<br>Lisensi lu <b>tetep terpasang & aman</b> — cuma app-nya yang perlu di-update.<br>Download installer terbaru dari penjual, install di atas yang lama (key gak perlu diinput ulang).`
    $('licKey').classList.add('hidden')
    $('licActivate').classList.add('hidden')
    deact.classList.remove('hidden')
  } else {
    hint.innerHTML = `Lisensi <b>gak aktif</b> (<code>${esc(lic.locked ? 'dicabut/expired' : '—')}</code>).<br>Masukin key yang valid buat buka semua fitur.`
    deact.classList.add('hidden')
  }
  $('licErr').style.display = 'none'
  body.classList.remove('hidden')
  window.waMulti.setOverlayOpen(true)
  $('licenseDlg').showModal()
}

$('licenseBadge')?.addEventListener('click', openLicenseDialog)

$('licActivate')?.addEventListener('click', async () => {
  const key = ($('licKey').value || '').trim()
  const err = $('licErr')
  if (!key) { err.textContent = 'key masih kosong'; err.style.display = 'block'; return }
  $('licActivate').disabled = true
  $('licActivate').textContent = 'ngaktifin…'
  const r = await window.waMulti.activateLicense(key)
  $('licActivate').disabled = false
  $('licActivate').textContent = 'Aktifkan'
  if (!r.ok) { err.textContent = r.error || 'gagal aktivasi'; err.style.display = 'block'; return }
  $('licenseDlg').close()
  window.waMulti.setOverlayOpen(false)
  toast('✅ lisensi aktif — semua fitur kebuka')
  refreshState()
})

$('licLater')?.addEventListener('click', () => {
  $('licenseDlg').close()
  window.waMulti.setOverlayOpen(false)
})

$('licDeactivate')?.addEventListener('click', async () => {
  if (!confirm('Lepas lisensi dari laptop ini? Key bisa dipake di laptop lain.')) return
  const r = await window.waMulti.deactivateLicense()
  $('licenseDlg').close()
  window.waMulti.setOverlayOpen(false)
  // v2.6.5 — kasih tau kalau ada akun WA yang ikut diparkir (limit trial = 1 akun)
  const dropped = r && r.enforced && r.enforced.dropped
  toast(dropped
    ? `lisensi dilepas — ${dropped} akun WA diparkir (versi trial cuma 1 akun)`
    : 'lisensi dilepas dari laptop ini')
  refreshState()
})

// ── theme ─────────────────────────────────────────────────────
function applyTheme (theme) {
  document.documentElement.setAttribute('data-theme', theme)
  $('iconMoon').classList.toggle('hidden', theme === 'light')
  $('iconSun').classList.toggle('hidden', theme !== 'light')
}

// ── state ─────────────────────────────────────────────────────
async function refreshState () {
  state = await window.waMulti.getState()
  applyTheme(state.theme)
  renderLicense(state.license || { mode: 'trial' })
  // keep blast selection valid (drop deleted accounts, auto-check new ones once)
  const ids = new Set(state.accounts.map(a => a.id))
  for (const id of [...blastSel]) if (!ids.has(id)) blastSel.delete(id)
  if (blastSel.size === 0) {
    state.accounts.forEach(a => { if (!a.isPinned) blastSel.add(a.id) })
  }
  renderTabs()
  renderTabMode()
  renderBlastAccounts()
  renderSchedules()
  renderHistory()
  renderTargetSummary()
  syncStage()
  renderSettings()          // v2.6.0 — reflect initials + version in the settings dialog
  const bv = $('brandVer'); if (bv) bv.textContent = 'v' + (state.appVersion || '?')
  renderServer()            // v2.7.0 — server panel + badge state
}

function renderTabMode () {
  document.querySelectorAll('#tabMode .tm-opt').forEach(b => b.classList.toggle('active', b.dataset.mode === state.tabMode))
  document.querySelectorAll('#layoutSeg .lay-opt').forEach(b => b.classList.toggle('active', b.dataset.layout === (state.layoutMode || 'full')))
  // layout switch only matters with 2 tabs
  $('layoutSeg').style.display = state.tabMode === 'dual' ? '' : 'none'
}

function syncStage () {
  // welcome shows only on the chat view with nothing on stage (and no accounts yet)
  const anyOnStage = state.accounts.some(a => a.slot)
  const show = currentView === 'chat' && !anyOnStage && state.accounts.length === 0
  $('welcome').classList.toggle('hidden', !show)
}

// ── tab bar ───────────────────────────────────────────────────
function renderTabs () {
  const wrap = $('tabs')
  wrap.innerHTML = ''
  for (const a of state.accounts) {
    const isActive = state.activeAccountId === a.id && a.slot
    const isServer = !!a.onServer
    const t = document.createElement('div')
    t.className = 'tab' + (a.slot ? ' on' : '') + (isActive ? ' active' : '') + (isServer ? ' srv' : '')
    const unread = unreadMap.get(a.id) || 0
    t.innerHTML = `
      <span class="tdot" style="background:${a.color || 'var(--accent)'}"></span>
      ${a.isPinned ? '<span class="pin" title="Akun pribadi">📌</span>' : ''}
      <span class="tname">${esc(a.name)}</span>
      ${isServer ? '<span class="srv-badge" title="Sesi ini lagi di server — dikunci di laptop">🌐 Server</span>' : ''}
      ${unread ? `<span class="tbadge">${unread}</span>` : ''}`
    t.title = isServer
      ? `${a.name} — lagi di server (dikunci). Buka panel Server buat tarik balik.`
      : (a.slot
        ? (isActive ? `${a.name} — lagi dibuka` : `${a.name} — hidup di background (klik = langsung pindah, tanpa loading)`)
        : `${a.name} — parkir (klik buat nyalain)`)
    t.addEventListener('click', async () => {
      closeCtxMenu()
      switchView('chat')
      if (isServer) { toast(`🌐 ${a.name} lagi di server — buka panel Server buat tarik balik`); return }
      if (a.slot && state.activeAccountId !== a.id) {
        await window.waMulti.activateAccount(a.id)   // instant switch, no reload
      } else if (!a.slot) {
        await window.waMulti.openAccount(a.id)       // spin up (QR first time)
      }
      refreshState()
    })
    t.addEventListener('contextmenu', (e) => { e.preventDefault(); openCtxMenu(e.clientX, e.clientY, a) })
    wrap.appendChild(t)
  }
}

let ctxGen = 0
function openCtxMenu (x, y, account) {
  closeCtxMenu()
  // paint order matters: ask main to hide WA views first, wait for the
  // round-trip, THEN draw the menu — no frame where WA paints above the menu.
  const gen = ++ctxGen
  const ready = Promise.resolve(window.waMulti.setOverlayOpen(true)).catch(() => {})
  const m = document.createElement('div')
  m.className = 'acc-menu'
  m.style.position = 'fixed'
  m.style.left = Math.min(x, window.innerWidth - 220) + 'px'
  m.style.top = Math.min(y, window.innerHeight - 160) + 'px'
  m.style.minWidth = '200px'
  const pinsUsed = state.accounts.filter(x => x.isPinned || x.isPin2).length
  const canPinMore = pinsUsed < 2
  const pinLabel = account.isPinned
    ? '📌 Lepas pin (pribadi)'
    : account.isPin2
      ? '📌 Lepas pin (ke-2)'
      : (canPinMore ? '📌 Pin ke-' + (pinsUsed + 1) + ' — tetap hidup di background' : '📌 Pin (penuh — lepas pin lain dulu)')
  const personalLabel = account.personal
    ? '🏠 Lepas pribadi — tag inisial aktif lagi'
    : '🏠 Tandai pribadi — tanpa tag inisial'
  // v2.7.0 — handoff sesi ke server bisa langsung dari klik-kanan tab akun
  const srvOn = !!account.onServer
  const srvLabel = srvOn
    ? '⬇️ Tarik balik dari server'
    : '🌐 Kirim ke server (always-on)'
  m.innerHTML = `
    <div class="acc-item" data-act="srv">${srvLabel}</div>
    <div class="acc-item${!account.isPinned && !account.isPin2 && !canPinMore ? ' disabled' : ''}" data-act="pin">${pinLabel}</div>
    ${account.slot && !account.isPinned && !account.isPin2 ? '<div class="acc-item" data-act="park">💤 Parkir tab ini</div>' : ''}
    <div class="acc-item" data-act="personal">${personalLabel}</div>
    <div class="acc-item" data-act="ren">✎ Ganti nama</div>
    <div class="acc-item" data-act="del">🗑 Hapus akun</div>`
  m.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act
    if (!act) return
    closeCtxMenu()
    if (act === 'srv') {
      if (srvOn) {
        toast('Narik sesi dari server...')
        const r = await window.waMulti.serverPull(account.id)
        if (r && r.ok) toast(`✅ ${account.name} balik ke laptop`)
        else toast('❌ Gagal tarik: ' + ((r && r.error) || '?'))
      } else {
        if (!confirm(`Kirim sesi "${account.name}" ke server?\n\nSesinya bakal jalan 24/7 di server (laptop boleh mati).`)) return
        toast('Ngirim sesi ke server... jangan tutup app.')
        const r = await window.waMulti.serverMigrate(account.id)
        if (r && r.ok) toast(`✅ ${account.name} jalan di server (${(r.size / 1048576).toFixed(1)} MB)`)
        else toast('❌ Gagal kirim: ' + ((r && r.error) || '?'))
      }
      refreshState()
      return
    }
    if (act === 'pin') {
      if (!account.isPinned && !account.isPin2 && state.accounts.filter(x => x.isPinned || x.isPin2).length >= 2) {
        toast('maksimal 2 pin — lepas salah satu dulu')
      } else {
        await window.waMulti.setPinned(account.id, !(account.isPinned || account.isPin2))
      }
      refreshState()
    }
    if (act === 'park') { await window.waMulti.parkAccount(account.id); refreshState() }
    if (act === 'personal') { await window.waMulti.setPersonal(account.id, !account.personal); refreshState() }
    if (act === 'ren') openRenameDialog(account.id, account.name)
    if (act === 'del') {
      if (!confirm2(m, account)) return
      await window.waMulti.removeAccount(account.id)
      unreadMap.delete(account.id)
      refreshState()
    }
  })
  ready.then(() => {
    if (gen !== ctxGen) return   // a newer open/close superseded this menu
    document.body.appendChild(m)
    ctxMenu = m
  })
}
let confirmArmed = null
function confirm2 (menuEl, account) {
  const row = menuEl.querySelector('[data-act="del"]')
  if (confirmArmed !== account.id) {
    confirmArmed = account.id
    row.textContent = '❗ Klik lagi buat hapus permanen'
    setTimeout(() => { if (row.isConnected) { confirmArmed = null; row.textContent = '🗑 Hapus akun' } }, 3000)
    return false
  }
  confirmArmed = null
  return true
}
function closeCtxMenu () {
  ctxGen++
  if (ctxMenu) { ctxMenu.remove(); ctxMenu = null }
  if (currentView === 'chat' && !document.querySelector('dialog[open]')) window.waMulti.setOverlayOpen(false)
}

// ── view switching ────────────────────────────────────────────
function switchView (v) {
  currentView = v
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === v))
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'view-' + v))
  if (v === 'blast') { fillAccSelect($('contactAccSel')); fillAccSelect($('groupAccSel')) }
  window.waMulti.setOverlayOpen(v !== 'chat')
  syncStage()
}

// ── targets ───────────────────────────────────────────────────
function renderTargetSummary () {
  $('targetCount').textContent = targets.length
}
function addTargets (list) {
  const seen = new Set(targets.map(t => t.jid || t.phone))
  let added = 0
  for (const t of list) {
    const key = t.jid || t.phone
    if (!key || seen.has(key)) continue
    seen.add(key)
    targets.push(t)
    added++
  }
  renderTargetSummary()
  return added
}
function toast (msg) {
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = msg
  document.body.appendChild(el)
  setTimeout(() => el.remove(), 2600)
}

// ── blast: accounts checklist ─────────────────────────────────
function renderBlastAccounts () {
  const box = $('blastAccounts')
  box.innerHTML = ''
  if (!state.accounts.length) {
    box.innerHTML = '<div class="sub small">Belum ada akun. Tambah akun dulu di tab atas.</div>'
    return
  }
  for (const a of state.accounts) {
    const row = document.createElement('label')
    const checked = blastSel.has(a.id)
    row.className = 'acc-check' + (checked ? ' checked' : '')
    row.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <span class="cd" style="background:${a.color || 'var(--accent)'}"></span>
      <span class="cn">${esc(a.name)}${a.isPinned ? ' <span class="warn-tag">(pribadi)</span>' : ''}</span>
      <span class="cmeta">${a.sentToday}/${state.dailyCap || '∞'} hari ini</span>`
    const cb = row.querySelector('input')
    cb.addEventListener('change', () => {
      if (cb.checked) blastSel.add(a.id); else blastSel.delete(a.id)
      row.classList.toggle('checked', cb.checked)
      updateSchedSummary()
    })
    box.appendChild(row)
  }
}

// ── blast: sources ────────────────────────────────────────────
$('kindSeg').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-opt')
  if (!b) return
  targetKind = b.dataset.kind
  document.querySelectorAll('#kindSeg .seg-opt').forEach(x => x.classList.toggle('active', x === b))
  $('targetPersonal').classList.toggle('hidden', targetKind !== 'personal')
  $('targetGroup').classList.toggle('hidden', targetKind !== 'group')
  targets = []
  renderTargetSummary()
})

$('btnUploadCsv').addEventListener('click', async () => {
  const r = await window.waMulti.pickCsv()
  if (!r.ok) { if (!r.canceled) toast(r.error || 'gagal baca CSV'); return }
  const rows = r.rows.map(x => ({ name: x.name, phone: x.phone }))
  const n = addTargets(rows)
  $('csvNote').textContent = `${r.file} — ${n} nomor ditambah`
  toast(`${n} nomor dari CSV`)
})

$('btnClearTargets').addEventListener('click', () => {
  targets = []
  $('contactPick').innerHTML = ''
  $('groupPick').innerHTML = ''
  $('csvNote').textContent = 'belum ada file'
  renderTargetSummary()
})

function fillAccSelect (sel) {
  sel.innerHTML = ''
  for (const a of state.accounts) {
    const o = document.createElement('option')
    o.value = a.id
    o.textContent = a.name + (a.isPinned ? ' (pribadi)' : '')
    sel.appendChild(o)
  }
}

// contact picker: full list lives in a pool; UI renders per-batch of 7 with
// live name/number search + "pilih semua hasil" (checked state = targets array)
let contactPool = []
let contactShown = 7
const PICK_BATCH = 7

function filteredContacts () {
  const f = ($('contactSearch').value || '').trim().toLowerCase()
  if (!f) return contactPool
  return contactPool.filter(c =>
    (c.name || '').toLowerCase().includes(f) || String(c.id).replace(/@.*$/, '').includes(f))
}

function renderContactBatch () {
  const box = $('contactPick')
  const list = filteredContacts()
  box.innerHTML = ''
  if (!contactPool.length) { box.innerHTML = '<div class="sub small">klik "Ambil kontak" dulu</div>'; return }
  if (!list.length) { box.innerHTML = '<div class="sub small">gak ada yang cocok</div>'; return }
  const slice = list.slice(0, contactShown)
  slice.forEach(c => {
    const phone = String(c.id).replace(/@.*$/, '')
    const checked = targets.some(t => t.phone === phone)
    const row = document.createElement('label')
    row.className = 'mini-item' + (checked ? ' on' : '')
    row.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''} /><span class="mn">${esc(c.name || phone)}</span><span class="mp">${esc(phone)}</span>`
    row.querySelector('input').addEventListener('change', (e) => {
      const on = e.target.checked
      row.classList.toggle('on', on)
      if (on) addTargets([{ name: c.name || phone, phone }])
      else { targets = targets.filter(t => t.phone !== phone); renderTargetSummary() }
    })
    box.appendChild(row)
  })
  const rest = list.length - slice.length
  const foot = document.createElement('div')
  foot.className = 'mini-foot'
  foot.innerHTML = `<span class="sub small">${slice.length}/${list.length} ditampilkan</span>` +
    (rest > 0 ? `<button class="link-btn" data-more>tampilin ${Math.min(PICK_BATCH, rest)} lagi</button>` : '') +
    `<button class="link-btn" data-all>pilih semua hasil (${list.length})</button>`
  foot.querySelector('[data-more]')?.addEventListener('click', () => { contactShown += PICK_BATCH; renderContactBatch() })
  foot.querySelector('[data-all]')?.addEventListener('click', () => {
    const have = new Set(targets.filter(t => t.phone).map(t => t.phone))
    const add = list.map(c => String(c.id).replace(/@.*$/, '')).filter(p => !have.has(p))
      .map((p, i) => ({ name: (list.find(c => String(c.id).replace(/@.*$/, '') === p) || {}).name || p, phone: p }))
    addTargets(add)
    renderContactBatch()
    toast(`${add.length} kontak ditambah ke target`)
  })
  box.appendChild(foot)
}

$('contactSearch').addEventListener('input', () => { contactShown = PICK_BATCH; renderContactBatch() })

$('btnFetchContacts').addEventListener('click', async () => {
  const id = $('contactAccSel').value
  if (!id) return toast('pilih akun dulu')
  const btn = $('btnFetchContacts')
  btn.disabled = true; btn.textContent = 'ngambil…'
  const r = await window.waMulti.fetchContacts(id)
  btn.disabled = false; btn.textContent = 'Ambil kontak'
  if (!r.ok) return toast('gagal: ' + r.error)
  contactPool = r.contacts || []
  contactShown = PICK_BATCH
  renderContactBatch()
  toast(`${contactPool.length} kontak diambil`)
})

let groupPool = []
let groupShown = PICK_BATCH

function filteredGroups () {
  const f = ($('groupSearch').value || '').trim().toLowerCase()
  if (!f) return groupPool
  return groupPool.filter(g => (g.name || '').toLowerCase().includes(f) || String(g.id).includes(f))
}

function renderGroupBatch () {
  const box = $('groupPick')
  const list = filteredGroups()
  box.innerHTML = ''
  if (!groupPool.length) { box.innerHTML = '<div class="sub small">klik "Ambil daftar grup" dulu</div>'; return }
  if (!list.length) { box.innerHTML = '<div class="sub small">gak ada yang cocok</div>'; return }
  const slice = list.slice(0, groupShown)
  slice.forEach(g => {
    const checked = targets.some(t => t.jid === g.id)
    const row = document.createElement('label')
    row.className = 'mini-item' + (checked ? ' on' : '')
    row.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''} /><span class="mn">${esc(g.name || g.id)}</span><button type="button" class="link-btn gmem" title="Lihat member grup">👥</button>`
    row.querySelector('.gmem').addEventListener('click', async (ev) => {
      ev.preventDefault(); ev.stopPropagation()
      showGroupMembers(g, ev.target)
    })
    row.querySelector('input').addEventListener('change', (e) => {
      const on = e.target.checked
      row.classList.toggle('on', on)
      if (on) addTargets([{ name: g.name || g.id, jid: g.id }])
      else { targets = targets.filter(t => t.jid !== g.id); renderTargetSummary() }
    })
    box.appendChild(row)
  })
  const rest = list.length - slice.length
  const foot = document.createElement('div')
  foot.className = 'mini-foot'
  foot.innerHTML = `<span class="sub small">${slice.length}/${list.length} ditampilkan</span>` +
    (rest > 0 ? `<button class="link-btn" data-more>tampilin ${Math.min(PICK_BATCH, rest)} lagi</button>` : '') +
    `<button class="link-btn" data-all>pilih semua hasil (${list.length})</button>`
  foot.querySelector('[data-more]')?.addEventListener('click', () => { groupShown += PICK_BATCH; renderGroupBatch() })
  foot.querySelector('[data-all]')?.addEventListener('click', () => {
    const have = new Set(targets.filter(t => t.jid).map(t => t.jid))
    const add = list.filter(g => !have.has(g.id)).map(g => ({ name: g.name || g.id, jid: g.id }))
    addTargets(add)
    renderGroupBatch()
    toast(`${add.length} grup ditambah ke target`)
  })
  box.appendChild(foot)
}

$('groupSearch').addEventListener('input', () => { groupShown = PICK_BATCH; renderGroupBatch() })

$('btnFetchGroups').addEventListener('click', async () => {
  const id = $('groupAccSel').value
  if (!id) return toast('pilih akun dulu')
  const btn = $('btnFetchGroups')
  btn.disabled = true; btn.textContent = 'ngambil…'
  const r = await window.waMulti.fetchGroups(id)
  btn.disabled = false; btn.textContent = 'Ambil daftar grup'
  if (!r.ok) return toast('gagal: ' + r.error)
  groupPool = r.groups || []
  groupShown = PICK_BATCH
  renderGroupBatch()
  toast(`${groupPool.length} grup diambil`)
})

$('btnAddInvite').addEventListener('click', async () => {
  const link = $('inviteLink').value.trim()
  if (!link) return
  const id = $('groupAccSel').value
  if (!id) return toast('pilih akun dulu buat baca link')
  const btn = $('btnAddInvite')
  btn.disabled = true; btn.textContent = '…'
  const r = await window.waMulti.groupFromInvite(id, link)
  btn.disabled = false; btn.textContent = 'Tambah'
  if (!r.ok) return toast('gagal: ' + r.error)
  addTargets([{ name: r.group.name || r.group.id, jid: r.group.id }])
  $('inviteLink').value = ''
  toast('grup ditambah: ' + (r.group.name || r.group.id))
})

// ── blast: message + media ────────────────────────────────────
$('varChips').addEventListener('click', (e) => {
  const c = e.target.closest('.chip')
  if (!c) return
  const ta = $('blastMsg')
  const pos = ta.selectionStart || ta.value.length
  ta.value = ta.value.slice(0, pos) + c.dataset.var + ta.value.slice(ta.selectionEnd || pos)
  ta.focus()
})

function isImageMedia (m) {
  return !!m && /^image\/(jpeg|png|webp|gif)$/i.test(String(m.mimetype || ''))
}
function renderMediaMode () {
  const row = $('mediaModeRow')
  const note = $('mediaModeNote')
  if (!row) return
  const image = isImageMedia(media)
  row.classList.toggle('hidden', !image)
  document.querySelectorAll('#mediaModeSeg [data-media-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.mediaMode === mediaMode)
  })
  if (note) note.textContent = mediaMode === 'image'
    ? 'Penerima langsung melihat preview gambar.'
    : 'Penerima menerima attachment dengan nama file.'
}
$('mediaModeSeg')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-media-mode]')
  if (!b || !media || !isImageMedia(media)) return
  mediaMode = b.dataset.mediaMode === 'document' ? 'document' : 'image'
  renderMediaMode()
})
$('btnMedia').addEventListener('click', async () => {
  const r = await window.waMulti.pickMedia()
  if (!r.ok) { if (!r.canceled) toast(r.error || 'gagal baca file'); return }
  media = r.media
  // Image files default to preview; documents/video are always sent as files.
  mediaMode = isImageMedia(media) ? 'image' : 'document'
  $('mediaNote').textContent = `${media.filename} (${(media.size / 1024).toFixed(0)} KB)`
  $('btnMediaClear').classList.remove('hidden')
  renderMediaMode()
})
$('btnMediaClear').addEventListener('click', () => {
  media = null
  mediaMode = 'image'
  $('mediaNote').textContent = 'tanpa lampiran'
  $('btnMediaClear').classList.add('hidden')
  renderMediaMode()
})

// ── blast: start ──────────────────────────────────────────────
function collectCfg () {
  return {
    kind: targetKind,
    targets,
    message: $('blastMsg').value,
    custom: $('customInput').value.trim(),
    media: media ? { ...media, sendAs: mediaMode } : null,
    accounts: [...blastSel],
    delaySec: Number($('delaySec').value) || 30,
    mode: $('splitMode').value
  }
}

$('btnStart').addEventListener('click', async () => {
  const cfg = collectCfg()
  if (!cfg.targets.length) return toast('target masih kosong')
  if (!cfg.accounts.length) return toast('pilih minimal 1 akun')
  if (!cfg.message.trim() && !cfg.media) return toast('tulis pesan atau lampirkan file')
  if (state.accounts.some(a => a.isPinned && cfg.accounts.includes(a.id))) {
    toast('⚠️ akun pribadi ikut ke-centang — hati-hati')
  }
  $('btnStart').disabled = true
  const r = await window.waMulti.startBlast(cfg)
  $('btnStart').disabled = false
  if (!r.ok) {
    toast('gagal: ' + r.error)
    if (r.license) openLicenseDialog()
    return
  }
  $('progressCard').classList.remove('hidden')
  $('progLog').innerHTML = ''
  toast('blast jalan…')
})

$('btnStopAll').addEventListener('click', async () => {
  await window.waMulti.stopBlast(null)
  toast('stop diminta — nunggu pesan yang lagi jalan')
})

// ── group members viewer ──────────────────────────────────────
let membersCache = []
async function showGroupMembers (g, btn) {
  const dlg = $('membersDlg')
  $('membersTitle').textContent = 'Member: ' + (g.name || g.id)
  $('membersInfo').textContent = 'ngambil member…'
  $('membersList').innerHTML = ''
  if (btn) { btn.disabled = true; btn.textContent = '⏳' }
  dlg.showModal()
  const accId = $('groupAccSel').value
  const r = await window.waMulti.fetchGroupMembers(accId, g.id)
  if (btn) { btn.disabled = false; btn.textContent = '👥' }
  if (!r.ok) { $('membersInfo').textContent = 'gagal: ' + r.error; return }
  membersCache = r.members || []
  $('membersInfo').textContent = membersCache.length + ' member · admin ditandai 🛡'
  const unresolved = membersCache.filter(m => m.unresolved).length
  $('membersInfo').textContent = membersCache.length + ' member · admin 🛡' +
    (unresolved ? ` · ⚠️ ${unresolved} nomor gak ke-resolve (LID)` : '')
  $('membersList').innerHTML = membersCache.map(m =>
    `<div class="mm"><span>${esc(m.name || '(tanpa nama)')}${m.isAdmin ? '<span class="adm">🛡 admin</span>' : ''}${m.unresolved ? '<span class="adm" style="color:#e17076">⚠️ LID</span>' : ''}</span><span class="num">${esc(m.number)}</span></div>`
  ).join('') || '<div class="mm"><span>gak ada member ketemu</span></div>'
}
function membersText (numOnly) {
  return membersCache.map(m => numOnly ? m.number : (m.name ? m.name + ' — ' + m.number : m.number)).join('\n')
}
$('membersCopyAll').addEventListener('click', async () => {
  await navigator.clipboard.writeText(membersText(false))
  toast('nama+nomor ke-copy (' + membersCache.length + ')')
})
$('membersCopyNum').addEventListener('click', async () => {
  await navigator.clipboard.writeText(membersText(true))
  toast('nomor ke-copy (' + membersCache.length + ')')
})
$('membersCsv').addEventListener('click', () => {
  const hasLid = membersCache.some(m => m.lid)
  const rows = [['nama', 'nomor', 'admin'].concat(hasLid ? ['lid_id'] : [])].concat(membersCache.map(m => [m.name || '', m.number, m.isAdmin ? 'ya' : ''].concat(hasLid ? [m.lid || ''] : [])))
  const csv = rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = 'member-grup.csv'
  a.click()
  toast('CSV ke-download')
})

// ── blast: schedule dialog ────────────────────────────────────
function updateSchedSummary () {
  const sel = [...blastSel].map(id => state.accounts.find(a => a.id === id)).filter(Boolean).map(a => a.name)
  $('schedSummary').textContent = `${targets.length} target · ${sel.length} akun (${sel.join(', ') || '-'})`
}

$('btnSchedule').addEventListener('click', () => {
  const cfg = collectCfg()
  if (!cfg.targets.length) return toast('target masih kosong')
  if (!cfg.accounts.length) return toast('pilih minimal 1 akun')
  if (!cfg.message.trim() && !cfg.media) return toast('tulis pesan atau lampirkan file')
  updateSchedSummary()
  const d = new Date(Date.now() + 60 * 60 * 1000)
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  $('schedWhen').value = d.toISOString().slice(0, 16)
  $('schedLabel').value = ''
  window.waMulti.setOverlayOpen(true)
  $('scheduleDlg').showModal()
})

$('schedCancel').addEventListener('click', () => $('scheduleDlg').close())
$('scheduleDlg').addEventListener('close', () => { if (currentView === 'chat') window.waMulti.setOverlayOpen(false) })
$('scheduleDlg').addEventListener('submit', async (e) => {
  e.preventDefault()
  const when = new Date($('schedWhen').value).getTime()
  const cfg = collectCfg()
  cfg.when = when
  cfg.label = $('schedLabel').value.trim()
  const r = await window.waMulti.addSchedule(cfg)
  $('scheduleDlg').close()
  window.waMulti.setOverlayOpen(false)
  if (!r.ok) {
    toast('gagal: ' + r.error)
    if (r.license) openLicenseDialog()
    return
  }
  toast('jadwal disimpan')
  switchView('schedule')
  refreshState()
})

// ── cap dialog ────────────────────────────────────────────────
$('btnCap').addEventListener('click', () => {
  $('capInput').value = state.dailyCap
  window.waMulti.setOverlayOpen(true)
  $('capDlg').showModal()
})
$('capCancel').addEventListener('click', () => $('capDlg').close())
$('capDlg').addEventListener('close', () => { if (currentView === 'chat') window.waMulti.setOverlayOpen(false) })
$('capDlg').addEventListener('submit', async (e) => {
  e.preventDefault()
  await window.waMulti.setDailyCap(Number($('capInput').value) || 0)
  $('capDlg').close()
  refreshState()
})

// ── progress ──────────────────────────────────────────────────
const prog = new Map()  // accountId -> {name,total,sent,failed,status}
function renderProg () {
  const box = $('progList')
  box.innerHTML = ''
  for (const [id, p] of prog) {
    const done = p.sent + p.failed
    const pct = p.total ? Math.round(done / p.total * 100) : 0
    const row = document.createElement('div')
    row.className = 'prog-row'
    row.innerHTML = `
      <span class="pn">${esc(p.name)}</span>
      <span class="prog-bar"><i style="width:${pct}%"></i></span>
      <span class="pstat">${done}/${p.total} · ✅${p.sent} ❌${p.failed} · ${esc(p.status)}</span>`
    box.appendChild(row)
  }
}

window.waMulti.onBlastProgress((p) => {
  if (p.phase === 'start') {
    $('progressCard').classList.remove('hidden')
    prog.clear()
    for (const a of p.accounts) prog.set(a.id, { name: a.name, total: a.total, sent: 0, failed: 0, status: 'nunggu' })
    logLine(`blast mulai — ${p.total} target dari ${p.accounts.length} akun`)
    renderProg()
  } else if (p.phase === 'accountStart') {
    const e = prog.get(p.accountId)
    if (e) { e.status = p.status || 'nyalain'; e.total = p.total }
    logLine(`▶ ${p.name} mulai (${p.total} target)`)
    renderProg()
  } else if (p.phase === 'accountWait') {
    const e = prog.get(p.accountId)
    if (e) e.status = `nyalain… ${p.elapsedSec}s`
    logLine(`⏳ ${p.name} belum siap (${p.elapsedSec}s) — nunggu login`, false, true)
    renderProg()
  } else if (p.phase === 'progress') {
    const e = prog.get(p.accountId)
    if (e) { e.sent = p.sent; e.failed = p.failed }
    logLine(`${p.status === 'sent' ? '✅' : '❌'} ${p.name} → ${p.target}${p.error ? ' (' + p.error + ')' : ''}`, p.status === 'sent')
    renderProg()
  } else if (p.phase === 'accountError') {
    const e = prog.get(p.accountId)
    if (e) e.status = 'error'
    logLine(`⚠️ ${p.name}: ${p.error}`, false, true)
    renderProg()
  } else if (p.phase === 'accountDone') {
    const e = prog.get(p.accountId)
    if (e) { e.status = p.status; e.sent = p.sent; e.failed = p.failed }
    logLine(`■ ${p.name} selesai — ✅${p.sent} ❌${p.failed}`)
    renderProg()
    refreshState()
  } else if (p.phase === 'done') {
    logLine(`═ blast ${p.status} — total ✅${p.sent} ❌${p.failed}`)
    toast(`blast selesai: ${p.sent} terkirim, ${p.failed} gagal`)
    refreshState()
  } else if (p.phase === 'scheduleSkipped') {
    logLine(`⏰ jadwal "${p.label}" di-skip (laptop mati pas waktunya)`, false, true)
    refreshState()
  }
})

function logLine (text, ok, bad) {
  const el = document.createElement('div')
  if (ok) el.className = 'ok'
  if (bad) el.className = 'bad'
  el.textContent = text
  const log = $('progLog')
  log.appendChild(el)
  log.scrollTop = log.scrollHeight
  while (log.childElementCount > 300) log.removeChild(log.firstChild)
}

// ── schedules ─────────────────────────────────────────────────
function fmtWhen (ts) {
  const d = new Date(ts)
  return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}
function renderSchedules () {
  const box = $('schedList')
  const list = state.schedules.slice().sort((a, b) => a.when - b.when)
  if (!list.length) { box.innerHTML = '<div class="sched-empty">Belum ada jadwal. Bikin dari tab Blast → ⏰ Jadwalkan.</div>'; return }
  box.innerHTML = ''
  for (const s of list) {
    const names = (s.accountIds || []).map(id => state.accounts.find(a => a.id === id)).filter(Boolean).map(a => a.name).join(', ')
    const item = document.createElement('div')
    item.className = 'sched-item'
    item.innerHTML = `
      <span class="swhen">${fmtWhen(s.when)}</span>
      <span class="sbody">
        <div class="slabel">${esc(s.label)} · ${s.kind === 'group' ? 'Grup' : 'Personal'}</div>
        <div class="smeta">${s.targetCount} target · ${esc(names || '-')}${s.note ? ' · ' + esc(s.note) : ''}</div>
      </span>
      <span class="sstatus ${s.status}">${({ pending: 'nunggu', running: 'jalan', done: 'selesai', failed: 'gagal', cancelled: 'dibatalin', skipped: 'di-skip' })[s.status] || s.status}</span>`
    const act = document.createElement('span')
    if (s.status === 'pending') {
      const b = document.createElement('button')
      b.className = 'link-btn'; b.textContent = 'batalin'
      b.addEventListener('click', async () => { await window.waMulti.cancelSchedule(s.id); refreshState() })
      act.appendChild(b)
    }
    const d = document.createElement('button')
    d.className = 'link-btn'; d.textContent = 'hapus'
    d.addEventListener('click', async () => { await window.waMulti.deleteSchedule(s.id); refreshState() })
    act.appendChild(d)
    item.appendChild(act)
    box.appendChild(item)
  }
}

// ── history ───────────────────────────────────────────────────
function renderHistory () {
  const box = $('histList')
  if (!state.history.length) { box.innerHTML = '<div class="sub small">belum ada riwayat</div>'; return }
  box.innerHTML = ''
  for (const h of state.history) {
    const row = document.createElement('div')
    row.className = 'hist-row'
    row.innerHTML = `
      <span class="h1">${new Date(h.ts).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
      <span class="h2">${esc(h.accountName)} → ${esc(h.target)}</span>
      <span class="h3 ${h.status === 'sent' ? 'ok' : 'bad'}">${h.status === 'sent' ? '✅ terkirim' : '❌ gagal'}</span>`
    box.appendChild(row)
  }
}
$('btnClearHist').addEventListener('click', async () => { await window.waMulti.clearHistory(); refreshState() })

// ── dialogs: add / rename ─────────────────────────────────────
function openAddDialog () {
  window.waMulti.setOverlayOpen(true)
  $('newName').value = ''
  $('addDlg').showModal()
  setTimeout(() => $('newName').focus(), 50)
}
$('addCancel').addEventListener('click', () => $('addDlg').close())
$('addDlg').addEventListener('close', () => { if (currentView === 'chat' && !ctxMenu) window.waMulti.setOverlayOpen(false) })
$('addDlg').addEventListener('submit', async (e) => {
  e.preventDefault()
  const name = $('newName').value.trim()
  if (!name) return
  const res = await window.waMulti.addAccount(name)
  $('addDlg').close()
  switchView('chat')
  if (res && res.id) await window.waMulti.openAccount(res.id)
  refreshState()
})

let renameTargetId = null
function openRenameDialog (id, current) {
  renameTargetId = id
  window.waMulti.setOverlayOpen(true)
  $('renameInput').value = current || ''
  $('renameDlg').showModal()
  setTimeout(() => $('renameInput').focus(), 50)
}
$('renameCancel').addEventListener('click', () => $('renameDlg').close())
$('renameDlg').addEventListener('close', () => { if (currentView === 'chat' && !ctxMenu) window.waMulti.setOverlayOpen(false) })
$('renameDlg').addEventListener('submit', async (e) => {
  e.preventDefault()
  const name = $('renameInput').value.trim()
  if (!name || !renameTargetId) return
  await window.waMulti.renameAccount(renameTargetId, name)
  renameTargetId = null
  $('renameDlg').close()
  refreshState()
})

// ── nav / theme / events ──────────────────────────────────────
document.querySelector('.views-nav').addEventListener('click', (e) => {
  const b = e.target.closest('.nav-btn')
  if (!b) return
  switchView(b.dataset.view)
  if (b.dataset.view === 'blast') { fillAccSelect($('contactAccSel')); fillAccSelect($('groupAccSel')); renderBlastAccounts(); $('capVal').textContent = state.dailyCap }
})
$('tabAdd').addEventListener('click', openAddDialog)
$('welcomeAdd').addEventListener('click', openAddDialog)
$('themeBtn').addEventListener('click', async () => {
  const next = state.theme === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  await window.waMulti.setTheme(next)
  state.theme = next
})
$('tabMode').addEventListener('click', async (e) => {
  const b = e.target.closest('.tm-opt')
  if (!b) return
  await window.waMulti.setTabMode(b.dataset.mode)
  refreshState()
})
$('layoutSeg').addEventListener('click', async (e) => {
  const b = e.target.closest('.lay-opt')
  if (!b) return
  await window.waMulti.setLayoutMode(b.dataset.layout)
  refreshState()
})
document.addEventListener('click', (e) => { if (ctxMenu && !e.target.closest('.acc-menu')) closeCtxMenu() })
// v1 bug hardening: a stray click (mis-click onto the WA web area while a menu is
// open) must ALWAYS close the menu cleanly. mousedown runs before the click can
// fall through anywhere, and window blur (alt-tab / click outside app) closes too.
document.addEventListener('mousedown', (e) => { if (ctxMenu && !e.target.closest('.acc-menu')) closeCtxMenu() }, true)
window.addEventListener('blur', () => { if (ctxMenu) closeCtxMenu() })
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu() })

window.waMulti.onStateChanged(() => refreshState())
window.waMulti.onUnread(({ accountId, unread }) => {
  unreadMap.set(accountId, unread)
  renderTabs()
})

// ── v2.6.0 — Settings: chat initials + app update ─────────────
// v2.6.1 — the initials tag sits on its OWN LINE BELOW the message, never
// beside it, and it is used VERBATIM as typed (no forced "/" prefix).
// Adam: "tata letak inisiasi ada di bawah bukan di samping" + "jangan auto pake /".
function initialsPreview () {
  const el = $('initPreview')
  if (!el) return
  const marker = ($('initCode')?.value || '').trim()
  const on = !!$('initOn')?.checked
  const sample = 'halo kak'
  if (on && marker) {
    el.innerHTML = 'Pesan yang keluar nanti:<br><i>' + esc(sample) + '</i><br><b>' + esc(marker) + '</b>'
  } else if (on) {
    el.innerHTML = 'Pesan yang keluar nanti:<br><i>' + esc(sample) + '</i><br><span class="dim">(isi inisial lu dulu)</span>'
  } else {
    el.innerHTML = 'Inisial mati — pesan keluar apa adanya:<br><i>' + esc(sample) + '</i>'
  }
}

async function renderInitStatus () {
  // v2.6.2 — show whether the tag engine is REALLY running on the WhatsApp pages,
  // not just whether the setting was saved. This is what tells Adam the difference.
  const el = $('initStatus')
  if (!el || !window.waMulti.initialStatus) return
  try {
    const s = await window.waMulti.initialStatus()
    if (!s || !s.ok) { el.className = 'init-status bad'; el.textContent = 'Status: gagal cek engine'; return }
    if (!s.enabled) { el.className = 'init-status'; el.textContent = 'Status: inisial mati (gak ada tag yang dipasang)'; return }
    if (!s.total) { el.className = 'init-status bad'; el.textContent = 'Status: belum ada akun WA yang kebuka — buka akun dulu'; return }
    if (s.armed > 0) {
      el.className = 'init-status good'
      const skip = s.personalSkipped > 0 ? ` (${s.personalSkipped} akun pribadi di-skip)` : ''
      el.textContent = `✅ Aktif di ${s.armed}/${s.total} akun${skip} — tag "${s.code}" bakal nempel di baris bawah tiap lu kirim`
    } else {
      el.className = 'init-status bad'
      el.textContent = '⚠️ ' + (s.reason || 'engine belum nyala') + ' — coba tutup & buka lagi akunnya'
    }
  } catch (e) {
    el.className = 'init-status bad'
    el.textContent = 'Status: error ' + String((e && e.message) || e)
  }
}

function renderSettings () {
  const ini = state.initials || {}
  const on = $('initOn'); const code = $('initCode'); const sg = $('initSkipGroups')
  // Accept either key: main.js sends `enabled`, the UI used to send/read `on`.
  if (on) on.checked = !!(ini.enabled !== undefined ? ini.enabled : ini.on)
  if (code && document.activeElement !== code) code.value = ini.code || ''
  if (sg) sg.checked = ini.skipGroups !== false
  const v = $('setVersion'); if (v) v.textContent = 'v' + (state.appVersion || '?')
  initialsPreview()
  renderInitStatus()
}

function openSettingsDialog () {
  renderSettings()
  window.waMulti.setOverlayOpen(true)
  $('settingsDlg').showModal()
}

let updState = { state: 'idle' }
function renderUpdStatus () {
  const el = $('updStatus'); const inst = $('btnInstallUpdate'); const badge = $('updBadge')
  const st = updState.state
  const m = {
    idle: '',
    checking: '🔄 Lagi cek update...',
    latest: '✅ Udah versi terbaru' + (updState.version ? ` (v${esc(updState.version)})` : ''),
    available: `🎉 Versi baru v${esc(updState.version || '')} udah ada — klik "Update sekarang" kalau mau`,
    downloading: `⬇️ Ngunduh update... ${updState.percent || 0}% (jangan tutup app dulu)`,
    ready: `✅ Update v${esc(updState.version || '')} udah keunduh — klik "Update sekarang" buat pasang`,
    error: '⚠️ ' + esc(updState.message || 'gagal cek update'),
    unavailable: '⚠️ auto-update gak tersedia di versi ini'
  }
  if (el) {
    el.textContent = m[st] || ''
    el.className = 'upd-status' + (st === 'error' || st === 'unavailable' ? ' bad' : (st === 'ready' || st === 'latest') ? ' good' : '')
  }
  if (inst) {
    const showBtn = st === 'available' || st === 'downloading' || st === 'ready'
    inst.classList.toggle('hidden', !showBtn)
    inst.disabled = st === 'downloading'
    inst.textContent = st === 'ready' ? '⚙️ Pasang & restart' : '⬇️ Update sekarang'
  }
  // Topbar badge: only while there is something the user can act on.
  if (badge) badge.classList.toggle('hidden', !(st === 'available' || st === 'downloading' || st === 'ready'))
}

$('settingsBtn')?.addEventListener('click', openSettingsDialog)
$('updBadge')?.addEventListener('click', () => { openSettingsDialog() })
$('settingsClose')?.addEventListener('click', () => { $('settingsDlg').close(); window.waMulti.setOverlayOpen(false) })
$('settingsDlg')?.addEventListener('close', () => { if (currentView === 'chat' && !document.querySelector('dialog[open]')) window.waMulti.setOverlayOpen(false) })
$('initOn')?.addEventListener('change', initialsPreview)
$('initCode')?.addEventListener('input', initialsPreview)
$('settingsForm')?.addEventListener('submit', async () => {
  // Verbatim: keep whatever the user typed, including a leading '/'.
  const code = ($('initCode')?.value || '').trim()
  const cfg = {
    // Send BOTH keys: main.js accepts either, but `enabled` is the canonical one.
    enabled: !!$('initOn')?.checked,
    on: !!$('initOn')?.checked,
    code,
    skipGroups: !!$('initSkipGroups')?.checked
  }
  if (cfg.enabled && !cfg.code) { toast('⚠️ isi inisial lu dulu (mis. /DM)'); $('initCode').focus(); return }
  const r = await window.waMulti.setInitials(cfg)
  if (!r || !r.ok) { toast('⚠️ gagal simpan pengaturan'); return }
  // Confirm what actually landed on disk — no more silent no-ops.
  const saved = (r.initial && r.initial.code) || ''
  // v2.6.2 — and confirm the engine is really armed, not merely saved.
  let extra = ''
  try {
    const s = await window.waMulti.initialStatus()
    if (cfg.enabled && s && s.ok) extra = s.armed > 0 ? ` — aktif di ${s.armed}/${s.total} akun ✅` : ' — ⚠️ engine belum nyala, buka ulang akunnya'
  } catch (_) {}
  toast(cfg.enabled
    ? `✅ tersimpan — tiap pesan ditutup ${saved}${extra}`
    : '✅ tersimpan — inisial chat dimatiin')
  $('settingsDlg').close()
  window.waMulti.setOverlayOpen(false)
  refreshState()
})
$('btnCheckUpdate')?.addEventListener('click', async () => {
  updState = { state: 'checking' }; renderUpdStatus()
  const r = await window.waMulti.updateCheck(true)
  if (!r || !r.ok) { updState = { state: 'error', message: (r && r.error) || 'gagal cek update' }; renderUpdStatus() }
})
$('btnInstallUpdate')?.addEventListener('click', async () => {
  await window.waMulti.updateInstall()
})
window.waMulti.onUpdateStatus((p) => { updState = p || {}; renderUpdStatus() })

// ── v2.7.0 Server panel ───────────────────────────────────────
let serverBusy = false

async function renderServer () {
  try {
    const st = state.server || {}
    const lic = state.license || {}
    const cfgBox = $('serverCfgInfo')
    if (cfgBox) {
      cfgBox.innerHTML = st.configured
        ? `Terhubung ke <code>${esc(st.url || '')}</code>${lic.canUseServer === false ? ' <span class="warn">(paket lu gak termasuk fitur Server)</span>' : ''}`
        : 'Belum dikonfigurasi. Isi alamat server di bawah.'
    }
    // status
    const box = $('serverStatusBox')
    if (box) {
      if (!st.configured) box.innerHTML = 'Server belum dikonfigurasi.'
      else if (!st.live) box.innerHTML = 'Menghubungi server...'
      else if (!st.live.reachable) box.innerHTML = '⚠️ Server gak nyambung.'
      else if (!st.live.authed) box.innerHTML = '⚠️ Server nyambung, tapi akun WA belum login di sana.'
      else box.innerHTML = `✅ Server nyambung — akun <b>${esc(st.live.account || '?')}</b> login.<br>` +
        `Terkirim hari ini: <b>${st.live.sentToday || 0}</b>/${st.live.cap || 0} · ` +
        (st.live.job ? `Blast jalan: ${st.live.job.sent}/${st.live.job.total}` : 'Gak ada blast jalan.')
    }
    renderServerAccounts()
    renderServerHistory()
  } catch (_) {}
}

function renderServerAccounts () {
  const list = $('serverAccList')
  if (!list) return
  const st = state.server || {}
  if (!st.configured) { list.innerHTML = '<div class="sub small">Konfigurasi server dulu buat lihat akun.</div>'; return }
  if (!state.accounts.length) { list.innerHTML = '<div class="sub small">Belum ada akun.</div>'; return }
  list.innerHTML = ''
  for (const a of state.accounts) {
    const isServer = !!a.onServer
    const row = document.createElement('div')
    row.className = 'acc-row'
    row.innerHTML = `
      <span class="tdot" style="background:${a.color || 'var(--accent)'}"></span>
      <span class="mn">${esc(a.name)}</span>
      <span class="sub small">${isServer ? '🌐 di server' : 'di laptop'}</span>
      <span class="btn-row">
        ${isServer
          ? `<button type="button" class="ghost-btn srv-pull" data-id="${esc(a.id)}">⬇️ Tarik balik</button>`
          : `<button type="button" class="ghost-btn srv-migrate" data-id="${esc(a.id)}">⬆️ Kirim ke server</button>`}
      </span>`
    list.appendChild(row)
  }
  // wire buttons
  list.querySelectorAll('.srv-migrate').forEach(b => b.addEventListener('click', async () => {
    if (serverBusy) return toast('Tunggu proses sebelumnya selesai.')
    serverBusy = true; b.disabled = true; b.textContent = 'Mengirim...'
    const r = await window.waMulti.serverMigrate(b.dataset.id)
    serverBusy = false
    if (r && r.ok) toast(`✅ ${state.accounts.find(x => x.id === b.dataset.id)?.name || ''} terkirim ke server (${(r.size / 1048576).toFixed(1)} MB)`)
    else toast('⚠️ ' + ((r && r.error) || 'gagal kirim ke server'))
    refreshState()
  }))
  list.querySelectorAll('.srv-pull').forEach(b => b.addEventListener('click', async () => {
    if (serverBusy) return toast('Tunggu proses sebelumnya selesai.')
    serverBusy = true; b.disabled = true; b.textContent = 'Menarik...'
    const r = await window.waMulti.serverPull(b.dataset.id)
    serverBusy = false
    if (r && r.ok) toast(`✅ Sesi ${state.accounts.find(x => x.id === b.dataset.id)?.name || ''} balik ke laptop (${(r.size / 1048576).toFixed(1)} MB)`)
    else toast('⚠️ ' + ((r && r.error) || 'gagal tarik balik'))
    refreshState()
  }))
}

function renderServerHistory () {
  const hist = $('serverHist')
  if (!hist) return
  const st = state.server || {}
  const h = (st.live && st.live.history) || []
  if (!h.length) { hist.innerHTML = 'Belum ada aktivitas.'; return }
  hist.innerHTML = h.slice(0, 8).map(x =>
    `<div class="sub small">${new Date(x.ts).toLocaleTimeString('id-ID')} — ${x.status === 'sent' ? '✅' : '❌'} ${esc(x.name || x.jid || '')}${x.error ? ' <span class="warn">' + esc(String(x.error).slice(0, 60)) + '</span>' : ''}</div>`
  ).join('')
}

$('serverSaveCfg')?.addEventListener('click', async () => {
  const url = ($('serverUrl')?.value || '').trim()
  if (!url) return toast('Isi alamat server dulu.')
  const r = await window.waMulti.serverSetConfig({ url })
  if (r && r.ok) toast('✅ Konfigurasi server disimpan')
  else toast('⚠️ ' + ((r && r.error) || 'gagal simpan'))
  refreshState()
})

// ── boot ──────────────────────────────────────────────────────
async function boot () {
  await refreshState()
  // the WA views live above the HTML; make sure they don't cover the top bars
  window.waMulti.setUITop(88)
  $('capVal').textContent = state.dailyCap
  renderProg()
}
boot()
