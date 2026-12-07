/* 產生 PPTX：先用 PptxGenJS 排版（媒體用極小的佔位資料），
 * 再用 JSZip 把佔位資料換成真正的圖片/影片原始檔（不經 base64，手機記憶體較省）。
 * mergeInto：把新圖片/影片頁插入「既有簡報」，原有投影片原樣保留。 */
(function (root) {
  'use strict';
  var SLIDE_W = 13.333, SLIDE_H = 7.5, MARGIN = 0.5;
  var PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  var SLIDE_CT = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
  var SLIDE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';

  function fitContain(w, h, boxW, boxH) {
    w = w > 0 ? w : 16; h = h > 0 ? h : 9;
    var r = Math.min(boxW / w, boxH / h);
    return { w: w * r, h: h * r };
  }
  function toB64(s) {
    return typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'ascii').toString('base64');
  }
  function keyOf(i) { return 'PPHX-' + String(i).padStart(6, '0') + '-END'; }
  function escapeXml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function getInput() {
    return root.PapaPptxInput || (typeof require === 'function' ? require('./pptxinput.js') : null);
  }

  // 把每個 item 排成一張投影片，佔位資料登記到 swaps
  function addMediaSlides(pptx, items, W, H, swaps, opts) {
    items.forEach(function (it, i) {
      var key = keyOf(i);
      swaps[key] = it;
      var ph = toB64(key);
      var s = pptx.addSlide();
      var box;
      if (it.type === 'video') {
        // 影片：貼滿投影片、等比例，比例不同時補黑邊；按一下播放、不循環
        s.background = { color: '000000' };
        box = fitContain(it.w, it.h, W, H);
        var m = {
          type: 'video', data: 'video/mp4;base64,' + ph, extn: 'mp4',
          x: (W - box.w) / 2, y: (H - box.h) / 2, w: box.w, h: box.h
        };
        if (it.cover) m.cover = it.cover;
        s.addMedia(m);
      } else {
        // 圖片：保留 0.5 吋邊界、等比例置中
        if (opts.imageBackground) s.background = { color: opts.imageBackground };
        var cw = W - 2 * MARGIN, ch = H - 2 * MARGIN;
        box = fitContain(it.w, it.h, cw, ch);
        s.addImage({
          data: 'image/' + it.ext + ';base64,' + ph,
          x: MARGIN + (cw - box.w) / 2, y: MARGIN + (ch - box.h) / 2, w: box.w, h: box.h
        });
      }
    });
  }

  /**
   * opts.items: [{ type:'image'|'video', ext:'jpeg'|'png'|'gif'|'bmp'|'mp4', w, h,
   *               cover?: 'data:image/png;base64,...', getData: async () => Blob|Buffer }]
   */
  async function build(opts) {
    var PptxGenJS = opts.PptxGenJS, JSZip = opts.JSZip, items = opts.items;
    var onProgress = opts.onProgress || function () {};
    var pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 吋，與原程式相同
    pptx.title = opts.title || '';

    // ── 首頁：樸素淡米色背景（沿用原程式設定）──
    var s0 = pptx.addSlide();
    s0.background = { color: 'F5F0E6' };
    s0.addText(opts.title || '', {
      x: 0.5, y: 2.2, w: SLIDE_W - 1, h: 1.6, fontSize: 44, fontFace: '微軟正黑體',
      color: '503C28', align: 'center', valign: 'middle', isTextBox: true
    });
    if (opts.subtitle) {
      s0.addText(opts.subtitle, {
        x: 0.5, y: 4.0, w: SLIDE_W - 1, h: 1.0, fontSize: 28, fontFace: '微軟正黑體',
        color: '64503C', align: 'center', valign: 'middle', isTextBox: true
      });
    }

    var swaps = {};
    addMediaSlides(pptx, items, SLIDE_W, SLIDE_H, swaps, {});

    onProgress({ phase: 'layout' });
    var ab = await pptx.write({ outputType: 'arraybuffer' });
    var zip = await JSZip.loadAsync(ab);
    ab = null;

    var names = Object.keys(zip.files).filter(function (n) { return n.indexOf('ppt/media/') === 0; });
    var total = items.length, done = 0;
    for (var k = 0; k < names.length; k++) {
      var f = zip.file(names[k]);
      if (!f) continue;
      var u8 = await f.async('uint8array');
      if (u8.length > 40) continue;
      var s = String.fromCharCode.apply(null, Array.prototype.slice.call(u8));
      var it = swaps[s];
      if (!it) continue;
      var data = await it.getData();
      zip.file(names[k], data, { compression: 'STORE', binary: true });
      done++;
      onProgress({ phase: 'media', done: done, total: total });
    }
    if (done !== total) throw new Error('媒體寫入數量不符（' + done + '/' + total + '）');

    return zip.generateAsync({
      type: opts.outputType || 'blob', mimeType: PPTX_MIME,
      compression: 'DEFLATE', compressionOptions: { level: 6 }
    }, function (meta) { onProgress({ phase: 'zip', percent: meta.percent }); });
  }

  // ───────── 合併到既有簡報 ─────────
  // 從根關聯出發，列出所有「可到達」的部件
  async function reachableParts(zip, Input) {
    var graph = {};
    var relFiles = Object.keys(zip.files).filter(function (n) { return /(^|\/)_rels\/[^/]*\.rels$/.test(n) && !zip.files[n].dir; });
    for (var i = 0; i < relFiles.length; i++) {
      var n = relFiles[i];
      var src = n === '_rels/.rels' ? '' : n.replace(/_rels\/([^/]*)\.rels$/, '$1');
      var rels = Input.parseRels(await zip.file(n).async('string'));
      graph[src] = rels.filter(function (r) { return !r.external; }).map(function (r) { return Input.resolvePart(src, r.target); });
    }
    var seen = {}, queue = [''];
    seen[''] = true;
    while (queue.length) {
      var cur = queue.pop();
      (graph[cur] || []).forEach(function (t) { if (!seen[t]) { seen[t] = true; queue.push(t); } });
    }
    delete seen[''];
    return seen;
  }

  async function pickBlankLayout(zip) {
    var names = Object.keys(zip.files).filter(function (n) { return /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n); });
    if (!names.length) throw new Error('原簡報沒有版面配置，無法加入新內容');
    var best = null, bestScore = Infinity;
    for (var i = 0; i < names.length; i++) {
      var xml = await zip.file(names[i]).async('string');
      var head = (/<(?:\w+:)?sldLayout\b[^>]*>/.exec(xml) || [''])[0];
      var score = (xml.match(/<(?:\w+:)?ph\b/g) || []).length;
      if (/\btype="blank"/.test(head)) score -= 1000;
      else if (/<(?:\w+:)?cSld\b[^>]*name="(?:Blank|空白)/i.test(xml)) score -= 500;
      if (score < bestScore) { bestScore = score; best = names[i]; }
    }
    return best;
  }

  // 依最終順序重建章節（sectionLst）；新頁歸入前一頁所在的章節
  function rebuildSections(presXml, seq) {
    var m = /(<(\w+):sectionLst\b[^>]*>)([\s\S]*?)(<\/\2:sectionLst>)/.exec(presXml);
    if (!m) return presXml;
    var pfx = m[2], body = m[3];
    var sections = [], idToSec = {};
    var re = new RegExp('<' + pfx + ':section\\b([^>]*)>([\\s\\S]*?)</' + pfx + ':section>', 'g'), sm;
    while ((sm = re.exec(body))) {
      var idx = sections.length;
      sections.push({ attrs: sm[1], ids: [] });
      var idRe = /<\w+:sldId\b[^>]*\bid="(\d+)"/g, im;
      while ((im = idRe.exec(sm[2]))) idToSec[im[1]] = idx;
    }
    if (!sections.length) return presXml;
    var cur = 0;
    seq.forEach(function (e) {
      var own = e.isNew ? 0 : (idToSec[e.id] || 0);
      cur = Math.max(cur, own);
      sections[cur].ids.push(e.id);
    });
    var out = sections.map(function (s) {
      var list = s.ids.length
        ? '<' + pfx + ':sldIdLst>' + s.ids.map(function (id) { return '<' + pfx + ':sldId id="' + id + '"/>'; }).join('') + '</' + pfx + ':sldIdLst>'
        : '<' + pfx + ':sldIdLst/>';
      return '<' + pfx + ':section' + s.attrs + '>' + list + '</' + pfx + ':section>';
    }).join('');
    return presXml.replace(m[0], function () { return m[1] + out + m[4]; });
  }

  /**
   * opts.baseZip: 已載入的原簡報 JSZip（會被直接修改）
   * opts.order: 最終順序，[{ path: 'ppt/slides/slide3.xml' } | { item: buildItem }]
   */
  async function mergeInto(opts) {
    var PptxGenJS = opts.PptxGenJS, JSZip = opts.JSZip, zip = opts.baseZip, order = opts.order;
    var onProgress = opts.onProgress || function () {};
    var Input = getInput();
    var pres = await Input.parsePresentation(zip);
    var baseByPath = {};
    pres.slides.forEach(function (s) { baseByPath[s.path] = s; });
    var keep = {};
    order.forEach(function (o) {
      if (o.path) {
        if (!baseByPath[o.path]) throw new Error('找不到原簡報的投影片：' + o.path);
        keep[o.path] = true;
      }
    });
    var newItems = order.filter(function (o) { return o.item; }).map(function (o) { return o.item; });
    var reach0 = await reachableParts(zip, Input);

    var ctPath = '[Content_Types].xml';
    var ct = await zip.file(ctPath).async('string');
    var relsXml = await zip.file(pres.relsPath).async('string');
    var presXml = pres.presXml;

    // ── 1. 新頁：用原簡報尺寸排版，再把部件搬進原簡報 ──
    var newSlideRefs = [];
    if (newItems.length) {
      var W = pres.widthIn, H = pres.heightIn;
      var pptx = new PptxGenJS();
      pptx.defineLayout({ name: 'PAPA_BASE', width: W, height: H });
      pptx.layout = 'PAPA_BASE';
      var swaps = {};
      addMediaSlides(pptx, newItems, W, H, swaps, { imageBackground: 'FFFFFF' });
      onProgress({ phase: 'layout' });
      var ab = await pptx.write({ outputType: 'arraybuffer' });
      var nz = await JSZip.loadAsync(ab);
      ab = null;
      var nPres = await Input.parsePresentation(nz);
      if (nPres.slides.length !== newItems.length) throw new Error('新增頁數不符（' + nPres.slides.length + '/' + newItems.length + '）');

      var layoutPath = await pickBlankLayout(zip);
      var maxSlideNo = 0;
      Object.keys(zip.files).forEach(function (n) {
        var mm = /^ppt\/slides\/slide(\d+)\.xml$/.exec(n);
        if (mm) maxSlideNo = Math.max(maxSlideNo, Number(mm[1]));
      });

      // 媒體：佔位資料換成原始檔，其餘（如影片封面）直接複製；改名避免與原簡報衝突
      var mediaMap = {}, usedExt = {}, seq = 0, done = 0;
      var mediaNames = Object.keys(nz.files).filter(function (n) { return n.indexOf('ppt/media/') === 0 && !nz.files[n].dir; });
      for (var k = 0; k < mediaNames.length; k++) {
        var mn = mediaNames[k];
        var ext = mn.slice(mn.lastIndexOf('.') + 1).toLowerCase();
        var target;
        do { target = 'ppt/media/papa_new_' + (++seq) + '.' + ext; } while (zip.file(target));
        var u8 = await nz.file(mn).async('uint8array');
        var data = u8;
        if (u8.length <= 40) {
          var key = String.fromCharCode.apply(null, Array.prototype.slice.call(u8));
          if (swaps[key]) {
            data = await swaps[key].getData();
            done++;
            onProgress({ phase: 'media', done: done, total: newItems.length });
          }
        }
        zip.file(target, data, { compression: 'STORE', binary: true });
        mediaMap[mn] = target;
        usedExt[ext] = true;
      }
      if (done !== newItems.length) throw new Error('媒體寫入數量不符（' + done + '/' + newItems.length + '）');

      // Content Types：補上缺少的副檔名
      var nct = await nz.file(ctPath).async('string');
      Object.keys(usedExt).forEach(function (ext) {
        if (new RegExp('<Default\\b[^>]*Extension="' + ext + '"', 'i').test(ct)) return;
        var dm = new RegExp('<Default\\b[^>]*Extension="' + ext + '"[^>]*/>', 'i').exec(nct);
        if (dm) ct = ct.replace('</Types>', function () { return dm[0] + '</Types>'; });
      });

      var rIdSeq = 0;
      for (var si = 0; si < nPres.slides.length; si++) {
        var ns = nPres.slides[si];
        var no = ++maxSlideNo;
        var slidePath = 'ppt/slides/slide' + no + '.xml';
        var slideXml = await nz.file(ns.path).async('string');
        // 隱藏母片裝飾，避免影響滿版的圖片／影片
        slideXml = slideXml.replace(/<(\w+:)?sld\b(?![^>]*\bshowMasterSp=)/, function (m0) { return m0 + ' showMasterSp="0"'; });
        zip.file(slidePath, slideXml);

        var relsIn = Input.parseRels((await nz.file(Input.relsPathOf(ns.path)).async('string')));
        var relsOut = relsIn.filter(function (r) { return !/\/notesSlide$/.test(r.type); }).map(function (r) {
          var tg = r.target;
          if (/\/slideLayout$/.test(r.type)) tg = Input.relativeTo(slidePath, layoutPath);
          else if (!r.external) {
            var abs = Input.resolvePart(ns.path, r.target);
            if (mediaMap[abs]) tg = Input.relativeTo(slidePath, mediaMap[abs]);
          }
          return r.tag.replace(/Target="[^"]*"/, function () { return 'Target="' + escapeXml(tg) + '"'; });
        });
        zip.file(Input.relsPathOf(slidePath),
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          relsOut.join('') + '</Relationships>');

        ct = ct.replace('</Types>', function () { return '<Override PartName="/' + slidePath + '" ContentType="' + SLIDE_CT + '"/></Types>'; });
        var rId;
        do { rId = 'rIdPapa' + (++rIdSeq); } while (relsXml.indexOf('Id="' + rId + '"') >= 0);
        relsXml = relsXml.replace('</Relationships>', function () {
          return '<Relationship Id="' + rId + '" Type="' + SLIDE_REL + '" Target="slides/slide' + no + '.xml"/></Relationships>';
        });
        newSlideRefs.push({ rId: rId });
      }
    }

    // ── 2. 刪除的原有頁：移除關聯，稍後清掉不再被引用的部件 ──
    var removedIds = [];
    var relList = Input.parseRels(relsXml);
    pres.slides.forEach(function (s) {
      if (keep[s.path]) return;
      removedIds.push(s.rId);
      var rel = relList.filter(function (r) { return r.id === s.rId; })[0];
      if (rel) relsXml = relsXml.replace(rel.tag, function () { return ''; });
    });
    var cs = new RegExp('<' + pres.pfx + 'custShowLst\\b[\\s\\S]*?</' + pres.pfx + 'custShowLst>').exec(presXml);
    if (cs && removedIds.length) {
      var csNew = cs[0];
      removedIds.forEach(function (rid) {
        csNew = csNew.replace(new RegExp('<(?:\\w+:)?sldId\\b[^>]*\\b' + pres.rpfx + ':id="' + escapeRe(rid) + '"[^>]*/>', 'g'), '');
      });
      presXml = presXml.replace(cs[0], function () { return csNew; });
    }

    // ── 3. 依最終順序重建 sldIdLst ──
    var maxId = 255;
    pres.slides.forEach(function (s) { maxId = Math.max(maxId, s.id || 0); });
    var seqIds = [], nextNew = 0, entries = [];
    order.forEach(function (o) {
      if (o.path) {
        var b = baseByPath[o.path];
        entries.push(b.tag);
        seqIds.push({ id: String(b.id), isNew: false });
      } else {
        var id = ++maxId;
        entries.push('<' + pres.pfx + 'sldId id="' + id + '" ' + pres.rpfx + ':id="' + newSlideRefs[nextNew++].rId + '"/>');
        seqIds.push({ id: String(id), isNew: true });
      }
    });
    var listXml = '<' + pres.pfx + 'sldIdLst>' + entries.join('') + '</' + pres.pfx + 'sldIdLst>';
    var listRe = new RegExp('<' + pres.pfx + 'sldIdLst\\b[^>]*?(?:/>|>[\\s\\S]*?</' + pres.pfx + 'sldIdLst>)');
    if (listRe.test(presXml)) presXml = presXml.replace(listRe, function () { return listXml; });
    else presXml = presXml.replace(new RegExp('<' + pres.pfx + 'sldSz\\b'), function (m0) { return listXml + m0; });
    presXml = rebuildSections(presXml, seqIds);

    zip.file(pres.presPath, presXml);
    zip.file(pres.relsPath, relsXml);
    zip.file(ctPath, ct);

    // ── 4. 清掉不再被引用的部件（被刪除頁獨有的備忘稿、圖片、影片…）──
    var reach1 = await reachableParts(zip, Input);
    for (var part in reach0) {
      if (reach1[part] || !zip.file(part)) continue;
      zip.remove(part);
      zip.remove(Input.relsPathOf(part));
      ct = ct.replace(new RegExp('<Override\\b[^>]*PartName="/' + escapeRe(part) + '"[^>]*/>'), '');
    }
    zip.file(ctPath, ct);

    var app = zip.file('docProps/app.xml');
    if (app) {
      var appXml = await app.async('string');
      if (/<Slides>\d+<\/Slides>/.test(appXml)) zip.file('docProps/app.xml', appXml.replace(/<Slides>\d+<\/Slides>/, '<Slides>' + order.length + '</Slides>'));
    }

    return zip.generateAsync({
      type: opts.outputType || 'blob', mimeType: PPTX_MIME,
      compression: 'DEFLATE', compressionOptions: { level: 6 }
    }, function (meta) { onProgress({ phase: 'zip', percent: meta.percent }); });
  }

  var api = { build: build, mergeInto: mergeInto, fitContain: fitContain, PPTX_MIME: PPTX_MIME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PapaPptBuilder = api;
})(typeof self !== 'undefined' ? self : this);
