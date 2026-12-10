Ext.ns("SYNO.SDS.WebTerminal");

Ext.define("SYNO.SDS.WebTerminal.Instance", {
	extend: "SYNO.SDS.AppInstance",
	appWindowName: "SYNO.SDS.WebTerminal.MainWindow"
});

Ext.define("SYNO.SDS.WebTerminal.MainWindow", {
	extend: "SYNO.SDS.AppWindow",
	constructor: function (config) {
		var winConfig = Ext.apply({
			title: "Web Terminal (root@DS410)",
			icon: "/webman/3rdparty/WebTerminal/images/Terminal_16.png",
			width: 860,
			height: 580,
			minWidth: 640,
			minHeight: 400,
			resizable: true,
			maximizable: true,
			layout: "fit",
			items: [{
				xtype: "box",
				autoEl: {
					tag: "iframe",
					src: "/webman/3rdparty/WebTerminal/index.html",
					frameborder: 0,
					style: "width:100%;height:100%;border:0;background:#0d1117;"
				}
			}]
		}, config);
		SYNO.SDS.WebTerminal.MainWindow.superclass.constructor.call(this, winConfig);
	}
});
