Ext.namespace("SYNO.SDS.HeicViewer");

SYNO.SDS.HeicViewer.Application = Ext.extend(SYNO.SDS.AppInstance, {
    appWindowName: "SYNO.SDS.HeicViewer.MainWindow",
    constructor: function () {
        SYNO.SDS.HeicViewer.Application.superclass.constructor.apply(this, arguments);
    }
});

Ext.define("SYNO.SDS.HeicViewer.MainWindow", {
    extend: "SYNO.SDS.AppWindow",
    constructor: function (config) {
        this.iframeId = Ext.id();
        config = Ext.apply({
            title: "HEIC 預覽 (WASM)",
            width: 960,
            height: 700,
            maximizable: true,
            minimizable: true,
            resizable: true,
            layout: "fit",
            html: '<iframe id="' + this.iframeId + '" src="about:blank" style="width:100%;height:100%;border:0;background:#111827;"></iframe>'
        }, config);
        SYNO.SDS.HeicViewer.MainWindow.superclass.constructor.call(this, config);
    },
    onOpen: function () {
        SYNO.SDS.HeicViewer.MainWindow.superclass.onOpen.apply(this, arguments);
        return this.onRequest.apply(this, arguments);
    },
    onRequest: function (d) {
        SYNO.SDS.HeicViewer.MainWindow.superclass.onRequest.apply(this, arguments);
        if (!d || Ext.isEmpty(d.fb_recs)) {
            return;
        }
        var rec = d.fb_recs[0];
        var filePath = rec.get("file_id");
        var fileName = rec.get("filename") || "image.heic";
        this.setTitle(Ext.util.Format.htmlEncode(fileName) + " - HEIC 預覽 (WASM)");
        var token = (window.SYNO && SYNO.SDS && SYNO.SDS.Session && SYNO.SDS.Session.SynoToken) ? SYNO.SDS.Session.SynoToken : "";
        var url = "/webman/3rdparty/HeicTools/viewer.html?path=" + encodeURIComponent(filePath) +
                  "&name=" + encodeURIComponent(fileName) +
                  "&SynoToken=" + encodeURIComponent(token);
        var el = document.getElementById(this.iframeId);
        if (el) {
            el.src = url;
        } else {
            this.on("afterrender", function () {
                var el2 = document.getElementById(this.iframeId);
                if (el2) el2.src = url;
            }, this, { single: true });
        }
    }
});
