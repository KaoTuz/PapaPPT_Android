/* 投影片歸檔頁 */
(function () {
  'use strict';
  var A = window.PapaArchiver;
  var cfg = window.PAPA_ARCHIVE;
  var api = A.create({ owner: cfg.owner, repo: cfg.repo });
  var $ = function (id) { return document.getElementById(id); };
  var Cap = window.Capacitor;
  var isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  var CACHE_KEY = 'papa.archive.cache';
  var DL_PREFIX = 'https://github.com/' + cfg.owner + '/' + cfg.repo + '/releases/download/';

  var state = { decks: [], query: '', file: null, uploading: false };

  function fmtSize(b) {
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  }
  function fmtDate(s) {
    var d = new Date(s);
    if (isNaN(d)) return '';
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }
  function isAdmin() { return !!A.getToken(); }

  var toastTimer;
  function toast(text) {
    $('toastText').textContent = text; $('toast').hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { $('toast').hidden = true; }, 3500);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // 只允許指向本 repo Release 的下載連結，避免被竄改的資料帶到別處
  function safeUrl(u) { return typeof u === 'string' && u.indexOf(DL_PREFIX) === 0 ? u : null; }

  function download(deck) {
    var url = safeUrl(deck.downloadUrl);
    if (!url) { toast('下載連結無效'); return; }
    if (isNative) window.PapaTokenUI.openUrl(url);
    else window.location.href = url;
  }
  async function share(deck) {
    var url = safeUrl(deck.downloadUrl);
    if (!url) return;
    try {
      if (navigator.share) { await navigator.share({ title: deck.title, url: url }); return; }
      await navigator.clipboard.writeText(url);
      toast('已複製下載連結');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      window.prompt('請複製下載連結：', url);
    }
  }

  function card(deck) {
    var c = el('article', 'deck');
    var info = el('div', 'deck-info');
    info.appendChild(el('h3', 'deck-title', deck.title));
    var meta = [fmtDate(deck.date), fmtSize(deck.size)];
    if (deck.slides) meta.push(deck.slides + ' 張');
    info.appendChild(el('p', 'deck-meta', meta.filter(Boolean).join('　·　')));
    c.appendChild(info);

    var btns = el('div', 'deck-btns');
    var dl = el('button', 'dl', '⬇ 下載');
    dl.type = 'button';
    dl.setAttribute('aria-label', '下載 ' + deck.title);
    dl.addEventListener('click', function () { download(deck); });
    var sh = el('button', 'sh', '🔗 分享連結');
    sh.type = 'button';
    sh.addEventListener('click', function () { share(deck); });
    btns.appendChild(dl); btns.appendChild(sh);
    if (isAdmin()) {
      var del = el('button', 'del danger', '🗑 刪除');
      del.type = 'button';
      del.addEventListener('click', function () { removeDeck(deck, del); });
      btns.appendChild(del);
    }
    c.appendChild(btns);
    return c;
  }

  function render() {
    var q = state.query.trim().toLowerCase();
    var list = state.decks.filter(function (d) { return !q || d.title.toLowerCase().indexOf(q) >= 0; });
    var box = $('decks');
    box.textContent = '';
    list.forEach(function (d) { box.appendChild(card(d)); });
    if (!state.decks.length) $('status').textContent = '還沒有歸檔的投影片。';
    else if (!list.length) $('status').textContent = '找不到符合「' + state.query.trim() + '」的投影片。';
    else $('status').textContent = '共 ' + list.length + ' 份投影片';
  }

  function syncAdminUi() {
    $('adminBar').hidden = !isAdmin();
    if (!isAdmin()) $('uploadCard').hidden = true;
    $('btnAdmin').textContent = isAdmin() ? '管理者設定（已登入）' : '管理者設定';
    render();
  }

  async function load() {
    try {
      var cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.t < 60000) { state.decks = cached.decks; render(); return; }
    } catch (e) { /* 快取壞掉就略過 */ }
    $('status').textContent = '讀取中…';
    try {
      state.decks = await api.listDecks(A.getToken());
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), decks: state.decks })); } catch (e) { /* 空間不足 */ }
      render();
    } catch (e) { $('status').textContent = '⚠️ ' + e.message; }
  }
  function reload() { sessionStorage.removeItem(CACHE_KEY); return load(); }

  async function removeDeck(deck, btn) {
    if (!window.confirm('確定要刪除「' + deck.title + '」嗎？\n刪除後無法復原，別人也將無法再下載。')) return;
    btn.disabled = true;
    try {
      await api.deleteDeck(A.getToken(), deck);
      toast('已刪除');
      await reload();
    } catch (e) { btn.disabled = false; alert('刪除失敗：' + e.message); }
  }

  // ───────── 上傳 ─────────
  $('btnShowUpload').addEventListener('click', function () { $('uploadCard').hidden = !$('uploadCard').hidden; });
  $('btnPickFile').addEventListener('click', function () { $('upFile').click(); });
  $('upFile').addEventListener('change', function () {
    var f = this.files && this.files[0];
    if (!f) return;
    if (!/\.pptx$/i.test(f.name)) { alert('請選擇 .pptx 檔案。'); this.value = ''; return; }
    if (f.size > A.MAX_BYTES) { alert('檔案超過 1.9 GB，無法歸檔。'); this.value = ''; return; }
    state.file = f;
    $('pickText').textContent = f.name;
    $('pickSize').textContent = fmtSize(f.size);
    $('upTitle').value = f.name.replace(/\.pptx$/i, '');
    $('btnUpload').disabled = false;
  });
  $('btnUpload').addEventListener('click', async function () {
    if (!state.file || state.uploading) return;
    state.uploading = true; this.disabled = true;
    $('upProgress').hidden = false; $('upBar').style.width = '0';
    $('upText').textContent = '準備上傳…';
    try {
      await api.uploadDeck({
        token: A.getToken(), blob: state.file, title: $('upTitle').value, source: 'upload',
        onPhase: function () {
          $('upBar').style.width = '100%';
          $('upText').textContent = '已傳到 GitHub，正在組裝成下載檔…（約 1～3 分鐘，請不要關閉頁面）';
        },
        onProgress: function (done, total) {
          var p = Math.round(done / total * 100);
          $('upBar').style.width = p + '%';
          $('upText').textContent = '上傳中 ' + p + '%（' + fmtSize(done) + ' / ' + fmtSize(total) + '）請不要關閉頁面';
        }
      });
      toast('✅ 上傳完成');
      state.file = null; $('upFile').value = '';
      $('pickText').textContent = '選擇 .pptx 檔案'; $('pickSize').textContent = '單檔建議 1 GB 以下'; $('upTitle').value = '';
      $('uploadCard').hidden = true;
      await reload();
    } catch (e) {
      $('upText').textContent = '❌ ' + e.message;
      this.disabled = false;
    }
    state.uploading = false;
  });
  window.addEventListener('beforeunload', function (e) { if (state.uploading) { e.preventDefault(); e.returnValue = ''; } });

  $('search').addEventListener('input', function () { state.query = this.value; render(); });
  $('btnAdmin').addEventListener('click', function () { window.PapaTokenUI.open(api, syncAdminUi); });

  syncAdminUi();
  load();
  if (location.hash === '#settings') window.PapaTokenUI.open(api, syncAdminUi);
})();
