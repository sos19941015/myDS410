Ext.ns("SYNO.SDS.WireGuard");

Ext.define("SYNO.SDS.WireGuard.Instance", {
	extend: "SYNO.SDS.AppInstance",
	appWindowName: "SYNO.SDS.WireGuard.MainWindow"
});

Ext.define("SYNO.SDS.WireGuard.MainWindow", {
	extend: "SYNO.SDS.AppWindow",
	constructor: function (config) {
		var winConfig = Ext.apply({
			title: "WireGuard Server",
			icon: "/webman/3rdparty/WireGuardServer/images/VPNServer_16.png",
			width: 880,
			height: 620,
			minWidth: 720,
			minHeight: 480,
			resizable: true,
			maximizable: true,
			layout: "fit",
			items: [{
				xtype: "box",
				autoEl: {
					tag: "iframe",
					src: "/webman/3rdparty/WireGuardServer/index.html",
					frameborder: 0,
					style: "width:100%;height:100%;border:0;background:#f5f7fa;"
				}
			}]
		}, config);
		SYNO.SDS.WireGuard.MainWindow.superclass.constructor.call(this, winConfig);
	}
});
