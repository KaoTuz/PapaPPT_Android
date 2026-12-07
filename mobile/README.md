# Papa PPT：圖片／影片轉 PPT（Android App + 網頁版）

## 功能
1. **照片和影片都能放進投影片**
   - 照片：四周留 0.5 吋邊界，等比例置中（和原本 Streamlit 版一樣）
   - MP4 影片：等比例放大貼滿整張投影片，比例不同時補黑邊；按一下才播放，不循環
2. **三種加入方式**
   - 選擇資料夾：可以勾選要不要包含子資料夾
   - 一次多選照片或影片
   - ZIP 壓縮檔
3. **製作前先檢視、調整順序**
   - 縮圖依投影片順序排列，並標上序號
   - 按住約半秒後拖動即可排序
   - 點一下縮圖可以放大預覽，或用按鈕移到最前、往前、往後、移到最後、刪除
   - **一次移動多張**：手機「按住縮圖約半秒、不要動就放開」即選取（再點其他張加選／取消）；電腦按住 Ctrl／Cmd 點縮圖加減選、Shift 點縮圖選範圍、Ctrl+A 全選、Esc 取消。選好後拖動其中一張，整組一起移動（保持彼此原本的順序）；底部操作列也可「移到最前／最後／第 N 張之後」或刪除，刪除可整批復原
   - 可依檔名（自然排序）或依時間排序，刪除後可以復原
   - 可以自訂輸出檔名與首頁標題，並用滑桿調整縮圖大小
   - 縮圖清單最後的「＋加入更多」可繼續加入資料夾、照片／影片或 ZIP
4. **首頁**：沿用米色背景與副標題「講師 高明誠」，標題預設為當天日期，可在製作前修改
5. 下載檔名預設為：`PPT_YYYY_MM_DD_HH_mm.pptx`，可在製作前修改。手機上會存到「下載 / PapaPPT」，可以直接開啟或分享
6. **開啟既有 PPT，繼續加入照片／影片**
   - 在步驟 1 按「開啟既有 PPT」選一份 `.pptx`，清單會依序列出**每一頁**的縮圖（標示「原有」，含影片的頁面另外標示）
   - 原有投影片可以拖拉換位置或刪除；沒被刪除的頁面（含備忘稿、動畫、字型等）都原樣保留，**不會覆蓋原檔**，另存成新檔（預設檔名：`原檔名_加入內容.pptx`）
   - 新加入的照片／影片，用「新加入的照片／影片要放在哪裡？」選擇：最後面、最前面，或「第 N 張之後」；也可以在縮圖預覽視窗按「在這一張之後加入新照片／影片」，或直接把新縮圖拖到想要的位置
   - 新頁面的尺寸、版面沿用原簡報（例如 4:3 也可以）；影片頁為黑底、貼滿投影片
   - 開啟既有 PPT 時不會另外加首頁；原簡報若有章節，新頁會歸入前一頁所在的章節
   - 縮圖是在手機上離線繪製的「示意縮圖」：背景、圖片、文字、色塊都會畫出來；表格、圖表等複雜內容會用灰色方塊標示。每頁一張圖片的簡報會非常接近原樣

## 用 GitHub Actions 產生 APK
1. 把壓縮檔內的 `mobile/` 和 `.github/` 兩個資料夾放到 repo 根目錄，然後 commit 並 push 到 `main`
2. 到 GitHub repo 的 **Actions** 頁面，選 **Build Android APK**，等它跑完（也可以按 **Run workflow** 手動執行）
3. 在執行結果頁面最下方的 **Artifacts** 下載 `PapaPPT-APK`，解壓縮後就是 `PapaPPT.apk`
4. 把 APK 傳到手機安裝。第一次安裝時，請允許「安裝不明來源的應用程式」

> 建置出來的是 debug 簽章的 APK，自己安裝使用沒有問題，但不能上架 Google Play。

## 在電腦上使用
直接用 Chrome 或 Edge 開啟 `mobile/www/index.html` 即可，不需要安裝 Python。
原本的 Streamlit 版 `app.py` 沒有變動，仍然可以照常使用。

## 在自己電腦用 Android Studio 建置（選用）
需要先安裝 Node.js 20 以上、JDK 21 和 Android Studio：
```
cd mobile
npm install
npx cap add android
bash scripts/patch-android.sh
npx cap sync android
npx cap open android      # 在 Android Studio 中執行 Build > Build APK
```

## 投影片歸檔頁（`archive.html`）
投影片存放在本 repo 的 **GitHub Release**（一份投影片＝一個 Release，附件是 `.pptx`，單檔上限 2 GB）。歸檔頁用 GitHub API 即時讀取清單，上傳後不用重新部署，**任何人點「下載」都不用登入**。

- 前置條件：repo 必須是 **Public**，且 Settings → Pages 的 Source 設為 **GitHub Actions**（`deploy-pages.yml` 會把 `mobile/www` 一併部署）。網址為 `https://<帳號>.github.io/<repo>/archive.html`
- 設定位置：`www/js/config.js`（`owner`、`repo`）
- **上傳／刪除只有管理者能做**：在歸檔頁最下方按「管理者設定」，貼上 GitHub **Fine-grained personal access token**（只選本 repo，Contents 設為 Read and write）。金鑰只存在該裝置的 localStorage，其他人只能瀏覽與下載。請勿在公用電腦使用
- 兩種上傳方式：① 製作完成後按「☁️ 上傳歸檔」；② 歸檔頁的「☁️ 上傳投影片」選任一 `.pptx`
- 上傳原理：GitHub 的附件上傳端點不允許網頁直接上傳，所以網頁會把檔案分塊傳到 repo，再由 `.github/workflows/archive-deck.yml`（**必須已在 main 分支**）組裝成 Release，約需 1～3 分鐘；到 Actions 頁面的 **Archive deck** 可查看進度或失敗原因
- 備援：也可以直接到 GitHub 網頁的 Releases 手動建立 tag 為 `deck-…` 且已發佈的 Release 並拖入 `.pptx`，歸檔頁會自動列出
- 歸檔內容是**公開**的；Release 的 tag 為 `deck-YYYYMMDD-HHMMSS`，歸檔頁只列出這類 Release，不會混入 APK 等其他 Release
- 附件檔名會轉成英數字（GitHub 會改掉中文檔名），中文名稱存在 Release 標題
- 大檔（接近 1 GB）上傳需要穩定網路，建議用 Wi-Fi；每一塊失敗會自動重試，整份失敗可直接重新上傳（不會出現半成品）

## 注意事項
- 照片和影片都在手機上處理，不會上傳到網路；只有按下「上傳歸檔」才會上傳該份投影片
- 影片很大時（例如合計超過 500 MB），舊手機可能會記憶體不足，建議分批製作
- 手機直拍照片如果帶有 EXIF 旋轉資訊，會自動轉正；WEBP 會轉成 JPEG，以確保 PowerPoint 能正常顯示
- 少數 HEVC（H.265）編碼的 MP4 在手機上無法預覽縮圖，但仍會放進投影片；能不能在 PowerPoint 播放，取決於播放的電腦
- 開啟既有 PPT 只支援 `.pptx`（舊版 `.ppt`、有密碼的檔案請先在 PowerPoint 另存／解除密碼）；整份簡報會載入記憶體，檔案很大時建議分批處理
