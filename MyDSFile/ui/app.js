(function () {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  }

  var IMG_EXT = { jpg: 1, jpeg: 1, jpe: 1, png: 1, gif: 1, bmp: 1, webp: 1, tif: 1, tiff: 1, heic: 1, heif: 1 };
  var HEIC_EXT = { heic: 1, heif: 1 };
  var VID_EXT = { mp4: 1, mov: 1, m4v: 1, mkv: 1, avi: 1, webm: 1, "3gp": 1 };

  var state = {
    token: "",
    cwd: "/",
    items: [],
    viewMode: localStorage.getItem("mydsfile_view") || "grid",
    previewList: [],
    previewIdx: -1
  };

  var loginView = document.getElementById("loginView");
  var appView = document.getElementById("appView");
  var loginForm = document.getElementById("loginForm");
  var loginErr = document.getElementById("loginErr");
  var breadcrumbs = document.getElementById("breadcrumbs");
  var fileContainer = document.getElementById("fileContainer");
  var searchBox = document.getElementById("searchBox");
  var uploadBar = document.getElementById("uploadBar");

  var lightbox = document.getElementById("lightbox");
  var lbTitle = document.getElementById("lbTitle");
  var lbStatus = document.getElementById("lbStatus");
  var lbImg = document.getElementById("lbImg");
  var lbCanvas = document.getElementById("lbCanvas");
  var lbVideo = document.getElementById("lbVideo");
  var lbSaveJpg = document.getElementById("lbSaveJpg");
  var lbDownload = document.getElementById("lbDownload");

  function extOf(name) {
    var idx = name.lastIndexOf(".");
    return idx > 0 ? name.slice(idx + 1).toLowerCase() : "";
  }

  function fmtSize(n) {
    if (n === undefined || n === null) return "";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
    return (n / 1073741824).toFixed(2) + " GB";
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
    appView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }

  function showApp() {
    loginView.classList.add("hidden");
    appView.classList.remove("hidden");
    loadDir("/");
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

  document.getElementById("btnViewMode").onclick = function () {
    state.viewMode = state.viewMode === "grid" ? "list" : "grid";
    localStorage.setItem("mydsfile_view", state.viewMode);
    renderItems();
  };

  searchBox.oninput = renderItems;

  function renderBreadcrumbs() {
    breadcrumbs.innerHTML = "";
    var parts = state.cwd === "/" ? [] : state.cwd.split("/").filter(Boolean);
    var rootSpan = document.createElement("span");
    rootSpan.className = "crumb" + (parts.length === 0 ? " cur" : "");
    rootSpan.textContent = "NAS 根目錄";
    if (parts.length > 0) rootSpan.onclick = function () { loadDir("/"); };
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
      if (idx < parts.length - 1) sp.onclick = function () { loadDir(target); };
      breadcrumbs.appendChild(sp);
    });
  }

  function loadDir(path) {
    state.cwd = path;
    searchBox.value = "";
    renderBreadcrumbs();
    fileContainer.innerHTML = '<div style="padding:20px;color:#94a3b8;">載入中...</div>';

    var req = path === "/"
      ? apiGet("FileStation/file_share.cgi", { api: "SYNO.FileStation.List", version: "1", method: "list_share" })
      : apiGet("FileStation/file_share.cgi", { api: "SYNO.FileStation.List", version: "1", method: "list", folder_path: path, additional: '["size"]' });

    req.then(function (res) {
      if (!res || !res.success) {
        if (res && res.error && (res.error.code === 119 || res.error.code === 106)) {
          showLogin();
          return;
        }
        fileContainer.innerHTML = '<div style="padding:20px;color:#f87171;">無法讀取目錄。</div>';
        return;
      }
      var list = path === "/" ? (res.data.shares || []) : (res.data.files || []);
      list.sort(function (a, b) {
        if (a.isdir !== b.isdir) return a.isdir ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-Hant");
      });
      state.items = list;
      renderItems();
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
      var hasThumb = !it.isdir && (IMG_EXT[ext] || VID_EXT[ext]);
      var sizeText = it.isdir ? "資料夾" : fmtSize(it.additional && it.additional.size);

      var el = document.createElement("div");
      el.className = state.viewMode === "grid" ? "card" : "row-item";

      if (state.viewMode === "grid") {
        var tb = document.createElement("div");
        tb.className = "thumb-box";
        if (hasThumb) {
          var img = document.createElement("img");
          img.loading = "lazy";
          img.src = thumbUrl(it.path, "small");
          img.onerror = function () { tb.innerHTML = '<span class="icon-badge">📄</span>'; };
          tb.appendChild(img);
        } else {
          tb.innerHTML = '<span class="icon-badge">' + (it.isdir ? "📁" : "📄") + '</span>';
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
          rimg.className = "row-thumb";
          rimg.loading = "lazy";
          rimg.src = thumbUrl(it.path, "small");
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
      }).then(function () { loadDir(state.cwd); });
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
      }).then(function () { loadDir(state.cwd); });
    };
    container.appendChild(ren);
    container.appendChild(del);
  }

  function openItem(it) {
    if (it.isdir) {
      loadDir(it.path);
      return;
    }
    var ext = extOf(it.name);
    if (IMG_EXT[ext] || VID_EXT[ext]) {
      var idx = state.previewList.findIndex(function (p) { return p.path === it.path; });
      openLightbox(idx >= 0 ? idx : 0);
    } else {
      window.open(downloadUrl(it.path, "download"), "_blank");
    }
  }

  function openLightbox(idx) {
    if (idx < 0 || idx >= state.previewList.length) return;
    state.previewIdx = idx;
    var it = state.previewList[idx];
    var ext = extOf(it.name);

    lightbox.classList.remove("hidden");
    lbImg.classList.add("hidden");
    lbCanvas.classList.add("hidden");
    lbVideo.classList.add("hidden");
    lbVideo.pause();
    lbVideo.src = "";
    lbSaveJpg.classList.add("hidden");
    lbStatus.classList.remove("hidden");
    lbStatus.textContent = "載入中...";
    lbTitle.textContent = it.name;
    lbDownload.href = downloadUrl(it.path, "download");
    lbDownload.setAttribute("download", it.name);

    if (VID_EXT[ext]) {
      lbStatus.classList.add("hidden");
      lbVideo.classList.remove("hidden");
      lbVideo.src = downloadUrl(it.path, "open");
      return;
    }

    if (HEIC_EXT[ext]) {
      lbStatus.textContent = "正在下載並以瀏覽器 WASM 解碼 HEIC...";
      var t0 = performance.now();
      fetch(downloadUrl(it.path, "open"), { credentials: "same-origin" })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.arrayBuffer();
        })
        .then(function (buf) {
          var heif = libheif();
          var decoder = new heif.HeifDecoder();
          var data = decoder.decode(new Uint8Array(buf));
          if (!data || !data.length) throw new Error("無法解碼 HEIC");
          var img = data[0];
          var w = img.get_width(), h = img.get_height();
          lbCanvas.width = w;
          lbCanvas.height = h;
          var ctx = lbCanvas.getContext("2d");
          var imgData = ctx.createImageData(w, h);
          return new Promise(function (resolve, reject) {
            img.display(imgData, function (out) {
              if (!out) return reject(new Error("WASM display 失敗"));
              ctx.putImageData(out, 0, 0);
              resolve({ w: w, h: h });
            });
          });
        })
        .then(function (meta) {
          var sec = ((performance.now() - t0) / 1000).toFixed(2);
          lbStatus.classList.add("hidden");
          lbCanvas.classList.remove("hidden");
          lbSaveJpg.classList.remove("hidden");
          lbTitle.textContent = it.name + " (" + meta.w + "×" + meta.h + " · WASM " + sec + "s)";
        })
        .catch(function (err) {
          lbStatus.textContent = "解碼失敗：" + (err && err.message ? err.message : err);
        });
      return;
    }

    lbImg.onload = function () { lbStatus.classList.add("hidden"); lbImg.classList.remove("hidden"); };
    lbImg.onerror = function () { lbStatus.textContent = "圖片載入失敗"; };
    lbImg.src = downloadUrl(it.path, "open");
  }

  lbSaveJpg.onclick = function () {
    var it = state.previewList[state.previewIdx];
    lbCanvas.toBlob(function (blob) {
      if (!blob) return;
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = (it ? it.name.replace(/\.(heic|heif)$/i, "") : "image") + ".jpg";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    }, "image/jpeg", 0.92);
  };

  document.getElementById("lbClose").onclick = function () {
    lbVideo.pause();
    lbVideo.src = "";
    lightbox.classList.add("hidden");
  };
  document.getElementById("lbPrev").onclick = function () {
    if (state.previewIdx > 0) openLightbox(state.previewIdx - 1);
  };
  document.getElementById("lbNext").onclick = function () {
    if (state.previewIdx + 1 < state.previewList.length) openLightbox(state.previewIdx + 1);
  };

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
    }).then(function () { loadDir(state.cwd); });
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
        loadDir(state.cwd);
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

  checkSessionAndBoot();
})();
