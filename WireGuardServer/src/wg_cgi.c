#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <unistd.h>
#include <sys/wait.h>

#define WG_CTL "/var/packages/WireGuardServer/target/scripts/wg_ctl.sh"
#define SYNO_AUTH_1 "/usr/syno/synoman/webman/modules/authenticate.cgi"
#define SYNO_AUTH_2 "/usr/syno/synoman/webman/authenticate.cgi"

static int hexval(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static void url_decode(const char *src, char *dst, size_t max_len) {
    size_t i = 0;
    while (*src && i + 1 < max_len) {
        if (*src == '%' && src[1] && src[2]) {
            int h1 = hexval(src[1]), h2 = hexval(src[2]);
            if (h1 >= 0 && h2 >= 0) {
                dst[i++] = (char)((h1 << 4) | h2);
                src += 3;
                continue;
            }
        } else if (*src == '+') {
            dst[i++] = ' ';
            src++;
            continue;
        }
        dst[i++] = *src++;
    }
    dst[i] = '\0';
}

static void get_param(const char *qs, const char *key, char *out, size_t max_len) {
    out[0] = '\0';
    if (!qs || !key) return;
    size_t klen = strlen(key);
    const char *p = qs;
    while (*p) {
        if (strncmp(p, key, klen) == 0 && p[klen] == '=') {
            const char *val = p + klen + 1;
            const char *end = strchr(val, '&');
            size_t vlen = end ? (size_t)(end - val) : strlen(val);
            char raw[256];
            if (vlen >= sizeof(raw)) vlen = sizeof(raw) - 1;
            memcpy(raw, val, vlen);
            raw[vlen] = '\0';
            url_decode(raw, out, max_len);
            return;
        }
        const char *next = strchr(p, '&');
        if (!next) break;
        p = next + 1;
    }
}

static void sanitize(char *s) {
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (!(isalnum(c) || c == '.' || c == '-' || c == '_' || c == ':' || c == ',' || c == '/' || c == ' ')) {
            *s = '_';
        }
    }
}

static int check_dsm_auth(void) {
    const char *auth_bin = NULL;
    if (access(SYNO_AUTH_1, X_OK) == 0) {
        auth_bin = SYNO_AUTH_1;
    } else if (access(SYNO_AUTH_2, X_OK) == 0) {
        auth_bin = SYNO_AUTH_2;
    } else {
        return 0;
    }
    char cmd[256];
    snprintf(cmd, sizeof(cmd), "%s 2>/dev/null", auth_bin);
    FILE *fp = popen(cmd, "r");
    if (!fp) return 0;
    char user[128] = {0};
    if (fgets(user, sizeof(user), fp) != NULL) {
        size_t len = strlen(user);
        while (len > 0 && (user[len - 1] == '\n' || user[len - 1] == '\r')) {
            user[--len] = '\0';
        }
    }
    pclose(fp);
    return user[0] != '\0';
}

int main(void) {
    if (!check_dsm_auth()) {
        printf("Status: 403 Forbidden\r\nContent-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"Unauthorized\"}\n");
        return 0;
    }

    const char *qs = getenv("QUERY_STRING");
    char action[64], id[64], name[64], port[16], addr[32], dns[64], endpoint[128], mtu[16], nat[8], allowed_ips[128], keepalive[16];
    get_param(qs, "action", action, sizeof(action));
    get_param(qs, "id", id, sizeof(id));
    get_param(qs, "name", name, sizeof(name));
    get_param(qs, "port", port, sizeof(port));
    get_param(qs, "addr", addr, sizeof(addr));
    get_param(qs, "dns", dns, sizeof(dns));
    get_param(qs, "endpoint", endpoint, sizeof(endpoint));
    get_param(qs, "mtu", mtu, sizeof(mtu));
    get_param(qs, "nat", nat, sizeof(nat));
    get_param(qs, "allowed_ips", allowed_ips, sizeof(allowed_ips));
    get_param(qs, "keepalive", keepalive, sizeof(keepalive));

    sanitize(action); sanitize(id); sanitize(name);
    sanitize(port); sanitize(addr); sanitize(dns);
    sanitize(endpoint); sanitize(mtu); sanitize(nat);
    sanitize(allowed_ips); sanitize(keepalive);

    if (setgid(0) != 0 || setuid(0) != 0) {
        printf("Content-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"Privilege elevation failed\"}\n");
        return 0;
    }

    if (strcmp(action, "client_conf") == 0) {
        printf("Content-Type: text/plain; charset=utf-8\r\n");
        printf("Content-Disposition: attachment; filename=\"%s.conf\"\r\n\r\n", id[0] ? id : "wg-client");
        fflush(stdout);
        char *argv[] = { WG_CTL, "client_conf", id, NULL };
        execv(WG_CTL, argv);
        return 1;
    }

    if (strcmp(action, "client_conf_text") == 0) {
        printf("Content-Type: text/plain; charset=utf-8\r\n\r\n");
        fflush(stdout);
        char *argv[] = { WG_CTL, "client_conf", id, NULL };
        execv(WG_CTL, argv);
        return 1;
    }

    if (strcmp(action, "log") == 0) {
        printf("Content-Type: text/plain; charset=utf-8\r\n\r\n");
        fflush(stdout);
        char *argv[] = { WG_CTL, "log", NULL };
        execv(WG_CTL, argv);
        return 1;
    }

    printf("Content-Type: application/json; charset=utf-8\r\n\r\n");
    fflush(stdout);

    if (strcmp(action, "status") == 0 || action[0] == '\0') {
        char *argv[] = { WG_CTL, "status_json", NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "add_peer") == 0) {
        char *argv[] = { WG_CTL, "add_peer", name, allowed_ips, NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "toggle_peer") == 0) {
        char *argv[] = { WG_CTL, "toggle_peer", id, NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "edit_peer") == 0) {
        char *argv[] = { WG_CTL, "edit_peer", id, name, allowed_ips, NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "del_peer") == 0) {
        char *argv[] = { WG_CTL, "del_peer", id, NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "update_server") == 0) {
        char *argv[] = { WG_CTL, "update_server", port, addr, dns, endpoint, mtu, nat, allowed_ips, keepalive, NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "start") == 0) {
        char *argv[] = { WG_CTL, "start", NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "stop") == 0) {
        char *argv[] = { WG_CTL, "stop", NULL };
        execv(WG_CTL, argv);
    } else if (strcmp(action, "restart") == 0) {
        char *argv[] = { WG_CTL, "restart", NULL };
        execv(WG_CTL, argv);
    } else {
        printf("{\"success\":false,\"error\":\"Unknown action\"}\n");
    }
    return 0;
}
