/* 圖片／影片轉 PPT － 前端主程式（瀏覽器與 Android App 共用） */
(function () {
  'use strict';

  // ───────── 基本設定 ─────────
  var SUBTITLE = '講師 高明誠';
  var IMG_EXT = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'];
  var VID_EXT = ['mp4'];
  var MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', mp4: 'video/mp4' };
  var MAX_REENCODE = 4096;   // 需轉檔的照片最長邊
  var LONG_PRESS_MS = 350;

  var Cap = window.Capacitor;
  var isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  var NativeFiles = isNative ? Cap.registerPlugin('NativeFiles') : null;
  var collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

  var initialNow = new Date();
  var state = {
    items: [], seq: 0, lastDeleted: null, downloadUrl: null,
    selected: new Set(), selAnchor: null,   // 多選：已選取的項目 id
    coverTitle: dateStr(initialNow),
    outputBase: 'PPT_' + dateStr(initialNow, true),
    thumbnailSize: 160,
    base: null,                          // 開啟的既有簡報 { name, blob, zip, renderer, info }
    insert: { mode: 'end', after: 1 }    // 新內容的插入位置（只在有既有簡報時使用）
  };
  var $ = function (id) { return document.getElementById(id); };
  var grid = $('grid');

  // ───────── 小工具 ─────────
  function extOf(n) { var i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); }
  function kindOf(n) {
    var e = extOf(n);
    if (IMG_EXT.indexOf(e) >= 0) return 'image';
    if (VID_EXT.indexOf(e) >= 0) return 'video';
    return null;
  }
  function baseName(p) { return p.split('/').pop(); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dateStr(d, withTime) {
    var s = d.getFullYear() + '_' + pad(d.getMonth() + 1) + '_' + pad(d.getDate());
    return withTime ? s + '_' + pad(d.getHours()) + '_' + pad(d.getMinutes()) : s;
  }
  function normalizedOutputBase(value) {
    var name = String(value || '').trim().replace(/(?:\.pptx)+$/i, '');
    name = name.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').replace(/[. ]+$/g, '').trim();
    return name || state.outputBase || ('PPT_' + dateStr(new Date(), true));
  }
  function currentCoverTitle() {
    return String(state.coverTitle || '').trim() || dateStr(new Date());
  }
  function fmtDur(sec) {
    if (!isFinite(sec) || sec <= 0) return '';
    sec = Math.round(sec);
    return Math.floor(sec / 60) + ':' + pad(sec % 60);
  }
  function fmtSize(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function blobToDataURL(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(fr.result); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsDataURL(blob);
    });
  }
  function canvasToBlob(c, type, q) {
    return new Promise(function (res) { c.toBlob(function (b) { res(b); }, type, q); });
  }
  function drawScaled(src, w, h, max) {
    var r = Math.min(1, max / Math.max(w, h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * r)); c.height = Math.max(1, Math.round(h * r));
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
  function loadImg(url) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.decoding = 'async';
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('無法讀取圖片')); };
      im.src = url;
    });
  }
  // 讀取 JPEG EXIF 方向（手機直拍照片常見，PowerPoint 不一定會自動轉正）
  async function jpegOrientation(blob) {
    try {
      var v = new DataView(await blob.slice(0, 131072).arrayBuffer());
      if (v.getUint16(0) !== 0xFFD8) return 1;
      var off = 2;
      while (off + 4 < v.byteLength) {
        var marker = v.getUint16(off), len = v.getUint16(off + 2);
        if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
          var t = off + 10, le = v.getUint16(t) === 0x4949;
          var ifd = t + v.getUint32(t + 4, le), n = v.getUint16(ifd, le);
          for (var i = 0; i < n; i++) {
            var e = ifd + 2 + i * 12;
            if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
          }
          return 1;
        }
        if ((marker & 0xFF00) !== 0xFF00) break;
        off += 2 + len;
      }
    } catch (e) { /* 忽略 */ }
    return 1;
  }

  // ───────── 處理中視窗 / 提示 ─────────
  function busy(text, pct, sub) {
    $('busy').hidden = false;
    $('busyText').textContent = text;
    $('busyBar').style.width = (pct == null ? 0 : Math.max(0, Math.min(100, pct))) + '%';
    $('busySub').textContent = sub || '';
  }
  function unbusy() { $('busy').hidden = true; }
  var toastTimer = null;
  function toast(text, btnText, onBtn) {
    $('toast').hidden = false;
    $('toastText').textContent = text;
    var b = $('toastBtn');
    b.hidden = !btnText;
    b.textContent = btnText || '';
    b.onclick = function () { $('toast').hidden = true; if (onBtn) onBtn(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $('toast').hidden = true; }, btnText ? 6000 : 3000);
  }

  // ───────── 加入檔案 ─────────
  // sources: [{ name, relPath, blob, mtime }]
  async function addSources(sources, skipped) {
    sources = sources.filter(function (s) { return kindOf(s.name); });
    sources.sort(function (a, b) { return collator.compare(a.relPath || a.name, b.relPath || b.name); });
    if (!sources.length) {
      unbusy();
      toast(skipped ? '沒有找到支援的照片或影片（略過 ' + skipped + ' 個檔案）' : '沒有找到任何照片或影片！');
      return;
    }
    hideResult();
    var added = 0, failed = 0, fresh = [];
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      busy('正在讀取檔案…', (i / sources.length) * 100, (i + 1) + ' / ' + sources.length + '　' + s.name);
      var ext = extOf(s.name);
      var it = {
        id: ++state.seq, name: s.name, relPath: s.relPath || s.name, ext: ext, kind: kindOf(s.name),
        blob: s.blob.type === MIME[ext] ? s.blob : s.blob.slice(0, s.blob.size, MIME[ext]),
        mtime: s.mtime || 0, w: 0, h: 0
      };
      try {
        if (it.kind === 'image') await analyzeImage(it); else await analyzeVideo(it);
        fresh.push(it);
        added++;
      } catch (e) { failed++; }
      if (i % 5 === 4) await sleep(0);
    }
    unbusy();
    var pos = state.base ? insertIndex() : state.items.length;
    Array.prototype.splice.apply(state.items, [pos, 0].concat(fresh));
    var where = '';
    if (state.base && added) {
      where = '，放在第 ' + (pos + 1) + (added > 1 ? '～' + (pos + added) : '') + ' 張';
      if (state.insert.mode !== 'end') state.insert = { mode: 'after', after: pos + added };
    }
    render();
    var msg = '已加入 ' + added + ' 個檔案' + where;
    if (failed) msg += '，' + failed + ' 個無法讀取';
    if (skipped) msg += '，略過 ' + skipped + ' 個不支援的檔案';
    toast(msg);
    if (added) {
      var target = state.base && fresh[0] && fresh[0].el ? fresh[0].el : $('step2');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  async function analyzeImage(it) {
    var url = URL.createObjectURL(it.blob);
    try {
      var img = await loadImg(url);
      it.w = img.naturalWidth; it.h = img.naturalHeight;   // 已套用 EXIF 方向
      var c = drawScaled(img, it.w, it.h, 360);
      it.thumbUrl = URL.createObjectURL(await canvasToBlob(c, 'image/jpeg', 0.8));
    } finally { URL.revokeObjectURL(url); }
    it.reencode = false;
    if (it.ext === 'webp') it.reencode = true;
    if (it.ext === 'jpg' || it.ext === 'jpeg') it.reencode = (await jpegOrientation(it.blob)) > 1;
  }

  function analyzeVideo(it) {
    return new Promise(function (resolve) {
      var v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      var url = URL.createObjectURL(it.blob), finished = false;
      var timer = setTimeout(function () { finish(false); }, 12000);
      async function finish(ok) {
        if (finished) return;
        finished = true; clearTimeout(timer);
        it.duration = isFinite(v.duration) ? v.duration : 0;
        if (ok && v.videoWidth) {
          it.w = v.videoWidth; it.h = v.videoHeight;
          try {
            it.thumbUrl = URL.createObjectURL(await canvasToBlob(drawScaled(v, it.w, it.h, 360), 'image/jpeg', 0.8));
            it.coverBlob = await canvasToBlob(drawScaled(v, it.w, it.h, 960), 'image/png');
          } catch (e) { /* 無縮圖 */ }
        } else {
          // 手機無法預覽（例如 HEVC 編碼），仍可放入投影片，以 16:9 擺放
          it.w = it.w || 1920; it.h = it.h || 1080; it.noPreview = true;
        }
        v.removeAttribute('src'); v.load();
        URL.revokeObjectURL(url);
        resolve();
      }
      v.addEventListener('loadedmetadata', function () { it.w = v.videoWidth; it.h = v.videoHeight; }, { once: true });
      v.addEventListener('loadeddata', function () {
        var t = Math.min(0.5, (isFinite(v.duration) ? v.duration : 1) / 2);
        if (t > 0) v.currentTime = t; else finish(true);
      }, { once: true });
      v.addEventListener('seeked', function () { finish(true); }, { once: true });
      v.addEventListener('error', function () { finish(false); }, { once: true });
      v.src = url;
    });
  }

  // 一般多選
  $('btnFiles').addEventListener('click', function () { $('inFiles').value = ''; $('inFiles').click(); });
  $('inFiles').addEventListener('change', function (e) {
    var files = Array.prototype.slice.call(e.target.files || []);
    if (!files.length) return;
    var src = [], skipped = 0;
    files.forEach(function (f) {
      if (kindOf(f.name)) src.push({ name: f.name, relPath: f.name, blob: f, mtime: f.lastModified });
      else skipped++;
    });
    busy('正在讀取檔案…', 0);
    addSources(src, skipped);
  });

  // 資料夾
  $('btnFolder').addEventListener('click', async function () {
    var recursive = $('chkSub').checked;
    if (!isNative) { $('inFolder').value = ''; $('inFolder').click(); return; }
    var handle = null;
    try {
      handle = await NativeFiles.addListener('pickProgress', function (p) {
        busy('正在讀取資料夾…', null, '已找到 ' + p.count + ' 個：' + p.name);
      });
      var r = await NativeFiles.pickFolder({ recursive: recursive });
      if (r.cancelled) return;
      if (!r.files.length) { toast('這個資料夾裡沒有照片或影片'); return; }
      busy('正在讀取檔案…', 0);
      var src = [];
      for (var i = 0; i < r.files.length; i++) {
        var f = r.files[i];
        var resp = await fetch(Cap.convertFileSrc(f.path));
        src.push({ name: f.name, relPath: f.relPath, blob: await resp.blob(), mtime: f.lastModified });
      }
      await addSources(src, 0);
    } catch (e) {
      unbusy();
      toast('讀取資料夾失敗：' + (e && e.message ? e.message : e));
    } finally {
      if (handle) handle.remove();
      if ($('busyText').textContent.indexOf('資料夾') >= 0) unbusy();
    }
  });
  $('inFolder').addEventListener('change', function (e) {
    var recursive = $('chkSub').checked;
    var files = Array.prototype.slice.call(e.target.files || []);
    if (!files.length) return;
    var src = [], skipped = 0;
    files.forEach(function (f) {
      var rel = f.webkitRelativePath || f.name;
      var depth = rel.split('/').length;           // 「資料夾/檔案」= 2
      if (!recursive && depth > 2) return;
      if (kindOf(f.name)) src.push({ name: f.name, relPath: rel, blob: f, mtime: f.lastModified });
      else skipped++;
    });
    busy('正在讀取檔案…', 0);
    addSources(src, skipped);
  });

  // ZIP（沿用原程式：壓縮檔內所有資料夾）
  $('btnZip').addEventListener('click', function () { $('inZip').value = ''; $('inZip').click(); });
  $('inZip').addEventListener('change', async function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    if (/\.pptx$/i.test(file.name)) { loadBase(file); return; }
    busy('正在解壓縮…', 0, file.name);
    try {
      var zip = await JSZip.loadAsync(file, { decodeFileName: decodeZipName });
      var entries = [], skipped = 0;
      zip.forEach(function (path, entry) {
        if (entry.dir || path.indexOf('__MACOSX/') === 0 || baseName(path).indexOf('._') === 0) return;
        if (kindOf(path)) entries.push({ path: path, entry: entry }); else skipped++;
      });
      var src = [];
      for (var i = 0; i < entries.length; i++) {
        busy('正在解壓縮…', (i / entries.length) * 100, (i + 1) + ' / ' + entries.length);
        var en = entries[i];
        src.push({ name: baseName(en.path), relPath: en.path, blob: await en.entry.async('blob'), mtime: en.entry.date ? en.entry.date.getTime() : 0 });
      }
      await addSources(src, skipped);
    } catch (err) {
      unbusy();
      toast('ZIP 檔讀取失敗：' + (err && err.message ? err.message : err));
    }
  });
  // Windows 中文 ZIP 檔名常為 Big5，UTF-8 解不開時改用 Big5
  function decodeZipName(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { try { return new TextDecoder('big5').decode(bytes); } catch (e2) { return new TextDecoder().decode(bytes); } }
  }

  // ───────── 開啟既有 PPT ─────────
  $('btnPptx').addEventListener('click', function () { $('inPptx').value = ''; $('inPptx').click(); });
  $('inPptx').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (file) loadBase(file);
  });

  async function getBaseZip() {
    if (!state.base.zip) {
      state.base.zip = await JSZip.loadAsync(state.base.blob);
      state.base.renderer = null;
    }
    return state.base.zip;
  }
  async function getRenderer() {
    var zip = await getBaseZip();
    if (!state.base.renderer) state.base.renderer = PapaPptxInput.createRenderer(zip, state.base.info);
    return state.base.renderer;
  }
  function dropBaseItems() {
    state.items = state.items.filter(function (it) {
      if (it.kind !== 'slide') return true;
      freeItem(it);
      if (it.el) it.el.remove();
      return false;
    });
    state.lastDeleted = null;
    state.base = null;
  }

  async function loadBase(file) {
    if (!/\.pptx$/i.test(file.name)) {
      alert('只能開啟 .pptx 檔案。\n舊版的 .ppt 請先用 PowerPoint 另存成 .pptx。');
      return;
    }
    if (state.base && !confirm('已經開啟了「' + state.base.name + '」。\n要換成「' + file.name + '」嗎？\n（舊簡報的投影片會從清單移除，新加入的照片／影片會保留）')) return;
    busy('正在讀取簡報…', 0, file.name);
    var slideItems = [];
    try {
      var zip;
      try { zip = await JSZip.loadAsync(file); }
      catch (err) { throw new Error('無法開啟這個檔案。請確認它是 .pptx（沒有設定密碼）。'); }
      var info = await PapaPptxInput.parsePresentation(zip);
      if (!info.slides.length) throw new Error('這份簡報裡沒有投影片。');
      var renderer = PapaPptxInput.createRenderer(zip, info);
      for (var i = 0; i < info.slides.length; i++) {
        busy('正在產生每一頁的縮圖…', (i / info.slides.length) * 100, (i + 1) + ' / ' + info.slides.length);
        var res = await renderer.render(info.slides[i].path, 360);
        var thumb = await canvasToBlob(res.canvas, 'image/jpeg', 0.8);
        res.canvas.width = res.canvas.height = 0;
        var title = (res.title || '').replace(/\s+/g, ' ').slice(0, 24);
        var label = '原第 ' + (i + 1) + ' 頁' + (title ? '：' + title : '');
        slideItems.push({
          id: ++state.seq, kind: 'slide', name: label, relPath: label, ext: '', mtime: 0, w: info.widthIn, h: info.heightIn,
          slide: { path: info.slides[i].path }, hasVideo: res.video, thumbUrl: URL.createObjectURL(thumb)
        });
        if (i % 3 === 2) await sleep(0);
      }
      hideResult();
      var keepNew = state.items.filter(function (it) { return it.kind !== 'slide'; });
      dropBaseItems();
      state.base = { name: file.name, blob: file, zip: zip, renderer: renderer, info: info };
      state.items = slideItems.concat(keepNew);
      state.insert = { mode: 'end', after: state.items.length };
      var baseName0 = file.name.replace(/\.pptx$/i, '');
      $('outputName').value = normalizedOutputBase(baseName0 + '_加入內容');
      unbusy();
      render();
      toast('已載入「' + file.name + '」共 ' + info.slides.length + ' 頁');
      $('step2').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      slideItems.forEach(freeItem);
      unbusy();
      alert('讀取簡報失敗：' + (e && e.message ? e.message : e));
    }
  }

  $('baseRemove').addEventListener('click', function () {
    if (!state.base || !confirm('不使用「' + state.base.name + '」了嗎？\n原簡報的投影片會從清單移除（新加入的照片／影片會保留）。')) return;
    dropBaseItems();
    hideResult(); render();
  });

  // 新內容的插入位置
  function insertIndex() {
    var n = state.items.length, m = state.insert.mode;
    if (m === 'front') return 0;
    if (m === 'after') return Math.max(0, Math.min(n, Math.floor(Number(state.insert.after) || 0)));
    return n;
  }
  function insertHintText() {
    var n = state.items.length, pos = insertIndex();
    if (state.insert.mode === 'end') return '新內容會接在最後面（第 ' + (n + 1) + ' 張起）。';
    if (pos === 0) return '新內容會放在最前面（第 1 張起），原本的第 1 張會往後移。';
    return '新內容會放在第 ' + pos + ' 張後面（第 ' + (pos + 1) + ' 張起）。';
  }
  function syncInsertUi() {
    var n = state.items.length;
    if (state.insert.mode === 'after') state.insert.after = Math.max(1, Math.min(n || 1, Math.floor(Number(state.insert.after) || 1)));
    $('insertMode').value = state.insert.mode;
    $('insertAfterWrap').hidden = state.insert.mode !== 'after';
    $('insertAfter').max = n;
    if (document.activeElement !== $('insertAfter')) $('insertAfter').value = state.insert.after;
    $('insertHint').textContent = insertHintText();
    $('addMoreWhere').hidden = !state.base;
    $('addMoreWhere').textContent = state.base ? insertHintText() : '';
  }
  $('insertMode').addEventListener('change', function (e) {
    state.insert.mode = e.target.value;
    if (state.insert.mode === 'after' && !(state.insert.after >= 1)) state.insert.after = 1;
    syncInsertUi();
  });
  $('insertAfter').addEventListener('input', function (e) {
    var v = Math.floor(Number(e.target.value));
    if (v >= 1) { state.insert.after = Math.min(v, state.items.length); $('insertHint').textContent = insertHintText(); $('addMoreWhere').textContent = insertHintText(); }
  });
  $('insertAfter').addEventListener('change', syncInsertUi);

  // ───────── 縮圖清單 ─────────
  var coverTile = (function () {
    var el = document.createElement('div');
    el.className = 'tile cover';
    el.innerHTML = '<div class="thumb"><span class="num">首頁</span><div class="ct"></div><div class="cs"></div></div><div class="tname">首頁（自動產生）</div>';
    el.querySelector('.cs').textContent = SUBTITLE;
    return el;
  })();
  var addMoreTile = (function () {
    var el = document.createElement('button');
    el.type = 'button';
    el.className = 'tile add-more';
    el.setAttribute('aria-label', '繼續加入照片或影片');
    el.setAttribute('aria-expanded', 'false');
    el.setAttribute('aria-controls', 'addMoreMenu');
    el.innerHTML = '<span class="plus" aria-hidden="true">＋</span><span>加入更多</span><small>資料夾、照片／影片、ZIP</small>';
    return el;
  })();

  function makeTile(it) {
    var el = document.createElement('div');
    el.className = 'tile' + (it.kind === 'video' ? ' video' : '') + (it.kind === 'slide' ? ' slide' + (it.hasVideo ? ' has-video' : '') : '');
    el.dataset.id = it.id;
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    var thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (it.thumbUrl) {
      var img = document.createElement('img');
      img.src = it.thumbUrl; img.alt = ''; img.draggable = false;
      thumb.appendChild(img);
    } else {
      var ni = document.createElement('div'); ni.className = 'noimg'; ni.textContent = '🎬';
      thumb.appendChild(ni);
    }
    var num = document.createElement('span'); num.className = 'num'; thumb.appendChild(num);
    if (it.kind === 'video') {
      var vb = document.createElement('span'); vb.className = 'vbadge';
      vb.textContent = '▶ ' + (fmtDur(it.duration) || '影片');
      thumb.appendChild(vb);
    } else if (it.kind === 'slide') {
      var ob = document.createElement('span'); ob.className = 'obadge';
      ob.textContent = it.hasVideo ? '▶ 原有影片頁' : '原有';
      thumb.appendChild(ob);
    }
    var del = document.createElement('button');
    del.type = 'button'; del.className = 'tdel'; del.textContent = '✕';
    del.setAttribute('aria-label', '刪除 ' + it.name);
    thumb.appendChild(del);
    var chk = document.createElement('span'); chk.className = 'tchk'; chk.textContent = '✓'; chk.setAttribute('aria-hidden', 'true');
    thumb.appendChild(chk);
    var name = document.createElement('div'); name.className = 'tname'; name.textContent = it.name;
    el.appendChild(thumb); el.appendChild(name);
    it.el = el;
    return el;
  }

  function render() {
    var n = state.items.length, base = !!state.base;
    var alive = {};
    state.items.forEach(function (x) { alive[x.id] = true; });
    state.selected.forEach(function (id) { if (!alive[id]) state.selected.delete(id); });
    if (state.selAnchor !== null && !alive[state.selAnchor]) state.selAnchor = null;
    var nsel = state.selected.size;
    document.body.classList.toggle('selecting', nsel > 0);
    $('selBar').hidden = nsel === 0;
    $('selCount').textContent = '已選 ' + nsel + ' 張';
    $('selView').hidden = nsel !== 1;
    $('selAfter').max = n;
    $('step2').hidden = n === 0 && !base;
    $('makeBar').hidden = n === 0;
    $('baseBar').hidden = !base;
    $('insertBar').hidden = !base;
    $('coverTitleField').hidden = base;
    if (base) {
      $('baseName').textContent = state.base.name;
      $('baseMeta').textContent = '共 ' + state.base.info.slides.length + ' 頁，' + state.base.info.widthIn.toFixed(2) + ' × ' + state.base.info.heightIn.toFixed(2) + ' 吋。原有的投影片會原樣保留，可以拖拉換位置或刪除。';
      if (coverTile.parentNode) coverTile.parentNode.removeChild(coverTile);
    } else {
      coverTile.querySelector('.ct').textContent = currentCoverTitle();
      if (grid.firstChild !== coverTile) grid.insertBefore(coverTile, grid.firstChild);
    }
    state.items.forEach(function (it, i) {
      var el = it.el || makeTile(it);
      grid.appendChild(el);
      el.classList.toggle('new', base && it.kind !== 'slide');
      el.classList.toggle('selected', state.selected.has(it.id));
      el.setAttribute('aria-pressed', state.selected.has(it.id) ? 'true' : 'false');
      el.querySelector('.num').textContent = i + 1;
      el.setAttribute('aria-label', '第 ' + (i + 1) + ' 張：' + it.name);
    });
    grid.appendChild(addMoreTile);
    var slides = state.items.filter(function (x) { return x.kind === 'slide'; }).length;
    var imgs = state.items.filter(function (x) { return x.kind === 'image'; }).length;
    if (base) {
      $('countText').textContent = '共 ' + n + ' 頁（原有 ' + slides + '、新增照片 ' + imgs + '、新增影片 ' + (n - slides - imgs) + '）';
      $('makeText').textContent = '製作投影片（共 ' + n + ' 頁）';
    } else {
      $('countText').textContent = '共 ' + n + ' 個（照片 ' + imgs + '、影片 ' + (n - imgs) + '）';
      $('makeText').textContent = '製作投影片（共 ' + (n + 1) + ' 頁，含首頁）';
    }
    syncInsertUi();
  }
  function renumber() {
    var i = 0;
    Array.prototype.forEach.call(grid.querySelectorAll('.tile[data-id]'), function (el) {
      el.querySelector('.num').textContent = ++i;
    });
  }
  function itemById(id) { id = Number(id); return state.items.filter(function (x) { return x.id === id; })[0]; }

  // 刪除一個或多個；復原時整批放回原位置
  function removeItems(list, silent) {
    var entries = list.map(function (it) { return { it: it, idx: state.items.indexOf(it) }; })
      .filter(function (e) { return e.idx >= 0; })
      .sort(function (a, b) { return a.idx - b.idx; });
    if (!entries.length) return;
    entries.forEach(function (e) {
      state.selected.delete(e.it.id);
      if (e.it.el && e.it.el.parentNode) e.it.el.parentNode.removeChild(e.it.el);
    });
    state.items = state.items.filter(function (x) { return !entries.some(function (e) { return e.it === x; }); });
    state.lastDeleted = entries;
    hideResult();
    render();
    if (!silent) {
      var label = entries.length === 1 ? '「' + entries[0].it.name + '」' : ' ' + entries.length + ' 張';
      toast('已刪除' + label, '復原', function () {
        var d = state.lastDeleted;
        if (!d) return;
        d.forEach(function (e) { state.items.splice(Math.min(e.idx, state.items.length), 0, e.it); });
        state.lastDeleted = null;
        render();
      });
    }
  }
  function removeItem(it, silent) { removeItems([it], silent); }
  function freeItem(it) { if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl); }

  function closeAddMoreMenu() {
    $('addMoreMenu').hidden = true;
    addMoreTile.setAttribute('aria-expanded', 'false');
  }
  addMoreTile.addEventListener('click', function () {
    var opening = $('addMoreMenu').hidden;
    $('addMoreMenu').hidden = !opening;
    addMoreTile.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening) $('addMoreFiles').focus();
  });
  $('addMoreFolder').addEventListener('click', function () { closeAddMoreMenu(); $('btnFolder').click(); });
  $('addMoreFiles').addEventListener('click', function () { closeAddMoreMenu(); $('btnFiles').click(); });
  $('addMoreZip').addEventListener('click', function () { closeAddMoreMenu(); $('btnZip').click(); });
  document.addEventListener('click', function (e) {
    if (!$('addMoreMenu').hidden && !e.target.closest('#addMoreMenu') && !e.target.closest('.add-more')) closeAddMoreMenu();
  });

  // 排序只動「新加入」的項目；原簡報的投影片維持原位置
  function sortNew(cmp) {
    var sorted = state.items.filter(function (x) { return x.kind !== 'slide'; }).sort(cmp), k = 0;
    state.items = state.items.map(function (x) { return x.kind === 'slide' ? x : sorted[k++]; });
  }
  $('sortName').addEventListener('click', function () {
    sortNew(function (a, b) { return collator.compare(a.relPath, b.relPath); });
    render(); toast('已依檔名排序（1、2、…10）' + (state.base ? '，原簡報的投影片位置不變' : ''));
  });
  $('sortTime').addEventListener('click', function () {
    sortNew(function (a, b) { return (a.mtime - b.mtime) || collator.compare(a.relPath, b.relPath); });
    render(); toast('已依時間排序（舊 → 新）' + (state.base ? '，原簡報的投影片位置不變' : ''));
  });
  $('clearAll').addEventListener('click', function () {
    var msg = state.base
      ? '確定要全部清除嗎？\n包含原簡報「' + state.base.name + '」的 ' + state.items.length + ' 頁和新加入的內容。'
      : '確定要清除全部 ' + state.items.length + ' 個檔案嗎？';
    if (!confirm(msg)) return;
    state.items.forEach(function (it) { freeItem(it); if (it.el) it.el.remove(); });
    state.items = []; state.lastDeleted = null; state.base = null;
    state.selected.clear(); state.selAnchor = null;
    hideResult(); render();
    if (NativeFiles) NativeFiles.clearCache().catch(function () {});
  });

  $('coverTitle').addEventListener('input', function (e) {
    state.coverTitle = e.target.value;
    coverTile.querySelector('.ct').textContent = currentCoverTitle();
    hideResult();
  });
  $('outputName').addEventListener('input', function (e) {
    e.target.value = e.target.value.replace(/(?:\.pptx)+$/i, '');
    hideResult();
  });
  $('thumbnailSize').addEventListener('input', function (e) {
    state.thumbnailSize = Number(e.target.value);
    grid.style.setProperty('--thumb-size', state.thumbnailSize + 'px');
    $('thumbnailSizeText').textContent = state.thumbnailSize + 'px';
  });

  // ───────── 多選 ─────────
  function selectedItems() { return state.items.filter(function (x) { return state.selected.has(x.id); }); }
  function clearSelection() {
    if (!state.selected.size) return;
    state.selected.clear(); state.selAnchor = null; render();
  }
  function toggleSelect(it) {
    if (state.selected.has(it.id)) state.selected.delete(it.id); else state.selected.add(it.id);
    state.selAnchor = it.id;
    render();
  }
  function selectRange(it) {
    var a = state.items.findIndex(function (x) { return x.id === state.selAnchor; });
    var b = state.items.indexOf(it);
    if (a < 0) { state.selected.add(it.id); state.selAnchor = it.id; render(); return; }
    for (var i = Math.min(a, b); i <= Math.max(a, b); i++) state.selected.add(state.items[i].id);
    render();
  }
  function selectAll() {
    state.items.forEach(function (x) { state.selected.add(x.id); });
    render();
  }
  // 整組移動：被選的項目保持彼此原本的順序
  function moveSelected(where, n) {
    var members = selectedItems();
    if (!members.length) return;
    var rest = state.items.filter(function (x) { return !state.selected.has(x.id); });
    var at;
    if (where === 'front') at = 0;
    else if (where === 'end') at = rest.length;
    else {
      n = Math.max(0, Math.min(state.items.length, Math.floor(Number(n) || 0)));
      at = state.items.slice(0, n).filter(function (x) { return !state.selected.has(x.id); }).length;
    }
    state.items = rest.slice(0, at).concat(members, rest.slice(at));
    hideResult(); render();
    toast('已把 ' + members.length + ' 張移到第 ' + (at + 1) + (members.length > 1 ? '～' + (at + members.length) : '') + ' 張');
  }

  // 點一下：預覽（有選取時改為勾選）；Ctrl/Cmd＋點：加減選；Shift＋點：選範圍；✕：刪除
  var suppressClickUntil = 0;
  function activateTile(it, e) {
    if (e && e.shiftKey) selectRange(it);
    else if ((e && (e.ctrlKey || e.metaKey)) || state.selected.size) toggleSelect(it);
    else openModal(it);
  }
  grid.addEventListener('click', function (e) {
    if (Date.now() < suppressClickUntil) return;
    var tile = e.target.closest('.tile[data-id]');
    if (!tile) return;
    var it = itemById(tile.dataset.id);
    if (!it) return;
    if (e.target.closest('.tdel')) { removeItem(it); return; }
    activateTile(it, e);
  });
  grid.addEventListener('keydown', function (e) {
    var tile = e.target.closest && e.target.closest('.tile[data-id]');
    if (tile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activateTile(itemById(tile.dataset.id), e); }
  });
  grid.addEventListener('contextmenu', function (e) { if (e.target.closest('.tile')) e.preventDefault(); });

  document.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || $('step2').hidden || !$('modal').hidden) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAll(); }
    else if (e.key === 'Escape') clearSelection();
  });
  $('selFront').addEventListener('click', function () { moveSelected('front'); });
  $('selEnd').addEventListener('click', function () { moveSelected('end'); });
  $('selGo').addEventListener('click', function () {
    var v = $('selAfter').value;
    if (v === '' || !(Number(v) >= 0)) { toast('請輸入要放在第幾張之後'); return; }
    moveSelected('after', v);
  });
  $('selView').addEventListener('click', function () { var s = selectedItems(); if (s.length === 1) openModal(s[0]); });
  $('selDel').addEventListener('click', function () { removeItems(selectedItems()); });
  $('selClear').addEventListener('click', clearSelection);

  // ───────── 拖拉排序（手機長按、電腦直接拖） ─────────
  var pending = null, drag = null, lastPt = null, rafId = 0;

  function startDrag(tile, x, y) {
    pending = null;
    var r = tile.getBoundingClientRect();
    var ghost = tile.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.removeAttribute('data-id');
    ghost.style.width = r.width + 'px'; ghost.style.height = r.height + 'px';
    ghost.style.left = r.left + 'px'; ghost.style.top = r.top + 'px';
    ghost.style.transform = 'scale(1.06)';
    // 拖動已被選取的縮圖 ＝ 整組一起移動
    var group = state.selected.size > 1 && state.selected.has(Number(tile.dataset.id)) ? selectedItems() : null;
    if (group) {
      var badge = document.createElement('span');
      badge.className = 'gcount'; badge.textContent = group.length;
      ghost.querySelector('.thumb').appendChild(badge);
    }
    document.body.appendChild(ghost);
    tile.classList.add('placeholder');
    document.body.classList.add('dragging');
    drag = { tile: tile, ghost: ghost, dx: x - r.left, dy: y - r.top, sx: x, sy: y, moved: false, group: group, hidden: [] };
    lastPt = { x: x, y: y };
    if (navigator.vibrate) { try { navigator.vibrate(30); } catch (e) { /* ignore */ } }
    rafId = requestAnimationFrame(autoScroll);
  }
  function moveDrag(x, y) {
    if (!drag) return;
    lastPt = { x: x, y: y };
    if (!drag.moved) {
      if (Math.hypot(x - drag.sx, y - drag.sy) <= 6) return;
      drag.moved = true;
      if (drag.group) {
        // 真的開始移動才把其他已選的縮圖收起來
        drag.group.forEach(function (it) {
          if (it.el && it.el !== drag.tile) { it.el.style.display = 'none'; drag.hidden.push(it.el); }
        });
      }
    }
    drag.ghost.style.left = (x - drag.dx) + 'px';
    drag.ghost.style.top = (y - drag.dy) + 'px';
    var under = document.elementFromPoint(x, y);
    var target = under && under.closest ? under.closest('.tile[data-id]') : null;
    if (!target || target === drag.tile || target.parentNode !== grid) return;
    var tiles = Array.prototype.slice.call(grid.children);
    var from = tiles.indexOf(drag.tile), to = tiles.indexOf(target);
    grid.insertBefore(drag.tile, from < to ? target.nextSibling : target);
    renumber();
  }
  function endDrag() {
    cancelAnimationFrame(rafId);
    if (!drag) return;
    var d = drag;
    drag = null;
    d.ghost.remove();
    d.tile.classList.remove('placeholder');
    document.body.classList.remove('dragging');
    suppressClickUntil = Date.now() + 400;
    if (!d.moved) {
      // 長按後沒有移動就放開：選取這一張（之後點其他張可加選）
      var it0 = itemById(d.tile.dataset.id);
      if (it0 && !state.selected.has(it0.id)) { state.selected.add(it0.id); state.selAnchor = it0.id; }
      render();
      return;
    }
    if (d.group) {
      var marker = document.createComment('drop');
      grid.insertBefore(marker, d.tile);
      d.group.forEach(function (it) { if (it.el) { it.el.style.display = ''; grid.insertBefore(it.el, marker); } });
      grid.removeChild(marker);
    }
    var order = Array.prototype.map.call(grid.querySelectorAll('.tile[data-id]'), function (el) { return itemById(el.dataset.id); });
    state.items = order.filter(Boolean);
    hideResult();
    render();
  }
  function autoScroll() {
    if (!drag) return;
    var edge = 90, h = window.innerHeight, speed = 0;
    if (lastPt.y < edge) speed = -Math.ceil((edge - lastPt.y) / 6);
    else if (lastPt.y > h - edge - 60) speed = Math.ceil((lastPt.y - (h - edge - 60)) / 6);
    if (speed) { window.scrollBy(0, speed); moveDrag(lastPt.x, lastPt.y); }
    rafId = requestAnimationFrame(autoScroll);
  }

  // 觸控：長按啟動
  grid.addEventListener('touchstart', function (e) {
    if (e.touches.length !== 1) { cancelPending(); return; }
    var tile = e.target.closest('.tile[data-id]');
    if (!tile || e.target.closest('.tdel')) return;
    var t = e.touches[0];
    pending = { tile: tile, x: t.clientX, y: t.clientY };
    pending.timer = setTimeout(function () { if (pending) startDrag(pending.tile, pending.x, pending.y); }, LONG_PRESS_MS);
  }, { passive: true });
  grid.addEventListener('touchmove', function (e) {
    var t = e.touches[0];
    if (drag) { e.preventDefault(); moveDrag(t.clientX, t.clientY); return; }
    if (pending && Math.hypot(t.clientX - pending.x, t.clientY - pending.y) > 10) cancelPending();
  }, { passive: false });
  grid.addEventListener('touchend', function () { cancelPending(); if (drag) endDrag(); });
  grid.addEventListener('touchcancel', function () { cancelPending(); if (drag) endDrag(); });
  function cancelPending() { if (pending) { clearTimeout(pending.timer); pending = null; } }

  // 滑鼠：按下移動超過 6px 即拖
  var mouseDown = null;
  grid.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    var tile = e.target.closest('.tile[data-id]');
    if (!tile || e.target.closest('.tdel')) return;
    e.preventDefault();
    mouseDown = { tile: tile, x: e.clientX, y: e.clientY };
  });
  window.addEventListener('mousemove', function (e) {
    if (drag) { moveDrag(e.clientX, e.clientY); return; }
    if (mouseDown && Math.hypot(e.clientX - mouseDown.x, e.clientY - mouseDown.y) > 6) {
      startDrag(mouseDown.tile, mouseDown.x, mouseDown.y);
      mouseDown = null;
      moveDrag(e.clientX, e.clientY);
    }
  });
  window.addEventListener('mouseup', function () { mouseDown = null; if (drag) endDrag(); });

  // ───────── 放大預覽視窗 ─────────
  var modalItem = null, modalUrl = null, modalToken = 0;
  function openModal(it) {
    modalItem = it;
    var token = ++modalToken;
    var box = $('mMedia');
    box.innerHTML = '';
    if (modalUrl) { URL.revokeObjectURL(modalUrl); modalUrl = null; }
    if (it.kind === 'slide') {
      box.className = 'modal-media img slide';
      box.textContent = '讀取中…';
      showSlidePreview(it, token);
      $('mName').textContent = it.name + '（原簡報的投影片，製作時原樣保留）' + (it.hasVideo ? '　此頁含影片，請在 PowerPoint 播放' : '');
    } else {
      modalUrl = URL.createObjectURL(it.blob);
      if (it.kind === 'video') {
        box.className = 'modal-media';
        var v = document.createElement('video');
        v.src = modalUrl; v.controls = true; v.playsInline = true; v.preload = 'metadata';
        box.appendChild(v);
      } else {
        box.className = 'modal-media img';
        var img = document.createElement('img'); img.src = modalUrl; img.alt = it.name;
        box.appendChild(img);
      }
      $('mName').textContent = it.relPath + (it.noPreview ? '（此影片手機無法預覽，仍會放進投影片）' : '');
    }
    $('mInsert').hidden = !state.base;
    updateModalPos();
    $('modal').hidden = false;
  }
  async function showSlidePreview(it, token) {
    try {
      var renderer = await getRenderer();
      var res = await renderer.render(it.slide.path, 1280);
      var blob = await canvasToBlob(res.canvas, 'image/jpeg', 0.88);
      res.canvas.width = res.canvas.height = 0;
      if (token !== modalToken || modalItem !== it) return;
      modalUrl = URL.createObjectURL(blob);
      var img = document.createElement('img'); img.src = modalUrl; img.alt = it.name;
      $('mMedia').innerHTML = '';
      $('mMedia').appendChild(img);
    } catch (e) {
      if (token === modalToken) $('mMedia').textContent = '無法顯示這一頁的預覽';
    }
  }
  function updateModalPos() {
    var i = state.items.indexOf(modalItem), n = state.items.length;
    $('mTitle').textContent = '第 ' + (i + 1) + ' / ' + n + ' 張' + (modalItem.kind === 'video' ? '（影片）' : (modalItem.kind === 'slide' ? '（原簡報）' : ''));
    $('mFirst').disabled = $('mPrev').disabled = i <= 0;
    $('mLast').disabled = $('mNext').disabled = i >= n - 1;
  }
  function closeModal() {
    modalToken++;
    $('modal').hidden = true;
    $('mMedia').innerHTML = '';
    if (modalUrl) { URL.revokeObjectURL(modalUrl); modalUrl = null; }
    modalItem = null;
  }
  function moveTo(newIdx) {
    var i = state.items.indexOf(modalItem);
    if (i < 0) return;
    newIdx = Math.max(0, Math.min(state.items.length - 1, newIdx));
    state.items.splice(i, 1);
    state.items.splice(newIdx, 0, modalItem);
    hideResult(); render(); updateModalPos();
  }
  $('mClose').addEventListener('click', closeModal);
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').hidden) closeModal(); });
  $('mFirst').addEventListener('click', function () { moveTo(0); });
  $('mPrev').addEventListener('click', function () { moveTo(state.items.indexOf(modalItem) - 1); });
  $('mNext').addEventListener('click', function () { moveTo(state.items.indexOf(modalItem) + 1); });
  $('mLast').addEventListener('click', function () { moveTo(state.items.length - 1); });
  $('mDel').addEventListener('click', function () { var it = modalItem; closeModal(); removeItem(it); });
  $('mInsert').addEventListener('click', function () {
    var idx = state.items.indexOf(modalItem);
    if (idx < 0) return;
    closeModal();
    state.insert = { mode: 'after', after: idx + 1 };
    syncInsertUi();
    $('addMoreMenu').hidden = false;
    addMoreTile.setAttribute('aria-expanded', 'true');
    $('addMoreMenu').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(insertHintText());
  });

  // ───────── 製作投影片 ─────────
  $('btnMake').addEventListener('click', makePpt);

  async function makePpt() {
    if (!state.items.length) return;
    if (state.base) return makeMergedPpt();
    var outputBase = normalizedOutputBase($('outputName').value);
    $('outputName').value = outputBase;
    var fileName = outputBase + '.pptx';
    var items = state.items.slice();
    try {
      var list = [];
      for (var i = 0; i < items.length; i++) {
        busy('正在準備素材…', (i / items.length) * 20, (i + 1) + ' / ' + items.length);
        list.push(await toBuildItem(items[i]));
        await sleep(0);
      }
      var blob = await PapaPptBuilder.build({
        PptxGenJS: window.PptxGenJS, JSZip: window.JSZip, items: list,
        title: currentCoverTitle(), subtitle: SUBTITLE, outputType: 'blob',
        onProgress: function (p) {
          if (p.phase === 'layout') busy('正在排版投影片…', 22);
          else if (p.phase === 'media') busy('正在放入照片與影片…', 22 + (p.done / p.total) * 38, p.done + ' / ' + p.total);
          else if (p.phase === 'zip') busy('正在產生 PPT 檔…', 60 + p.percent * (isNative ? 0.2 : 0.4), Math.round(p.percent) + '%');
        }
      });
      await deliver(blob, fileName, items.length + 1);
    } catch (e) {
      unbusy();
      alert('製作失敗：' + (e && e.message ? e.message : e) + '\n\n若影片很大，可以分批製作。');
    }
  }

  // 有既有簡報：原有投影片原樣保留，只把新內容插進去
  async function makeMergedPpt() {
    var outputBase = normalizedOutputBase($('outputName').value);
    $('outputName').value = outputBase;
    var fileName = outputBase + '.pptx';
    var items = state.items.slice();
    try {
      var order = [];
      for (var i = 0; i < items.length; i++) {
        busy('正在準備素材…', (i / items.length) * 20, (i + 1) + ' / ' + items.length);
        order.push(items[i].kind === 'slide' ? { path: items[i].slide.path } : { item: await toBuildItem(items[i]) });
        await sleep(0);
      }
      busy('正在讀取原簡報…', 20);
      var zip = await getBaseZip();
      // 合併會直接修改這份資料，完成後下次需要時再重新載入
      state.base.zip = null; state.base.renderer = null;
      var blob = await PapaPptBuilder.mergeInto({
        PptxGenJS: window.PptxGenJS, JSZip: window.JSZip, baseZip: zip, order: order, outputType: 'blob',
        onProgress: function (p) {
          if (p.phase === 'layout') busy('正在排版新增的投影片…', 22);
          else if (p.phase === 'media') busy('正在放入照片與影片…', 22 + (p.done / p.total) * 38, p.done + ' / ' + p.total);
          else if (p.phase === 'zip') busy('正在產生 PPT 檔…', 60 + p.percent * (isNative ? 0.2 : 0.4), Math.round(p.percent) + '%');
        }
      });
      await deliver(blob, fileName, items.length);
    } catch (e) {
      unbusy();
      alert('製作失敗：' + (e && e.message ? e.message : e) + '\n\n原簡報檔案不會被改動；若影片很大，可以分批製作。');
    }
  }

  async function toBuildItem(it) {
    if (it.kind === 'video') {
      return {
        type: 'video', ext: 'mp4', w: it.w, h: it.h,
        cover: it.coverBlob ? await blobToDataURL(it.coverBlob) : undefined,
        getData: function () { return Promise.resolve(it.blob); }
      };
    }
    var ext = it.reencode ? 'jpeg' : (it.ext === 'jpg' ? 'jpeg' : it.ext);
    return {
      type: 'image', ext: ext, w: it.w, h: it.h,
      getData: it.reencode ? function () { return reencode(it); } : function () { return Promise.resolve(it.blob); }
    };
  }
  // 轉正（EXIF 方向）或 WEBP 轉 JPEG，確保 PowerPoint 顯示正確
  async function reencode(it) {
    var url = URL.createObjectURL(it.blob);
    try {
      var img = await loadImg(url);
      var c = drawScaled(img, img.naturalWidth, img.naturalHeight, MAX_REENCODE);
      var b = await canvasToBlob(c, 'image/jpeg', 0.92);
      c.width = c.height = 0;
      return b;
    } finally { URL.revokeObjectURL(url); }
  }

  async function deliver(blob, fileName, slideCount) {
    var size = fmtSize(blob.size);
    var btns = $('resultBtns');
    btns.innerHTML = '';
    if (!isNative) {
      if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
      state.downloadUrl = URL.createObjectURL(blob);
      var download = function () {
        var a = document.createElement('a');
        a.href = state.downloadUrl; a.download = fileName;
        document.body.appendChild(a); a.click(); a.remove();
      };
      download();
      unbusy();
      $('resultText').textContent = fileName + '（' + size + '）已開始下載。';
      addBtn('📥 再下載一次', download, true);
    } else {
      var CHUNK = 3 * 512 * 1024; // 1.5MB（3 的倍數，base64 不會斷在中間）
      await NativeFiles.saveBegin({ fileName: fileName });
      for (var off = 0; off < blob.size; off += CHUNK) {
        busy('正在儲存到手機…', 80 + (off / blob.size) * 18, Math.round(off / blob.size * 100) + '%');
        var dataUrl = await blobToDataURL(blob.slice(off, off + CHUNK));
        await NativeFiles.saveAppend({ data: dataUrl.slice(dataUrl.indexOf(',') + 1) });
      }
      busy('正在儲存到手機…', 99);
      var r = await NativeFiles.saveFinish({ mimeType: PapaPptBuilder.PPTX_MIME });
      unbusy();
      $('resultText').textContent = fileName + '（' + size + '）已存到：' + r.location;
      addBtn('📂 開啟', function () {
        NativeFiles.openFile({ uri: r.uri }).catch(function (e) { alert(e.message || e); });
      }, true);
      addBtn('📤 分享（LINE、Email…）', function () {
        NativeFiles.shareFile({ uri: r.uri }).catch(function (e) { alert(e.message || e); });
      });
    }
    var archiveBtn = addBtn('☁️ 上傳歸檔', function () {
      archiveUpload(blob, fileName, slideCount, archiveBtn);
    });
    $('result').hidden = false;
    $('result').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function addBtn(text, fn, main) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = text;
    if (main) b.className = 'main';
    b.addEventListener('click', fn);
    $('resultBtns').appendChild(b);
    return b;
  }

  // ───────── 上傳歸檔（GitHub Release） ─────────
  var archiveApi = window.PapaArchiver && window.PAPA_ARCHIVE ? PapaArchiver.create(window.PAPA_ARCHIVE) : null;
  async function archiveUpload(blob, fileName, slideCount, btn) {
    if (!archiveApi) return;
    if (!PapaArchiver.getToken()) {
      toast('請先設定管理者金鑰，設定好再按一次「上傳歸檔」');
      PapaTokenUI.open(archiveApi);
      return;
    }
    if (!confirm('歸檔是公開的，任何人都能下載這份投影片。\n確定要上傳嗎？')) return;
    btn.disabled = true;
    try {
      busy('正在上傳歸檔…', 0, '0%');
      var deck = await archiveApi.uploadDeck({
        token: PapaArchiver.getToken(), blob: blob, title: fileName.replace(/\.pptx$/i, ''),
        slides: slideCount, source: 'papa',
        onPhase: function () { busy('已傳到 GitHub，正在組裝成下載檔…', 100, '約 1～3 分鐘，請不要關閉'); },
        onProgress: function (done, total) {
          busy('正在上傳歸檔…請不要關閉', done / total * 100, Math.round(done / total * 100) + '%（' + fmtSize(done) + ' / ' + fmtSize(total) + '）');
        }
      });
      unbusy();
      btn.textContent = '✅ 已歸檔';
      sessionStorage.removeItem('papa.archive.cache');
      $('resultText').textContent += ' 已上傳歸檔。';
      addBtn('📚 查看歸檔頁', function () { location.href = 'archive.html'; });
      addBtn('🔗 複製下載連結', function () {
        navigator.clipboard.writeText(deck.downloadUrl).then(
          function () { toast('已複製下載連結'); },
          function () { prompt('請複製下載連結：', deck.downloadUrl); });
      });
    } catch (e) {
      unbusy();
      btn.disabled = false;
      alert('上傳歸檔失敗：' + e.message + '\n\n投影片檔案已另外存好，可以稍後再試。');
    }
  }
  function hideResult() { $('result').hidden = true; }

  // 啟動
  if (NativeFiles) NativeFiles.clearCache().catch(function () {});
  $('coverTitle').value = state.coverTitle;
  $('outputName').value = state.outputBase;
  $('thumbnailSize').value = state.thumbnailSize;
  $('thumbnailSizeText').textContent = state.thumbnailSize + 'px';
  grid.style.setProperty('--thumb-size', state.thumbnailSize + 'px');
  render();
})();
