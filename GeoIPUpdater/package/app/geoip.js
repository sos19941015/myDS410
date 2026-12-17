Ext.namespace("SYNO.SDS.GeoIPUpdater");

SYNO.SDS.GeoIPUpdater.Application = Ext.extend(SYNO.SDS.AppInstance, {
    appWindowName: "SYNO.SDS.GeoIPUpdater.MainWindow",
    constructor: function () {
        SYNO.SDS.GeoIPUpdater.Application.superclass.constructor.apply(this, arguments);
    }
});

Ext.define("SYNO.SDS.GeoIPUpdater.MainWindow", {
    extend: "SYNO.SDS.AppWindow",
    constructor: function (config) {
        var token = (window.SYNO && SYNO.SDS && SYNO.SDS.Session && SYNO.SDS.Session.SynoToken) ? SYNO.SDS.Session.SynoToken : "";
        var src = "/webman/3rdparty/GeoIPUpdater/index.html" + (token ? "?SynoToken=" + encodeURIComponent(token) : "");
        config = Ext.apply({
            title: "GeoIP Firewall Updater (DS410)",
            width: 820,
            height: 640,
            maximizable: true,
            minimizable: true,
            resizable: true,
            layout: "fit",
            html: '<iframe src="' + src + '" style="width:100%;height:100%;border:0;background:#0f172a;"></iframe>'
        }, config);
        SYNO.SDS.GeoIPUpdater.MainWindow.superclass.constructor.call(this, config);
    }
});
