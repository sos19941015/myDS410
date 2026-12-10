#!/bin/sh
#
# WireGuard Server control & peer management helper (wg-easy compatible schema)
# Usable from SSH or invoked by setuid-root wg.cgi
#

PACKAGE_NAME="WireGuardServer"
PKG_TARGET="/var/packages/${PACKAGE_NAME}/target"
PKG_USERCONF_DIR="/usr/syno/etc/packages/${PACKAGE_NAME}"
PEERS_DIR="${PKG_USERCONF_DIR}/peers"
SERVER_CONF="${PKG_USERCONF_DIR}/server.conf"
WG_CONF="${PKG_USERCONF_DIR}/wg0.conf"
WG_BIN="${PKG_TARGET}/bin/wg"
WG_SCRIPT="${PKG_TARGET}/scripts/wireguard.sh"

mkdir -p "${PEERS_DIR}"

# Defaults (wg-easy style)
WG_IFACE="wg0"
WG_PORT="51820"
WG_ADDR="10.10.0.1"
WG_PREFIX="24"
WG_SUBNET="10.10.0.0/24"
WG_MTU="1420"
WG_DNS="1.1.1.1"
WG_ENDPOINT=""
WG_ALLOWED_IPS="0.0.0.0/0"
WG_KEEPALIVE="25"
WG_NAT="yes"

[ -f "${SERVER_CONF}" ] && . "${SERVER_CONF}"
[ -z "${WG_ALLOWED_IPS}" ] && WG_ALLOWED_IPS="0.0.0.0/0"
[ -z "${WG_KEEPALIVE}" ] && WG_KEEPALIVE="25"

# Auto-detect WG_HOST from DSM DDNS config if not manually set
detect_ddns_host() {
	local f
	for f in /etc/ddns.conf /usr/syno/etc/ddns.conf; do
		if [ -f "$f" ]; then
			local h
			h=$(awk -F= '/^[[:space:]]*hostname[[:space:]]*=/{gsub(/^[[:space:]]+|[[:space:]]+$/,"",$2); if($2!=""){print $2; exit}}' "$f" 2>/dev/null)
			if [ -n "$h" ]; then
				echo "$h"
				return 0
			fi
		fi
	done
	return 1
}

if [ -z "${WG_ENDPOINT}" ]; then
	AUTO_HOST=$(detect_ddns_host || true)
	[ -n "${AUTO_HOST}" ] && WG_ENDPOINT="${AUTO_HOST}"
fi

json_escape() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\r\n'
}

num_only() {
	local v
	v=$(printf '%s' "$1" | tr -cd '0-9')
	[ -n "$v" ] && echo "$v" || echo "0"
}

rebuild_wg_conf() {
	local privkey
	privkey=$(cat "${PKG_USERCONF_DIR}/server.key")
	cat << EOF > "${WG_CONF}"
[Interface]
PrivateKey = ${privkey}
ListenPort = ${WG_PORT}
EOF
	for pf in "${PEERS_DIR}"/*.peer; do
		[ -f "$pf" ] || continue
		local PEER_NAME="" PEER_PUB="" PEER_IP="" PEER_PSK="" PEER_ENABLED="yes"
		. "$pf"
		[ "${PEER_ENABLED}" = "no" ] && continue
		if [ -n "${PEER_PUB}" ] && [ -n "${PEER_IP}" ]; then
			cat << EOF >> "${WG_CONF}"

[Peer]
# ${PEER_NAME}
PublicKey = ${PEER_PUB}
AllowedIPs = ${PEER_IP}/32
EOF
			if [ -n "${PEER_PSK}" ]; then
				echo "PresharedKey = ${PEER_PSK}" >> "${WG_CONF}"
			fi
		fi
	done
	chmod 600 "${WG_CONF}"
	if ${WG_SCRIPT} status >/dev/null 2>&1; then
		${WG_BIN} setconf "${WG_IFACE}" "${WG_CONF}" >/dev/null 2>&1 || true
	fi
}

next_peer_ip() {
	local base
	base=$(echo "${WG_ADDR}" | awk -F. '{printf "%s.%s.%s", $1, $2, $3}')
	local i=2
	while [ "$i" -lt 254 ]; do
		local cand="${base}.${i}"
		if ! grep -q "PEER_IP=\"${cand}\"" "${PEERS_DIR}"/*.peer 2>/dev/null; then
			echo "${cand}"
			return 0
		fi
		i=$((i + 1))
	done
	return 1
}

cmd_status_json() {
	local running="false"
	if ${WG_SCRIPT} status >/dev/null 2>&1; then
		running="true"
	fi
	local server_pub=""
	[ -f "${PKG_USERCONF_DIR}/server.pub" ] && server_pub=$(cat "${PKG_USERCONF_DIR}/server.pub")
	local dump=""
	if [ "${running}" = "true" ]; then
		dump=$(${WG_BIN} show "${WG_IFACE}" dump 2>/dev/null || true)
	fi
	local now_ts
	now_ts=$(num_only "$(date +%s)")

	printf '{"success":true,"running":%s,"now":%s,"iface":"%s","port":"%s","addr":"%s","subnet":"%s","mtu":"%s","dns":"%s","endpoint":"%s","allowed_ips":"%s","keepalive":"%s","nat":"%s","public_key":"%s","peers":[' \
		"${running}" "${now_ts}" "$(json_escape "${WG_IFACE}")" "$(json_escape "${WG_PORT}")" \
		"$(json_escape "${WG_ADDR}")" "$(json_escape "${WG_SUBNET}")" \
		"$(json_escape "${WG_MTU}")" "$(json_escape "${WG_DNS}")" \
		"$(json_escape "${WG_ENDPOINT}")" "$(json_escape "${WG_ALLOWED_IPS}")" \
		"$(json_escape "${WG_KEEPALIVE}")" "$(json_escape "${WG_NAT}")" \
		"$(json_escape "${server_pub}")"

	local first=1
	for pf in "${PEERS_DIR}"/*.peer; do
		[ -f "$pf" ] || continue
		local PEER_ID="" PEER_NAME="" PEER_PUB="" PEER_IP="" PEER_ENABLED="yes" PEER_CREATED="" PEER_ALLOWED_IPS=""
		. "$pf"
		[ -z "${PEER_ENABLED}" ] && PEER_ENABLED="yes"
		local ep="" hs="0" rx="0" tx="0"
		if [ -n "${dump}" ] && [ -n "${PEER_PUB}" ]; then
			local line
			line=$(printf '%s\n' "${dump}" | grep -F "${PEER_PUB}" | head -n 1)
			if [ -n "${line}" ]; then
				ep=$(printf '%s\n' "${line}" | cut -f3)
				hs=$(num_only "$(printf '%s\n' "${line}" | cut -f5)")
				rx=$(num_only "$(printf '%s\n' "${line}" | cut -f6)")
				tx=$(num_only "$(printf '%s\n' "${line}" | cut -f7)")
			fi
		fi
		[ "${ep}" = "(none)" ] && ep=""
		[ "${first}" -eq 0 ] && printf ','
		first=0
		printf '{"id":"%s","name":"%s","public_key":"%s","ip":"%s","enabled":%s,"allowed_ips":"%s","created":"%s","endpoint":"%s","latest_handshake":%s,"rx_bytes":%s,"tx_bytes":%s}' \
			"$(json_escape "${PEER_ID}")" "$(json_escape "${PEER_NAME}")" \
			"$(json_escape "${PEER_PUB}")" "$(json_escape "${PEER_IP}")" \
			"$([ "${PEER_ENABLED}" = "yes" ] && echo true || echo false)" \
			"$(json_escape "${PEER_ALLOWED_IPS}")" "$(json_escape "${PEER_CREATED}")" \
			"$(json_escape "${ep}")" "${hs}" "${rx}" "${tx}"
	done
	printf ']}\n'
}

cmd_add_peer() {
	local name="$1"
	local custom_allowed="$2"
	local safe_id
	safe_id=$(printf '%s' "${name}" | tr -cd 'a-zA-Z0-9_-' | cut -c 1-32)
	if [ -z "${safe_id}" ]; then
		safe_id="client_$(date +%s)"
	fi
	if [ -f "${PEERS_DIR}/${safe_id}.peer" ]; then
		safe_id="${safe_id}_$(date +%s)"
	fi
	local ip
	ip=$(next_peer_ip) || { printf '{"success":false,"error":"No free IP available"}\n'; exit 1; }
	local priv pub psk created
	priv=$(${WG_BIN} genkey)
	pub=$(printf '%s' "${priv}" | ${WG_BIN} pubkey)
	psk=$(${WG_BIN} genpsk)
	created=$(date '+%Y-%m-%d %H:%M')
	cat << EOF > "${PEERS_DIR}/${safe_id}.peer"
PEER_ID="${safe_id}"
PEER_NAME="${name}"
PEER_PRIV="${priv}"
PEER_PUB="${pub}"
PEER_PSK="${psk}"
PEER_IP="${ip}"
PEER_ENABLED="yes"
PEER_ALLOWED_IPS="${custom_allowed}"
PEER_CREATED="${created}"
EOF
	chmod 600 "${PEERS_DIR}/${safe_id}.peer"
	rebuild_wg_conf
	printf '{"success":true,"id":"%s","ip":"%s","public_key":"%s"}\n' \
		"$(json_escape "${safe_id}")" "$(json_escape "${ip}")" "$(json_escape "${pub}")"
}

cmd_toggle_peer() {
	local id
	id=$(printf '%s' "$1" | tr -cd 'a-zA-Z0-9_-')
	local pf="${PEERS_DIR}/${id}.peer"
	if [ -z "${id}" ] || [ ! -f "${pf}" ]; then
		printf '{"success":false,"error":"Peer not found"}\n'
		exit 1
	fi
	local PEER_ID="" PEER_NAME="" PEER_PRIV="" PEER_PUB="" PEER_PSK="" PEER_IP="" PEER_ENABLED="yes" PEER_ALLOWED_IPS="" PEER_CREATED=""
	. "${pf}"
	if [ "${PEER_ENABLED}" = "no" ]; then
		PEER_ENABLED="yes"
	else
		PEER_ENABLED="no"
	fi
	cat << EOF > "${pf}"
PEER_ID="${PEER_ID}"
PEER_NAME="${PEER_NAME}"
PEER_PRIV="${PEER_PRIV}"
PEER_PUB="${PEER_PUB}"
PEER_PSK="${PEER_PSK}"
PEER_IP="${PEER_IP}"
PEER_ENABLED="${PEER_ENABLED}"
PEER_ALLOWED_IPS="${PEER_ALLOWED_IPS}"
PEER_CREATED="${PEER_CREATED}"
EOF
	chmod 600 "${pf}"
	rebuild_wg_conf
	printf '{"success":true,"enabled":%s}\n' "$([ "${PEER_ENABLED}" = "yes" ] && echo true || echo false)"
}

cmd_edit_peer() {
	local id name allowed
	id=$(printf '%s' "$1" | tr -cd 'a-zA-Z0-9_-')
	name="$2"
	allowed="$3"
	local pf="${PEERS_DIR}/${id}.peer"
	if [ -z "${id}" ] || [ ! -f "${pf}" ]; then
		printf '{"success":false,"error":"Peer not found"}\n'
		exit 1
	fi
	local PEER_ID="" PEER_NAME="" PEER_PRIV="" PEER_PUB="" PEER_PSK="" PEER_IP="" PEER_ENABLED="yes" PEER_ALLOWED_IPS="" PEER_CREATED=""
	. "${pf}"
	[ -n "${name}" ] && PEER_NAME="${name}"
	PEER_ALLOWED_IPS="${allowed}"
	cat << EOF > "${pf}"
PEER_ID="${PEER_ID}"
PEER_NAME="${PEER_NAME}"
PEER_PRIV="${PEER_PRIV}"
PEER_PUB="${PEER_PUB}"
PEER_PSK="${PEER_PSK}"
PEER_IP="${PEER_IP}"
PEER_ENABLED="${PEER_ENABLED}"
PEER_ALLOWED_IPS="${PEER_ALLOWED_IPS}"
PEER_CREATED="${PEER_CREATED}"
EOF
	chmod 600 "${pf}"
	rebuild_wg_conf
	printf '{"success":true}\n'
}

cmd_del_peer() {
	local id
	id=$(printf '%s' "$1" | tr -cd 'a-zA-Z0-9_-')
	if [ -z "${id}" ] || [ ! -f "${PEERS_DIR}/${id}.peer" ]; then
		printf '{"success":false,"error":"Peer not found"}\n'
		exit 1
	fi
	rm -f "${PEERS_DIR}/${id}.peer"
	rebuild_wg_conf
	printf '{"success":true}\n'
}

cmd_client_conf() {
	local id
	id=$(printf '%s' "$1" | tr -cd 'a-zA-Z0-9_-')
	if [ -z "${id}" ] || [ ! -f "${PEERS_DIR}/${id}.peer" ]; then
		echo "# Peer not found"
		exit 1
	fi
	local PEER_ID="" PEER_NAME="" PEER_PRIV="" PEER_PUB="" PEER_PSK="" PEER_IP="" PEER_ALLOWED_IPS=""
	. "${PEERS_DIR}/${id}.peer"
	local server_pub
	server_pub=$(cat "${PKG_USERCONF_DIR}/server.pub")
	local ep="${WG_ENDPOINT}"
	[ -z "${ep}" ] && ep="YOUR_DDNS_OR_PUBLIC_IP"
	local allowed="${PEER_ALLOWED_IPS}"
	[ -z "${allowed}" ] && allowed="${WG_ALLOWED_IPS}"
	cat << EOF
[Interface]
PrivateKey = ${PEER_PRIV}
Address = ${PEER_IP}/32
EOF
	[ -n "${WG_DNS}" ] && echo "DNS = ${WG_DNS}"
	[ -n "${WG_MTU}" ] && echo "MTU = ${WG_MTU}"
	cat << EOF

[Peer]
PublicKey = ${server_pub}
PresharedKey = ${PEER_PSK}
Endpoint = ${ep}:${WG_PORT}
AllowedIPs = ${allowed}
EOF
	if [ -n "${WG_KEEPALIVE}" ] && [ "${WG_KEEPALIVE}" != "0" ]; then
		echo "PersistentKeepalive = ${WG_KEEPALIVE}"
	fi
}

cmd_update_server() {
	local port="$1" addr="$2" dns="$3" endpoint="$4" mtu="$5" nat="$6" allowed="$7" keepalive="$8"
	[ -n "${port}" ] && WG_PORT=$(printf '%s' "${port}" | tr -cd '0-9')
	[ -n "${addr}" ] && WG_ADDR=$(printf '%s' "${addr}" | tr -cd '0-9.')
	WG_DNS=$(printf '%s' "${dns}" | tr -cd '0-9., ')
	WG_ENDPOINT=$(printf '%s' "${endpoint}" | tr -cd 'a-zA-Z0-9.:_-')
	[ -n "${mtu}" ] && WG_MTU=$(printf '%s' "${mtu}" | tr -cd '0-9')
	[ "${nat}" = "no" ] && WG_NAT="no" || WG_NAT="yes"
	[ -n "${allowed}" ] && WG_ALLOWED_IPS=$(printf '%s' "${allowed}" | tr -cd '0-9a-fA-F.:/, ')
	[ -n "${keepalive}" ] && WG_KEEPALIVE=$(printf '%s' "${keepalive}" | tr -cd '0-9')
	WG_SUBNET="$(echo "${WG_ADDR}" | awk -F. '{printf "%s.%s.%s.0/24", $1, $2, $3}')"
	cat << EOF > "${SERVER_CONF}"
WG_IFACE="${WG_IFACE}"
WG_PORT="${WG_PORT}"
WG_ADDR="${WG_ADDR}"
WG_PREFIX="${WG_PREFIX}"
WG_SUBNET="${WG_SUBNET}"
WG_MTU="${WG_MTU}"
WG_DNS="${WG_DNS}"
WG_ENDPOINT="${WG_ENDPOINT}"
WG_ALLOWED_IPS="${WG_ALLOWED_IPS}"
WG_KEEPALIVE="${WG_KEEPALIVE}"
WG_NAT="${WG_NAT}"
EOF
	chmod 600 "${SERVER_CONF}"
	cat << EOF > "${PKG_USERCONF_DIR}/synovpn_wg_port"
[vpn_server_wireguard]
title="WireGuard Server"
desc="WireGuard Server (UDP)"
port_forward="yes"
dst.ports="${WG_PORT}/udp"
EOF
	[ -x /usr/syno/bin/servicetool ] && /usr/syno/bin/servicetool --install-configure-file --package "${PKG_USERCONF_DIR}/synovpn_wg_port" >/dev/null 2>&1 || true
	rebuild_wg_conf
	if ${WG_SCRIPT} status >/dev/null 2>&1; then
		${WG_SCRIPT} restart >/dev/null 2>&1
	fi
	printf '{"success":true}\n'
}

case "$1" in
	status_json) cmd_status_json ;;
	add_peer) cmd_add_peer "$2" "$3" ;;
	toggle_peer) cmd_toggle_peer "$2" ;;
	edit_peer) cmd_edit_peer "$2" "$3" "$4" ;;
	del_peer) cmd_del_peer "$2" ;;
	client_conf) cmd_client_conf "$2" ;;
	update_server) cmd_update_server "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9" ;;
	start) ${WG_SCRIPT} start >/dev/null 2>&1 && printf '{"success":true}\n' || printf '{"success":false}\n' ;;
	stop) ${WG_SCRIPT} stop >/dev/null 2>&1 && printf '{"success":true}\n' || printf '{"success":false}\n' ;;
	restart) ${WG_SCRIPT} restart >/dev/null 2>&1 && printf '{"success":true}\n' || printf '{"success":false}\n' ;;
	log) [ -f /var/log/wireguard.log ] && tail -n 80 /var/log/wireguard.log || echo "(尚無日誌)" ;;
	*) echo "Usage: $0 {status_json|add_peer|toggle_peer|edit_peer|del_peer|client_conf|update_server|start|stop|restart|log}"; exit 1 ;;
esac
