// WA Multi v2.0 — Multi-account WhatsApp Web desktop shell + multi-account blast
// Architecture:
//   • Accounts are opened as WebContentsView, assigned to 1 of 2 stage slots
//   • Slot A = pinned personal account (always alive)  |  Slot B = office account
//   • Blast runs by injecting the wppconnect/wa-js engine into a logged-in WA Web page
//     (no second QR, no parallel session). Accounts are rotated ONE AT A TIME to keep RAM low.
const { app, BrowserWindow, WebContentsView, ipcMain, shell, nativeTheme, Menu, Tray, Notification, dialog } = require('electron')
const path = require('path')
const fs = require('fs')

const IS_DEV = !!process.env.WA_MULTI_DEV
const userDataDir = IS_DEV
  ? path.join(__dirname, 'dev-userdata')
  : path.join(app.getPath('userData'), 'data')
const SESSIONS_DIR = path.join(userDataDir, 'sessions')
const ACCOUNTS_FILE = path.join(userDataDir, 'accounts.json')
const PREFS_FILE = path.join(userDataDir, 'prefs.json')
const SCHEDULES_FILE = path.join(userDataDir, 'schedules.json')
const HISTORY_FILE = path.join(userDataDir, 'history.json')
const TMP_DIR = path.join(userDataDir, 'tmp')
const { createLicense } = require('./license')
const license = createLicense(userDataDir)

app.commandLine.appendSwitch('disable-gpu') // lightweight on weak laptops
app.commandLine.appendSwitch('disable-software-rasterizer')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// keep background tabs REAL-TIME: stop Chromium from freezing/occlusion-throttling
// the stacked (non-front) WA view in full layout mode
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const WAJS_BUNDLE = fs.readFileSync(path.join(__dirname, 'vendor', 'wppconnect-wa.js'), 'utf8')

function ensureDirs () {
  for (const d of [userDataDir, SESSIONS_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true })
}
// the self-test must always start from a clean slate, otherwise leftovers from a
// previous run break the persistence assertions (counts, "removed" accounts, etc.)
if (process.env.WA_MULTI_SELFTEST) {
  try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch (_) {}
}
ensureDirs()

// ── Stores ────────────────────────────────────────────────────
function readJson (file, fallback) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed
  } catch (_) { return fallback }
}
function writeJson (file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)) } catch (_) {}
}

let accounts = readJson(ACCOUNTS_FILE, [])
let prefs = readJson(PREFS_FILE, {})
let schedules = readJson(SCHEDULES_FILE, [])
let history = readJson(HISTORY_FILE, [])
if (!Array.isArray(accounts)) accounts = []
if (!Array.isArray(schedules)) schedules = []
if (!Array.isArray(history)) history = []

const saveAccounts = () => writeJson(ACCOUNTS_FILE, accounts)
const savePrefs = () => writeJson(PREFS_FILE, prefs)
const saveSchedules = () => writeJson(SCHEDULES_FILE, schedules)
const saveHistory = () => writeJson(HISTORY_FILE, history)

// ── v2.6.0 REGION A — disisipkan ke main.js sebelum blok "// prefs defaults" ──
// Fitur: Inisial Chat (kolaborasi multi-admin) + Auto-Update (electron-updater)
// Semua self-contained & fail-safe: kalau ada yang gagal, app tetap jalan normal.

// Engine yang diinjeksi ke dalam WebContentsView WA Web (tanpa preload).
// Dipakai string concat (bukan template literal) supaya aman saat di-obfuscate.
const INITIAL_ENGINE =   "(function(){" +
  "if(window.__WA_MULTI_INITIAL_ENGINE__){return 'exists'}" +
  "var CFG={enabled:false,code:'',name:'',append:true,skipGroups:true,showBadge:true};" +
  "var STATE={last:0,appended:0,method:''};" +
  "function isGroupChat(){try{var h=document.querySelector('#main header');if(h){" +
  "if(h.querySelector('[data-icon=\"default-group\"],[data-icon=\"group\"]'))return true;" +
  "var t=(h.innerText||'');if(/group info|info grup/i.test(t))return true;" +
  "if(h.querySelector('img[src*=\"g.us\"]'))return true}}catch(e){}return false}" +
  "function composerEl(){try{var ae=document.activeElement;if(ae&&ae.isContentEditable)return ae;" +
  "var q=document.querySelector('#main footer div[contenteditable=\"true\"]');return q||null}catch(e){return null}}" +
  "function textOf(el){try{return (el.innerText||el.textContent||'')}catch(e){return ''}}" +
  "function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}" +
  "function marker(){try{return String(CFG.code||'').trim()}catch(e){return ''}}" +
  "function lexEditorOf(el){try{return (el&&el.__lexicalEditor)||null}catch(e){return null}}" +
  "function lexAppend(el,m){var ed=lexEditorOf(el);if(!ed||typeof ed.update!=='function')return 'no-editor';" +
  "var done=false;try{ed.update(function(){var st=ed._pendingEditorState||ed._editorState;" +
  // v2.6.5 FIX: insert at the END of the message, NEVER at the caret. If the user's caret
  // is mid-text, insertLineBreak() splits the paragraph there and the tag lands in the
  // MIDDLE of the message. Force the selection to the document end first.
  "var root=null;try{root=st&&st._nodeMap&&st._nodeMap.get('root')}catch(e){}" +
  "if(root&&typeof root.selectEnd==='function'){try{root.selectEnd()}catch(e){}}" +
  "var sel=st&&st._selection;if(!sel)return;" +
  "if(typeof sel.insertLineBreak==='function')sel.insertLineBreak();" +
  "if(typeof sel.insertText==='function')sel.insertText(m);done=true},{discrete:true})}catch(e){return 'ERR:'+e.message}" +
  "return done?'ok':'no-sel'}" +
  "function domAppend(el,m){el.focus();var sel=window.getSelection();var r=document.createRange();" +
  "r.selectNodeContents(el);r.collapse(false);sel.removeAllRanges();sel.addRange(r);" +
  "var ok=false;try{ok=document.execCommand('insertHTML',false,'<br>'+esc(m))}catch(e){}" +
  "if(!ok){try{ok=document.execCommand('insertText',false,'\\n'+m)}catch(e){}}" +
  "return ok?'dom':'dom-fail'}" +
  "function appendCode(el){try{var m=marker();if(!m)return false;" +
  "var t=textOf(el).replace(/\\s+$/,'');if(!t)return false;" +
  "if(t.slice(0-m.length)===m)return false;" +
  "var r=lexAppend(el,m);if(r!=='ok')r=domAppend(el,m);" +
  "STATE.method=r;STATE.last=Date.now();return (r==='ok'||r==='dom')}catch(e){return false}}" +
  "function shouldAppend(){if(!CFG.enabled)return false;if(!marker())return false;" +
  "if(CFG.skipGroups&&isGroupChat())return false;return true}" +
  "function onKey(e){try{if(e.key!=='Enter'||e.shiftKey||e.ctrlKey||e.altKey||e.metaKey)return;" +
  "if(!shouldAppend())return;var el=composerEl();if(!el)return;" +
  "if(appendCode(el))STATE.appended++}catch(err){}}" +
  "function onClick(e){try{if(!shouldAppend())return;var t=e.target;" +
  "var btn=t&&t.closest?t.closest('[data-testid=\"send\"],button[aria-label*=\"Send\"],button[aria-label*=\"Kirim\"],[data-icon=\"send\"]'):null;" +
  "if(!btn)return;var el=composerEl();if(!el)return;" +
  "if(appendCode(el))STATE.appended++}catch(err){}}" +
  "window.__WA_MULTI_INITIAL_ENGINE__={setCfg:function(c){try{CFG=Object.assign(CFG,c||{})}catch(e){}}," +
  "get:function(){return {enabled:!!CFG.enabled,code:CFG.code||'',marker:marker(),name:CFG.name||''," +
  "isGroup:isGroupChat(),appended:STATE.appended,lastAppend:STATE.last,method:STATE.method,ts:Date.now()}}," +
  "probe:function(){var el=composerEl();return {hasComposer:!!el,hasEditor:!!lexEditorOf(el)}}};" +
  "document.addEventListener('keydown',onKey,true);" +
  "document.addEventListener('click',onClick,true);" +
  "return 'installed'})()"

const UPDATER_OWNER = 'AdamRohdiHusni'
const UPDATER_REPO = 'wa-multi'

function sendToWin(channel, payload) {
  try {
    const w = BrowserWindow.getAllWindows()[0]
    if (w && !w.isDestroyed() && w.webContents) w.webContents.send(channel, payload)
  } catch (e) {}
}

function waAllViews() {
  try {
    const out = []
    if (views && typeof views.forEach === 'function') {
      views.forEach((v) => { try { if (v && v.webContents && !v.webContents.isDestroyed()) out.push(v) } catch (e) {} })
    } else if (views && typeof views === 'object') {
      for (const k of Object.keys(views)) { const v = views[k]; try { if (v && v.webContents) out.push(v) } catch (e) {} }
    }
    return out
  } catch (e) { return [] }
}

// v2.6.5 — personal-account flag. SEPARATE from pinning: pin = akun tetap hidup di
// background; personal = tag inisial TIDAK BOLEH dipasang di nomor ini (Adam: "bukan
// di nomor yang di pin, tapi spesifik nomor pribadi"). Stored per-account in accounts.json.
function viewAccountId (v) {
  try { for (const [id, vv] of viewsMapEntries()) { if (vv === v) return id } } catch (e) {}
  return null
}
function isPersonalAccount (id) {
  try { const a = accounts.find(x => x.id === id); return !!(a && a.personal) } catch (e) { return false }
}
function isPersonalView (v) {
  const id = viewAccountId(v)
  return !!id && isPersonalAccount(id)
}

function persistPrefs() {
  try { if (typeof savePrefs === 'function') { savePrefs(); return } } catch (e) {}
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'prefs.json'), JSON.stringify(prefs, null, 2))
  } catch (e) {}
}

function initialCfgJSON() {
  try { return JSON.stringify(prefs.initial || {}) } catch (e) { return '{}' }
}

async function pushInitialConfig() {
  const js = 'window.__WA_MULTI_INITIAL_ENGINE__ && window.__WA_MULTI_INITIAL_ENGINE__.setCfg(' + initialCfgJSON() + ')'
  for (const v of waAllViews()) { if (isPersonalView(v)) continue; try { await v.webContents.executeJavaScript(js) } catch (e) {} }
}

async function ensureInitialEngine() {
  try {
    const cfg = prefs.initial || {}
    if (!cfg.enabled) return
    for (const v of waAllViews()) {
      try {
        // v2.6.5 — akun pribadi: JANGAN pasang engine inisial di nomor ini sama sekali.
        if (isPersonalView(v)) continue
        // NOTE (v2.6.2): JANGAN gate di window.WPP.isInjected. WPP cuma kepasang kalau
        // user pernah blast — kalau tidak, fitur inisial tidak pernah aktif sama sekali.
        const isWa = await v.webContents.executeJavaScript(
          "!!document.querySelector('#main') || location.hostname==='web.whatsapp.com'"
        ).catch(() => false)
        if (!isWa) continue
        const has = await v.webContents.executeJavaScript('!!window.__WA_MULTI_INITIAL_ENGINE__').catch(() => false)
        if (!has) await v.webContents.executeJavaScript(INITIAL_ENGINE).catch(() => {})
        await v.webContents.executeJavaScript('window.__WA_MULTI_INITIAL_ENGINE__ && window.__WA_MULTI_INITIAL_ENGINE__.setCfg(' + initialCfgJSON() + ')').catch(() => {})
      } catch (e) {}
    }
  } catch (e) {}
}

let initialTimer = null
function startInitialLoop() {
  if (initialTimer) return
  initialTimer = setInterval(async () => {
    try {
      const cfg = prefs.initial || {}
      if (!cfg.enabled) return
      await ensureInitialEngine()
      if (cfg.showBadge) {
        for (const v of waAllViews()) {
          if (isPersonalView(v)) continue
          const r = await v.webContents.executeJavaScript('window.__WA_MULTI_INITIAL_ENGINE__ && window.__WA_MULTI_INITIAL_ENGINE__.get()').catch(() => null)
          if (r) sendToWin('initial:attribution', r)
        }
      }
    } catch (e) {}
  }, 7000)
  try { if (initialTimer.unref) initialTimer.unref() } catch (e) {}
}

// Sembunyikan view WA saat dialog app dibuka (view = layer di atas renderer).
// Simpan status visible sebelumnya supaya pas ditutup balik persis seperti semula.
let initialOverlayPrev = null
function setInitialOverlay(open) {
  try {
    if (open) {
      initialOverlayPrev = []
      for (const [id, v] of viewsMapEntries()) {
        let vis = true
        try { if (typeof v.getVisible === 'function') vis = v.getVisible() } catch (e) {}
        initialOverlayPrev.push([id, vis])
        try { v.setVisible(false) } catch (e) {}
      }
    } else if (initialOverlayPrev) {
      for (const [id, vis] of initialOverlayPrev) {
        try { const v = mapGet(id); if (v) v.setVisible(vis) } catch (e) {}
      }
      initialOverlayPrev = null
    }
  } catch (e) {}
}

function viewsMapEntries() {
  try {
    if (views && typeof views.forEach === 'function') { const out = []; views.forEach((v, k) => out.push([k, v])); return out }
    if (views && typeof views === 'object') return Object.keys(views).map((k) => [k, views[k]])
  } catch (e) {}
  return []
}
function mapGet(id) {
  try {
    if (views && typeof views.get === 'function') return views.get(id)
    if (views && typeof views === 'object') return views[id]
  } catch (e) {}
  return null
}

let waUpdater = null
let updateReady = false   // set once the installer has been downloaded and waits for the user
function initUpdater() {
  if (waUpdater) return waUpdater
  try {
    const eu = require('electron-updater')
    waUpdater = eu && eu.autoUpdater
    if (!waUpdater) throw new Error('autoUpdater tidak tersedia')
    // Adam: NEVER auto-update. Checking is manual and downloading only happens
    // after the user explicitly clicks "Update sekarang" — the app must never
    // replace itself behind the user's back.
    try { waUpdater.autoDownload = false } catch (e) {}
    try { waUpdater.autoInstallOnAppQuit = false } catch (e) {}
    try { waUpdater.setFeedURL({ provider: 'github', owner: UPDATER_OWNER, repo: UPDATER_REPO }) } catch (e) {}
    waUpdater.on('checking-for-update', () => sendToWin('update:status', { state: 'checking' }))
    waUpdater.on('update-available', (i) => sendToWin('update:status', { state: 'available', version: (i && i.version) || '' }))
    waUpdater.on('update-not-available', () => sendToWin('update:status', { state: 'latest', version: app.getVersion() }))
    waUpdater.on('download-progress', (p) => sendToWin('update:status', { state: 'downloading', percent: Math.round((p && p.percent) || 0) }))
    waUpdater.on('update-downloaded', (i) => { updateReady = true; sendToWin('update:status', { state: 'ready', version: (i && i.version) || '' }) })
    waUpdater.on('error', (e) => sendToWin('update:status', { state: 'error', message: String((e && e.message) || e) }))
  } catch (e) {
    sendToWin('update:status', { state: 'error', message: 'auto-update tidak tersedia' })
    waUpdater = null
  }
  return waUpdater
}

async function updaterCheck (manual) {
  const u = initUpdater()
  if (!u) { sendToWin('update:status', { state: 'unavailable' }); return { ok: false, error: 'updater tidak tersedia' } }
  try { await u.checkForUpdates(); return { ok: true } } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
}

// Adam: the user decides. First click downloads the installer, second click
// (after the download finished) installs it. Nothing is fetched or installed
// without an explicit click.
async function updaterDownloadAndInstall () {
  const u = initUpdater()
  if (!u) return { ok: false, error: 'updater tidak tersedia' }
  // Already downloaded -> this click means "pasang sekarang".
  if (updateReady) {
    setImmediate(() => { try { u.quitAndInstall() } catch (_) {} })
    return { ok: true, installing: true }
  }
  try { await u.downloadUpdate(); return { ok: true, downloading: true } } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
}

// Silent check on launch — surfaces a notification badge only. No download.
function autoCheckOnLaunch () {
  const t = setTimeout(() => { updaterCheck(false).catch(() => {}) }, 8000)
  try { if (t.unref) t.unref() } catch (e) {}
}

if (!prefs.initial) prefs.initial = { enabled: false, code: '', name: '', append: true, skipGroups: true, showBadge: true }
// ── END REGION A ──

// prefs defaults
if (!prefs.tabMode) prefs.tabMode = 'dual'   // 'dual' = pinned + 1 office | 'solo' = pinned only
if (!prefs.layoutMode) prefs.layoutMode = 'full' // 'full' = tab-by-tab full screen (bg stays alive) | 'split' = kiri-kanan
if (!prefs.theme) prefs.theme = 'dark'
if (typeof prefs.dailyCap !== 'number') prefs.dailyCap = 40
if (!prefs.pinnedId) prefs.pinnedId = null
if (!prefs.pin2Id) prefs.pin2Id = null

// ── Main window ───────────────────────────────────────────────
let win = null
let tray = null

function createWindow () {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 880,
    minHeight: 600,
    backgroundColor: prefs.theme === 'light' ? '#ffffff' : '#0b141a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  Menu.setApplicationMenu(null)
  win.loadFile(path.join(__dirname, 'index.html'))
  // license heartbeat (skip while self-testing — no network in hermetic runs)
  if (!process.env.WA_MULTI_SELFTEST) {
    // v2.6.5 — kalau heartbeat bilang lisensi mati/diturunkan, parkir view kelebihan.
    const hbTick = () => license.heartbeat(true).then(() => { try { enforceLicenseViews() } catch (_) {} }).catch(() => {})
    hbTick()   // first check at launch
    setInterval(hbTick, 60 * 60 * 1000)  // hourly tick, acts every 7d
  }
  if (IS_DEV) win.webContents.openDevTools({ mode: 'detach' })
  attachResizeHandler()

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  // closing the window hides to tray when schedules are pending, else quits
  win.on('close', (e) => {
    const pending = schedules.some(s => s.status === 'pending')
    if (pending && !app.isQuitting) {
      e.preventDefault()
      win.hide()
      notifyTray('WA Multi masih jalan', 'Ada jadwal blast yang belum jalan. App disembunyikan ke tray.')
    }
  })
}

app.isQuitting = false
app.on('before-quit', () => { app.isQuitting = true })

// v2.7.1 — jaring pengaman terakhir: error async jangan sampai nampilin dialog
// "Uncaught Error" lalu matiin app. Kasus nyata: fs.statSync kena EPERM dari
// Windows Defender di event handler stream → app crash pas Adam narik sesi.
process.on('uncaughtException', (e) => {
  try { console.error('[uncaught]', e && e.stack ? e.stack : e) } catch (_) {}
  try { if (typeof log === 'function') log('UNCAUGHT ' + (e && e.message ? e.message : e)) } catch (_) {}
})
process.on('unhandledRejection', (e) => {
  try { console.error('[unhandledRejection]', e && e.stack ? e.stack : e) } catch (_) {}
  try { if (typeof log === 'function') log('UNHANDLED ' + (e && e.message ? e.message : e)) } catch (_) {}
})

app.whenReady().then(() => {
  // ── v2.6.2 boot ──
  // Fix notif Windows yang tampil sebagai "electron waweb.js": set AppUserModelID +
  // nama app SEBELUM window/notif dibuat. Tanpa ini Windows memakai identitas default
  // Electron (electron.<file>.js) di Action Center.
  try { if (process.platform === 'win32') app.setAppUserModelId('id.mysuki.wamulti') } catch (_) {}
  try { app.setName('WA Multi') } catch (_) {}
  try { startInitialLoop() } catch (_) {}
  // v2.6.1 — silent check ~8s after launch. Surfaces a "versi baru" notice only;
  // the user decides whether to download/install.
  if (!process.env.WA_MULTI_SELFTEST) { try { autoCheckOnLaunch() } catch (_) {} }

  createWindow()
  buildTray()
  startScheduleTicker()
  // v2.7.0 — poll status server buat badge live (kalau server dikonfigurasi)
  try { if (serverConfig()) startServerPoll() } catch (_) {}
  if (process.env.WA_MULTI_SELFTEST) runSelfTest()
})

app.on('window-all-closed', () => app.quit())
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else win.show() })

// ── Tray ──────────────────────────────────────────────────────
function trayIconPath () {
  const ico = path.join(__dirname, 'build', 'icon.ico')
  const png = path.join(__dirname, 'build', 'icon.png')
  if (process.platform === 'win32' && fs.existsSync(ico)) return ico
  return fs.existsSync(png) ? png : ico
}
function buildTray () {
  try {
    tray = new Tray(trayIconPath())
    tray.setToolTip('WA Multi')
    tray.on('click', () => { if (win) { win.show(); win.focus() } })
    refreshTrayMenu()
  } catch (_) { tray = null }
}
function refreshTrayMenu () {
  if (!tray) return
  const pending = schedules.filter(s => s.status === 'pending')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Buka WA Multi', click: () => { if (win) { win.show(); win.focus() } } },
    { type: 'separator' },
    { label: `Jadwal pending: ${pending.length}`, enabled: false },
    { type: 'separator' },
    { label: 'Keluar', click: () => { app.isQuitting = true; app.quit() } }
  ]))
}
function notifyTray (title, body) {
  try { new Notification({ title, body }).show() } catch (_) {}
}

// ── View registry & stage layout ──────────────────────────────
// slot 'a' = left (or full width in solo mode) | slot 'b' = right (dual mode only)
const views = new Map()        // accountId -> WebContentsView (alive)
const slotOf = new Map()       // accountId -> 'a' | 'b'
const engines = new Map()      // accountId -> { injected: bool, promise }
let uiTop = 88
let overlayOpen = false
let activeAccountId = null     // which alive view is shown on top (full layout) / focused

function stageRect () {
  if (!win) return { x: 0, y: 0, width: 0, height: 0 }
  const b = win.getContentBounds()
  return { x: 0, y: uiTop, width: b.width, height: Math.max(1, b.height - uiTop) }
}

function FULL () {
  const r = stageRect()
  return { x: 0, y: r.y, width: r.width, height: r.height }
}
const HIDDEN = { x: 0, y: 0, width: 0, height: 0 }

function viewBounds (accountId) {
  if (!win || overlayOpen) return HIDDEN
  const isSlot = slotOf.has(accountId)
  const isActive = accountId === activeAccountId
  // alive = pinned (slot) or the active transient tab; everything else hidden
  if (!isSlot && !isActive) return HIDDEN
  const r = stageRect()
  // split layout only applies in dual tab mode when two slots are actually occupied
  const s = slotOf.get(accountId)
  if (prefs.tabMode === 'dual' && prefs.layoutMode === 'split' && hasSlot('a') && hasSlot('b') && (s === 'a' || s === 'b')) {
    const half = Math.floor(r.width / 2)
    return s === 'a'
      ? { x: 0, y: r.y, width: half, height: r.height }
      : { x: half, y: r.y, width: r.width - half, height: r.height }
  }
  return FULL() // tab-by-tab: every alive view covers the full stage; z-order decides who is visible
}

// raise a view above the others (instant, no reload — the page never left memory)
function bringToFront (accountId) {
  const v = views.get(accountId)
  if (!v || !win) return
  try {
    win.contentView.removeChildView(v)
    win.contentView.addChildView(v)
    v.setBounds(viewBounds(accountId))
  } catch (_) {}
}

function hasSlot (slot) {
  for (const s of slotOf.values()) if (s === slot) return true
  return false
}

function layoutViews () {
  for (const [id, v] of views) {
    try { v.setBounds(viewBounds(id)) } catch (_) {}
  }
}

// ── Account engine runtime ────────────────────────────────────
function createView (accountId) {
  const view = new WebContentsView({
    webPreferences: {
      partition: 'persist:wa-' + accountId,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  view.webContents.session.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
    const u = details.url
    if (/google-analytics|googletagmanager|doubleclick|facebook\.net|scorecardresearch|quantserve/i.test(u)) {
      return cb({ cancel: true })
    }
    cb({ cancel: false })
  })
  // WA Web blocks the Electron UA ("works with Chrome 100+" page) → spoof standard Chrome
  view.webContents.setUserAgent(CHROME_UA)
  view.webContents.loadURL('https://web.whatsapp.com', { userAgent: CHROME_UA })
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  views.set(accountId, view)
  win.contentView.addChildView(view)
  view.setBounds(viewBounds(accountId))
  // v2.6.2 — pasang engine inisial SEGERA saat WA Web selesai load.
  // Sebelumnya cuma mengandalkan loop 7 detik + gate WPP (lihat ensureInitialEngine),
  // jadi user yang tidak pernah blast tidak pernah dapat fitur ini.
  // v2.6.5 — akun pribadi: JANGAN pasang di jalur ini juga (did-finish-load / did-navigate).
  // Sebelumnya cuma ensureInitialEngine yang skip pribadi, jadi tiap app restart &
  // view WA di-reload, engine kepasang lagi di nomor pribadi → tag nyala terus.
  try {
    view.webContents.on('did-finish-load', () => {
      try { if ((prefs.initial || {}).enabled && !isPersonalAccount(accountId)) injectInitialEngine(view) } catch (_) {}
    })
    view.webContents.on('did-navigate', () => {
      try { if ((prefs.initial || {}).enabled && !isPersonalAccount(accountId)) setTimeout(() => injectInitialEngine(view), 3000) } catch (_) {}
    })
  } catch (_) {}
  return view
}

// v2.6.2 — idempotent: pasang engine + dorong config ke satu view (tanpa gate WPP).
async function injectInitialEngine (view) {
  try {
    if (!view || !view.webContents || view.webContents.isDestroyed()) return
    if (!(prefs.initial || {}).enabled) return
    // v2.6.5 — choke point terakhir: kalau view ini akun pribadi, JANGAN pernah pasang.
    // Dipanggil dari did-finish-load/did-navigate juga, jadi guard di sini bikin
    // "tandai pribadi" beneran permanen lintas restart.
    if (isPersonalView(view)) return
    const has = await view.webContents.executeJavaScript('!!window.__WA_MULTI_INITIAL_ENGINE__').catch(() => false)
    if (!has) await view.webContents.executeJavaScript(INITIAL_ENGINE).catch(() => {})
    await view.webContents.executeJavaScript('window.__WA_MULTI_INITIAL_ENGINE__ && window.__WA_MULTI_INITIAL_ENGINE__.setCfg(' + initialCfgJSON() + ')').catch(() => {})
  } catch (e) {}
}

function destroyView (accountId) {
  const view = views.get(accountId)
  if (!view) return
  try { win.contentView.removeChildView(view) } catch (_) {}
  try { view.webContents.close() } catch (_) {}
  views.delete(accountId)
  slotOf.delete(accountId)
  engines.delete(accountId)
  if (activeAccountId === accountId) {
    activeAccountId = null
    for (const id of views.keys()) {
      if (id === prefs.pinnedId) { activeAccountId = id; break }
    }
    if (!activeAccountId && views.size) activeAccountId = [...views.keys()][0]
  }
}

// v2.6.5 — lisensi dicabut/diturunkan → jagain jumlah view hidup SESUAI limit.
// Bug: sebelum ini maxWaAccounts() cuma di-enforce di addAccount (nambah akun baru),
// jadi kalau user udah buka 3 WA lalu lepas lisensi, 3 view itu TETAP nyala padahal
// trial cuma boleh 1. Fungsi ini dipanggil habis deactivate/activate/heartbeat yang
// mengubah status lisensi, dan nge-park (destroy) view yang kelebihan, prioritas:
// pinned (pribadi) > pin2 > transient (yang paling baru dibuka).
function enforceLicenseViews () {
  try {
    const max = license.maxWaAccounts()
    const live = [...views.keys()]
    if (live.length <= max) return { ok: true, kept: live.length, max }
    // urutkan: pinned dulu, terus pin2, terus transient by lastOpened desc
    const rank = (id) => {
      if (prefs.pinnedId === id) return 0
      if (prefs.pin2Id === id) return 1
      return 2
    }
    const ordered = live.slice().sort((a, b) => {
      const ra = rank(a), rb = rank(b)
      if (ra !== rb) return ra - rb
      const la = (accounts.find(x => x.id === a) || {}).lastOpened || 0
      const lb = (accounts.find(x => x.id === b) || {}).lastOpened || 0
      return lb - la  // transient: paling baru dibuka duluan dipertahankan
    })
    const keep = ordered.slice(0, max)
    const drop = ordered.slice(max)
    for (const id of drop) {
      try { destroyView(id) } catch (_) {}
    }
    // kalau yang aktif ke-destroy, pindahin ke view yang tersisa
    if (activeAccountId && !views.has(activeAccountId)) {
      activeAccountId = keep[0] || null
      if (activeAccountId) { try { bringToFront(activeAccountId) } catch (_) {} }
    }
    notifyStateChanged()
    return { ok: true, kept: keep.length, dropped: drop.length, max }
  } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
}

// Assign an account to a stage slot and make sure a view exists for it
function showInSlot (accountId, slot) {
  const acc = accounts.find(a => a.id === accountId)
  if (!acc) return { ok: false, error: 'akun tidak ada' }
  // v2.7.0 — choke point: akun yang lagi di SERVER gak boleh dapet view di laptop,
  // dari jalur mana pun (setPinned, showTransient, restore boot). Ini yang bikin
  // sesi gak tabrakan → WA gak ke-logout dua-duanya.
  if (isServerAccount(accountId)) {
    return { ok: false, server: true, error: `Akun "${acc.name}" lagi di server — gak bisa dibuka di laptop. Tarik balik dulu.` }
  }
  // free the target slot from whoever holds it
  for (const [id, s] of [...slotOf]) {
    if (s === slot && id !== accountId) {
      const other = accounts.find(a => a.id === id)
      const isPinned = prefs.pinnedId === id
      if (slot === 'a' && isPinned) return { ok: false, error: 'slot pribadi dikunci' }
      if (isPinned) { // pinned account can never leave slot a
        continue
      }
      slotOf.delete(id)
      // park it: destroy the view so we don't pay RAM for a hidden account
      destroyView(id)
      if (other) other.lastOpened = Date.now()
    }
  }
  if (!views.has(accountId)) createView(accountId)
  slotOf.set(accountId, slot)
  acc.lastOpened = Date.now()
  saveAccounts()
  layoutViews()
  activeAccountId = accountId
  bringToFront(accountId)
  notifyStateChanged()
  return { ok: true, slot }
}

// Non-pinned accounts live as the active transient tab (no slot).
// Only ONE transient stays alive: opening another parks the previous one.
// Pinned accounts (personal + pin2) are never evicted by transients.
function showTransient (accountId) {
  const acc = accounts.find(a => a.id === accountId)
  if (!acc) return { ok: false, error: 'akun tidak ada' }
  if (isServerAccount(accountId)) return { ok: false, server: true, error: `Akun "${acc.name}" lagi di server — tarik balik dulu.` }
  if (prefs.pinnedId === accountId) return showInSlot(accountId, 'a')
  if (prefs.pin2Id === accountId) return showInSlot(accountId, 'b')
  const worker = activeJob && activeJob.currentWorker
  for (const [id, s] of [...slotOf]) {
    if (s !== 'a' && s !== 'b' && id !== accountId) {
      if (id === worker) continue // blast worker stays alive until the job releases it
      slotOf.delete(id)
      destroyView(id) // park previous transient
    }
  }
  // a transient that is currently active but slot-less is also parked
  for (const id of [...views.keys()]) {
    if (id !== accountId && id !== prefs.pinnedId && id !== prefs.pin2Id && !slotOf.has(id) && id !== worker) {
      destroyView(id)
    }
  }
  if (!views.has(accountId)) createView(accountId)
  acc.lastOpened = Date.now()
  saveAccounts()
  layoutViews()
  activeAccountId = accountId
  bringToFront(accountId)
  notifyStateChanged()
  return { ok: true }
}

function openAccount (accountId) {
  // v2.7.0 — guard: akun yang lagi di server gak boleh dibuka dari laptop.
  // (Sesi sama ada di 2 tempat → WhatsApp bisa logout dua-duanya.)
  const serverGuard = assertServerSafe(accountId, 'Tarik balik')
  if (!serverGuard.ok) { notifyStateChanged(); return serverGuard }
  const isPinned = prefs.pinnedId === accountId
  const isPin2 = prefs.pin2Id === accountId
  if (isPinned) return showInSlot(accountId, 'a')
  if (isPin2) return showInSlot(accountId, 'b')
  if (prefs.tabMode === 'solo') {
    // solo = "cuma pribadi". Opening another account implies 2-tab mode.
    prefs.tabMode = 'dual'
    savePrefs()
  }
  // dual mode: non-pinned account becomes the active tab (pins stay alive)
  return showTransient(accountId)
}

function parkAccount (accountId) {
  if (prefs.pinnedId === accountId) return { ok: false, error: 'akun pribadi gak bisa diparkir — lepas pin dulu' }
  if (prefs.pin2Id === accountId) return { ok: false, error: 'akun ini ke-pin — lepas pin dulu buat parkir' }
  if (isServerAccount(accountId)) return { ok: false, error: 'akun ini lagi di server — tarik balik dulu' }
  destroyView(accountId)
  if (!activeAccountId && views.size) activeAccountId = [...views.keys()][0]
  if (activeAccountId) bringToFront(activeAccountId)
  notifyStateChanged()
  return { ok: true }
}

// ── Engine injection ──────────────────────────────────────────
async function ensureEngine (view, timeoutMs = 60000) {
  const wc = view.webContents
  const already = await wc.executeJavaScript('!!(window.WPP && window.WPP.isInjected)').catch(() => false)
  if (already) return { ok: true, injected: false }

  // wait for WA Web's webpack runtime to boot
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const ready = await wc.executeJavaScript('!!(window.webpackChunkwhatsapp_webpack_modules || window.require)').catch(() => false)
    if (ready) break
    await wait(1000)
  }
  await wc.executeJavaScript(WAJS_BUNDLE).catch(() => {})
  // WA Web 2026 uses metro-style globals (__d/require); wa-js's meta loader
  // attaches a few seconds after the bundle executes → poll, don't sleep once.
  const t1 = Date.now()
  while (Date.now() - t1 < timeoutMs) {
    const ok = await wc.executeJavaScript('!!(window.WPP && window.WPP.isInjected)').catch(() => false)
    if (ok) return { ok: true, injected: true }
    await wait(1000)
  }
  return { ok: false, injected: true }
}

async function isAuthenticated (view) {
  // wa-js's isAuthenticated() returns a PROMISE — await it properly.
  // Before the engine is injected, fall back to DOM signals (QR page vs app shell).
  return view.webContents.executeJavaScript(`(async () => {
    try {
      if (window.WPP && window.WPP.conn && typeof window.WPP.conn.isAuthenticated === 'function') {
        return !!(await window.WPP.conn.isAuthenticated())
      }
      const qr = document.querySelector('div[data-ref], canvas[aria-label*="Scan"]')
      const shell = document.querySelector('#side, [data-testid="chat-list"], .app-wrapper-web.two')
      return !qr && !!shell
    } catch (e) { return false }
  })()`).catch(() => false)
}

async function waitAuthenticated (view, timeoutMs = 90000, abort = null, accountId = null, job = null) {
  const t0 = Date.now()
  let lastBeat = 0
  while (Date.now() - t0 < timeoutMs) {
    if (abort && abort()) return false
    if (await isAuthenticated(view)) return true
    if (job && accountId && Date.now() - lastBeat > 10000) {
      lastBeat = Date.now()
      const a = accounts.find(x => x.id === accountId)
      emitProgress({ phase: 'accountWait', jobId: job.id, accountId, name: a ? a.name : accountId, elapsedSec: Math.round((Date.now() - t0) / 1000) })
    }
    await wait(1500)
  }
  return false
}

// Normalize an Indonesian phone number to international form (62xxx)
function normalizePhone (phone) {
  let d = String(phone || '').replace(/[^0-9]/g, '')
  if (!d) return null
  if (d.startsWith('0')) d = '62' + d.slice(1)            // 08xx -> 628xx
  else if (d.startsWith('8') && d.length <= 13) d = '62' + d
  if (d.length < 8) return null
  return d
}

// Normalize a phone number to a WhatsApp JID
function toJid (phone) {
  const d = normalizePhone(phone)
  return d ? d + '@c.us' : null
}

async function fetchContacts (view) {
  await ensureEngine(view)
  const raw = await view.webContents.executeJavaScript(`(async () => {
    try {
      const list = await window.WPP.contact.list({ onlyMyContacts: true })
      return (list || []).map(c => ({
        id: (c.id && (c.id._serialized || c.id.user)) || null,
        name: c.name || c.pushname || c.shortName || c.formattedName || '',
        isMe: !!(c.isMe)
      })).filter(c => c.id && !c.isMe)
    } catch (e) { return { __err: String(e).slice(0,200) } }
  })()`).catch(e => ({ __err: String(e).slice(0, 200) }))
  if (raw && raw.__err) return { ok: false, error: raw.__err }
  return { ok: true, contacts: raw || [] }
}

async function fetchGroups (view) {
  await ensureEngine(view)
  const raw = await view.webContents.executeJavaScript(`(async () => {
    try {
      const list = await window.WPP.group.getAllGroups()
      return (list || []).map(g => ({
        id: (g.id && (g.id._serialized || g.id.user)) || null,
        name: g.name || g.formattedTitle || ''
      })).filter(g => g.id)
    } catch (e) { return { __err: String(e).slice(0,200) } }
  })()`).catch(e => ({ __err: String(e).slice(0, 200) }))
  if (raw && raw.__err) return { ok: false, error: raw.__err }
  return { ok: true, groups: raw || [] }
}

async function fetchGroupMembers (view, groupId) {
  await ensureEngine(view)
  const raw = await view.webContents.executeJavaScript(`(async () => {
    try {
      const gid = ${JSON.stringify(groupId)}
      let meta = null
      try { const chat = await window.WPP.chat.get(gid); meta = chat && (chat.groupMetadata || chat) } catch (e) {}
      if (!meta || !meta.participants) {
        const list = await window.WPP.group.getAllGroups()
        const g = (list || []).find(x => x && x.id && (x.id._serialized === gid || x.id.user === gid.split('@')[0]))
        meta = g && (g.groupMetadata || g)
      }
      const parts = (meta && meta.participants) || []
      // LID→phone resolver: WA groups baru pakai LID (2157…@lid), nomor asli harus
      // di-resolve via lidPnCache. Coba beberapa path sesuai versi WA Web.
      const getResolver = () => {
        const cands = [
          window.WPP && window.WPP.whatsapp && window.WPP.whatsapp.functions && window.WPP.whatsapp.functions.getPhoneNumber,
          window.WPP && window.WPP.whatsapp && window.WPP.whatsapp.lidPnCache && window.WPP.whatsapp.lidPnCache.getPhoneNumber,
          window.WPP && window.WPP.util && window.WPP.util.lidPnCache && window.WPP.util.lidPnCache.getPhoneNumber
        ].filter(x => typeof x === 'function')
        return cands[0] || null
      }
      const resolvePhone = (lidId, resolver) => {
        try { if (resolver) { const pn = resolver(lidId); if (pn && pn.user) return pn } } catch (e) {}
        // fallback: contact store mungkin punya phone number ter-embed
        const c = lidId && lidId._serialized ? (lidId.contact || null) : null
        if (c && c.phone && String(c.phone).length >= 8) return { user: String(c.phone) }
        return null
      }
      return parts.map(p => {
        const pid = p.id || {}
        const isLid = pid.server === 'lid' || String(pid._serialized || '').endsWith('@lid')
        let number = ''
        if (isLid) {
          const resolver = getResolver()
          const pn = resolvePhone(pid, resolver)
          number = pn ? pn.user : (pid.user || '')
        } else {
          number = (pid._serialized || pid.user || '').split('@')[0]
        }
        return {
          number,
          lid: isLid ? (pid.user || '') : '',
          name: (p.contact && (p.contact.name || p.contact.pushname || p.contact.formattedName)) || p.displayName || '',
          isAdmin: !!(p.isAdmin || p.isSuperAdmin),
          unresolved: isLid && !number
        }
      }).filter(x => x.number)
    } catch (e) { return { __err: String(e).slice(0,200) } }
  })()`).catch(e => ({ __err: String(e).slice(0, 200) }))
  if (raw && raw.__err) return { ok: false, error: raw.__err }
  return { ok: true, members: raw || [] }
}

async function groupFromInvite (view, link) {
  await ensureEngine(view)
  const code = String(link || '').replace(/^.*chat\.whatsapp\.com\//i, '').replace(/[^A-Za-z0-9]/g, '')
  if (!code) return { ok: false, error: 'link undangan tidak valid' }
  const raw = await view.webContents.executeJavaScript(`(async () => {
    try {
      const info = await window.WPP.group.getGroupInfoFromInviteCode(${JSON.stringify(code)})
      const g = info && (info.groupMetadata || info)
      const id = g && g.id && (g.id._serialized || g.id.user)
      return { id: id || null, name: (g && (g.name || g.subject)) || '' }
    } catch (e) { return { __err: String(e).slice(0,200) } }
  })()`).catch(e => ({ __err: String(e).slice(0, 200) }))
  if (raw && raw.__err) return { ok: false, error: raw.__err }
  if (!raw || !raw.id) return { ok: false, error: 'grup tidak ketemu' }
  return { ok: true, group: raw }
}

const SEND_TIMEOUT_MS = Math.max(10000, parseInt(process.env.WA_MULTI_SEND_TIMEOUT, 10) || 60000)

function withTimeout (p, ms, errMsg) {
  return Promise.race([
    Promise.resolve(p),
    new Promise(resolve => setTimeout(() => resolve({ ok: false, error: errMsg }), ms))
  ])
}

// v2.7.4 — error engine-internal (WA Web berubah, bundle wa-js ketinggalan) bikin user
// bingung: "... is not a function" / "Cannot read properties of undefined (reading 'x')".
// Terjemahin jadi instruksi yang jelas, tapi detail aslinya TETEP disimpen buat diagnosa.
function friendlySendError (raw) {
  const s = String(raw || '')
  if (/is not a function|is not a constructor/.test(s) ||
      /Cannot read propert(y|ies) of (undefined|null)|undefined is not an object/.test(s) ||
      /prepRawMedia/.test(s)) {
    return `engine perlu update — WhatsApp Web berubah, engine lama gak nyambung. Update app di ⚙️ → Cek update. detail: ${s.slice(0, 140)}`
  }
  return s.slice(0, 200)
}

async function sendText (view, jid, text) {
  const res = await withTimeout(view.webContents.executeJavaScript(`(async () => {
    try {
      await window.WPP.chat.sendTextMessage(${JSON.stringify(jid)}, ${JSON.stringify(text)}, { createChat: true, waitForAck: false })
      return { ok: true }
    } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0,200) } }
  })()`).catch(e => ({ ok: false, error: String(e).slice(0, 200) })), SEND_TIMEOUT_MS, 'timeout: WA gak selesai kirim dalam 60 dtk')
  if (res && !res.ok && res.error) res.error = friendlySendError(res.error)
  return res || { ok: false, error: 'unknown' }
}

function buildMediaSendOptions (file, caption) {
  const image = /^image\//i.test(String(file && file.mimetype || ''))
  const requested = file && file.sendAs === 'document' ? 'document' : 'image'
  // Only images have the two explicit modes. Existing schedules/files without
  // sendAs retain the old auto-detect behavior for backward compatibility.
  const type = image ? (file.sendAs ? requested : 'auto-detect') : 'auto-detect'
  const opts = {
    createChat: true,
    waitForAck: false,
    type,
    filename: String(file && file.filename || 'file'),
    mimetype: String(file && file.mimetype || 'application/octet-stream')
  }
  if (caption) opts.caption = String(caption)
  return opts
}

async function sendFile (view, jid, file, caption) {
  const opts = buildMediaSendOptions(file, caption)
  const res = await withTimeout(view.webContents.executeJavaScript(`(async () => {
    try {
      const opts = ${JSON.stringify(opts)}
      await window.WPP.chat.sendFileMessage(${JSON.stringify(jid)}, ${JSON.stringify(file.dataUrl)}, opts)
      return { ok: true }
    } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0,200) } }
  })()`).catch(e => ({ ok: false, error: String(e).slice(0, 200) })), Math.max(SEND_TIMEOUT_MS, 120000), 'timeout: upload gak selesai dalam 120 dtk')
  if (res && !res.ok && res.error) res.error = friendlySendError(res.error)
  return res || { ok: false, error: 'unknown' }
}

const wait = (ms) => new Promise(r => setTimeout(r, ms))

// Resolve per-target placeholders. {custom} falls back to the blast-level custom
// text, so you can either give every target its own value (CSV column) or one
// value for all (the "custom" field in the UI).
function resolveMessage (template, target, fallbackCustom) {
  const custom = (target && target.custom) || fallbackCustom || ''
  return String(template || '')
    .replace(/\{nama\}/gi, (target && target.name) || '')
    .replace(/\{name\}/gi, (target && target.name) || '')
    .replace(/\{nomor\}/gi, (target && (target.phone || target.jid)) || '')
    .replace(/\{phone\}/gi, (target && (target.phone || target.jid)) || '')
    .replace(/\{custom\}/gi, custom)
    .replace(/\{kustom\}/gi, custom)
}

// ── Daily send counters (per account) ─────────────────────────
function todayKey () { return new Date().toISOString().slice(0, 10) }
function sentToday (accountId) {
  const d = todayKey()
  return history.filter(h => h.date === d && h.accountId === accountId && h.status === 'sent').length
}

// ── Blast job runner ──────────────────────────────────────────
let activeJob = null
let jobSeq = 0

function emitProgress (payload) {
  try { win.webContents.send('wa-multi:blastProgress', payload) } catch (_) {}
}

// Acquire a ready-to-send view for an account: reuse a live view if present,
// otherwise spin up a temporary one (and tear it down afterwards).
async function acquireWorker (accountId, job = null) {
  const existing = views.get(accountId)
  const temp = !existing
  const view = existing || createView(accountId)
  if (temp) { slotOf.delete(accountId); view.setBounds({ x: 0, y: 0, width: 0, height: 0 }) }
  const abort = () => !!job && (job.stopAll || (job.stopped && job.stopped.has(accountId)))
  // inject engine FIRST — wa-js loads fine on the QR page (webpack already booted),
  // and once injected we get the REAL promise-based auth signal.
  await ensureEngine(view, 45000)
  const authTimeout = Math.max(5000, parseInt(process.env.WA_MULTI_AUTH_TIMEOUT, 10) || 90000)
  const auth = await waitAuthenticated(view, authTimeout, abort, accountId, job)
  if (!auth) {
    if (temp) destroyView(accountId)
    return { ok: false, error: abort() ? 'dihentikan' : 'akun belum login / belum siap (cek QR di tab akun itu)', temp }
  }
  const eng = await ensureEngine(view, 60000)
  if (!eng.ok) {
    if (temp) destroyView(accountId)
    return { ok: false, error: 'gagal inject mesin blast', temp }
  }
  return { ok: true, view, temp }
}
function releaseWorker (accountId, temp) {
  if (temp) destroyView(accountId)
}

// Round-robin split: every target handled by exactly one account
function splitTargets (targets, accountIds) {
  const buckets = new Map(accountIds.map(id => [id, []]))
  targets.forEach((t, i) => buckets.get(accountIds[i % accountIds.length]).push(t))
  return buckets
}

async function interruptibleWait (ms, job, accountId) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (job.stopAll || job.stopped.has(accountId)) return
    await wait(500)
  }
}

async function runBlastJob (job) {
  const startedAt = Date.now()
  const accountIds = job.accounts.filter(id => accounts.some(a => a.id === id))
  if (!accountIds.length) { finishJob(job, 'failed', 'tidak ada akun terpilih'); return }
  if (!job.targets.length) { finishJob(job, 'failed', 'tidak ada target'); return }

  const buckets = job.mode === 'all'
    ? new Map(accountIds.map(id => [id, job.targets.slice()]))
    : splitTargets(job.targets, accountIds)

  emitProgress({
    phase: 'start', jobId: job.id, kind: job.kind, total: job.targets.length,
    accounts: accountIds.map(id => {
      const a = accounts.find(x => x.id === id)
      return { id, name: a ? a.name : id, total: buckets.get(id).length, sent: 0, failed: 0, status: 'nunggu' }
    })
  })

  for (const accountId of accountIds) {
    if (activeJob !== job || job.stopAll) break
    const acc = accounts.find(a => a.id === accountId)
    const accName = acc ? acc.name : accountId
    const slice = buckets.get(accountId)

    emitProgress({ phase: 'accountStart', jobId: job.id, accountId, name: accName, total: slice.length, status: 'nyalain' })

    const w = await acquireWorker(accountId, job)
    if (!w.ok) {
      emitProgress({ phase: 'accountError', jobId: job.id, accountId, name: accName, error: w.error })
      slice.forEach(t => recordHistory(job, accountId, accName, t, 'failed', w.error))
      emitProgress({ phase: 'accountDone', jobId: job.id, accountId, name: accName, sent: 0, failed: slice.length, status: 'gagal: ' + w.error })
      continue
    }
    job.currentWorker = accountId

    let sent = 0, failed = 0
    for (let i = 0; i < slice.length; i++) {
      if (activeJob !== job || job.stopAll || job.stopped.has(accountId)) break
      const t = slice[i]

      // daily cap guard — skip remaining targets if the account hit its limit
      if (prefs.dailyCap > 0 && sentToday(accountId) >= prefs.dailyCap) {
        emitProgress({ phase: 'accountError', jobId: job.id, accountId, name: accName, error: `batas harian ${prefs.dailyCap} pesan tercapai` })
        break
      }

      const jid = job.kind === 'group' ? t.jid : (t.jid || toJid(t.phone))
      const text = resolveMessage(job.message, t, job.custom)
      let res
      if (!jid) res = { ok: false, error: 'nomor tidak valid' }
      else if (job.media) res = await sendFile(w.view, jid, job.media, text)
      else res = await sendText(w.view, jid, text)

      if (res.ok) {
        sent++
        recordHistory(job, accountId, accName, t, 'sent', null)
      } else {
        failed++
        recordHistory(job, accountId, accName, t, 'failed', res.error)
      }
      emitProgress({
        phase: 'progress', jobId: job.id, accountId, name: accName,
        index: i + 1, total: slice.length, target: t.name || t.phone || t.jid, custom: t.custom || null,
        status: res.ok ? 'sent' : 'failed', error: res.error || null, sent, failed
      })

      if (i < slice.length - 1 && !job.stopAll && !job.stopped.has(accountId)) {
        await interruptibleWait(Math.max(5, job.delaySec || 30) * 1000, job, accountId)
      }
    }

    releaseWorker(accountId, w.temp)
    if (job.currentWorker === accountId) job.currentWorker = null
    emitProgress({ phase: 'accountDone', jobId: job.id, accountId, name: accName, sent, failed, status: 'selesai' })
  }

  const status = job.stopAll ? 'stopped' : 'done'
  finishJob(job, status, null, startedAt)
}

function recordHistory (job, accountId, accName, target, status, error) {
  history.push({
    date: todayKey(),
    ts: Date.now(),
    jobId: job.id,
    kind: job.kind,
    accountId,
    accountName: accName,
    target: target.name || target.phone || target.jid,
    jid: target.jid || toJid(target.phone) || null,
    custom: target.custom || null,
    status,
    error: error || null
  })
  if (history.length > 20000) history = history.slice(-15000)
  saveHistory()
}

function finishJob (job, status, error, startedAt) {
  job.status = status
  job.finishedAt = Date.now()
  job.error = error || null
  if (job.scheduleId) {
    const s = schedules.find(x => x.id === job.scheduleId)
    if (s) { s.status = status === 'done' ? 'done' : (status === 'failed' ? 'failed' : 'cancelled'); s.ranAt = Date.now(); saveSchedules(); refreshTrayMenu() }
  }
  const totalSent = history.filter(h => h.jobId === job.id && h.status === 'sent').length
  const totalFailed = history.filter(h => h.jobId === job.id && h.status === 'failed').length
  emitProgress({ phase: 'done', jobId: job.id, status, error: error || null, sent: totalSent, failed: totalFailed, elapsedMs: startedAt ? Date.now() - startedAt : null })
  notifyTray('Blast selesai', `${job.label || job.kind}: ${totalSent} terkirim, ${totalFailed} gagal`)
  if (activeJob === job) activeJob = null
}

// ── Schedule ticker ───────────────────────────────────────────
const SKIP_GRACE_MS = 5 * 60 * 1000 // if we're more than 5 min late, the laptop was off → skip
function startScheduleTicker () {
  setInterval(() => {
    const now = Date.now()
    for (const s of schedules) {
      if (s.status !== 'pending') continue
      if (s.when > now) continue
      if (now - s.when > SKIP_GRACE_MS) {
        s.status = 'skipped'
        s.note = 'laptop mati / app gak jalan pas waktunya'
        saveSchedules(); refreshTrayMenu()
        emitProgress({ phase: 'scheduleSkipped', scheduleId: s.id, label: s.label })
        continue
      }
      if (activeJob) continue // wait for the running job to finish
      s.status = 'running'
      saveSchedules(); refreshTrayMenu()
      startBlastFromSchedule(s)
    }
  }, 30000)
}

function startBlastFromSchedule (s) {
  const job = {
    id: 'job-' + (++jobSeq) + '-' + Date.now().toString(36),
    scheduleId: s.id,
    label: s.label,
    kind: s.kind,
    targets: s.targets,
    message: s.message,
    custom: s.custom || '',
    media: s.media || null,
    accounts: s.accounts,
    delaySec: s.delaySec,
    mode: s.mode,
    stopAll: false,
    stopped: new Set(),
    status: 'running'
  }
  activeJob = job
  runBlastJob(job).catch(e => finishJob(job, 'failed', String(e).slice(0, 200)))
}

// ── IPC ───────────────────────────────────────────────────────
function notifyStateChanged () {
  try { win.webContents.send('wa-multi:stateChanged') } catch (_) {}
}

// ── v2.7.0 REGION B — Server handoff (always-on) ─────────────────
// Fitur "Server": sesi WA di-handoff dari laptop ke server (tar.gz via
// HTTP POST), server pegang sesi 24/7 + blast terjadwal jalan walau laptop
// mati. Di laptop, akun yang di-server dikunci (guard) biar gak tabrakan.
// Semua operasi manual: Adam yang pencet Migrate/Tarik balik.
//
// Alur Migrate  : laptop tar partition → POST → server ekstrak → OK
// Alur Tarik    : server tar sesi → GET → laptop ekstrak → OK
// Gate          : cuma bisa kalau license.canUseServer() (owner)
// Guard         : akun yg lagi di-server gak bisa di-openAccount/di-blast
// ────────────────────────────────────────────────────────────────
const SERVER_CFG_FILE = path.join(userDataDir, 'server-config.json')
const SERVER_PART_DIR = path.join(app.getPath('userData'), 'Partitions')

const srv = {
  cfg: null,
  _pendingPull: null,
  _pullTimer: null,
  _pollTimer: null,
  _lastStateJson: ''
}

// Baca konfig server (URL + token) dari file. Reload tiap dipanggil —
// JANGAN cache hasil `null`, biar config yang ditulis setelah app start
// tetap kebaca (bug nyata: config ditulis 1 menit setelah app boot).
function serverConfig () {
  try {
    let raw = fs.readFileSync(SERVER_CFG_FILE, 'utf8')
    // tahan BOM: PowerShell 5.1 `Set-Content -Encoding UTF8` nulis EF BB BF,
    // dan JSON.parse nolak BOM → config kelihatan kosong (bug nyata 31 Okt).
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1)
    const cfg = JSON.parse(raw)
    if (!cfg || !cfg.url) return null
    srv.cfg = cfg
    return cfg
  } catch (_) { return null }
}

function isServerAccount (accountId) {
  const cfg = serverConfig()
  if (!cfg || !cfg.accounts || !Array.isArray(cfg.accounts)) return false
  return cfg.accounts.includes(accountId)
}

function canUseServer () {
  try { return !!license.canUseServer() } catch (_) { return false }
}

// Simpan flag akun mana yang lagi di-server (biar UI render badge).
function persistServerAccounts (ids) {
  const cfg = serverConfig() || { url: '', accounts: [] }
  cfg.accounts = ids
  try { fs.writeFileSync(SERVER_CFG_FILE, JSON.stringify(cfg, null, 2)) } catch (_) {}
}

async function srvGet (pathname, timeoutMs = 15000) {
  const cfg = serverConfig()
  if (!cfg) return { ok: false, error: 'server belum dikonfigurasi' }
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(cfg.url + pathname, { signal: ctl.signal })
    return await r.json().catch(() => ({ ok: false, error: 'respon bukan JSON' }))
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout ' + timeoutMs + 'ms' : e.message }
  } finally { clearTimeout(t) }
}

async function srvPost (pathname, body, timeoutMs = 15000) {
  const cfg = serverConfig()
  if (!cfg) return { ok: false, error: 'server belum dikonfigurasi' }
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(cfg.url + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal
    })
    return await r.json().catch(() => ({ ok: false, error: 'respon bukan JSON' }))
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout ' + timeoutMs + 'ms' : e.message }
  } finally { clearTimeout(t) }
}

// ── Guard: cegah buka/blast akun yang lagi di-server ──────────
function assertServerSafe (accountId, action) {
  if (isServerAccount(accountId)) {
    return { ok: false, error: `Akun "${accountId}" lagi di server. ${action} dulu dari panel Server.` }
  }
  return { ok: true }
}

// ── Migrate: laptop → server ──────────────────────────────────
// 1. tar partition (pakai tar CLI bawaan Windows — lebih hemat daripada zip,
//    dan tar.gz streaming = gak makan RAM)
// 2. POST ke server /migrate (raw body = gzip tar)
// 3. server ekstrak ke Partitions/wa-<id> + kasih tahu kalo sukses
// 4. catat akun sebagai "di server" → UI badge + guard nyala
async function migrateAccount (accountId) {
  if (!canUseServer()) return { ok: false, error: 'Paket lisensi lu gak punya fitur Server.' }
  const cfg = serverConfig()
  if (!cfg) return { ok: false, error: 'Server belum dikonfigurasi. Buka Settings → Server.' }
  if (isServerAccount(accountId)) return { ok: false, error: 'Akun ini udah di server.' }
  const account = accounts.find(a => a.id === accountId)
  if (!account) return { ok: false, error: 'Akun gak ditemukan.' }
  const partDir = path.join(SERVER_PART_DIR, 'wa-' + accountId)
  if (!fs.existsSync(partDir)) return { ok: false, error: 'Folder sesi laptop gak ketemu: ' + partDir }

  // tutup view dulu biar file gak ke-lock
  if (views.has(accountId)) destroyView(accountId)

  // tunggu Chromium benar-benar lepas handle file (SharedStorage/Cookies sering
  // kelamaan). Poll sampai folder bisa di-rename singkat, maks 15 detik.
  await new Promise(resolve => {
    let tries = 0
    const probe = () => {
      tries++
      try {
        const probePath = partDir + '.lockprobe'
        fs.renameSync(partDir, probePath)
        fs.renameSync(probePath, partDir)
        return resolve(true)
      } catch (_) {
        if (tries > 30) return resolve(false)
        setTimeout(probe, 500)
      }
    }
    setTimeout(probe, 800)
  })

  // staging lewat robocopy di Windows: /R:0 /W:0 = jangan retry file yang
  // ke-lock (lewatin aja), exclude cache. Di Linux pakai tar --exclude.
  const stageDir = path.join(TMP_DIR, 'stage-' + accountId)
  const tarPath = path.join(TMP_DIR, 'wa-' + accountId + '.tar.gz')
  try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
  fs.mkdirSync(stageDir, { recursive: true })
  const { execFileSync } = require('child_process')
  const CACHES = ['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'ShaderCache', 'GrShaderCache']
  try {
    if (process.platform === 'win32') {
      const args = [partDir, path.join(stageDir, 'wa-' + accountId), '/E', '/R:0', '/W:0', '/NFL', '/NDL', '/NJH', '/NJS', '/NP']
      for (const c of CACHES) { args.push('/XD', c) }
      let rc = 0
      try { execFileSync('robocopy', args, { stdio: 'pipe' }) } catch (e) { rc = e.status == null ? 1 : e.status }
      // robocopy: 0-7 = sukses (1 = ada file ke-copy, 2 = extra, 3 = 1+2, dst)
      if (rc > 7) throw new Error('robocopy exit ' + rc)
    } else {
      const args = ['-cf', tarPath, '-C', SERVER_PART_DIR]
      for (const c of CACHES) { args.push('--exclude=' + c) }
      args.push('wa-' + accountId)
      execFileSync('tar', args, { stdio: 'pipe' })
    }
  } catch (e) {
    try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
    return { ok: false, error: 'Gagal salin sesi: ' + (e.message || e) }
  }
  // Windows: bikin tar dari stage
  if (process.platform === 'win32') {
    try {
      execFileSync('tar', ['-czf', tarPath, '-C', stageDir, 'wa-' + accountId], { stdio: 'pipe' })
    } catch (e) {
      try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
      return { ok: false, error: 'Gagal bikin arsip: ' + (e.message || e) }
    }
    try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
  }
  if (!fs.existsSync(tarPath)) return { ok: false, error: 'Arsip gak kebentuk.' }
  const stat = fs.statSync(tarPath)
  if (stat.size < 100000) { safeUnlink(tarPath); return { ok: false, error: 'Hasil arsip terlalu kecil (' + stat.size + ' B) — batal.' } }

  const upRes = await new Promise((resolve) => {
    const http = require('http')
    const https = require('https')
    const mod = cfg.url.startsWith('https') ? https : http
    const u = new URL(cfg.url + '/migrate')
    const headers = { 'Content-Type': 'application/gzip', 'Content-Length': stat.size, 'X-Account-Id': accountId, 'X-Filename': 'wa-' + accountId + '.tar.gz' }
    if (cfg.token) headers['X-Auth-Token'] = cfg.token
    const req = mod.request(u, { method: 'POST', headers }, (res) => {
      let d = ''
      res.on('data', c => d += c)
      res.on('end', () => { try { resolve({ ok: true, code: res.statusCode, body: JSON.parse(d) }) } catch (_) { resolve({ ok: true, code: res.statusCode, body: d }) } })
    })
    req.on('error', e => resolve({ ok: false, error: e.message }))
    req.setTimeout(120000, () => { req.destroy(); resolve({ ok: false, error: 'timeout 120s' }) })
    fs.createReadStream(tarPath).pipe(req)
  })
  safeUnlink(tarPath)
  if (!upRes.ok) return { ok: false, error: 'Kirim gagal: ' + (upRes.error || '') }
  if (upRes.code !== 200) return { ok: false, error: 'Server tolak: ' + (upRes.body && upRes.body.error || upRes.body || upRes.code) }
  // v2.7.0 — lepas pin akun ini di laptop. Kalau nggak, boot berikutnya bakal
  // nyoba restore pin → buka sesi yang udah di server (walau udah ke-guard, mending bersih).
  let unpinned = false
  if (prefs.pinnedId === accountId) { prefs.pinnedId = null; unpinned = true }
  if (prefs.pin2Id === accountId) { prefs.pin2Id = null; unpinned = true }
  if (unpinned) { savePrefs(); try { layoutViews() } catch (_) {} }
  persistServerAccounts([...(serverConfig().accounts || []), accountId])
  notifyStateChanged()
  return { ok: true, size: stat.size, unpinned }
}

// ── Tarik balik: server → laptop ──────────────────────────────
// Hapus file dengan aman — Windows Defender sering nge-lock file yang baru
// ditulis (.tar.gz), jadi unlinkSync bisa EPERM/EBUSY. Retry + jangan pernah
// biarkan error-nya naik ke atas (dulu bikin uncaught → app crash).
function safeUnlink (p) {
  for (let i = 0; i < 5; i++) {
    try { fs.unlinkSync(p); return true } catch (e) {
      if (e.code === 'ENOENT') return true
      try { require('child_process').execFileSync('cmd', ['/c', 'del', '/f', '/q', p], { stdio: 'pipe' }) ; return true } catch (_) {}
      try { require('child_process').execFileSync('sleep', ['0.4'], { stdio: 'pipe' }) } catch (_) {}
      const t = Date.now(); while (Date.now() - t < 350) {}
    }
  }
  return false
}

async function pullAccount (accountId) {
  if (!canUseServer()) return { ok: false, error: 'Paket lisensi lu gak punya fitur Server.' }
  if (!isServerAccount(accountId)) return { ok: false, error: 'Akun ini gak ada di server.' }
  const cfg = serverConfig()
  if (!cfg) return { ok: false, error: 'Server belum dikonfigurasi.' }
  if (views.has(accountId)) destroyView(accountId)
  const tarPath = path.join(TMP_DIR, 'wa-' + accountId + '-pull.tar.gz')
  safeUnlink(tarPath)
  const downRes = await new Promise((resolve) => {
    const http = require('http')
    const https = require('https')
    const mod = cfg.url.startsWith('https') ? https : http
    const u = new URL(cfg.url + '/pull/' + accountId)
    const headers = {}
    if (cfg.token) headers['X-Auth-Token'] = cfg.token
    const req = mod.get(u, { headers }, (res) => {
      if (res.statusCode !== 200) {
        let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ ok: false, code: res.statusCode, body: d }))
        return
      }
      const out = fs.createWriteStream(tarPath)
      let settled = false
      const done = (v) => { if (!settled) { settled = true; resolve(v) } }
      res.on('error', e => done({ ok: false, error: 'stream baca: ' + e.message }))
      out.on('error', e => done({ ok: false, error: 'tulis file: ' + e.message }))
      // JANGAN statSync di sini — file .tar.gz yang baru ditulis bisa dikunci
      // Defender (EPERM), dan error di event handler = uncaught → app crash.
      out.on('finish', () => done({ ok: true, code: 200, size: out.bytesWritten || 0 }))
      res.pipe(out)
    })
    req.on('error', e => resolve({ ok: false, error: e.message }))
    req.setTimeout(120000, () => { req.destroy(); resolve({ ok: false, error: 'timeout 120s' }) })
  })
  if (!downRes.ok) { safeUnlink(tarPath); return { ok: false, error: 'Download gagal: ' + (downRes.error || downRes.body || downRes.code) } }
  if (downRes.size < 100000) { safeUnlink(tarPath); return { ok: false, error: 'Arsip dari server terlalu kecil (' + downRes.size + ' B) — batal.' } }
  const partDir = path.join(SERVER_PART_DIR, 'wa-' + accountId)
  try { fs.rmSync(partDir, { recursive: true, force: true }) } catch (_) {}
  fs.mkdirSync(SERVER_PART_DIR, { recursive: true })
  // arsip dari server berisi folder "wa-<id>" di root → ekstrak ke PARENT,
  // bukan ke partDir (kalau ke partDir hasilnya jadi partDir/wa-<id>/... = dobel)
  try {
    const { execFileSync } = require('child_process')
    const stageDir = path.join(TMP_DIR, 'unstage-' + accountId)
    try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
    fs.mkdirSync(stageDir, { recursive: true })
    execFileSync('tar', ['-xzf', tarPath, '-C', stageDir], { stdio: 'pipe' })
    const inner = path.join(stageDir, 'wa-' + accountId)
    const src = fs.existsSync(inner) ? inner : stageDir
    if (fs.existsSync(partDir)) fs.rmSync(partDir, { recursive: true, force: true })
    fs.renameSync(src, partDir)
    fs.rmSync(stageDir, { recursive: true, force: true })
  } catch (e) {
    safeUnlink(tarPath)
    return { ok: false, error: 'Gagal ekstrak sesi: ' + (e.message || e) }
  }
  safeUnlink(tarPath)
  persistServerAccounts((serverConfig().accounts || []).filter(id => id !== accountId))
  notifyStateChanged()
  return { ok: true, size: downRes.size }
}

// ── Status server (dipakai UI buat badge + panel) ─────────────
async function serverStatus () {
  const cfg = serverConfig()
  if (!cfg) return { configured: false }
  const health = await srvGet('/health', 8000).catch(() => ({ ok: false, error: 'server gak nyambung' }))
  const authed = !!(health && health.authed)
  return {
    configured: true,
    reachable: !!(health && health.ok),
    authed,
    account: (health && health.account) || null,
    sentToday: (health && health.sentToday) || 0,
    cap: (health && health.cap) || 0,
    job: (health && health.job) || null,
    history: (health && health.history) || [],
    serverAccounts: cfg.accounts || []
  }
}

// Poll status server tiap 10 detik (buat badge live di tab).
function startServerPoll () {
  if (srv._pollTimer) return
  srv._pollTimer = setInterval(async () => {
    try {
      const st = await serverStatus()
      const json = JSON.stringify(st)
      if (json !== srv._lastStateJson) {
        srv._lastStateJson = json
        notifyStateChanged()
      }
    } catch (_) {}
  }, 10000)
}
function stopServerPoll () { if (srv._pollTimer) { clearInterval(srv._pollTimer); srv._pollTimer = null } }

// ── END REGION B ──────────────────────────────────────────────

ipcMain.handle('wa-multi:getState', () => ({
  license: (() => { const s = license.status(); s.canUseServer = license.canUseServer(); return s })(),
  server: (() => {
    // v2.7.0 — status server buat badge/panel. Sync ringan: cuma baca file + cache.
    const cfg = serverConfig()
    return cfg ? { configured: true, serverAccounts: cfg.accounts || [], url: cfg.url || null, live: srv._lastStateJson ? JSON.parse(srv._lastStateJson) : null } : { configured: false, serverAccounts: [] }
  })(),
  accounts: accounts.map(a => ({
    id: a.id, name: a.name, color: a.color || null,
    lastOpened: a.lastOpened || null,
    personal: !!a.personal,
    isPinned: prefs.pinnedId === a.id,
    slot: slotOf.get(a.id) || null,
    alive: views.has(a.id),
    onServer: isServerAccount(a.id),
    sentToday: sentToday(a.id)
  })),
  pinnedId: prefs.pinnedId,
  pin2Id: prefs.pin2Id || null,
  tabMode: prefs.tabMode,
  layoutMode: prefs.layoutMode,
  activeAccountId,
  dailyCap: prefs.dailyCap,
  theme: prefs.theme,
  // v2.6.1 — the settings dialog reads these back, so it must reflect the SAVED
  // prefs (not defaults). Without this the dialog always rendered empty and
  // "Simpan" looked like it did nothing.
  initials: Object.assign({}, prefs.initial || {}, { on: !!(prefs.initial && prefs.initial.enabled) }),
  appVersion: (() => { try { return app.getVersion() } catch (e) { return '' } })(),
  schedules: schedules.map(s => ({
    id: s.id, label: s.label, kind: s.kind, when: s.when, status: s.status,
    accountIds: s.accounts, targetCount: s.targets.length, note: s.note || null
  })),
  blasting: !!activeJob,
  history: history.slice(-50).reverse()
}))

ipcMain.handle('wa-multi:addAccount', (e, name) => {
  const maxAcc = license.maxWaAccounts()
  if (accounts.length >= maxAcc) {
    return { ok: false, license: true, error: maxAcc === 1
      ? 'versi trial cuma bisa 1 akun WA — aktifin lisensi buat nambah akun'
      : `paket lisensi lu max ${maxAcc} akun WA — upgrade ke penjual kalo mau nambah` }
  }
  const id = 'acc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const palette = ['#25d366', '#34b7f1', '#f15f6d', '#f2a33c', '#a78bfa', '#2dd4bf']
  const color = palette[accounts.length % palette.length]
  accounts.push({ id, name: String(name || ('Akun ' + (accounts.length + 1))).trim(), color, personal: false })
  saveAccounts()
  notifyStateChanged()
  return { ok: true, id }
})

ipcMain.handle('wa-multi:renameAccount', (e, { id, name }) => {
  const a = accounts.find(x => x.id === id)
  if (a && name) { a.name = String(name).trim(); saveAccounts(); notifyStateChanged() }
  return { ok: true }
})

ipcMain.handle('wa-multi:removeAccount', (e, id) => {
  destroyView(id)
  accounts = accounts.filter(a => a.id !== id)
  if (prefs.pinnedId === id) prefs.pinnedId = null
  if (prefs.pin2Id === id) { prefs.pin2Id = null; slotOf.delete(id) }
  saveAccounts(); savePrefs()
  try { fs.rmSync(path.join(SESSIONS_DIR, id), { recursive: true, force: true }) } catch (_) {}
  try { fs.rmSync(path.join(app.getPath('userData'), 'Partitions', 'wa-' + id), { recursive: true, force: true }) } catch (_) {}
  notifyStateChanged()
  return { ok: true }
})

ipcMain.handle('wa-multi:openAccount', (e, id) => openAccount(id))
ipcMain.handle('wa-multi:parkAccount', (e, id) => parkAccount(id))

// ── v2.7.0 IPC — Server handoff ────────────────────────────────
ipcMain.handle('wa-multi:serverConfig', async () => {
  const cfg = serverConfig()
  return cfg ? { ok: true, url: cfg.url, token: !!(cfg.token), accounts: cfg.accounts || [] } : { ok: false, configured: false }
})
ipcMain.handle('wa-multi:serverSetConfig', async (_e, { url, token }) => {
  if (!canUseServer()) return { ok: false, error: 'Paket lisensi lu gak punya fitur Server.' }
  const clean = String(url || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//.test(clean)) return { ok: false, error: 'URL server harus mulai http(s)://' }
  const cfg = serverConfig() || { url: '', token: '', accounts: [] }
  cfg.url = clean
  if (typeof token === 'string') cfg.token = token
  srv.cfg = cfg
  try { fs.writeFileSync(SERVER_CFG_FILE, JSON.stringify(cfg, null, 2)) } catch (e) { return { ok: false, error: 'gagal simpan config: ' + e.message } }
  startServerPoll()
  notifyStateChanged()
  return { ok: true }
})
ipcMain.handle('wa-multi:serverStatus', async () => await serverStatus())
ipcMain.handle('wa-multi:serverMigrate', async (_e, accountId) => await migrateAccount(accountId))
ipcMain.handle('wa-multi:serverPull', async (_e, accountId) => await pullAccount(accountId))
// ── END v2.7.0 IPC ─────────────────────────────────────────────

// Pin = the account stays ALIVE in the background (max 2: personal slot a +
// second pin slot b). Pinning the account that already holds the target slot
// is a no-op. Un-pin frees its slot (parks it).
ipcMain.handle('wa-multi:setPinned', (e, arg) => {
  const { id, on } = typeof arg === 'string' ? { id: arg, on: true } : (arg || {})
  const a = accounts.find(x => x.id === id)
  if (!a) return { ok: false, error: 'akun tidak ada' }
  const isPersonal = prefs.pinnedId === id
  const isPin2 = prefs.pin2Id === id

  if (on === false) {
    // unpin
    if (isPersonal) {
      prefs.pinnedId = null
    } else if (isPin2) {
      prefs.pin2Id = null
      slotOf.delete(id)
      destroyView(id)
      if (activeAccountId === id) {
        activeAccountId = views.size ? [...views.keys()][0] : null
        if (activeAccountId) bringToFront(activeAccountId)
      }
    } else {
      return { ok: false, error: 'akun ini gak ke-pin' }
    }
    savePrefs(); layoutViews(); notifyStateChanged()
    return { ok: true }
  }

  // pin ON
  if (isPersonal) return { ok: true } // already the personal pin
  if (isPin2) return { ok: true }    // already the second pin
  if (!prefs.pinnedId) {
    prefs.pinnedId = id
    savePrefs()
    showInSlot(id, 'a')
    notifyStateChanged()
    return { ok: true }
  }
  if (!prefs.pin2Id) {
    prefs.pin2Id = id
    savePrefs()
    showInSlot(id, 'b')
    notifyStateChanged()
    return { ok: true }
  }
  return { ok: false, error: 'maksimal 2 pin — lepas salah satu pin dulu (klik kanan tab → lepas pin)' }
})

// v2.6.5 — personal flag: TIDAK sama dengan pin. Pin = akun tetap hidup di background.
// Personal = tag inisial gak boleh kepasang di nomor ini (Adam: "khusus nomor pribadi,
// bukan nomor yang di pin"). Instant effect: kalau engine udah kepasang di view itu
// (misal view kebuka duluan baru di-tandai), langsung matiin via setCfg({enabled:false}).
ipcMain.handle('wa-multi:setPersonal', async (_e, arg) => {
  const { id, on } = typeof arg === 'string' ? { id: arg, on: true } : (arg || {})
  const a = accounts.find(x => x.id === id)
  if (!a) return { ok: false, error: 'akun tidak ada' }
  a.personal = on !== false
  saveAccounts()
  // Kalau view-nya lagi hidup, terapkan effect seketika: pribadi -> matiin engine,
  // bukan pribadi -> biarkan loop ensureInitialEngine pasang engine lagi (7 detik berikutnya).
  const v = mapGet(id)
  if (v && v.webContents && !v.webContents.isDestroyed()) {
    try {
      if (a.personal) {
        await v.webContents.executeJavaScript('if(window.__WA_MULTI_INITIAL_ENGINE__){window.__WA_MULTI_INITIAL_ENGINE__.setCfg({enabled:false});true}else{false}').catch(() => false)
      }
    } catch (e) {}
  }
  notifyStateChanged()
  return { ok: true, personal: !!a.personal }
})

ipcMain.handle('wa-multi:setTabMode', (e, mode) => {
  prefs.tabMode = mode === 'solo' ? 'solo' : 'dual'
  savePrefs()
  if (prefs.tabMode === 'solo') {
    // park everything except pinned accounts (personal + pin2)
    for (const id of [...views.keys()]) {
      if (id !== prefs.pinnedId && id !== prefs.pin2Id) destroyView(id)
    }
    if (!activeAccountId && prefs.pinnedId && views.has(prefs.pinnedId)) activeAccountId = prefs.pinnedId
  }
  layoutViews()
  if (activeAccountId) bringToFront(activeAccountId)
  notifyStateChanged()
  return { ok: true, tabMode: prefs.tabMode }
})

// ── licensing IPC ─────────────────────────────────────────────
ipcMain.handle('wa-multi:licenseInfo', () => license.status())

// ── v2.6.0 IPC: chat initials + auto-update ─────────────────────
ipcMain.handle('wa-multi:setInitials', async (_e, cfg) => {
  try {
    const c = cfg || {}
    // Accept BOTH `enabled` and `on` — the UI historically sent `on` while this
    // handler only read `enabled`, so !!undefined = false and the toggle never
    // actually saved (Adam's "pengaturannya ga bisa disimpan").
    const prev = prefs.initial || {}
    const enabled = (c.enabled === undefined && c.on === undefined)
      ? !!prev.enabled
      : !!(c.enabled !== undefined ? c.enabled : c.on)
    prefs.initial = Object.assign({ enabled: false, code: '', name: '', append: true, skipGroups: true, showBadge: true }, prev, {
      enabled,
      // Verbatim — the user decides the format ('/DM', 'DM', '-Dhimas').
      code: String(c.code == null ? prev.code || '' : c.code).trim().slice(0, 12),
      name: String(c.name == null ? prev.name || '' : c.name).slice(0, 24)
    })
    if (c.skipGroups !== undefined) prefs.initial.skipGroups = !!c.skipGroups
    persistPrefs()
    await pushInitialConfig()
    notifyStateChanged()
    return { ok: true, initial: prefs.initial }
  } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
})

ipcMain.handle('wa-multi:initialStatus', async () => {
  // v2.6.2 — lets the settings dialog show whether the engine is ACTUALLY armed on a
  // live WhatsApp view. Without this Adam had no way to tell "saved but not running"
  // from "running", which is what made the v2.6.1 bug so hard to see from his side.
  try {
    const cfg = prefs.initial || {}
    const out = { ok: true, enabled: !!cfg.enabled, code: cfg.code || '', views: [], armed: 0, total: 0, personalSkipped: 0, reason: '' }
    const liveViews = waAllViews()
    // v2.6.5 — akun pribadi gak dihitung di 'total' & 'armed': tag emang sengaja gak
    // dipasang di sana, jadi laporan harus jujur (jangan tampak sebagai "error").
    const usable = liveViews.filter(v => !isPersonalView(v))
    out.total = usable.length
    out.personalSkipped = liveViews.length - usable.length
    if (!cfg.enabled) out.reason = 'inisial mati'
    else if (!liveViews.length) out.reason = 'belum ada akun WA yang kebuka'
    else if (!usable.length) out.reason = 'semua akun ditandai pribadi — tag gak dipasang di mana pun'
    for (const v of usable) {
      let s = null
      try {
        s = await v.webContents.executeJavaScript(`(function(){try{
          var E = window.__WA_MULTI_INITIAL_ENGINE__
          if (!E) return { armed:false, reason:'engine belum kepasang' }
          var g = E.get() || {}
          var p = (E.probe && E.probe()) || {}
          return { armed:true, enabled:!!g.enabled, code:g.code||'', appended:g.appended||0, method:g.method||'', hasComposer:!!p.hasComposer, hasEditor:!!p.hasEditor }
        }catch(e){return { armed:false, reason:String(e&&e.message||e)}}})()`)
      } catch (e) { s = { armed: false, reason: String((e && e.message) || e) } }
      out.views.push(s)
      if (s && s.armed && s.enabled) out.armed++
    }
    if (cfg.enabled && usable.length && out.armed === 0) out.reason = 'engine belum nyala di halaman WA'
    return out
  } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
})

ipcMain.handle('wa-multi:appVersion', () => {
  try { return { ok: true, version: app.getVersion(), name: app.getName() } } catch (e) { return { ok: false, version: '' } }
})

ipcMain.handle('wa-multi:updateCheck', async (_e, manual) => {
  const r = await updaterCheck(!!manual)
  return r
})

// Only ever called when the user clicks "Update sekarang" in the dialog.
ipcMain.handle('wa-multi:updateInstall', async () => {
  return updaterDownloadAndInstall()
})
// ── END v2.6.0 IPC ─────────────────────────────────────────────

ipcMain.handle('wa-multi:activateLicense', async (e, key) => {
  const r = await license.activate(key)
  // v2.6.5 — lisensi naik tier bisa nambah kuota akun; gak ada yang perlu diparkir,
  // tapi enforce tetap dipanggil biar state konsisten.
  try { enforceLicenseViews() } catch (_) {}
  notifyStateChanged()
  // kick an immediate heartbeat-able state refresh on success
  return r
}) 
ipcMain.handle('wa-multi:deactivateLicense', async () => {
  const r = await license.deactivate()
  // v2.6.5 — FIX bug Adam: lepas lisensi dulu bikin 3 WA tetap nyala (limit cuma
  // dicek di addAccount). Sekarang view yang kelebihan langsung diparkir.
  let enforced = null
  try { enforced = enforceLicenseViews() } catch (_) {}
  notifyStateChanged()
  return Object.assign({}, r, { enforced })
})

ipcMain.handle('wa-multi:setTheme', (e, theme) => {
  prefs.theme = theme === 'light' ? 'light' : 'dark'
  savePrefs()
  nativeTheme.themeSource = prefs.theme
  notifyStateChanged()
  return { ok: true, theme: prefs.theme }
})

ipcMain.handle('wa-multi:setDailyCap', (e, cap) => {
  prefs.dailyCap = Math.max(0, Number(cap) || 0)
  savePrefs(); notifyStateChanged()
  return { ok: true, dailyCap: prefs.dailyCap }
})

ipcMain.handle('wa-multi:setLayoutMode', (e, mode) => {
  prefs.layoutMode = mode === 'split' ? 'split' : 'full'
  savePrefs()
  layoutViews()
  if (prefs.layoutMode === 'full' && activeAccountId) bringToFront(activeAccountId)
  notifyStateChanged()
  return { ok: true, layoutMode: prefs.layoutMode }
})

ipcMain.handle('wa-multi:activateAccount', (e, id) => {
  // v2.7.0 — akun yang di-server gak boleh diaktifin di laptop
  if (isServerAccount(id)) return { ok: false, server: true, error: 'akun ini lagi di server' }
  if (!views.has(id)) return { ok: false, error: 'tab belum nyala' }
  activeAccountId = id
  bringToFront(id)
  notifyStateChanged()
  return { ok: true }
})

ipcMain.handle('wa-multi:setUITop', (e, top) => {
  uiTop = Number(top) || 88
  layoutViews()
  return { ok: true }
})

ipcMain.handle('wa-multi:setOverlayOpen', (e, open) => {
  overlayOpen = !!open
  layoutViews()
  return { ok: true }
})

// ── file pickers (CSV contacts + media) ───────────────────────
ipcMain.handle('wa-multi:pickCsv', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Pilih file kontak (CSV)',
    filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }],
    properties: ['openFile']
  })
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true }
  const file = res.filePaths[0]
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { return { ok: false, error: 'gagal baca file' } }
  const rows = parseCsv(text)
  if (!rows.length) return { ok: false, error: 'file kosong / format gak kebaca' }
  return { ok: true, file: path.basename(file), rows, headers: Object.keys(rows[0]) }
})

ipcMain.handle('wa-multi:pickMedia', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Pilih gambar / file',
    filters: [{ name: 'Gambar & Dokumen', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'pdf', 'mp4', 'docx', 'xlsx'] }],
    properties: ['openFile']
  })
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true }
  const file = res.filePaths[0]
  const buf = fs.readFileSync(file)
  const ext = path.extname(file).slice(1).toLowerCase()
  const mime = MIME[ext] || 'application/octet-stream'
  return {
    ok: true,
    media: {
      filename: path.basename(file),
      mimetype: mime,
      size: buf.length,
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`
    }
  }
})

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', mp4: 'video/mp4', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

// Minimal robust CSV parser (handles quotes, commas, semicolons, CRLF)
function parseCsv (text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim())
  if (!lines.length) return []
  const delim = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ','
  const splitLine = (line) => {
    const out = []; let cur = ''; let q = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
        else if (ch === '"') q = false
        else cur += ch
      } else if (ch === '"') q = true
      else if (ch === delim) { out.push(cur.trim()); cur = '' }
      else cur += ch
    }
    out.push(cur.trim())
    return out
  }
  const header = splitLine(lines[0]).map(h => h.toLowerCase())
  const hasHeader = header.some(h => /nama|name|phone|nomor|no_?hp|telepon|whatsapp|wa/.test(h))
  const idxPhone = hasHeader ? header.findIndex(h => /phone|nomor|no_?hp|telepon|whatsapp|wa|hp/.test(h)) : -1
  const idxName = hasHeader ? header.findIndex(h => /nama|name|kreator|creator/.test(h)) : -1
  // {custom} column: anything the sender wants to inject per target
  // (link affiliate, kode voucher, catatan pribadi, dst.)
  const idxCustom = hasHeader ? header.findIndex(h => /custom|kustom|catatan|note|pesan|link|aff|voucher|kode/.test(h)) : -1
  const body = hasHeader ? lines.slice(1) : lines
  const rows = []
  for (const line of body) {
    const cells = splitLine(line)
    let phone = idxPhone >= 0 ? cells[idxPhone] : cells.find(c => /[0-9]{8,}/.test(c.replace(/[^0-9]/g, '')))
    let name = idxName >= 0 ? cells[idxName] : (cells.find(c => c !== phone) || '')
    if (!phone) continue
    const digits = normalizePhone(phone)
    if (!digits) continue
    const custom = idxCustom >= 0 ? String(cells[idxCustom] || '').trim() : ''
    rows.push({ name: String(name || '').trim() || digits, phone: digits, custom })
  }
  return rows
}

ipcMain.handle('wa-multi:fetchContacts', async (e, accountId) => {
  const w = await getFetchView(accountId)
  if (!w.ok) return w
  const r = await fetchContacts(w.view)
  releaseWorker(accountId, w.temp)
  return r
})

ipcMain.handle('wa-multi:fetchGroups', async (e, accountId) => {
  const w = await getFetchView(accountId)
  if (!w.ok) return w
  const r = await fetchGroups(w.view)
  releaseWorker(accountId, w.temp)
  return r
})

ipcMain.handle('wa-multi:fetchGroupMembers', async (e, { accountId, groupId }) => {
  const w = await getFetchView(accountId)
  if (!w.ok) return w
  const r = await fetchGroupMembers(w.view, groupId)
  releaseWorker(accountId, w.temp)
  return r
})

ipcMain.handle('wa-multi:groupFromInvite', async (e, { accountId, link }) => {
  const w = await getFetchView(accountId)
  if (!w.ok) return w
  const r = await groupFromInvite(w.view, link)
  releaseWorker(accountId, w.temp)
  return r
})

// For contact/group fetching we only need an injected page — the account can
// even be mid-login. No auth wait, so it never blocks; 10-min safety timeout.
async function getFetchView (accountId) {
  const existing = views.get(accountId)
  const temp = !existing
  const view = existing || createView(accountId)
  if (temp) { slotOf.delete(accountId); view.setBounds({ x: 0, y: 0, width: 0, height: 0 }) }
  const eng = await withTimeout(ensureEngine(view, 45000), 120000, 'injeksi mesin lama, coba lagi')
  if (!eng || !eng.ok) {
    if (temp) destroyView(accountId)
    return { ok: false, error: (eng && eng.error) || 'gagal inject mesin blast' }
  }
  return { ok: true, view, temp }
}

// ── blast start / stop ────────────────────────────────────────
ipcMain.handle('wa-multi:startBlast', async (e, cfg) => {
  if (!license.canBlast()) return { ok: false, license: true, error: 'fitur blast khusus lisensi Pro — aktifin key dulu (menu 🔑 Lisensi)' }
  if (activeJob) return { ok: false, error: 'masih ada blast yang jalan' }
  const targets = (cfg.targets || []).map(t => ({
    jid: t.jid || null,
    phone: t.phone || null,
    name: t.name || t.phone || t.jid || '',
    custom: t.custom || ''
  })).filter(t => t.jid || t.phone)
  if (!targets.length) return { ok: false, error: 'target kosong' }
  if (!cfg.accounts || !cfg.accounts.length) return { ok: false, error: 'pilih minimal 1 akun' }
  if (!cfg.message && !cfg.media) return { ok: false, error: 'pesan / media kosong' }
  // v2.7.0 — guard: akun yang lagi di server gak boleh dipakai blast dari laptop.
  const serverBlocked = (cfg.accounts || []).filter(id => isServerAccount(id))
  if (serverBlocked.length) return { ok: false, error: `Akun ${serverBlocked.join(', ')} lagi di server — tarik balik dulu kalau mau blast dari laptop.` }

  const job = {
    id: 'job-' + (++jobSeq) + '-' + Date.now().toString(36),
    label: cfg.label || (cfg.kind === 'group' ? 'Blast Grup' : 'Blast Personal'),
    kind: cfg.kind === 'group' ? 'group' : 'personal',
    targets,
    message: String(cfg.message || ''),
    custom: String(cfg.custom || ''),
    media: cfg.media || null,
    accounts: cfg.accounts,
    delaySec: Math.max(5, Number(cfg.delaySec) || 30),
    mode: cfg.mode === 'all' ? 'all' : 'split',
    stopAll: false,
    stopped: new Set(),
    status: 'running'
  }
  activeJob = job
  runBlastJob(job).catch(e => finishJob(job, 'failed', String(e).slice(0, 200)))
  return { ok: true, jobId: job.id }
})

ipcMain.handle('wa-multi:stopBlast', (e, accountId) => {
  if (!activeJob) return { ok: false, error: 'gak ada blast jalan' }
  if (accountId) activeJob.stopped.add(accountId)
  else activeJob.stopAll = true
  return { ok: true }
})

// ── schedules ─────────────────────────────────────────────────
ipcMain.handle('wa-multi:addSchedule', (e, cfg) => {
  if (!license.canBlast()) return { ok: false, license: true, error: 'fitur blast khusus lisensi Pro — aktifin key dulu (menu 🔑 Lisensi)' }
  if (!license.canSchedule()) return { ok: false, license: true, error: 'paket lisensi lu gak termasuk fitur jadwal — upgrade ke penjual' }
  const when = Number(cfg.when)
  if (!when || when < Date.now() - 60000) return { ok: false, error: 'waktu jadwal tidak valid' }
  const s = {
    id: 'sch-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    label: cfg.label || (cfg.kind === 'group' ? 'Blast Grup' : 'Blast Personal'),
    kind: cfg.kind === 'group' ? 'group' : 'personal',
    when,
    targets: (cfg.targets || []).map(t => ({ jid: t.jid || null, phone: t.phone || null, name: t.name || t.phone || t.jid || '', custom: t.custom || '' })).filter(t => t.jid || t.phone),
    message: String(cfg.message || ''),
    custom: String(cfg.custom || ''),
    media: cfg.media || null,
    accounts: cfg.accounts || [],
    delaySec: Math.max(5, Number(cfg.delaySec) || 30),
    mode: cfg.mode === 'all' ? 'all' : 'split',
    status: 'pending',
    createdAt: Date.now()
  }
  if (!s.targets.length) return { ok: false, error: 'target kosong' }
  if (!s.accounts.length) return { ok: false, error: 'pilih minimal 1 akun' }
  schedules.push(s)
  saveSchedules(); refreshTrayMenu(); notifyStateChanged()
  return { ok: true, id: s.id }
})

ipcMain.handle('wa-multi:cancelSchedule', (e, id) => {
  const s = schedules.find(x => x.id === id)
  if (s && s.status === 'pending') { s.status = 'cancelled'; saveSchedules(); refreshTrayMenu(); notifyStateChanged() }
  return { ok: true }
})

ipcMain.handle('wa-multi:deleteSchedule', (e, id) => {
  schedules = schedules.filter(x => x.id !== id)
  saveSchedules(); refreshTrayMenu(); notifyStateChanged()
  return { ok: true }
})

ipcMain.handle('wa-multi:clearHistory', () => {
  history = []
  saveHistory(); notifyStateChanged()
  return { ok: true }
})

// ── resize handling ───────────────────────────────────────────
function attachResizeHandler () {
  if (!win) return
  win.removeAllListeners('resize')
  win.on('resize', () => layoutViews())
  win.on('maximize', () => layoutViews())
  win.on('unmaximize', () => layoutViews())
  win.on('enter-full-screen', () => layoutViews())
  win.on('leave-full-screen', () => layoutViews())
}

// self-heal bounds + forward unread badge from the pinned/live view title
setInterval(() => {
  if (!win || win.isDestroyed()) return
  layoutViews()
  for (const [id, view] of views) {
    if (!view.webContents || view.webContents.isDestroyed()) continue
    const title = view.webContents.getTitle()
    if (!title) continue
    const m = title.match(/^\((\d+)\)/)
    win.webContents.send('wa-multi:unread', { accountId: id, unread: m ? parseInt(m[1], 10) : 0 })
  }
}, 4000)

// ── Test hook (only when explicitly enabled) ──────────────────
// lets a probe replace the WA page with a mock so the whole blast pipeline
// (rotation, placeholders, delay, daily cap, history) can be verified without
// a real logged-in WhatsApp session.
if (process.env.WA_MULTI_TESTHOOK) {
  global.__wa = {
    get views () { return views },
    get slotOf () { return slotOf },
    get accounts () { return accounts },
    get history () { return history },
    get prefs () { return prefs },
    get activeJob () { return activeJob },
    set accounts (v) { accounts = v },
    resolveMessage,
    normalizePhone,
    splitTargets,
    toJid,
    sentToday,
    recordHistory,
    saveAccounts,
    saveHistory
  }
}

// ── Self-test harness ─────────────────────────────────────────
function runSelfTest () {
  const results = []
  const check = (name, cond, extra) => results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`)

  win.webContents.once('did-finish-load', async () => {
    try {
      await wait(400)
      const js = (code) => win.webContents.executeJavaScript(code)

      // 1. bridge + theme
      check('preload bridge exposed', (await js('typeof window.waMulti === "object"')) === true)
      check('default theme is dark', (await js('document.documentElement.getAttribute("data-theme")')) === 'dark')

      // 2. views / tabs
      check('tab bar rendered', (await js('!!document.getElementById("tabbar")')) === true)
      const addA = await js('window.waMulti.addAccount("Pribadi")')
      const addB = await js('window.waMulti.addAccount("Sweety 1")')
      check('addAccount returns id', !!(addA && addA.id) && !!(addB && addB.id))
      check('accounts persisted', JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')).length === 2)

      // 3. pin
      await js(`window.waMulti.setPinned("${addA.id}")`)
      let st = await js('window.waMulti.getState()')
      check('pinned account flagged', st.pinnedId === addA.id, st.pinnedId)
      await js(`window.waMulti.openAccount("${addA.id}")`)
      await wait(700)
      check('pinned opens in slot a', slotOf.get(addA.id) === 'a', String(slotOf.get(addA.id)))
      check('pinned account has a live view', views.has(addA.id) === true)

      // 4. dual mode: office opens as the active tab; personal pin stays alive
      await js(`window.waMulti.openAccount("${addB.id}")`)
      await wait(700)
      check('office becomes active tab (no slot needed)', slotOf.get(addB.id) == null && activeAccountId === addB.id, `slot=${String(slotOf.get(addB.id))} active=${String(activeAccountId)}`)
      check('personal pin stays alive in background', views.has(addA.id) === true)
      check('max 2 live views (pin + active tab)', views.size === 2, `n=${views.size}`)

      // 4b. DEFAULT layout = full screen tab-by-tab (user requirement: no forced split)
      const baFull = views.get(addA.id).getBounds()
      const bbFull = views.get(addB.id).getBounds()
      check('default layout is full', prefs.layoutMode === 'full', String(prefs.layoutMode))
      check('full layout: no split (both full width)',
        baFull.width > 1000 && bbFull.width > 1000 && baFull.x === 0 && bbFull.x === 0,
        `a=${baFull.width}@${baFull.x} b=${bbFull.width}@${bbFull.x}`)
      check('newly opened account becomes active', activeAccountId === addB.id, String(activeAccountId))

      // 4c. background tab STAYS ALIVE and is NOT reloaded when switching (instant switch)
      await views.get(addA.id).webContents.executeJavaScript('window.__keep = 4242')
      await js(`window.waMulti.activateAccount("${addA.id}")`)
      await wait(400)
      check('activateAccount sets active', activeAccountId === addA.id, String(activeAccountId))
      check('background view stays alive after switch', views.has(addB.id) === true)
      check('background page not reloaded (marker intact)',
        (await views.get(addA.id).webContents.executeJavaScript('window.__keep')) === 4242)
      // active view must be the topmost child so it is actually visible
      const order = win.contentView.children.map(c => [...views.entries()].find(([, v]) => v === c)?.[0] || null)
      check('active view is on top of the stack', order[order.length - 1] === addA.id, JSON.stringify(order))

      // 4e. second pin: stays alive in slot b; max 2 pins enforced
      const pinB = await js(`window.waMulti.setPinned("${addB.id}", true)`)
      check('second pin accepted', pinB.ok === true, JSON.stringify(pinB))
      await wait(500)
      check('pin2 lives in slot b', slotOf.get(addB.id) === 'b', String(slotOf.get(addB.id)))
      check('pin2 stays alive', views.has(addB.id) === true)
      const addC = await js('window.waMulti.addAccount("Toko C")')
      const pinC = await js(`window.waMulti.setPinned("${addC.id}", true)`)
      check('third pin rejected (max 2)', pinC.ok === false, JSON.stringify(pinC))
      const unpinB = await js(`window.waMulti.setPinned("${addB.id}", false)`)
      check('unpin frees slot b', unpinB.ok === true && slotOf.get(addB.id) == null && !views.has(addB.id), JSON.stringify({ slot: String(slotOf.get(addB.id)), alive: views.has(addB.id) }))
      const repinB = await js(`window.waMulti.setPinned("${addB.id}", true)`)
      check('re-pin after unpin works', repinB.ok === true && views.has(addB.id) === true)

      // 4d2. v2.6.5 — personal flag (TERPISAH dari pin; tag inisial TIDAK ke nomor pribadi)
      await js(`window.waMulti.setPersonal("${addA.id}", true)`).catch(() => {})
      check('personal persisted in accounts.json', JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')).find(a => a.id === addA.id).personal === true, 'personal=not-true-after-save')
      const withPers = await js('window.waMulti.getState()')
      check('getState exposes personal flag', withPers.accounts.find(a => a.id === addA.id).personal === true)
      check('isPersonalAccount resolves by id', isPersonalAccount(addA.id) === true && isPersonalAccount(addB.id) === false)
      const vA2 = mapGet(addA.id); const vB2 = mapGet(addB.id)
      check('isPersonalView maps live view to account', vA2 && isPersonalView(vA2) === true && vB2 && isPersonalView(vB2) === false)
      check('waAllViews still returns personal view (skip happens at engine loop)', waAllViews().filter(isPersonalView).length === 1, 'personal views=' + waAllViews().filter(isPersonalView).length)
      const usableNow = waAllViews().filter(v => !isPersonalView(v))
      check('initialStatus usable = non-personal only', usableNow.length === waAllViews().length - 1, `usable=${usableNow.length}`)
      await js(`window.waMulti.setPersonal("${addA.id}", false)`)
      check('personal unflag persists', JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')).find(a => a.id === addA.id).personal === false)

      // 4d. split layout is an OPTION (both pins alive → side-by-side)
      await js('window.waMulti.setLayoutMode("split")')
      await wait(400)
      const bs1 = views.get(addA.id).getBounds()
      const bs2 = views.get(addB.id).getBounds()
      check('split layout: side by side', bs1.width > 100 && bs2.width > 100 && bs2.x >= bs1.width - 2, `a=${bs1.width} b.x=${bs2.x}`)
      await js('window.waMulti.setLayoutMode("full")')
      await wait(300)
      check('layout mode persisted', JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')).layoutMode === 'full')

      // 5. solo mode parks the office account
      await js('window.waMulti.setTabMode("solo")')
      await wait(400)
      check('solo mode keeps both pins alive', views.has(addA.id) && views.has(addB.id), `n=${views.size}`)
      check('solo keeps personal alive', views.has(addA.id))
      const bSolo = views.get(addA.id).getBounds()
      check('solo gives pinned full width', bSolo.width > 1000, JSON.stringify(bSolo))
      await js('window.waMulti.setTabMode("dual")')
      await wait(300)
      check('tabMode persisted', JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')).tabMode === 'dual')

      // 6. overlay hides views (WebContentsView paints above HTML)
      await js('window.waMulti.setOverlayOpen(true)')
      await wait(250)
      check('overlay hides views', [...views.values()].every(v => v.getBounds().width === 0))
      await js('window.waMulti.setOverlayOpen(false)')
      await wait(250)
      check('overlay close restores views', [...views.values()].every(v => v.getBounds().width > 100))

      // 7. park
      const parkPin2 = await js(`window.waMulti.parkAccount("${addB.id}")`)
      check('pin2 cannot be parked directly', parkPin2.ok === false, JSON.stringify(parkPin2))
      await js(`window.waMulti.setPinned("${addB.id}", false)`)
      await wait(300)
      await js(`window.waMulti.openAccount("${addB.id}")`)
      await wait(500)
      await js(`window.waMulti.parkAccount("${addB.id}")`)
      check('parkAccount destroys parked view', !views.has(addB.id))
      const parkPinned = await js(`window.waMulti.parkAccount("${addA.id}")`)
      check('pinned account cannot be parked', parkPinned.ok === false, JSON.stringify(parkPinned))

      // 8. blast view (nav)
      await js('switchView("blast")')
      await wait(300)
      check('blast view reachable', (await js('document.getElementById("view-blast").classList.contains("active")')) === true)
      check('blast account checklist rendered', /Sweety 1/.test(await js('document.getElementById("blastAccounts").innerHTML')))
      await js('switchView("chat")')
      await wait(200)

      // 9. CSV parser
      const csv = parseCsv('Name,Phone\nelsa,83180503972\nnisca,081211679557\n"Ada, Sari",089652171242\n')
      check('csv parses rows', csv.length === 3, `n=${csv.length}`)
      check('csv normalizes 0-prefix', csv[1].phone === '6281211679557', csv[1].phone)
      check('csv handles quoted comma', csv[2].name === 'Ada, Sari', csv[2].name)
      const csv2 = parseCsv('nama;nomor\nbudi;628123456789\n')
      check('csv detects semicolon delimiter', csv2.length === 1 && csv2[0].phone === '628123456789', JSON.stringify(csv2))

      // 9b. {custom} placeholders
      check('resolveMessage {nama}',
        resolveMessage('Hai {nama}!', { name: 'Budi' }, '') === 'Hai Budi!',
        resolveMessage('Hai {nama}!', { name: 'Budi' }, ''))
      check('resolveMessage {nomor}',
        resolveMessage('no {nomor}', { phone: '628123' }, '') === 'no 628123')
      check('resolveMessage {custom} from target wins',
        resolveMessage('link: {custom}', { custom: 'aff-A' }, 'fallback') === 'link: aff-A')
      check('resolveMessage {custom} falls back to blast-level',
        resolveMessage('link: {custom}', { name: 'x' }, 'aff-B') === 'link: aff-B')
      check('resolveMessage {custom} empty when nothing set',
        resolveMessage('link: {custom}', {}, '') === 'link: ')
      check('resolveMessage leaves unknown braces alone',
        resolveMessage('{harga} tetap', { name: 'a' }, '') === '{harga} tetap')
      const csvC = parseCsv('nama,phone,custom\nbudi,6281234567890,https://aff/1\nsari,6281234567891,\n')
      check('csv reads custom column', csvC[0] && csvC[0].custom === 'https://aff/1', JSON.stringify(csvC[0]))
      check('csv custom empty when blank', csvC[1] && csvC[1].custom === '', JSON.stringify(csvC[1]))
      const csvC2 = parseCsv('nama,nomor,link aff\nbudi,6281234567892,https://aff/9\n')
      check('csv detects "link aff" header as custom', csvC2[0] && csvC2[0].custom === 'https://aff/9', JSON.stringify(csvC2[0]))

      // 10. jid normalization
      check('toJid 08xx -> 628xx@c.us', toJid('085284771336') === '6285284771336@c.us', toJid('085284771336'))
      check('toJid rejects junk', toJid('abc') === null)

      // 11. distribution = split (round robin, no overlap)
      const tg = [{ phone: '1' }, { phone: '2' }, { phone: '3' }, { phone: '4' }, { phone: '5' }]
      const buckets = splitTargets(tg, ['a1', 'a2'])
      check('split covers all targets once', buckets.get('a1').length + buckets.get('a2').length === 5)
      check('split is balanced', buckets.get('a1').length === 3 && buckets.get('a2').length === 2)

      // 12. schedule add + skip-on-late logic
      const schRes = await js(`window.waMulti.addSchedule({ label:"Test Jadwal", kind:"personal", when: Date.now()+3600000, targets:[{phone:"628123456789", custom:"aff-X"}], message:"hi {custom}", custom:"aff-Y", accounts:["${addA.id}"], delaySec:30, mode:"split" })`)
      check('schedule added', schRes.ok === true, JSON.stringify(schRes))
      check('schedule persisted to disk', JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8')).length === 1)
      const schDisk = JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8'))[0]
      check('schedule keeps per-target custom', schDisk.targets[0].custom === 'aff-X', JSON.stringify(schDisk.targets[0]))
      check('schedule keeps blast-level custom', schDisk.custom === 'aff-Y', String(schDisk.custom))
      const badSch = await js('window.waMulti.addSchedule({ when: 1, targets:[], accounts:[] })')
      check('schedule rejects past time', badSch.ok === false, JSON.stringify(badSch))
      await js(`window.waMulti.cancelSchedule("${schRes.id}")`)
      check('schedule cancel works', JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8'))[0].status === 'cancelled')
      await js(`window.waMulti.deleteSchedule("${schRes.id}")`)
      check('schedule delete works', JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8')).length === 0)

      // 13. daily cap guard
      await js('window.waMulti.setDailyCap(25)')
      check('daily cap persisted', JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')).dailyCap === 25)
      check('sentToday starts at 0', sentToday(addA.id) === 0)

      // 14. history + counters
      const fakeJob = { id: 'job-test', kind: 'personal', label: 'test' }
      recordHistory(fakeJob, addA.id, 'Pribadi', { phone: '628111', name: 'x' }, 'sent', null)
      recordHistory(fakeJob, addA.id, 'Pribadi', { phone: '628112', name: 'y' }, 'failed', 'boom')
      check('history records sent', sentToday(addA.id) === 1, `n=${sentToday(addA.id)}`)
      check('history file written', JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')).length === 2)
      await js('window.waMulti.clearHistory()')
      check('history cleared', JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')).length === 0)

      // 15. engine bundle vendored + injectable API names present
      check('wa-js bundle vendored', WAJS_BUNDLE.length > 100000, `bytes=${WAJS_BUNDLE.length}`)
      // v2.7.4 — REGRESI PENTING (2x kejadian): bundle wa-js ketinggalan = blast mati total.
      // (a) WA mindahin `prepRawMedia` → bundle 4.6.0 jebol (fix di 4.7.1+)
      // (b) WA NGEBUANG `UserPrefs.getMeLidUserOrThrow` → bundle <=4.8.1 ngelempar
      //     "n.UserPrefs.getMeLidUserOrThrow is not a function" di TIAP blast (fix di 4.8.2, #3796)
      // Ambang wajib: >= 4.8.2 + fallback `getMaybeMeLidUser` harus ada.
      {
        const m = WAJS_BUNDLE.match(/wa-js v([0-9]+)\.([0-9]+)\.([0-9]+)/)
        const ver = m ? `${m[1]}.${m[2]}.${m[3]}` : 'unknown'
        const maj = m ? parseInt(m[1], 10) : 0
        const min = m ? parseInt(m[2], 10) : 0
        const pat = m ? parseInt(m[3], 10) : 0
        const okVer = maj > 4 || (maj === 4 && (min > 8 || (min === 8 && pat >= 2)))
        check('wa-js bundle >= 4.8.2 (LID getter fallback)', okVer, `bundle=${ver}`)
        check('wa-js bundle punya fallback getMaybeMeLidUser', /getMaybeMeLidUser/.test(WAJS_BUNDLE))
        check('wa-js bundle splits MediaPrep bindings', /prepRawMedia/.test(WAJS_BUNDLE), `hits=${(WAJS_BUNDLE.match(/prepRawMedia/g) || []).length}`)
      }
      check('engine exposes sendTextMessage', /sendTextMessage/.test(WAJS_BUNDLE))
      // v2.7.4 — penerjemah error engine: user gak boleh lihat "... is not a function" mentah
      check('err engine (LID getter) → pesan kebaca', /engine perlu update/.test(friendlySendError('n.UserPrefs.getMeLidUserOrThrow is not a function')))
      check('err engine (prepRawMedia) → pesan kebaca', /engine perlu update/.test(friendlySendError("Cannot read properties of undefined (reading 'prepRawMedia')")))
      check('err biasa dibiarin apa adanya', friendlySendError('nomor tidak valid') === 'nomor tidak valid')
      check('engine exposes getAllGroups', /getAllGroups/.test(WAJS_BUNDLE))
      check('engine exposes getGroupInfoFromInviteCode', /getGroupInfoFromInviteCode/.test(WAJS_BUNDLE))
      // v2.7.5 — image attachment can be sent as a preview or as a document.
      const imgPreviewOpts = buildMediaSendOptions({ filename: 'promo.png', mimetype: 'image/png', sendAs: 'image' }, 'caption')
      const imgFileOpts = buildMediaSendOptions({ filename: 'promo.png', mimetype: 'image/png', sendAs: 'document' }, 'caption')
      const pdfOpts = buildMediaSendOptions({ filename: 'guide.pdf', mimetype: 'application/pdf' }, 'caption')
      check('PNG image mode uses image type', imgPreviewOpts.type === 'image' && imgPreviewOpts.mimetype === 'image/png', JSON.stringify(imgPreviewOpts))
      check('PNG file mode uses document type', imgFileOpts.type === 'document' && imgFileOpts.filename === 'promo.png', JSON.stringify(imgFileOpts))
      check('non-image media stays auto-detect', pdfOpts.type === 'auto-detect' && pdfOpts.mimetype === 'application/pdf', JSON.stringify(pdfOpts))
      check('blast UI has image/file mode selector', await js('!!document.getElementById("mediaModeRow") && document.querySelectorAll("#mediaModeSeg [data-media-mode]").length === 2'))

      // 16. blast guard rails
      const noAcc = await js('window.waMulti.startBlast({ kind:"personal", targets:[{phone:"628123"}], accounts:[], message:"x" })')
      check('blast needs an account', noAcc.ok === false, JSON.stringify(noAcc))
      const noTgt = await js(`window.waMulti.startBlast({ kind:"personal", targets:[], accounts:["${addA.id}"], message:"x" })`)
      check('blast needs targets', noTgt.ok === false, JSON.stringify(noTgt))
      const noMsg = await js(`window.waMulti.startBlast({ kind:"personal", targets:[{phone:"628123"}], accounts:["${addA.id}"], message:"" })`)
      check('blast needs a message', noMsg.ok === false, JSON.stringify(noMsg))

      // 17. remove account cleans up (B already parked & unpinned, C never opened)
      await js(`window.waMulti.removeAccount("${addB.id}")`)
      await js(`window.waMulti.removeAccount("${addC.id}")`)
      check('removeAccount drops it', (await js('window.waMulti.getState()')).accounts.length === 1)

      // 18. dialogs (prompt() unsupported in Electron)
      await js('openAddDialog()')
      await wait(200)
      check('add dialog opens', (await js('document.getElementById("addDlg").open')) === true)
      check('dialog hides views', [...views.values()].every(v => v.getBounds().width === 0))
      await js('document.getElementById("addCancel").click()')
      await wait(250)
      check('dialog close restores views', [...views.values()].every(v => v.getBounds().width > 100))

      // 19. v2.6.0 — chat initials (multi-admin attribution) + auto-update
      check('prefs.initial defaults exist', !!(prefs.initial && typeof prefs.initial.enabled === 'boolean'), JSON.stringify(prefs.initial))
      check('initial engine is a string', typeof INITIAL_ENGINE === 'string' && INITIAL_ENGINE.length > 500, `len=${INITIAL_ENGINE.length}`)
      check('updater wiring present', typeof initUpdater === 'function' && typeof updaterCheck === 'function' && typeof pushInitialConfig === 'function' && typeof startInitialLoop === 'function')
      let engOK = true, engErr = ''
      try { new Function('return (' + INITIAL_ENGINE + ')') } catch (e) { engOK = false; engErr = e.message }
      check('initial engine parses', engOK, engErr)

      // install the engine in the renderer and drive it with a synthetic composer
      await js(INITIAL_ENGINE)
      const engHas = await js('!!window.__WA_MULTI_INITIAL_ENGINE__')
      check('initial engine installs', engHas === true)

      const engRun = await js(`(function(){try{
        var host=document.getElementById('__eng_host')
        if(!host){host=document.createElement('div');host.id='__eng_host';
          host.setAttribute('contenteditable','true');host.style.cssText='position:fixed;left:-9999px;top:0';
          document.body.appendChild(host)}
        var E=window.__WA_MULTI_INITIAL_ENGINE__;if(!E)return{err:'not installed'}
        function put(t){host.innerHTML=t;host.focus();var r=document.createRange();
          r.selectNodeContents(host);r.collapse(false);var s=window.getSelection();
          s.removeAllRanges();s.addRange(r)}
        function press(){document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))}
        function html(){return host.innerHTML.replace(/<br\\s*\\/?>/gi,'\\n').replace(/<[^>]+>/g,'')}
        E.setCfg({enabled:true,code:'/DM',append:true,skipGroups:true})
        put('halo');press();var on=html()
        E.setCfg({enabled:false})
        put('halo');press();var off=html()
        E.setCfg({enabled:true,code:'/FR'});put('hai');press();var fr=html()
        E.setCfg({enabled:true,code:'/DM'});put('halo /DM');press();var dbl=html()
        E.setCfg({enabled:false});host.remove()
        return{on:on,off:off,fr:fr,dbl:dbl}
      }catch(e){return{err:String(e&&e.message||e)}}})()`)
      check('initials tag appended on send', /\n\/DM$/.test(String(engRun.on || '')), JSON.stringify(engRun.on))
      check('initials on its own line below', String(engRun.on || '').indexOf('halo\n/DM') === 0, JSON.stringify(engRun.on))
      check('initials off = no tag', String(engRun.off || '').trim() === 'halo', JSON.stringify(engRun.off))
      check('initials code is configurable', /\n\/FR$/.test(String(engRun.fr || '')), JSON.stringify(engRun.fr))
      check('initials no double-tag', String(engRun.dbl || '').trim() === 'halo /DM', JSON.stringify(engRun.dbl))
      // v2.6.1 — verbatim marker: no forced '/' prefix, no auto-adding one.
      const verbatim = await js(`(function(){var E=window.__WA_MULTI_INITIAL_ENGINE__;if(!E)return null;
        E.setCfg({enabled:true,code:'DM'});var m1=E.get().marker;
        E.setCfg({enabled:true,code:'/DM'});var m2=E.get().marker;
        E.setCfg({enabled:true,code:'-Dhimas'});var m3=E.get().marker;
        E.setCfg({enabled:false});return {m1:m1,m2:m2,m3:m3}})()`)
      check('marker verbatim no forced slash', !!(verbatim && verbatim.m1 === 'DM'), JSON.stringify(verbatim))
      check('marker keeps leading slash if typed', !!(verbatim && verbatim.m2 === '/DM'), JSON.stringify(verbatim))
      check('marker accepts arbitrary prefix', !!(verbatim && verbatim.m3 === '-Dhimas'), JSON.stringify(verbatim))

      // v2.6.2 REGRESSION — the v2.6.1 bug: WhatsApp Web's composer is a Lexical editor,
      // and Lexical REVERTS document.execCommand('insertHTML') (it returns true but the
      // content is discarded on reconcile). A plain contenteditable composer (used by the
      // checks above) does NOT reproduce that, which is exactly how the bug shipped.
      // Here we install a FAKE Lexical editor whose update() records the calls. The engine
      // must drive it via the Lexical path — execCommand-only would leave lexCalls empty.
      const lexProbe = await js(`(function(){try{
        var E=window.__WA_MULTI_INITIAL_ENGINE__;if(!E)return{err:'not installed'}
        var host=document.getElementById('__lex_host')
        if(host)host.remove()
        host=document.createElement('div');host.id='__lex_host'
        host.setAttribute('contenteditable','true')
        host.style.cssText='position:fixed;left:-9999px;top:0'
        document.body.appendChild(host)
        var calls=[]
        var fakeSel={
          insertLineBreak:function(){calls.push('linebreak')},
          insertText:function(t){calls.push('text:'+t)}
        }
        var fakeEd={
          _pendingEditorState:{_selection:fakeSel,_nodeMap:{get:function(k){
            return k==='root'?{selectEnd:function(){calls.push('selectEnd')}}:null}}},
          _editorState:{_selection:fakeSel},
          update:function(fn,opts){calls.push('update');fn();return true}
        }
        host.__lexicalEditor=fakeEd
        host.focus()
        E.setCfg({enabled:true,code:'/DM',append:true,skipGroups:false})
        // simulate: user typed text then pressed Enter
        host.innerHTML='halo kak'
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
        var out={calls:calls.slice(),method:(E.get()||{}).method}
        E.setCfg({enabled:false});host.remove()
        return out
      }catch(e){return{err:String(e&&e.message||e)}}})()`)
      const lc = (lexProbe && lexProbe.calls) || []
      check('lexical path used (update called)', lc.indexOf('update') >= 0, JSON.stringify(lexProbe))
      check('lexical line break inserted', lc.indexOf('linebreak') >= 0, JSON.stringify(lc))
      check('lexical marker text inserted', lc.some(c => c === 'text:/DM'), JSON.stringify(lc))
      check('lexical path reported as method', !!(lexProbe && lexProbe.method === 'ok'), JSON.stringify(lexProbe))
      // v2.6.5 REGRESSION — Adam's field bug: with the caret parked in the MIDDLE of a long
      // message, insertLineBreak() splits the paragraph at the caret and the tag lands
      // mid-text ("...minimal 2 jam/sesi" / "DM dengan SOW 4 Sesi"). The engine must force
      // the selection to the document END before inserting.
      check('selection forced to end before insert (v2.6.5)', lc.indexOf('selectEnd') >= 0, JSON.stringify(lc))

      // engine must NOT gate itself behind WPP (the v2.6.1 "never activates" bug):
      // ensureInitialEngine must accept a WA view that has no WPP injected.
      check('initial engine does not require WPP', !/WPP\s*&&\s*window\.WPP\.isInjected/.test(String(ensureInitialEngine)), 'WPP gate still present in ensureInitialEngine')
      check('injectInitialEngine exists', typeof injectInitialEngine === 'function')

      // auto-update IPC surface
      // v2.6.1 — runtime assertion: the updater object itself must be configured
      // to never auto-download and never auto-install behind the user's back.
      // (A source-text grep is useless here: the obfuscator renames properties.)
      const upObj = (function () { try { return initUpdater() } catch (e) { return null } })()
      check('updater never auto-downloads', !!(upObj && upObj.autoDownload === false), upObj ? String(upObj.autoDownload) : 'null')
      check('updater never auto-installs on quit', !!(upObj && upObj.autoInstallOnAppQuit === false), upObj ? String(upObj.autoInstallOnAppQuit) : 'null')
      check('download only via explicit IPC', typeof updaterDownloadAndInstall === 'function' && typeof autoCheckOnLaunch === 'function')
      const av = await js('window.waMulti.appVersion()')
      // v2.7.0 — jangan hardcode versi; test harus lolos di versi apa pun
      check('appVersion reports the current version', !!(av && av.ok === true && av.version === app.getVersion()), JSON.stringify(av))
      // v2.6.2 — live engine status surface (settings dialog shows "aktif di N akun")
      const istat = await js('window.waMulti.initialStatus()')
      check('initialStatus reports shape', !!(istat && istat.ok === true && typeof istat.armed === 'number' && typeof istat.total === 'number' && Array.isArray(istat.views)), JSON.stringify(istat))
      check('initialStatus explains why when idle', !!(istat && (istat.enabled || istat.reason)), JSON.stringify(istat && istat.reason))

      const siOn = await js('window.waMulti.setInitials({enabled:true,code:"DM",name:"Dhimas"})')
      check('setInitials persists on', !!(siOn && siOn.ok === true && siOn.initial.enabled === true && siOn.initial.code === 'DM'), JSON.stringify(siOn))
      const siSlash = await js('window.waMulti.setInitials({enabled:true,code:"/DM"})')
      check('setInitials keeps verbatim slash', !!(siSlash && siSlash.ok === true && siSlash.initial.code === '/DM'), JSON.stringify(siSlash))
      const siOff = await js('window.waMulti.setInitials({enabled:false,code:"/DM"})')
      check('setInitials toggles off', !!(siOff && siOff.ok === true && siOff.initial.enabled === false), JSON.stringify(siOff))
      // The UI sends `on` (not `enabled`) — the handler must still persist it.
      const siOnKey = await js('window.waMulti.setInitials({on:true,code:"/FR"})')
      check('setInitials accepts legacy "on" key', !!(siOnKey && siOnKey.ok === true && siOnKey.initial.enabled === true && siOnKey.initial.code === '/FR'), JSON.stringify(siOnKey))
      await js('window.waMulti.setInitials({enabled:false})')
      const uc = await js('Promise.race([window.waMulti.updateCheck(false),new Promise(r=>setTimeout(()=>r({ok:false,error:"timeout"}),8000))])')
      check('updateCheck responds', !!(uc && typeof uc.ok === 'boolean'), JSON.stringify(uc))

      // ── 20. v2.6.5 — bug fix regressions ────────────────────────────────
      // (a) personal flag must hold across a VIEW RELOAD. Adam: tag nyala lagi tiap
      // app restart. Root cause was injectInitialEngine() reached from
      // did-finish-load/did-navigate without a personal check.
      {
        const pAcc = await js('window.waMulti.addAccount("PribadiReload")')
        await js(`window.waMulti.setPersonal("${pAcc.id}", true)`)
        await js(`window.waMulti.openAccount("${pAcc.id}")`)
        await wait(700)
        const pView = views.get(pAcc.id)
        check('personal reload-target has a live view', !!pView)
        // simulate the WA Web reload that happens on every app restart
        try { await pView.webContents.reload() } catch (_) {}
        await wait(2500)   // did-finish-load + injectInitialEngine window
        const leaked = await pView.webContents.executeJavaScript('!!window.__WA_MULTI_INITIAL_ENGINE__').catch(() => 'err')
        check('personal account gets NO engine after view reload', leaked === false, `engine=${String(leaked)}`)
        check('injectInitialEngine refuses personal view', isPersonalView(pView) === true)
        // unflag → engine allowed again on next loop
        await js(`window.waMulti.setPersonal("${pAcc.id}", false)`)
        check('unflag frees the account for the engine', isPersonalAccount(pAcc.id) === false)
        await js(`window.waMulti.parkAccount("${pAcc.id}")`)
        await wait(300)
      }
      // (b) dropping the licence must park everything above the trial limit (1 WA).
      // Adam: "lisensi gua lepas masih bisa baca 3 WA yang nyala".
      // NOTE: addB/addC were already removed by the removeAccount test above, so build
      // a fresh, deterministic 3-live-view state here: pinned + pin2 + transient.
      {
        await js(`window.waMulti.setPinned("${addA.id}", true)`)   // personal pin → slot a
        await wait(400)
        const c1 = await js('window.waMulti.addAccount("LicTest1")')
        const c2 = await js('window.waMulti.addAccount("LicTest2")')
        await js(`window.waMulti.setPinned("${c1.id}", true)`)     // pin2 → slot b
        await wait(500)
        const open3 = await js(`window.waMulti.openAccount("${c2.id}")`)   // transient
        await wait(700)
        const before = views.size
        check('three accounts live before licence drop', before === 3, `n=${before} open3=${JSON.stringify(open3)}`)

        // emulate a deactivated licence: trial mode → maxWaAccounts() === 1
        const forced = process.env.WA_MULTI_LIC_FORCE
        process.env.WA_MULTI_LIC_FORCE = 'trial'
        const lim = license.maxWaAccounts()
        check('trial licence caps at 1 WA account', lim === 1, `max=${lim}`)
        const enf = enforceLicenseViews()
        check('enforceLicenseViews reports a drop', !!(enf && enf.ok === true && enf.dropped >= 2), JSON.stringify(enf))
        check('only 1 view survives licence drop', views.size === 1, `n=${views.size}`)
        check('the pinned account is the survivor', views.has(addA.id) === true, `hasA=${views.has(addA.id)}`)
        check('activeAccountId still points at a live view', !!activeAccountId && views.has(activeAccountId), String(activeAccountId))
        if (forced === undefined) delete process.env.WA_MULTI_LIC_FORCE
        else process.env.WA_MULTI_LIC_FORCE = forced
        check('enforceLicenseViews is a no-op when within limit', (() => { const r = enforceLicenseViews(); return r.ok === true && r.kept === views.size })(), `n=${views.size}`)
        // cleanup the scratch accounts so the run ends in a tidy state
        await js(`window.waMulti.removeAccount("${c1.id}")`)
        await js(`window.waMulti.removeAccount("${c2.id}")`)
      }
      // (c) v2.7.0 — SERVER guard: akun yang lagi di server gak boleh dapet view di laptop,
      // dari jalur mana pun. Ini yang mencegah sesi tabrakan → WA logout dua-duanya.
      {
        const scp = path.join(userDataDir, 'server-config.json')
        const c3 = await js('window.waMulti.addAccount("SrvGuard")')
        await wait(300)
        const scfg = { url: 'http://127.0.0.1:1', token: '', accounts: [c3.id] }
        fs.writeFileSync(scp, JSON.stringify(scfg))
        srv.cfg = null   // buang cache config biar kepakai yang baru
        check('isServerAccount recognises the flagged account', isServerAccount(c3.id) === true)
        // openAccount harus ditolak
        const oa = await js(`window.waMulti.openAccount("${c3.id}")`)
        check('openAccount refuses a server account', !!(oa && oa.ok === false), JSON.stringify(oa))
        // setPinned juga (jalur showInSlot langsung)
        const sp = await js(`window.waMulti.setPinned("${c3.id}", true)`)
        await wait(400)
        check('setPinned cannot give a server account a view', views.has(c3.id) === false)
        check('no slot assigned to the server account', slotOf.get(c3.id) === undefined, String(slotOf.get(c3.id)))
        // blast juga harus nolak
        const bl = await js(`window.waMulti.startBlast({ kind:"personal", targets:[{phone:"628123456789"}], accounts:["${c3.id}"], message:"x" })`)
        check('startBlast refuses a server account', !!(bl && bl.ok === false), JSON.stringify(bl))
        // getState melaporkan onServer
        const st3 = await js('window.waMulti.getState()')
        const acc3 = (st3.accounts || []).find(a => a.id === c3.id)
        check('getState exposes onServer=true', !!(acc3 && acc3.onServer === true), JSON.stringify(acc3 && { onServer: acc3.onServer }))
        // tarik balik → flag hilang
        fs.writeFileSync(scp, JSON.stringify({ url: 'http://127.0.0.1:1', token: '', accounts: [] }))
        srv.cfg = null
        const st4 = await js('window.waMulti.getState()')
        const acc4 = (st4.accounts || []).find(a => a.id === c3.id)
        check('clearing the flag restores onServer=false', !!(acc4 && acc4.onServer === false))
        await js(`window.waMulti.removeAccount("${c3.id}")`)
        try { fs.unlinkSync(scp) } catch (_) {}
        srv.cfg = null
      }
    } catch (e) {
      check('harness completed without exception', false, e.message)
    }

    console.log('\n===== WA MULTI SELFTEST =====')
    results.forEach(r => console.log(r))
    const failed = results.filter(r => r.startsWith('FAIL')).length
    console.log(`===== ${results.length - failed}/${results.length} passed, ${failed} failed =====\n`)

    if (process.env.WA_MULTI_SHOT) {
      const cap = async (name) => {
        const img = await win.webContents.capturePage()
        fs.writeFileSync(`${process.env.WA_MULTI_SHOT}-${name}.png`, img.toPNG())
        console.log('shot:', `${process.env.WA_MULTI_SHOT}-${name}.png`)
      }
      await win.webContents.executeJavaScript('document.documentElement.setAttribute("data-theme","dark"); window.waMulti.setTheme("dark"); switchView("blast")')
      await wait(500)
      await cap('dark-blast')
      await win.webContents.executeJavaScript('document.documentElement.setAttribute("data-theme","light"); window.waMulti.setTheme("light")')
      await wait(400)
      await cap('light-blast')
      await win.webContents.executeJavaScript('switchView("schedule")')
      await wait(400)
      await cap('light-schedule')
      // v2.7.0 — server panel (set config dulu biar panel keisi)
      await win.webContents.executeJavaScript('window.waMulti.serverSetConfig({url:"http://127.0.0.1:8790"})')
      await wait(700)
      await win.webContents.executeJavaScript('switchView("server")')
      await wait(1200)
      await cap('light-server')
      // v2.7.0 — bukti tekstual isi panel (bukan nebak dari gambar)
      const srvDom = await win.webContents.executeJavaScript(`(() => {
        const p = document.getElementById('view-server')
        const g = (id) => { const e = document.getElementById(id); return e ? e.innerText.trim().replace(/\\s+/g,' ').slice(0,300) : null }
        return {
          heading: (p.querySelector('h2')||{}).innerText,
          cards: [...p.querySelectorAll('.card-title')].map(e=>e.innerText.trim()),
          cfgInfo: g('serverCfgInfo'),
          status: g('serverStatusBox'),
          accounts: g('serverAccList'),
          hist: g('serverHist'),
          migrateBtns: [...p.querySelectorAll('.srv-migrate')].length,
          pullBtns: [...p.querySelectorAll('.srv-pull')].length
        }
      })()`)
      console.log('SERVER_PANEL_DOM ' + JSON.stringify(srvDom))
      await win.webContents.executeJavaScript('switchView("chat"); document.documentElement.setAttribute("data-theme","dark"); window.waMulti.setTheme("dark")')
      await wait(400)
      await cap('dark-chat')
    }

    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch (_) {}
    app.exit(failed ? 1 : 0)
  })
}
