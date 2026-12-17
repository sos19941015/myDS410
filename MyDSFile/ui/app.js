(function () {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  }

  var IMG_EXT = { jpg: 1, jpeg: 1, jpe: 1, png: 1, gif: 1, bmp: 1, webp: 1, tif: 1, tiff: 1, heic: 1, heif: 1 };
  var HEIC_EXT = { heic: 1, heif: 1 };
  var VID_EXT = { mp4: 1, mov: 1, m4v: 1, mkv: 1, avi: 1, webm: 1, "3gp": 1 };
  var MAX_HEIC_CACHE = 5;

  var urlParams = new URLSearchParams(location.search);
  var initialToken = urlParams.get("SynoToken") || "";
  if (!initialToken) {
    try { initialToken = (window.parent && window.parent.SYNO && window.parent.SYNO.SDS && window.parent.SYNO.SDS.Session && window.parent.SYNO.SDS.Session.SynoToken) || ""; } catch (e) {}
  }
  var isInDsm = urlParams.get("inDsm") === "1" || (window.self !== window.top);
  var isStandalonePwa = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || !!window.navigator.standalone;
  var deferredInstallPrompt = null;

  var state = {
    token: initialToken,
    cwd: "/",
    items: [],
    viewMode: localStorage.getItem("mydsfile_view") || "grid",
    previewList: [],
    previewIdx: -1,
    lbOpen: false,
    lbPushedState: false,
    activeLoadSeq: 0,
    activeAbort: null,
    prefetchAbort: null,
    heifMod: null,
    heicCache: new Map(), // path -> { url, blob, w, h, bytes }
    heicInFlight: new Map(), // path -> Promise
    zoom: { scale: 1, tx: 0, ty: 0 }
  };

  var loginView = document.getElementById("loginView");
  var appView = document.getElementById("appView");
  var loginForm = document.getElementById("loginForm");
  var loginErr = document.getElementById("loginErr");
  var btnUp = document.getElementById("btnUp");
  var breadcrumbs = document.getElementById("breadcrumbs");
  var fileContainer = document.getElementById("fileContainer");
  var searchBox = document.getElementById("searchBox");
  var uploadBar = document.getElementById("uploadBar");
  var btnPwaInfo = document.getElementById("btnPwaInfo");
  var dsmBanner = document.getElementById("dsmBanner");
  var pwaModal = document.getElementById("pwaModal");
  var pwaUrlInput = document.getElementById("pwaUrlInput");
  var btnNativeInstall = document.getElementById("btnNativeInstall");

  function getCanonicalPwaUrl() {
    var basePath = location.pathname.replace(/[^/]*$/, "") + "index.html";
    return location.origin + basePath;
  }

  function copyText(text, btn) {
    var done = function () {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = "已複製 ✓";
      setTimeout(function () { btn.textContent = old; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        pwaUrlInput.select();
        try { document.execCommand("copy"); } catch (e) {}
        done();
      });
    } else {
      pwaUrlInput.value = text;
      pwaUrlInput.select();
      try { document.execCommand("copy"); } catch (e) {}
      done();
    }
  }

  function setupPwaHelper() {
    var fullUrl = getCanonicalPwaUrl();
    document.getElementById("dsmFullUrl").textContent = fullUrl;
    document.getElementById("btnOpenStandalone").href = fullUrl;
    document.getElementById("btnOpenTab").href = fullUrl;
    pwaUrlInput.value = fullUrl;

    var tipEl = document.getElementById("pwaProtoTip");
    if (location.protocol === "https:") {
      tipEl.className = "proto-tip ok";
      tipEl.textContent = "✅ 目前連線為 HTTPS（" + location.host + "），手機掃碼或在新分頁開啟後即可直接安裝成獨立 PWA App。";
    } else {
      tipEl.className = "proto-tip warn";
      tipEl.textContent = "⚠️ 目前為 HTTP（" + location.host + "），瀏覽器仍可完整使用網頁版；若要「安裝成獨立 PWA App」，請改用 QuickConnect 或 HTTPS 網域開啟此網址。";
    }

    if (typeof qrcode === "function") {
      try {
        var qr = qrcode(0, "M");
        qr.addData(fullUrl);
        qr.make();
        document.getElementById("pwaQrBox").innerHTML = qr.createImgTag(4, 4);
      } catch (e) {}
    }

    if (isStandalonePwa) {
      btnPwaInfo.classList.add("hidden");
    }
    if (isInDsm) {
      dsmBanner.classList.remove("hidden");
    }

    btnPwaInfo.onclick = function () { pwaModal.classList.remove("hidden"); };
    document.getElementById("btnBannerQr").onclick = function () { pwaModal.classList.remove("hidden"); };
    document.getElementById("btnPwaClose").onclick = function () { pwaModal.classList.add("hidden"); };
    pwaModal.onclick = function (e) { if (e.target === pwaModal) pwaModal.classList.add("hidden"); };
    document.getElementById("btnBannerClose").onclick = function () { dsmBanner.classList.add("hidden"); };
    document.getElementById("btnBannerCopy").onclick = function () { copyText(fullUrl, this); };
    document.getElementById("btnCopyUrl").onclick = function () { copyText(fullUrl, this); };

    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      deferredInstallPrompt = e;
      btnNativeInstall.classList.remove("hidden");
    });

    btnNativeInstall.onclick = function () {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.finally(function () {
        deferredInstallPrompt = null;
        btnNativeInstall.classList.add("hidden");
      });
    };
  }

  var lightbox = document.getElementById("lightbox");
  var lbStage = document.getElementById("lbStage");
  var lbTitle = document.getElementById("lbTitle");
  var lbSub = document.getElementById("lbSub");
  var lbStatus = document.getElementById("lbStatus");
  var lbImg = document.getElementById("lbImg");
  var lbVideo = document.getElementById("lbVideo");
  var lbWorkCanvas = document.getElementById("lbWorkCanvas");
  var lbZoomReset = document.getElementById("lbZoomReset");
  var lbSaveJpg = document.getElementById("lbSaveJpg");
  var lbDownload = document.getElementById("lbDownload");
  var lbPrev = document.getElementById("lbPrev");
  var lbNext = document.getElementById("lbNext");
  var lbCounter = document.getElementById("lbCounter");

  function extOf(name) {
    var idx = name.lastIndexOf(".");
    return idx > 0 ? name.slice(idx + 1).toLowerCase() : "";
  }

  function parentOf(path) {
    if (!path || path === "/") return "/";
    var idx = path.lastIndexOf("/");
    return idx <= 0 ? "/" : path.slice(0, idx);
  }

  function fmtSize(n) {
    if (n === undefined || n === null) return "";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
    return (n / 1073741824).toFixed(2) + " GB";
  }

  function parseHash() {
    var h = location.hash ? location.hash.slice(1) : "";
    var sp = new URLSearchParams(h);
    return {
      dir: sp.get("dir") || "/",
      view: sp.get("view") || ""
    };
  }

  function makeHash(dir, viewPath) {
    var sp = new URLSearchParams();
    if (dir && dir !== "/") sp.set("dir", dir);
    if (viewPath) sp.set("view", viewPath);
    var s = sp.toString();
    return s ? "#" + s : "#";
  }

  function apiUrl(cgi, params) {
    var qs = new URLSearchParams(params);
    if (state.token) qs.set("SynoToken", state.token);
    return "/webapi/" + cgi + "?" + qs.toString();
  }

  function apiGet(cgi, params) {
    var headers = {};
    if (state.token) headers["X-SYNO-TOKEN"] = state.token;
    return fetch(apiUrl(cgi, params), { credentials: "same-origin", headers: headers })
      .then(function (r) { return r.json(); });
  }

  function thumbUrl(path, size) {
    return apiUrl("FileStation/file_thumb.cgi", {
      api: "SYNO.FileStation.Thumb",
      version: "1",
      method: "get",
      path: path,
      size: size || "small"
    });
  }

  function downloadUrl(path, mode) {
    return apiUrl("FileStation/file_download.cgi", {
      api: "SYNO.FileStation.Download",
      version: "1",
      method: "download",
      mode: mode || "open",
      path: path
    });
  }

  /* ---------------- Session & Boot ---------------- */
  function checkSessionAndBoot() {
    apiGet("FileStation/file_share.cgi", {
      api: "SYNO.FileStation.List",
      version: "1",
      method: "list_share"
    }).then(function (res) {
      if (res && res.success) {
        showApp();
      } else {
        showLogin();
      }
    }).catch(showLogin);
  }

  function showLogin() {
    closeLightboxUI();
    appView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }

  function showApp() {
    loginView.classList.add("hidden");
    appView.classList.remove("hidden");
    var initial = parseHash();
    history.replaceState({ dir: initial.dir, view: "" }, "", makeHash(initial.dir, ""));
    loadDir(initial.dir, { push: false, openView: initial.view });
  }

  loginForm.onsubmit = function (e) {
    e.preventDefault();
    loginErr.textContent = "";
    var u = document.getElementById("loginUser").value.trim();
    var p = document.getElementById("loginPass").value;
    var body = new URLSearchParams({ username: u, passwd: p });
    fetch("/webman/login.cgi", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (res && res.success) {
        state.token = res.SynoToken || "";
        showApp();
      } else {
        loginErr.textContent = "登入失敗，請檢查帳號或密碼。";
      }
    }).catch(function () {
      loginErr.textContent = "連線失敗，請確認 NAS 連線。";
    });
  };

  document.getElementById("btnLogout").onclick = function () {
    fetch("/webman/logout.cgi", { credentials: "same-origin" }).finally(function () {
      state.token = "";
      showLogin();
    });
  };

  /* ---------------- History / Back button support ---------------- */
  window.addEventListener("popstate", function () {
    if (appView.classList.contains("hidden")) return;
    var target = parseHash();
    if (!target.view && state.lbOpen) {
      closeLightboxUI();
    }
    if (target.dir !== state.cwd) {
      loadDir(target.dir, { push: false, openView: target.view });
    } else if (target.view && !state.lbOpen) {
      var idx = state.previewList.findIndex(function (p) { return p.path === target.view; });
      if (idx >= 0) openLightbox(idx, false);
    }
  });

  btnUp.onclick = function () {
    if (state.cwd !== "/") {
      loadDir(parentOf(state.cwd), { push: true });
    }
  };

  document.getElementById("btnViewMode").onclick = function () {
    state.viewMode = state.viewMode === "grid" ? "list" : "grid";
    localStorage.setItem("mydsfile_view", state.viewMode);
    renderItems();
  };

  searchBox.oninput = renderItems;

  function renderBreadcrumbs() {
    breadcrumbs.innerHTML = "";
    btnUp.classList.toggle("hidden", state.cwd === "/");
    var parts = state.cwd === "/" ? [] : state.cwd.split("/").filter(Boolean);
    var rootSpan = document.createElement("span");
    rootSpan.className = "crumb" + (parts.length === 0 ? " cur" : "");
    rootSpan.textContent = "NAS 根目錄";
    if (parts.length > 0) rootSpan.onclick = function () { loadDir("/", { push: true }); };
    breadcrumbs.appendChild(rootSpan);

    var acc = "";
    parts.forEach(function (part, idx) {
      var sep = document.createElement("span");
      sep.textContent = "/";
      sep.style.color = "#64748b";
      breadcrumbs.appendChild(sep);

      acc += "/" + part;
      var target = acc;
      var sp = document.createElement("span");
      sp.className = "crumb" + (idx === parts.length - 1 ? " cur" : "");
      sp.textContent = part;
      if (idx < parts.length - 1) sp.onclick = function () { loadDir(target, { push: true }); };
      breadcrumbs.appendChild(sp);
    });
    breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
  }

  function loadDir(path, opts) {
    opts = opts || {};
    state.cwd = path || "/";
    if (opts.push) {
      history.pushState({ dir: state.cwd, view: "" }, "", makeHash(state.cwd, ""));
    }
    searchBox.value = "";
    renderBreadcrumbs();
    fileContainer.innerHTML = '<div style="padding:20px;color:#94a3b8;">載入中...</div>';

    var req = state.cwd === "/"
      ? apiGet("FileStation/file_share.cgi", { api: "SYNO.FileStation.List", version: "1", method: "list_share" })
      : apiGet("FileStation/file_share.cgi", { api: "SYNO.FileStation.List", version: "1", method: "list", folder_path: state.cwd, additional: '["size"]' });

    req.then(function (res) {
      if (!res || !res.success) {
        if (res && res.error && (res.error.code === 119 || res.error.code === 106)) {
          showLogin();
          return;
        }
        fileContainer.innerHTML = '<div style="padding:20px;color:#f87171;">無法讀取目錄。</div>';
        return;
      }
      var list = state.cwd === "/" ? (res.data.shares || []) : (res.data.files || []);
      list.sort(function (a, b) {
        if (a.isdir !== b.isdir) return a.isdir ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-Hant");
      });
      state.items = list;
      renderItems();
      if (opts.openView) {
        var idx = state.previewList.findIndex(function (p) { return p.path === opts.openView; });
        if (idx >= 0) openLightbox(idx, false);
      }
    });
  }

  function renderItems() {
    var q = searchBox.value.trim().toLowerCase();
    var filtered = q ? state.items.filter(function (it) { return it.name.toLowerCase().indexOf(q) >= 0; }) : state.items;

    document.getElementById("btnViewMode").textContent = state.viewMode === "grid" ? "清單" : "網格";
    fileContainer.className = state.viewMode === "grid" ? "file-grid" : "file-list";
    fileContainer.innerHTML = "";

    state.previewList = filtered.filter(function (it) {
      if (it.isdir) return false;
      var e = extOf(it.name);
      return IMG_EXT[e] || VID_EXT[e];
    });

    if (!filtered.length) {
      fileContainer.innerHTML = '<div style="padding:20px;color:#94a3b8;">此資料夾沒有項目。</div>';
      return;
    }

    filtered.forEach(function (it) {
      var ext = it.isdir ? "" : extOf(it.name);
      var isVid = !it.isdir && !!VID_EXT[ext];
      var hasThumb = !it.isdir && (IMG_EXT[ext] || isVid);
      var sizeText = it.isdir ? "資料夾" : fmtSize(it.additional && it.additional.size);

      var el = document.createElement("div");
      el.className = state.viewMode === "grid" ? "card" : "row-item";

      if (state.viewMode === "grid") {
        var tb = document.createElement("div");
        tb.className = "thumb-box";
        if (hasThumb) {
          var img = document.createElement("img");
          img.loading = "lazy";
          img.src = thumbUrl(it.path, isVid ? "medium" : "small");
          img.onerror = function () {
            if (isVid && !img.dataset.triedLarge) {
              img.dataset.triedLarge = "1";
              img.src = thumbUrl(it.path, "large");
              return;
            }
            tb.innerHTML = '<span class="icon-badge">' + (isVid ? "🎬" : "📄") + '</span>';
          };
          tb.appendChild(img);
        } else {
          tb.innerHTML = '<span class="icon-badge">' + (it.isdir ? "📁" : "📄") + '</span>';
        }
        if (isVid) {
          var pb = document.createElement("span");
          pb.className = "play-badge";
          pb.textContent = "▶";
          tb.appendChild(pb);
        }
        if (ext) {
          var tag = document.createElement("span");
          tag.className = "ext-tag";
          tag.textContent = ext;
          tb.appendChild(tag);
        }
        el.appendChild(tb);

        var foot = document.createElement("div");
        foot.className = "card-foot";
        foot.innerHTML = '<div class="fname"></div><div class="fmeta"><span></span><div class="mini-ops"></div></div>';
        foot.querySelector(".fname").textContent = it.name;
        foot.querySelector(".fmeta span").textContent = sizeText;
        addOps(foot.querySelector(".mini-ops"), it);
        el.appendChild(foot);
      } else {
        var rtb = document.createElement("div");
        rtb.className = "row-thumb";
        if (hasThumb) {
          var rimg = document.createElement("img");
          rimg.loading = "lazy";
          rimg.src = thumbUrl(it.path, isVid ? "medium" : "small");
          rimg.onerror = function () {
            if (isVid && !rimg.dataset.triedLarge) {
              rimg.dataset.triedLarge = "1";
              rimg.src = thumbUrl(it.path, "large");
              return;
            }
            rtb.textContent = isVid ? "🎬" : "📄";
          };
          rtb.appendChild(rimg);
        } else {
          rtb.textContent = it.isdir ? "📁" : "📄";
        }
        el.appendChild(rtb);

        var info = document.createElement("div");
        info.className = "row-info";
        info.innerHTML = '<div class="row-name"></div><div class="row-sub"></div>';
        info.querySelector(".row-name").textContent = it.name;
        info.querySelector(".row-sub").textContent = sizeText;
        el.appendChild(info);

        var ops = document.createElement("div");
        ops.className = "mini-ops";
        addOps(ops, it);
        el.appendChild(ops);
      }

      el.onclick = function () { openItem(it); };
      fileContainer.appendChild(el);
    });
  }

  function addOps(container, it) {
    if (state.cwd === "/") return;
    var ren = document.createElement("button");
    ren.className = "mini-btn";
    ren.title = "重新命名";
    ren.textContent = "✏️";
    ren.onclick = function (e) {
      e.stopPropagation();
      var nn = prompt("輸入新名稱：", it.name);
      if (!nn || nn === it.name) return;
      apiGet("FileStation/file_rename.cgi", {
        api: "SYNO.FileStation.Rename",
        version: "1",
        method: "rename",
        path: it.path,
        name: nn
      }).then(function () { loadDir(state.cwd, { push: false }); });
    };

    var del = document.createElement("button");
    del.className = "mini-btn";
    del.title = "刪除";
    del.textContent = "🗑️";
    del.onclick = function (e) {
      e.stopPropagation();
      if (!confirm("確定刪除「" + it.name + "」？")) return;
      apiGet("FileStation/file_delete.cgi", {
        api: "SYNO.FileStation.Delete",
        version: "1",
        method: "delete",
        path: it.path
      }).then(function () { loadDir(state.cwd, { push: false }); });
    };
    container.appendChild(ren);
    container.appendChild(del);
  }

  function openItem(it) {
    if (it.isdir) {
      loadDir(it.path, { push: true });
      return;
    }
    var ext = extOf(it.name);
    if (IMG_EXT[ext] || VID_EXT[ext]) {
      var idx = state.previewList.findIndex(function (p) { return p.path === it.path; });
      openLightbox(idx >= 0 ? idx : 0, true);
    } else {
      window.open(downloadUrl(it.path, "download"), "_blank");
    }
  }

  /* ---------------- HEIC WASM Decoder + LRU Cache ---------------- */
  function getHeifMod() {
    if (!state.heifMod) {
      state.heifMod = libheif();
    }
    return state.heifMod;
  }

  function cachePut(path, entry) {
    if (state.heicCache.has(path)) {
      state.heicCache.delete(path);
    }
    state.heicCache.set(path, entry);
    while (state.heicCache.size > MAX_HEIC_CACHE) {
      var oldestKey = state.heicCache.keys().next().value;
      var old = state.heicCache.get(oldestKey);
      if (old && old.url) URL.revokeObjectURL(old.url);
      state.heicCache.delete(oldestKey);
    }
  }

  function decodeHeicToCache(path, signal) {
    if (state.heicCache.has(path)) {
      var hit = state.heicCache.get(path);
      state.heicCache.delete(path);
      state.heicCache.set(path, hit); // refresh LRU
      return Promise.resolve(hit);
    }
    if (state.heicInFlight.has(path)) {
      return state.heicInFlight.get(path);
    }

    var p = fetch(downloadUrl(path, "open"), { credentials: "same-origin", signal: signal })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer();
      })
      .then(function (buf) {
        return new Promise(function (resolve, reject) {
          setTimeout(function () {
            try {
              var heif = getHeifMod();
              var decoder = new heif.HeifDecoder();
              var data = decoder.decode(new Uint8Array(buf));
              if (!data || !data.length) throw new Error("無法解碼 HEIC");
              var img = data[0];
              var w = img.get_width();
              var h = img.get_height();
              lbWorkCanvas.width = w;
              lbWorkCanvas.height = h;
              var ctx = lbWorkCanvas.getContext("2d");
              var imgData = ctx.createImageData(w, h);
              img.display(imgData, function (out) {
                if (!out) return reject(new Error("WASM display 失敗"));
                ctx.putImageData(out, 0, 0);
                lbWorkCanvas.toBlob(function (blob) {
                  if (!blob) return reject(new Error("Canvas toBlob 失敗"));
                  var url = URL.createObjectURL(blob);
                  var entry = { url: url, blob: blob, w: w, h: h, bytes: buf.byteLength };
                  cachePut(path, entry);
                  resolve(entry);
                }, "image/jpeg", 0.92);
              });
            } catch (err) {
              reject(err);
            }
          }, 15);
        });
      })
      .finally(function () {
        state.heicInFlight.delete(path);
      });

    state.heicInFlight.set(path, p);
    return p;
  }

  function cancelPrefetch() {
    if (state.prefetchAbort) {
      state.prefetchAbort.abort();
      state.prefetchAbort = null;
    }
  }

  function prefetchAdjacent(idx) {
    cancelPrefetch();
    var candidates = [];
    if (idx + 1 < state.previewList.length) candidates.push(state.previewList[idx + 1]);
    if (idx - 1 >= 0) candidates.push(state.previewList[idx - 1]);
    if (!candidates.length) return;

    var ac = new AbortController();
    state.prefetchAbort = ac;

    function runNext(i) {
      if (ac.signal.aborted || !state.lbOpen || i >= candidates.length) return;
      var it = candidates[i];
      var ext = extOf(it.name);
      if (VID_EXT[ext]) {
        runNext(i + 1);
        return;
      }
      if (HEIC_EXT[ext]) {
        if (state.heicCache.has(it.path)) {
          runNext(i + 1);
          return;
        }
        decodeHeicToCache(it.path, ac.signal)
          .then(function () { runNext(i + 1); })
          .catch(function () {});
      } else {
        var pre = new Image();
        pre.onload = pre.onerror = function () { runNext(i + 1); };
        pre.src = downloadUrl(it.path, "open");
      }
    }
    setTimeout(function () { runNext(0); }, 250);
  }

  /* ---------------- Zoom / Pan Transform ---------------- */
  function applyTransform(animate) {
    lbImg.classList.toggle("anim", !!animate);
    lbImg.style.transform = "translate3d(" + state.zoom.tx + "px, " + state.zoom.ty + "px, 0) scale(" + state.zoom.scale + ")";
    lbZoomReset.classList.toggle("hidden", state.zoom.scale <= 1.02);
    if (state.zoom.scale > 1.02) {
      lbZoomReset.textContent = Math.round(state.zoom.scale * 100) + "%";
    }
  }

  function resetZoom(animate) {
    state.zoom.scale = 1;
    state.zoom.tx = 0;
    state.zoom.ty = 0;
    applyTransform(animate);
  }

  function clampPan() {
    if (state.zoom.scale <= 1) {
      state.zoom.tx = 0;
      state.zoom.ty = 0;
      return;
    }
    var rect = lbStage.getBoundingClientRect();
    var maxX = (rect.width * (state.zoom.scale - 1)) / 2;
    var maxY = (rect.height * (state.zoom.scale - 1)) / 2;
    state.zoom.tx = Math.max(-maxX, Math.min(maxX, state.zoom.tx));
    state.zoom.ty = Math.max(-maxY, Math.min(maxY, state.zoom.ty));
  }

  function toggleDoubleZoom(clientX, clientY) {
    if (state.zoom.scale > 1.05) {
      resetZoom(true);
    } else {
      var rect = lbStage.getBoundingClientRect();
      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      state.zoom.scale = 2.5;
      state.zoom.tx = (cx - clientX) * 1.2;
      state.zoom.ty = (cy - clientY) * 1.2;
      clampPan();
      applyTransform(true);
    }
  }

  /* ---------------- Lightbox Open / Close ---------------- */
  function openLightbox(idx, pushHistory) {
    if (idx < 0 || idx >= state.previewList.length) return;
    var it = state.previewList[idx];
    var ext = extOf(it.name);

    if (!state.lbOpen) {
      state.lbOpen = true;
      lightbox.classList.remove("hidden");
      lightbox.classList.remove("chrome-hidden");
      if (pushHistory) {
        state.lbPushedState = true;
        history.pushState({ dir: state.cwd, view: it.path }, "", makeHash(state.cwd, it.path));
      } else {
        state.lbPushedState = false;
      }
    } else {
      history.replaceState({ dir: state.cwd, view: it.path }, "", makeHash(state.cwd, it.path));
    }

    state.previewIdx = idx;
    var mySeq = ++state.activeLoadSeq;
    if (state.activeAbort) state.activeAbort.abort();
    cancelPrefetch();
    resetZoom(false);

    lbPrev.classList.toggle("hidden", idx <= 0);
    lbNext.classList.toggle("hidden", idx >= state.previewList.length - 1);
    lbCounter.textContent = (idx + 1) + " / " + state.previewList.length;

    lbImg.classList.add("hidden");
    lbVideo.classList.add("hidden");
    lbVideo.pause();
    lbVideo.src = "";
    lbSaveJpg.classList.add("hidden");
    lbZoomReset.classList.add("hidden");
    lbStatus.classList.remove("hidden");
    lbTitle.textContent = it.name;
    lbSub.textContent = fmtSize(it.additional && it.additional.size);
    lbDownload.href = downloadUrl(it.path, "download");
    lbDownload.setAttribute("download", it.name);

    if (VID_EXT[ext]) {
      lbStatus.classList.add("hidden");
      lbVideo.classList.remove("hidden");
      lbVideo.src = downloadUrl(it.path, "open");
      prefetchAdjacent(idx);
      return;
    }

    if (HEIC_EXT[ext]) {
      var cached = state.heicCache.has(it.path);
      lbStatus.textContent = cached ? "載入預載快取..." : "正在下載並於瀏覽器 WASM 解碼 HEIC...";
      var ac = new AbortController();
      state.activeAbort = ac;
      var t0 = performance.now();

      decodeHeicToCache(it.path, ac.signal)
        .then(function (entry) {
          if (mySeq !== state.activeLoadSeq || !state.lbOpen) return;
          var sec = ((performance.now() - t0) / 1000).toFixed(2);
          lbImg.onload = function () {
            if (mySeq !== state.activeLoadSeq) return;
            lbStatus.classList.add("hidden");
            lbImg.classList.remove("hidden");
            lbSaveJpg.classList.remove("hidden");
            lbSub.textContent = entry.w + "×" + entry.h + " · " + fmtSize(entry.bytes) + (cached ? " · 秒開預載" : " · WASM " + sec + "s");
            prefetchAdjacent(idx);
          };
          lbImg.src = entry.url;
        })
        .catch(function (err) {
          if (mySeq !== state.activeLoadSeq || (err && err.name === "AbortError")) return;
          lbStatus.textContent = "解碼失敗：" + (err && err.message ? err.message : err);
        });
      return;
    }

    lbStatus.textContent = "正在載入圖片...";
    lbImg.onload = function () {
      if (mySeq !== state.activeLoadSeq) return;
      lbStatus.classList.add("hidden");
      lbImg.classList.remove("hidden");
      lbSub.textContent = lbImg.naturalWidth + "×" + lbImg.naturalHeight + " · " + fmtSize(it.additional && it.additional.size);
      prefetchAdjacent(idx);
    };
    lbImg.onerror = function () {
      if (mySeq !== state.activeLoadSeq) return;
      lbStatus.textContent = "圖片載入失敗";
    };
    lbImg.src = downloadUrl(it.path, "open");
  }

  function closeLightboxUI() {
    state.lbOpen = false;
    state.activeLoadSeq++;
    if (state.activeAbort) { state.activeAbort.abort(); state.activeAbort = null; }
    cancelPrefetch();
    lbVideo.pause();
    lbVideo.src = "";
    resetZoom(false);
    lightbox.classList.add("hidden");
  }

  function requestCloseLightbox() {
    if (!state.lbOpen) return;
    if (state.lbPushedState) {
      state.lbPushedState = false;
      history.back();
    } else {
      closeLightboxUI();
      history.replaceState({ dir: state.cwd, view: "" }, "", makeHash(state.cwd, ""));
    }
  }

  lbZoomReset.onclick = function () { resetZoom(true); };

  lbSaveJpg.onclick = function () {
    var it = state.previewList[state.previewIdx];
    if (!it) return;
    var entry = state.heicCache.get(it.path);
    if (!entry || !entry.blob) return;
    var a = document.createElement("a");
    a.href = entry.url;
    a.download = it.name.replace(/\.(heic|heif)$/i, "") + ".jpg";
    a.click();
  };

  document.getElementById("lbClose").onclick = requestCloseLightbox;
  lbPrev.onclick = function (e) { e.stopPropagation(); if (state.previewIdx > 0) openLightbox(state.previewIdx - 1, false); };
  lbNext.onclick = function (e) { e.stopPropagation(); if (state.previewIdx + 1 < state.previewList.length) openLightbox(state.previewIdx + 1, false); };

  /* ---------------- Keyboard Shortcuts ---------------- */
  document.addEventListener("keydown", function (e) {
    if (!state.lbOpen) return;
    if (e.key === "Escape") {
      requestCloseLightbox();
    } else if (e.key === "ArrowLeft" && state.previewIdx > 0) {
      openLightbox(state.previewIdx - 1, false);
    } else if (e.key === "ArrowRight" && state.previewIdx + 1 < state.previewList.length) {
      openLightbox(state.previewIdx + 1, false);
    } else if (e.key === "+" || e.key === "=") {
      state.zoom.scale = Math.min(5, state.zoom.scale + 0.5);
      clampPan(); applyTransform(true);
    } else if (e.key === "-") {
      state.zoom.scale = Math.max(1, state.zoom.scale - 0.5);
      clampPan(); applyTransform(true);
    } else if (e.key === "0") {
      resetZoom(true);
    }
  });

  /* ---------------- Touch Gestures (Swipe, Pinch, Pan, Double-Tap) ---------------- */
  var touch = {
    mode: "", // "swipe" | "pan" | "pinch"
    startX: 0, startY: 0, dx: 0, dy: 0,
    startTx: 0, startTy: 0,
    pinchDist0: 0, pinchScale0: 1,
    lastTapTime: 0, tapTimer: null, moved: false
  };

  function dist2(t1, t2) {
    var dx = t1.clientX - t2.clientX;
    var dy = t1.clientY - t2.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  lbStage.addEventListener("touchstart", function (e) {
    if (!state.lbOpen || !lbVideo.classList.contains("hidden")) return;
    if (e.target === lbPrev || e.target === lbNext) return;
    touch.moved = false;
    touch.dx = 0; touch.dy = 0;

    if (e.touches.length === 2) {
      touch.mode = "pinch";
      touch.pinchDist0 = dist2(e.touches[0], e.touches[1]);
      touch.pinchScale0 = state.zoom.scale;
      lbImg.classList.remove("anim");
    } else if (e.touches.length === 1) {
      touch.startX = e.touches[0].clientX;
      touch.startY = e.touches[0].clientY;
      touch.startTx = state.zoom.tx;
      touch.startTy = state.zoom.ty;
      touch.mode = state.zoom.scale > 1.05 ? "pan" : "swipe";
      lbImg.classList.remove("anim");
    }
  }, { passive: true });

  lbStage.addEventListener("touchmove", function (e) {
    if (!state.lbOpen || !lbVideo.classList.contains("hidden")) return;
    if (touch.mode === "pinch" && e.touches.length === 2) {
      e.preventDefault();
      touch.moved = true;
      var d = dist2(e.touches[0], e.touches[1]);
      if (touch.pinchDist0 > 0) {
        state.zoom.scale = Math.max(1, Math.min(5, touch.pinchScale0 * (d / touch.pinchDist0)));
        clampPan();
        applyTransform(false);
      }
    } else if (touch.mode === "pan" && e.touches.length === 1) {
      e.preventDefault();
      touch.dx = e.touches[0].clientX - touch.startX;
      touch.dy = e.touches[0].clientY - touch.startY;
      if (Math.abs(touch.dx) > 5 || Math.abs(touch.dy) > 5) touch.moved = true;
      state.zoom.tx = touch.startTx + touch.dx;
      state.zoom.ty = touch.startTy + touch.dy;
      clampPan();
      applyTransform(false);
    } else if (touch.mode === "swipe" && e.touches.length === 1) {
      touch.dx = e.touches[0].clientX - touch.startX;
      touch.dy = e.touches[0].clientY - touch.startY;
      if (Math.abs(touch.dx) > 8 || Math.abs(touch.dy) > 8) {
        touch.moved = true;
        e.preventDefault();
        if (Math.abs(touch.dx) >= Math.abs(touch.dy)) {
          lbImg.style.transform = "translate3d(" + touch.dx + "px, 0, 0)";
        } else if (touch.dy > 0) {
          lbImg.style.transform = "translate3d(0, " + touch.dy + "px, 0) scale(" + Math.max(0.75, 1 - touch.dy / 600) + ")";
        }
      }
    }
  }, { passive: false });

  lbStage.addEventListener("touchend", function (e) {
    if (!state.lbOpen || !lbVideo.classList.contains("hidden")) return;
    if (e.target === lbPrev || e.target === lbNext) return;

    if (touch.mode === "pinch") {
      if (state.zoom.scale < 1.05) resetZoom(true);
      touch.mode = "";
      return;
    }

    if (!touch.moved && e.changedTouches.length === 1) {
      var now = Date.now();
      var cx = e.changedTouches[0].clientX;
      var cy = e.changedTouches[0].clientY;
      if (now - touch.lastTapTime < 280) {
        clearTimeout(touch.tapTimer);
        touch.lastTapTime = 0;
        toggleDoubleZoom(cx, cy);
      } else {
        touch.lastTapTime = now;
        touch.tapTimer = setTimeout(function () {
          if (state.lbOpen) lightbox.classList.toggle("chrome-hidden");
        }, 290);
      }
      touch.mode = "";
      return;
    }

    if (touch.mode === "swipe") {
      if (Math.abs(touch.dx) >= Math.abs(touch.dy) && Math.abs(touch.dx) > 55) {
        if (touch.dx < 0 && state.previewIdx + 1 < state.previewList.length) {
          openLightbox(state.previewIdx + 1, false);
        } else if (touch.dx > 0 && state.previewIdx > 0) {
          openLightbox(state.previewIdx - 1, false);
        } else {
          resetZoom(true);
        }
      } else if (touch.dy > 110 && Math.abs(touch.dy) > Math.abs(touch.dx)) {
        requestCloseLightbox();
      } else {
        resetZoom(true);
      }
    }
    touch.mode = "";
  }, { passive: true });

  /* ---------------- Desktop Mouse Wheel Zoom, Drag Pan & Double-Click ---------------- */
  lbStage.addEventListener("wheel", function (e) {
    if (!state.lbOpen || lbImg.classList.contains("hidden")) return;
    e.preventDefault();
    var delta = e.deltaY < 0 ? 0.35 : -0.35;
    state.zoom.scale = Math.max(1, Math.min(5, state.zoom.scale + delta));
    clampPan();
    applyTransform(false);
  }, { passive: false });

  lbImg.addEventListener("dblclick", function (e) {
    e.preventDefault();
    toggleDoubleZoom(e.clientX, e.clientY);
  });

  var mousePan = { active: false, sx: 0, sy: 0, stx: 0, sty: 0, moved: false };
  lbImg.addEventListener("mousedown", function (e) {
    if (state.zoom.scale <= 1.05 || e.button !== 0) return;
    mousePan.active = true;
    mousePan.moved = false;
    mousePan.sx = e.clientX; mousePan.sy = e.clientY;
    mousePan.stx = state.zoom.tx; mousePan.sty = state.zoom.ty;
    lbImg.classList.remove("anim");
  });
  window.addEventListener("mousemove", function (e) {
    if (!mousePan.active) return;
    var dx = e.clientX - mousePan.sx;
    var dy = e.clientY - mousePan.sy;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) mousePan.moved = true;
    state.zoom.tx = mousePan.stx + dx;
    state.zoom.ty = mousePan.sty + dy;
    clampPan();
    applyTransform(false);
  });
  window.addEventListener("mouseup", function () { mousePan.active = false; });

  /* ---------------- Folder Create & Upload ---------------- */
  document.getElementById("btnMkdir").onclick = function () {
    if (state.cwd === "/") { alert("請先進入一個共享資料夾"); return; }
    var name = prompt("輸入新資料夾名稱：");
    if (!name) return;
    apiGet("FileStation/file_crtfdr.cgi", {
      api: "SYNO.FileStation.CreateFolder",
      version: "1",
      method: "create",
      folder_path: state.cwd,
      name: name
    }).then(function () { loadDir(state.cwd, { push: false }); });
  };

  document.getElementById("fileInput").onchange = function (e) {
    var files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    if (state.cwd === "/") { alert("請先進入一個共享資料夾再上傳"); return; }

    uploadBar.classList.remove("hidden");
    var done = 0;
    function next() {
      if (done >= files.length) {
        uploadBar.classList.add("hidden");
        loadDir(state.cwd, { push: false });
        return;
      }
      var f = files[done];
      uploadBar.textContent = "正在上傳 (" + (done + 1) + "/" + files.length + ")：" + f.name;
      var fd = new FormData();
      fd.append("api", "SYNO.FileStation.Upload");
      fd.append("version", "1");
      fd.append("method", "upload");
      fd.append("path", state.cwd);
      fd.append("create_parents", "true");
      fd.append("overwrite", "true");
      fd.append("file", f, f.name);
      var headers = {};
      if (state.token) headers["X-SYNO-TOKEN"] = state.token;
      fetch(apiUrl("FileStation/api_upload.cgi", {}), {
        method: "POST",
        credentials: "same-origin",
        headers: headers,
        body: fd
      }).finally(function () {
        done++;
        next();
      });
    }
    next();
  };

  setupPwaHelper();
  checkSessionAndBoot();
})();
