/* 管理者設定視窗（歸檔頁與製作頁共用）：貼上 GitHub 金鑰、驗證、清除 */
(function () {
  'use strict';
  var TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

  function el(tag, props, children) {
    var e = document.createElement(tag);
    for (var k in (props || {})) {
      if (k === 'text') e.textContent = props[k]; else e[k] = props[k];
    }
    (children || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }

  // App 內的 WebView 無法直接開外部網址，交給系統瀏覽器
  function openUrl(url) {
    var Cap = window.Capacitor;
    if (Cap && Cap.isNativePlatform && Cap.isNativePlatform()) {
      Cap.registerPlugin('NativeFiles').openUrl({ url: url }).catch(function (e) { alert(e.message || e); });
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  // api：PapaArchiver.create() 的結果；onChange：金鑰變更後呼叫
  function open(api, onChange) {
    var A = window.PapaArchiver;
    var status = el('p', { className: 'tok-status', role: 'status' });
    var input = el('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'github_pat_…' });
    input.setAttribute('aria-label', 'GitHub 金鑰');
    var has = !!A.getToken();
    status.textContent = has ? '✅ 這台裝置已設定金鑰。' : '尚未設定金鑰（目前只能瀏覽與下載）。';

    var overlay = el('div', { className: 'modal', role: 'dialog' });
    overlay.setAttribute('aria-modal', 'true');
    function close() { overlay.remove(); }

    var link = el('a', { href: TOKEN_URL, text: '前往 GitHub 建立金鑰', target: '_blank', rel: 'noopener' });
    link.addEventListener('click', function (e) { e.preventDefault(); openUrl(TOKEN_URL); });

    var save = el('button', { type: 'button', className: 'tok-save', text: '儲存並驗證' });
    save.addEventListener('click', async function () {
      var t = input.value.trim();
      if (!t) { status.textContent = '請先貼上金鑰。'; return; }
      save.disabled = true; status.textContent = '驗證中…';
      try {
        await api.verifyToken(t);
        A.setToken(t); input.value = '';
        status.textContent = '✅ 驗證成功，已儲存在這台裝置。';
        if (onChange) onChange();
        setTimeout(close, 900);
      } catch (e) { status.textContent = '❌ ' + e.message; }
      save.disabled = false;
    });
    var clear = el('button', { type: 'button', className: 'danger', text: '清除這台裝置的金鑰' });
    clear.addEventListener('click', function () {
      A.clearToken(); status.textContent = '已清除。'; if (onChange) onChange();
    });
    var closeBtn = el('button', { type: 'button', text: '關閉' });
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

    var steps = el('ol', { className: 'tok-steps' }, [
      el('li', { text: '登入 GitHub，建立「Fine-grained personal access token」。' }),
      el('li', { text: 'Repository access 只選本 repo（PapaPPT_Android）。' }),
      el('li', { text: 'Permissions → Contents 設為「Read and write」。' }),
      el('li', { text: '複製金鑰貼到下方。金鑰只存在這台裝置。' })
    ]);
    var box = el('div', { className: 'modal-box tok-box' }, [
      el('h2', { text: '🔑 管理者設定' }),
      el('p', { className: 'hint', text: '只有設定金鑰的裝置可以上傳與刪除；其他人只能瀏覽、下載。請勿在公用電腦使用。' }),
      steps, el('p', {}, [link]), input, status,
      el('div', { className: 'tok-btns' }, [save, clear, closeBtn])
    ]);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    input.focus();
  }

  window.PapaTokenUI = { open: open, openUrl: openUrl };
})();
