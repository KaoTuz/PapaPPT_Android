/* 讀取既有 PPTX：解析投影片順序／尺寸（純字串處理，Node 與瀏覽器皆可用），
 * 並在瀏覽器中用 canvas 畫出每一頁的離線「示意縮圖」（圖片、背景、文字、色塊）。 */
(function (root) {
  'use strict';

  var EMU_PER_INCH = 914400;

  // ───────── 套件（OPC）小工具 ─────────
  function decodeXml(s) {
    return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  function attr(tag, name) {
    var m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag);
    return m ? decodeXml(m[1]) : null;
  }
  function parseRels(xml) {
    var out = [], re = /<Relationship\b[^>]*>/g, m;
    while ((m = re.exec(xml))) {
      out.push({
        id: attr(m[0], 'Id'), type: attr(m[0], 'Type') || '', target: attr(m[0], 'Target') || '',
        external: attr(m[0], 'TargetMode') === 'External', tag: m[0]
      });
    }
    return out;
  }
  function dirOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
  function resolvePart(source, target) {
    if (target.charAt(0) === '/') return target.slice(1);
    var parts = dirOf(source) ? dirOf(source).split('/') : [];
    target.split('/').forEach(function (seg) {
      if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg);
    });
    return parts.join('/');
  }
  function relsPathOf(part) {
    var d = dirOf(part), name = part.slice(d ? d.length + 1 : 0);
    return (d ? d + '/' : '') + '_rels/' + name + '.rels';
  }
  function relativeTo(fromPart, toPart) {
    var a = dirOf(fromPart) ? dirOf(fromPart).split('/') : [], b = toPart.split('/');
    while (a.length && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift(); }
    return a.map(function () { return '..'; }).concat(b).join('/');
  }
  async function readText(zip, path) {
    var f = zip.file(path);
    return f ? f.async('string') : null;
  }

  /** 解析簡報：回傳 { presPath, relsPath, cx, cy, widthIn, heightIn, slides:[{id, rId, path, tag}] } */
  async function parsePresentation(zip) {
    var rootRels = await readText(zip, '_rels/.rels');
    if (!rootRels) throw new Error('這不是有效的 PPTX 檔案');
    var doc = parseRels(rootRels).filter(function (r) { return /\/officeDocument$/.test(r.type); })[0];
    if (!doc) throw new Error('這不是有效的 PPTX 檔案');
    var presPath = resolvePart('', doc.target);
    var presXml = await readText(zip, presPath);
    if (!presXml) throw new Error('找不到簡報內容');
    var relsPath = relsPathOf(presPath);
    var rels = parseRels((await readText(zip, relsPath)) || '');
    var byId = {};
    rels.forEach(function (r) { byId[r.id] = r; });

    var rootM = /<(?:(\w+):)?presentation\b/.exec(presXml);
    var pfx = rootM && rootM[1] ? rootM[1] + ':' : '';
    var rm = /xmlns:(\w+)="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships"/.exec(presXml);
    var rpfx = rm ? rm[1] : 'r';

    var slides = [];
    var listM = new RegExp('<' + pfx + 'sldIdLst\\b[^>]*?(?:/>|>([\\s\\S]*?)</' + pfx + 'sldIdLst>)').exec(presXml);
    if (listM && listM[1]) {
      var re = new RegExp('<' + pfx + 'sldId\\b[^>]*>', 'g'), m;
      while ((m = re.exec(listM[1]))) {
        var rId = attr(m[0], rpfx + ':id'), rel = byId[rId];
        if (!rel) continue;
        slides.push({ id: Number(attr(m[0], 'id')), rId: rId, path: resolvePart(presPath, rel.target), tag: m[0] });
      }
    }
    var sz = new RegExp('<' + pfx + 'sldSz\\b[^>]*>').exec(presXml);
    var cx = sz ? Number(attr(sz[0], 'cx')) : 12192000, cy = sz ? Number(attr(sz[0], 'cy')) : 6858000;
    if (!(cx > 0 && cy > 0)) { cx = 12192000; cy = 6858000; }
    return {
      presPath: presPath, relsPath: relsPath, presXml: presXml, pfx: pfx, rpfx: rpfx,
      cx: cx, cy: cy, widthIn: cx / EMU_PER_INCH, heightIn: cy / EMU_PER_INCH, slides: slides
    };
  }

  // ───────── 縮圖繪製（瀏覽器） ─────────
  var MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  var SCHEME_MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
  var PRESET = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080' };

  function kids(el, ln) {
    var out = [];
    if (!el) return out;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === ln) out.push(c);
    return out;
  }
  function kid(el, ln) { return kids(el, ln)[0] || null; }
  function descend(el, ln) { return el ? (el.getElementsByTagNameNS('*', ln)[0] || null) : null; }
  function num(v, d) { var n = Number(v); return isFinite(n) && v !== null && v !== '' ? n : d; }

  function createRenderer(zip, size) {
    var docs = {}, themeCache = {};

    async function getDoc(path) {
      if (!(path in docs)) {
        var t = await readText(zip, path);
        docs[path] = t ? new DOMParser().parseFromString(t, 'application/xml') : null;
      }
      return docs[path];
    }
    async function getRels(part) {
      var t = await readText(zip, relsPathOf(part));
      return t ? parseRels(t) : [];
    }
    async function relTarget(part, type) {
      var r = (await getRels(part)).filter(function (x) { return new RegExp('/' + type + '$').test(x.type); })[0];
      return r ? resolvePart(part, r.target) : null;
    }
    async function getTheme(slidePath) {
      var layout = await relTarget(slidePath, 'slideLayout');
      var master = layout ? await relTarget(layout, 'slideMaster') : null;
      var themePath = master ? await relTarget(master, 'theme') : null;
      if (!themePath) return {};
      if (themeCache[themePath]) return themeCache[themePath];
      var d = await getDoc(themePath), map = {};
      var cs = descend(d && d.documentElement, 'clrScheme');
      if (cs) {
        for (var c = cs.firstElementChild; c; c = c.nextElementSibling) {
          var v = c.firstElementChild;
          if (v) map[c.localName] = v.getAttribute('val') === null || v.localName === 'sysClr' ? (v.getAttribute('lastClr') || 'FFFFFF') : v.getAttribute('val');
        }
      }
      themeCache[themePath] = map;
      return map;
    }
    function colorOf(fillEl, theme) {
      var sf = fillEl && fillEl.localName === 'solidFill' ? fillEl : kid(fillEl, 'solidFill');
      if (!sf || !sf.firstElementChild) return null;
      var c = sf.firstElementChild, v = c.getAttribute('val');
      if (c.localName === 'srgbClr') return '#' + v;
      if (c.localName === 'schemeClr') { var hex = theme[SCHEME_MAP[v] || v]; return hex ? '#' + hex : null; }
      if (c.localName === 'sysClr') return '#' + (c.getAttribute('lastClr') || 'FFFFFF');
      if (c.localName === 'prstClr') return '#' + (PRESET[v] || '808080');
      return null;
    }

    async function loadImage(path) {
      var f = zip.file(path);
      if (!f) return null;
      var ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      var blob = await f.async('blob');
      var url = URL.createObjectURL(blob.slice(0, blob.size, MIME_BY_EXT[ext] || blob.type));
      try {
        return await new Promise(function (res) {
          var im = new Image();
          im.onload = function () { res(im); };
          im.onerror = function () { res(null); };
          im.src = url;
        });
      } finally { URL.revokeObjectURL(url); }
    }

    // 取得 xfrm（含從版面配置／母片的預留位置繼承）
    function xfrmOf(shape) {
      var spPr = kid(shape, 'spPr') || kid(shape, 'grpSpPr');
      var x = spPr ? kid(spPr, 'xfrm') : (kid(shape, 'xfrm') || null);
      if (!x) return null;
      var off = kid(x, 'off'), ext = kid(x, 'ext');
      if (!off || !ext) return null;
      var chOff = kid(x, 'chOff'), chExt = kid(x, 'chExt');
      return {
        x: num(off.getAttribute('x'), 0), y: num(off.getAttribute('y'), 0),
        w: num(ext.getAttribute('cx'), 0), h: num(ext.getAttribute('cy'), 0),
        rot: num(x.getAttribute('rot'), 0) / 60000, flipH: x.getAttribute('flipH') === '1', flipV: x.getAttribute('flipV') === '1',
        cx: chOff ? num(chOff.getAttribute('x'), 0) : 0, cy: chOff ? num(chOff.getAttribute('y'), 0) : 0,
        cw: chExt ? num(chExt.getAttribute('cx'), 0) : 0, ch: chExt ? num(chExt.getAttribute('cy'), 0) : 0
      };
    }
    function phOf(shape) {
      var nv = kid(shape, 'nvSpPr') || kid(shape, 'nvPicPr');
      var nvPr = nv ? kid(nv, 'nvPr') : null, ph = nvPr ? kid(nvPr, 'ph') : null;
      return ph ? { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') } : null;
    }
    function findPlaceholder(doc, ph) {
      if (!doc) return null;
      var all = doc.getElementsByTagNameNS('*', 'sp'), i, p;
      for (i = 0; i < all.length; i++) {
        p = phOf(all[i]);
        if (p && ph.idx && p.idx === ph.idx) return all[i];
      }
      var alias = { ctrTitle: 'title', subTitle: 'body' };
      var want = alias[ph.type] || ph.type;
      for (i = 0; i < all.length; i++) {
        p = phOf(all[i]);
        if (p && (alias[p.type] || p.type) === want && xfrmOf(all[i])) return all[i];
      }
      return null;
    }

    function mapRect(t, r) {
      return { x: t.tx + r.x * t.sx, y: t.ty + r.y * t.sy, w: r.w * t.sx, h: r.h * t.sy };
    }

    function wrapLines(g, text, maxW) {
      var out = [], cur = '';
      text.split('\n').forEach(function (para) {
        cur = '';
        Array.prototype.forEach.call(para, function (ch) {
          var test = cur + ch;
          if (cur && g.measureText(test).width > maxW) { out.push(cur); cur = ch; } else cur = test;
        });
        out.push(cur);
      });
      return out;
    }

    function drawText(g, sp, r, scale, theme, ph) {
      var body = kid(sp, 'txBody');
      if (!body) return '';
      var bodyPr = kid(body, 'bodyPr');
      var lIns = num(bodyPr && bodyPr.getAttribute('lIns'), 91440), tIns = num(bodyPr && bodyPr.getAttribute('tIns'), 45720);
      var rIns = num(bodyPr && bodyPr.getAttribute('rIns'), 91440), bIns = num(bodyPr && bodyPr.getAttribute('bIns'), 45720);
      var anchor = (bodyPr && bodyPr.getAttribute('anchor')) || (ph && /title/i.test(ph.type) ? 'ctr' : 't');
      var defSz = ph && /title/i.test(ph.type) ? 40 : (ph && ph.type === 'subTitle' ? 24 : 18);
      var lines = [], plain = [];
      kids(body, 'p').forEach(function (p) {
        var pPr = kid(p, 'pPr'), algn = (pPr && pPr.getAttribute('algn')) || (ph && /title/i.test(ph.type) ? 'ctr' : 'l');
        var text = '', sz = 0, color = null, bold = false;
        for (var c = p.firstElementChild; c; c = c.nextElementSibling) {
          if (c.localName === 'br') { text += '\n'; continue; }
          if (c.localName !== 'r' && c.localName !== 'fld') continue;
          var t = kid(c, 't'); text += t ? t.textContent : '';
          var rPr = kid(c, 'rPr');
          if (rPr) {
            if (!sz && rPr.getAttribute('sz')) sz = Number(rPr.getAttribute('sz')) / 100;
            if (!color) color = colorOf(kid(rPr, 'solidFill'), theme);
            if (rPr.getAttribute('b') === '1') bold = true;
          }
        }
        plain.push(text);
        lines.push({ text: text, sz: sz || defSz, color: color || '#222222', bold: bold, algn: algn });
      });
      var pxPerPt = 12700 * scale, maxW = (r.w - (lIns + rIns) * scale);
      var laid = [], totalH = 0;
      lines.forEach(function (ln) {
        var px = Math.max(5, ln.sz * pxPerPt);
        g.font = (ln.bold ? 'bold ' : '') + px + 'px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
        var wrapped = ln.text ? wrapLines(g, ln.text, Math.max(10, maxW)) : [''];
        wrapped.forEach(function (w) { laid.push({ t: w, px: px, color: ln.color, bold: ln.bold, algn: ln.algn }); totalH += px * 1.2; });
      });
      g.save();
      g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
      var innerH = r.h - (tIns + bIns) * scale;
      var y = r.y + tIns * scale + (anchor === 'ctr' ? (innerH - totalH) / 2 : anchor === 'b' ? innerH - totalH : 0);
      laid.forEach(function (ln) {
        g.font = (ln.bold ? 'bold ' : '') + ln.px + 'px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
        g.fillStyle = ln.color; g.textBaseline = 'top';
        var x;
        if (ln.algn === 'ctr') { g.textAlign = 'center'; x = r.x + r.w / 2; }
        else if (ln.algn === 'r') { g.textAlign = 'right'; x = r.x + r.w - rIns * scale; }
        else { g.textAlign = 'left'; x = r.x + lIns * scale; }
        g.fillText(ln.t, x, y);
        y += ln.px * 1.2;
      });
      g.restore();
      return plain.join(' ').trim();
    }

    async function drawBlipFill(g, blipFill, slidePath, rels, r) {
      var blip = descend(blipFill, 'blip');
      var rid = blip && (blip.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed') || blip.getAttribute('r:embed'));
      var rel = rels.filter(function (x) { return x.id === rid; })[0];
      if (!rel) return false;
      var im = await loadImage(resolvePart(slidePath, rel.target));
      if (!im) return false;
      var sr = kid(blipFill, 'srcRect'), l = 0, t = 0, rr = 0, b = 0;
      if (sr) {
        l = num(sr.getAttribute('l'), 0) / 100000; t = num(sr.getAttribute('t'), 0) / 100000;
        rr = num(sr.getAttribute('r'), 0) / 100000; b = num(sr.getAttribute('b'), 0) / 100000;
      }
      var sw = im.naturalWidth * (1 - l - rr), sh = im.naturalHeight * (1 - t - b);
      if (sw > 0 && sh > 0) g.drawImage(im, im.naturalWidth * l, im.naturalHeight * t, sw, sh, r.x, r.y, r.w, r.h);
      im.src = '';
      return true;
    }

    // 回傳是否為影片、並累積文字
    async function drawShapes(g, parent, t, ctx) {
      for (var el = parent.firstElementChild; el; el = el.nextElementSibling) {
        var ln = el.localName;
        if (ln === 'AlternateContent') {
          var choice = kid(el, 'Choice') || kid(el, 'Fallback');
          if (choice) await drawShapes(g, choice, t, ctx);
          continue;
        }
        if (ln === 'grpSp') {
          var gx = xfrmOf(el);
          var nt = t;
          if (gx && gx.cw > 0 && gx.ch > 0) {
            var sx = gx.w / gx.cw, sy = gx.h / gx.ch;
            nt = { sx: t.sx * sx, sy: t.sy * sy, tx: t.tx + (gx.x - gx.cx * sx) * t.sx, ty: t.ty + (gx.y - gx.cy * sy) * t.sy };
          }
          await drawShapes(g, el, nt, ctx);
          continue;
        }
        if (ln !== 'sp' && ln !== 'pic' && ln !== 'graphicFrame' && ln !== 'cxnSp') continue;

        var ph = phOf(el), x = xfrmOf(el) || (el.localName === 'graphicFrame' ? xfrmOfFrame(el) : null);
        if (!x && ph) {
          var src = findPlaceholder(ctx.layoutDoc, ph) || findPlaceholder(ctx.masterDoc, ph);
          x = src ? xfrmOf(src) : null;
        }
        if (!x || x.w <= 0 || x.h <= 0) continue;
        var m = mapRect(t, x), r = { x: m.x * ctx.scale, y: m.y * ctx.scale, w: m.w * ctx.scale, h: m.h * ctx.scale };
        g.save();
        if (x.rot || x.flipH || x.flipV) {
          g.translate(r.x + r.w / 2, r.y + r.h / 2);
          if (x.rot) g.rotate(x.rot * Math.PI / 180);
          g.scale(x.flipH ? -1 : 1, x.flipV ? -1 : 1);
          r = { x: -r.w / 2, y: -r.h / 2, w: r.w, h: r.h };
        }
        try {
          if (ln === 'pic') {
            if (descend(el, 'videoFile')) ctx.video = true;
            var ok = await drawBlipFill(g, kid(el, 'blipFill'), ctx.slidePath, ctx.rels, r);
            if (!ok) { g.fillStyle = '#d9d9d9'; g.fillRect(r.x, r.y, r.w, r.h); }
          } else if (ln === 'graphicFrame') {
            g.fillStyle = '#ececec'; g.fillRect(r.x, r.y, r.w, r.h);
            g.strokeStyle = '#bdbdbd'; g.strokeRect(r.x, r.y, r.w, r.h);
            g.fillStyle = '#777'; g.font = Math.max(10, Math.min(r.h / 3, 28)) + 'px sans-serif';
            g.textAlign = 'center'; g.textBaseline = 'middle';
            g.fillText(descend(el, 'tbl') ? '表格' : (descend(el, 'chart') ? '圖表' : '內容'), r.x + r.w / 2, r.y + r.h / 2);
          } else if (ln === 'sp') {
            var spPr = kid(el, 'spPr');
            if (spPr) {
              var fill = colorOf(spPr, ctx.theme);
              if (fill) { g.fillStyle = fill; g.fillRect(r.x, r.y, r.w, r.h); }
              else if (kid(spPr, 'blipFill')) await drawBlipFill(g, kid(spPr, 'blipFill'), ctx.slidePath, ctx.rels, r);
            }
            var text = drawText(g, el, r, ctx.scale, ctx.theme, ph);
            if (text) {
              if (!ctx.title || (ph && /title/i.test(ph.type) && !ctx.titleIsPh)) { ctx.title = text; ctx.titleIsPh = !!(ph && /title/i.test(ph.type)); }
            }
          }
        } catch (e) { /* 單一元素失敗不影響整頁 */ }
        g.restore();
      }
    }
    function xfrmOfFrame(el) {
      var x = kid(el, 'xfrm');
      if (!x) return null;
      var off = kid(x, 'off'), ext = kid(x, 'ext');
      return off && ext ? { x: num(off.getAttribute('x'), 0), y: num(off.getAttribute('y'), 0), w: num(ext.getAttribute('cx'), 0), h: num(ext.getAttribute('cy'), 0), rot: 0 } : null;
    }

    async function findBackground(slidePath) {
      var path = slidePath, hops = ['slide', 'slideLayout', 'slideMaster'];
      for (var i = 0; i < hops.length && path; i++) {
        var d = await getDoc(path), bg = d ? descend(d.documentElement, 'bg') : null;
        if (bg) return { part: path, bgPr: kid(bg, 'bgPr') };
        path = i === 0 ? await relTarget(path, 'slideLayout') : (i === 1 ? await relTarget(path, 'slideMaster') : null);
      }
      return null;
    }

    /** 回傳 { canvas, video, title } */
    async function render(slidePath, width) {
      var height = Math.max(1, Math.round(width * size.cy / size.cx));
      var canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      var g = canvas.getContext('2d');
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height);
      var result = { canvas: canvas, video: false, title: '' };
      var doc = await getDoc(slidePath);
      if (!doc) return result;
      var ctx = {
        scale: width / size.cx, slidePath: slidePath, rels: await getRels(slidePath), theme: await getTheme(slidePath),
        layoutDoc: null, masterDoc: null, video: false, title: '', titleIsPh: false
      };
      var layoutPath = await relTarget(slidePath, 'slideLayout');
      ctx.layoutDoc = layoutPath ? await getDoc(layoutPath) : null;
      var masterPath = layoutPath ? await relTarget(layoutPath, 'slideMaster') : null;
      ctx.masterDoc = masterPath ? await getDoc(masterPath) : null;

      var bg = await findBackground(slidePath);
      if (bg && bg.bgPr) {
        var color = colorOf(bg.bgPr, ctx.theme);
        if (color) { g.fillStyle = color; g.fillRect(0, 0, width, height); }
        else if (kid(bg.bgPr, 'blipFill')) {
          try { await drawBlipFill(g, kid(bg.bgPr, 'blipFill'), bg.part, await getRels(bg.part), { x: 0, y: 0, w: width, h: height }); } catch (e) { /* 忽略 */ }
        }
      }
      var spTree = descend(doc.documentElement, 'spTree');
      if (spTree) await drawShapes(g, spTree, { sx: 1, sy: 1, tx: 0, ty: 0 }, ctx);
      result.video = ctx.video; result.title = ctx.title;
      return result;
    }
    return { render: render };
  }

  var api = {
    parsePresentation: parsePresentation, createRenderer: createRenderer,
    parseRels: parseRels, resolvePart: resolvePart, relsPathOf: relsPathOf, relativeTo: relativeTo,
    attr: attr, dirOf: dirOf, EMU_PER_INCH: EMU_PER_INCH
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PapaPptxInput = api;
})(typeof self !== 'undefined' ? self : this);
