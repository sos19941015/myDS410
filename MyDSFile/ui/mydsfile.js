Ext.namespace("SYNO.SDS.MyDSFile");

SYNO.SDS.MyDSFile.Application = Ext.extend(SYNO.SDS.AppInstance, {
    appWindowName: "SYNO.SDS.MyDSFile.MainWindow",
    constructor: function () {
        SYNO.SDS.MyDSFile.Application.superclass.constructor.apply(this, arguments);
    }
});

Ext.define("SYNO.SDS.MyDSFile.MainWindow", {
    extend: "SYNO.SDS.AppWindow",
    constructor: function (config) {
        var token = (window.SYNO && SYNO.SDS && SYNO.SDS.Session && SYNO.SDS.Session.SynoToken) ? SYNO.SDS.Session.SynoToken : "";
        var src = "/webman/3rdparty/MyDSFile/index.html?inDsm=1" + (token ? "&SynoToken=" + encodeURIComponent(token) : "");
        config = Ext.apply({
            title: "MyDSFile (PWA)",
            width: 980,
            height: 700,
            maximizable: true,
            minimizable: true,
            resizable: true,
            layout: "fit",
            html: '<iframe src="' + src + '" style="width:100%;height:100%;border:0;background:#0f172a;"></iframe>'
        }, config);
        SYNO.SDS.MyDSFile.MainWindow.superclass.constructor.call(this, config);
    }
});
