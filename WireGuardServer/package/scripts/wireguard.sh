#!/bin/sh
#
# Startup script for WireGuard Server (BoringTun + wireguard-tools)
# Modeled on Synology VPNCenter openvpn.sh for DS410 (ppc853x, Linux 2.6.32)
#

PACKAGE_NAME="WireGuardServer"
PKG_TARGET="/var/packages/${PACKAGE_NAME}/target"
PKG_USERCONF_DIR="/usr/syno/etc/packages/${PACKAGE_NAME}"
SERVER_CONF="${PKG_USERCONF_DIR}/server.conf"
WG_CONF="${PKG_USERCONF_DIR}/wg0.conf"

BORINGTUN_BIN="${PKG_TARGET}/sbin/boringtun-cli"
WG_BIN="${PKG_TARGET}/bin/wg"
PID_FILE="/var/run/wg0.pid"
LOG_FILE="/var/log/wireguard.log"

IPTABLES_MODULE_LIST="/usr/syno/etc.defaults/iptables_modules_list"
BIN_IPTABLESTOOL="/usr/syno/bin/iptablestool"
BIN_SYNOMODULETOOL="/usr/syno/bin/synomoduletool"
SERVICE="wireguard"

# Load server settings
WG_IFACE="wg0"
WG_PORT="51820"
WG_ADDR="10.10.0.1"
WG_PREFIX="24"
WG_SUBNET="10.10.0.0/24"
WG_MTU="1420"
WG_NAT="yes"
[ -f "${SERVER_CONF}" ] && . "${SERVER_CONF}"

SOCK_FILE="/var/run/wireguard/${WG_IFACE}.sock"

log_msg() {
	echo "$(date '+%Y-%m-%d %H:%M:%S') [wireguard.sh] $1" >> "${LOG_FILE}"
}

reverse_modules() {
	local modules="$1"
	local mod
	local ret=""
	for mod in $modules; do
		ret="$mod $ret"
	done
	echo "$ret"
}

load_modules() {
	local wg_mods=""
	if [ -f "${IPTABLES_MODULE_LIST}" ]; then
		. "${IPTABLES_MODULE_LIST}"
		for mod in tun.ko $KERNEL_MODULES_CORE $KERNEL_MODULES_COMMON $KERNEL_MODULES_NAT; do
			if [ -e "/lib/modules/$mod" ]; then
				wg_mods="${wg_mods} ${mod}"
			fi
		done
	else
		for mod in x_tables.ko ip_tables.ko iptable_filter.ko nf_conntrack.ko \
			nf_defrag_ipv4.ko nf_conntrack_ipv4.ko nf_nat.ko \
			iptable_nat.ko xt_multiport.ko xt_tcpudp.ko \
			xt_state.ko ipt_MASQUERADE.ko tun.ko; do
			if [ -e "/lib/modules/$mod" ]; then
				wg_mods="${wg_mods} ${mod}"
			fi
		done
	fi

	if [ -x "${BIN_SYNOMODULETOOL}" ]; then
		${BIN_SYNOMODULETOOL} --insmod ${SERVICE} ${wg_mods} >> "${LOG_FILE}" 2>&1 || true
	elif [ -x "${BIN_IPTABLESTOOL}" ]; then
		${BIN_IPTABLESTOOL} --insmod ${SERVICE} ${wg_mods} >> "${LOG_FILE}" 2>&1 || true
	else
		for mod in ${wg_mods}; do
			/sbin/insmod "/lib/modules/${mod}" >> "${LOG_FILE}" 2>&1 || true
		done
	fi
}

unload_modules() {
	local wg_mods=""
	if [ -f "${IPTABLES_MODULE_LIST}" ]; then
		. "${IPTABLES_MODULE_LIST}"
		for mod in tun.ko $KERNEL_MODULES_CORE $KERNEL_MODULES_COMMON $KERNEL_MODULES_NAT; do
			if [ -e "/lib/modules/$mod" ]; then
				wg_mods="${wg_mods} ${mod}"
			fi
		done
	fi
	local rev_mods
	rev_mods=$(reverse_modules "${wg_mods}")
	if [ -n "${rev_mods}" ]; then
		if [ -x "${BIN_SYNOMODULETOOL}" ]; then
			${BIN_SYNOMODULETOOL} --rmmod ${SERVICE} ${rev_mods} >> "${LOG_FILE}" 2>&1 || true
		elif [ -x "${BIN_IPTABLESTOOL}" ]; then
			${BIN_IPTABLESTOOL} --rmmod ${SERVICE} ${rev_mods} >> "${LOG_FILE}" 2>&1 || true
		fi
	fi
}

is_running() {
	if [ -f "${PID_FILE}" ]; then
		local pid
		pid=$(cat "${PID_FILE}" 2>/dev/null)
		if [ -n "${pid}" ] && kill -0 "${pid}" 2>/dev/null; then
			return 0
		fi
	fi
	if pidof boringtun-cli >/dev/null 2>&1; then
		return 0
	fi
	return 1
}

configure_iface() {
	if [ -x /sbin/ip ]; then
		/sbin/ip addr flush dev "${WG_IFACE}" 2>/dev/null || true
		/sbin/ip addr add "${WG_ADDR}/${WG_PREFIX}" dev "${WG_IFACE}" >> "${LOG_FILE}" 2>&1
		/sbin/ip link set dev "${WG_IFACE}" mtu "${WG_MTU}" up >> "${LOG_FILE}" 2>&1
	else
		/sbin/ifconfig "${WG_IFACE}" "${WG_ADDR}" netmask 255.255.255.0 mtu "${WG_MTU}" up >> "${LOG_FILE}" 2>&1
	fi
}

add_firewall() {
	echo 1 > /proc/sys/net/ipv4/ip_forward
	if [ "${WG_NAT}" = "yes" ]; then
		/sbin/iptables -t nat -D POSTROUTING -s "${WG_SUBNET}" -j MASQUERADE 2>/dev/null || true
		/sbin/iptables -t nat -A POSTROUTING -s "${WG_SUBNET}" -j MASQUERADE >> "${LOG_FILE}" 2>&1 || true
		/sbin/iptables -D FORWARD -i "${WG_IFACE}" -j ACCEPT 2>/dev/null || true
		/sbin/iptables -A FORWARD -i "${WG_IFACE}" -j ACCEPT >> "${LOG_FILE}" 2>&1 || true
		/sbin/iptables -D FORWARD -o "${WG_IFACE}" -j ACCEPT 2>/dev/null || true
		/sbin/iptables -A FORWARD -o "${WG_IFACE}" -j ACCEPT >> "${LOG_FILE}" 2>&1 || true
	fi
}

del_firewall() {
	/sbin/iptables -t nat -D POSTROUTING -s "${WG_SUBNET}" -j MASQUERADE 2>/dev/null || true
	/sbin/iptables -D FORWARD -i "${WG_IFACE}" -j ACCEPT 2>/dev/null || true
	/sbin/iptables -D FORWARD -o "${WG_IFACE}" -j ACCEPT 2>/dev/null || true
}

start_wg() {
	if is_running; then
		log_msg "Already running."
		return 0
	fi

	> "${LOG_FILE}"
	log_msg "[1/5] Ensuring /dev/net/tun and kernel modules..."
	if [ ! -c /dev/net/tun ]; then
		[ ! -d /dev/net ] && mkdir -m 755 /dev/net
		mknod /dev/net/tun c 10 200
	fi

	load_modules

	mkdir -p /var/run/wireguard
	rm -f "${SOCK_FILE}"

	log_msg "[2/5] Starting boringtun-cli in foreground-backgrounded mode..."
	# Use --foreground + explicit FD redirection so:
	# 1) Avoids Daemonize multithreaded fork deadlock on Linux 2.6.32 + musl
	# 2) Never leaks synopkg stdout/stderr pipe FDs (prevents DSM Package Center hang)
	RUST_BACKTRACE=1 ${BORINGTUN_BIN} --foreground --threads 1 --disable-drop-privileges --disable-multi-queue -v info "${WG_IFACE}" </dev/null >>"${LOG_FILE}" 2>&1 &
	local pid=$!
	echo "${pid}" > "${PID_FILE}"

	log_msg "[3/5] Waiting for UAPI socket ${SOCK_FILE} (pid=${pid})..."
	local count=0
	while [ ! -S "${SOCK_FILE}" ]; do
		if ! kill -0 "${pid}" 2>/dev/null; then
			log_msg "ERROR: boringtun-cli (pid=${pid}) exited unexpectedly!"
			rm -f "${PID_FILE}"
			return 1
		fi
		sleep 1
		count=$((count + 1))
		if [ "${count}" -ge 15 ]; then
			log_msg "ERROR: Timed out waiting for ${SOCK_FILE}"
			kill "${pid}" 2>/dev/null || true
			rm -f "${PID_FILE}"
			return 1
		fi
	done

	log_msg "[4/5] Applying WireGuard configuration ${WG_CONF}..."
	if [ -f "${WG_CONF}" ]; then
		${WG_BIN} setconf "${WG_IFACE}" "${WG_CONF}" >> "${LOG_FILE}" 2>&1 || true
	fi

	log_msg "[5/5] Configuring interface ${WG_IFACE} (${WG_ADDR}/${WG_PREFIX}) and firewall..."
	configure_iface
	add_firewall
	log_msg "WireGuard Server started successfully on ${WG_IFACE} (${WG_ADDR}/${WG_PREFIX}, UDP/${WG_PORT})."
	return 0
}

stop_wg() {
	log_msg "Stopping WireGuard Server..."
	del_firewall

	if [ -f "${PID_FILE}" ]; then
		local pid
		pid=$(cat "${PID_FILE}" 2>/dev/null)
		[ -n "${pid}" ] && kill "${pid}" 2>/dev/null || true
		rm -f "${PID_FILE}"
	fi
	killall boringtun-cli 2>/dev/null || true
	sleep 1
	rm -f "${SOCK_FILE}"

	unload_modules
	log_msg "WireGuard Server stopped."
	return 0
}

case "$1" in
	start)
		start_wg
		;;
	stop)
		stop_wg
		;;
	restart|reload)
		stop_wg
		sleep 1
		start_wg
		;;
	status)
		if is_running; then
			exit 0
		else
			exit 3
		fi
		;;
	*)
		echo "Usage: $0 {start|stop|restart|status}"
		exit 1
		;;
esac
