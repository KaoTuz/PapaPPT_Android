/* 投影片歸檔：用 GitHub Release 存放 .pptx（一份投影片 = 一個 Release）。
   UMD：瀏覽器、Android WebView、Node 測試共用。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PapaArchiver = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var API = 'https://api.github.com';
  var TAG_PREFIX = 'deck-';
  var META_RE = /<!--papa:(\{[\s\S]*?\})-->/;
  var MAX_BYTES = 1900 * 1024 * 1024; // GitHub 單一附件上限 2 GiB，留一點餘裕
  var CHUNK_BYTES = 24 * 1024 * 1024; // 每塊 base64 後約 32 MB，低於 blob API 的 100 MB 上限
  var DISPATCH_EVENT = 'papa-archive';
  var WAIT_MS = 10 * 60 * 1000;
  var POLL_MS = 4000;
  var TOKEN_KEY = 'papa.archive.token';

  function ArchiveError(message, status) {
    var e = new Error(message);
    e.name = 'ArchiveError';
    e.status = status;
    return e;
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function makeTag(d) {
    d = d || new Date();
    return TAG_PREFIX + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }

  // GitHub 會把非 ASCII 的附件檔名改掉，所以附件一律用安全的 ASCII 名稱，中文標題放在 Release 名稱
  function safeAssetName(title, tag) {
    var base = String(title || '').replace(/\.pptx$/i, '')
      .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_.-]+|[_.-]+$/g, '').replace(/_{2,}/g, '_');
    if (base.length < 3) base = tag;
    return base.slice(0, 80) + '.pptx';
  }

  function parseMeta(body) {
    var m = META_RE.exec(body || '');
    if (!m) return {};
    try { return JSON.parse(m[1]) || {}; } catch (e) { return {}; }
  }

  // 只收「deck- 開頭、已發佈、有 .pptx 附件」的 Release；其他（例如 APK）一律略過
  function parseRelease(r) {
    if (!r || r.draft || typeof r.tag_name !== 'string' || r.tag_name.indexOf(TAG_PREFIX) !== 0) return null;
    var assets = (r.assets || []).filter(function (a) { return /\.pptx$/i.test(a.name) && a.state !== 'starter'; });
    if (!assets.length) return null;
    var a = assets[0], meta = parseMeta(r.body);
    return {
      id: r.id, tag: r.tag_name, title: r.name || r.tag_name,
      date: r.published_at || r.created_at, size: a.size,
      slides: typeof meta.slides === 'number' ? meta.slides : null, source: meta.source || null,
      downloadUrl: a.browser_download_url, htmlUrl: r.html_url
    };
  }

  function headers(token, extra) {
    var h = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) h.Authorization = 'Bearer ' + token;
    for (var k in extra) h[k] = extra[k];
    return h;
  }

  async function apiError(res, fallback) {
    var msg = '';
    try { msg = (await res.json()).message || ''; } catch (e) { /* 非 JSON */ }
    if (res.status === 401) return ArchiveError('金鑰無效或已過期，請到「管理者設定」重新貼上。', 401);
    if (res.status === 403 && res.headers && res.headers.get && res.headers.get('x-ratelimit-remaining') === '0') {
      return ArchiveError('查詢次數太多，請稍後再試（約一小時內恢復）。', 403);
    }
    if (res.status === 403 || res.status === 404) {
      return ArchiveError(fallback + '：沒有權限，請確認金鑰有此 repo 的「Contents: Read and write」權限。', res.status);
    }
    return ArchiveError(fallback + '（' + res.status + (msg ? '：' + msg : '') + '）', res.status);
  }

  function create(opts) {
    var owner = opts.owner, repo = opts.repo;
    var fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch.bind(self) : null);
    var postFn = opts.post || xhrPost;
    var sleepFn = opts.sleep || sleep;
    var repoPath = API + '/repos/' + owner + '/' + repo;

    async function listDecks(token) {
      var out = [];
      for (var page = 1; page <= 10; page++) {
        var res;
        try {
          res = await fetchFn(repoPath + '/releases?per_page=100&page=' + page, { headers: headers(token) });
        } catch (e) { throw ArchiveError('連不上網路，請檢查網路後再試。'); }
        if (!res.ok) throw await apiError(res, '讀取清單失敗');
        var arr = await res.json();
        arr.forEach(function (r) { var d = parseRelease(r); if (d) out.push(d); });
        if (arr.length < 100) break;
      }
      out.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
      return out;
    }

    async function verifyToken(token) {
      var res;
      try { res = await fetchFn(repoPath, { headers: headers(token) }); }
      catch (e) { throw ArchiveError('連不上網路，請檢查網路後再試。'); }
      if (!res.ok) throw await apiError(res, '金鑰驗證失敗');
      var info = await res.json();
      if (!info.permissions || !info.permissions.push) {
        throw ArchiveError('這把金鑰沒有寫入權限，請建立有「Contents: Read and write」權限的金鑰。', 403);
      }
      return true;
    }

    async function jsonCall(token, method, path, body, what) {
      var res;
      try {
        res = await fetchFn(repoPath + path, {
          method: method, headers: headers(token, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined
        });
      } catch (e) { throw ArchiveError('連不上網路，請檢查網路後再試。'); }
      if (!res.ok) throw await apiError(res, what);
      return res.status === 204 ? null : res.json();
    }

    // 瀏覽器不能直接上傳 Release 附件（uploads.github.com 不支援 CORS），改成：
    // 1) 把檔案切塊，逐塊存成 git blob（api.github.com 支援 CORS）
    // 2) 送出 repository_dispatch，由 GitHub Actions 把 blob 接回 .pptx 並建立 Release
    // 3) 輪詢直到 Release 出現
    async function uploadDeck(o) {
      var blob = o.blob, token = o.token;
      if (!token) throw ArchiveError('尚未設定金鑰。');
      if (blob.size > MAX_BYTES) throw ArchiveError('檔案超過 1.9 GB，無法歸檔。');
      var title = String(o.title || '').trim() || 'PPT';
      var tag = makeTag(o.now);
      var count = Math.max(1, Math.ceil(blob.size / CHUNK_BYTES));
      var shas = [], sent = 0;
      for (var i = 0; i < count; i++) {
        var part = blob.slice(i * CHUNK_BYTES, Math.min(blob.size, (i + 1) * CHUNK_BYTES));
        var base = sent;
        shas.push(await putChunk(token, part, function (loaded) {
          if (o.onProgress) o.onProgress(Math.min(blob.size, base + loaded), blob.size);
        }));
        sent += part.size;
        if (o.onProgress) o.onProgress(sent, blob.size);
      }
      if (o.onPhase) o.onPhase('assemble');
      await jsonCall(token, 'POST', '/dispatches', {
        event_type: DISPATCH_EVENT,
        client_payload: {
          tag: tag, title: title, asset: safeAssetName(title, tag), size: blob.size,
          slides: o.slides > 0 ? Math.floor(o.slides) : 0, source: o.source || 'papa', blobs: shas
        }
      }, '通知組裝失敗');
      return waitForDeck(token, tag, o);
    }

    async function putChunk(token, part, onLoaded) {
      var b64 = await blobToBase64(part);
      var body = '{"encoding":"base64","content":"' + b64 + '"}';
      var lastErr;
      for (var attempt = 1; attempt <= 3; attempt++) {
        try {
          var r = await postFn(repoPath + '/git/blobs', body, headers(token, { 'Content-Type': 'application/json' }), onLoaded);
          if (r.status === 201 && r.json && r.json.sha) return r.json.sha;
          lastErr = r.status === 401 ? ArchiveError('金鑰無效或已過期，請到「管理者設定」重新貼上。', 401)
            : ArchiveError('上傳失敗（' + r.status + (r.json && r.json.message ? '：' + r.json.message : '') + '）', r.status);
          if (r.status === 401 || r.status === 404 || r.status === 422) throw lastErr;
        } catch (e) {
          if (e.status === 401 || e.status === 404 || e.status === 422) throw e;
          lastErr = e;
        }
        if (attempt < 3) await sleepFn(attempt * 2000);
      }
      throw lastErr;
    }

    async function waitForDeck(token, tag, o) {
      var deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        await sleepFn(POLL_MS);
        var res;
        try { res = await fetchFn(repoPath + '/releases/tags/' + encodeURIComponent(tag), { headers: headers(token) }); }
        catch (e) { continue; }
        if (res.ok) { var deck = parseRelease(await res.json()); if (deck) return deck; }
        else if (res.status !== 404) throw await apiError(res, '確認歸檔結果失敗');
        if (o.onPhase) o.onPhase('assemble');
      }
      throw ArchiveError('檔案已送到 GitHub，但組裝超過時間。請到 repo 的 Actions 頁面查看「Archive deck」的執行結果。');
    }

    async function deleteDeck(token, deck) {
      await jsonCall(token, 'DELETE', '/releases/' + deck.id, null, '刪除失敗');
      try { await jsonCall(token, 'DELETE', '/git/refs/tags/' + encodeURIComponent(deck.tag), null, '刪除標籤失敗'); }
      catch (e) { if (e.status !== 404 && e.status !== 422) throw e; }
    }

    return { listDecks: listDecks, verifyToken: verifyToken, uploadDeck: uploadDeck, deleteDeck: deleteDeck };
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { var s = String(fr.result); resolve(s.slice(s.indexOf(',') + 1)); };
      fr.onerror = function () { reject(ArchiveError('讀取檔案失敗，請重新選擇檔案。')); };
      fr.readAsDataURL(blob);
    });
  }

  // 用 XHR 才有上傳進度
  function xhrPost(url, body, hdrs, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      for (var k in hdrs) xhr.setRequestHeader(k, hdrs[k]);
      xhr.upload.onprogress = function (e) {
        if (onProgress && e.lengthComputable) onProgress(e.loaded * 0.75); // base64 會膨脹約 4/3，換算回原始檔案大小
      };
      xhr.onload = function () {
        var json = null;
        try { json = JSON.parse(xhr.responseText); } catch (e) { /* 非 JSON */ }
        resolve({ status: xhr.status, json: json });
      };
      xhr.onerror = function () { reject(ArchiveError('上傳中斷：網路不穩，請改用 Wi-Fi 後重試。')); };
      xhr.send(body);
    });
  }

  // 金鑰只存在這台裝置
  function getToken(storage) { try { return (storage || localStorage).getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(token, storage) { (storage || localStorage).setItem(TOKEN_KEY, token); }
  function clearToken(storage) { try { (storage || localStorage).removeItem(TOKEN_KEY); } catch (e) { /* 忽略 */ } }

  return {
    create: create, parseRelease: parseRelease, safeAssetName: safeAssetName, makeTag: makeTag,
    parseMeta: parseMeta, getToken: getToken, setToken: setToken, clearToken: clearToken,
    MAX_BYTES: MAX_BYTES, TAG_PREFIX: TAG_PREFIX
  };
});
