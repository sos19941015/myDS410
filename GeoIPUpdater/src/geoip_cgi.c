#define _POSIX_C_SOURCE 200809L
#include <ctype.h>
#include <grp.h>
#include <pwd.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#define AUTH_CGI "/usr/syno/synoman/webman/modules/authenticate.cgi"
#define PYTHON_BIN "/usr/bin/python"
#define UPDATER_PY "/var/packages/GeoIPUpdater/target/scripts/geoip_update.py"

static void send_json_error(int code, const char *status, const char *msg) {
    printf("Status: %d %s\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n",
           code, status);
    printf("{\"ok\":false,\"error\":\"%s\"}\n", msg);
}

static void url_decode(const char *src, char *dst, size_t dst_sz) {
    size_t i = 0;
    while (*src && i + 1 < dst_sz) {
        if (*src == '%' && isxdigit((unsigned char)src[1]) && isxdigit((unsigned char)src[2])) {
            char hex[3] = {src[1], src[2], '\0'};
            dst[i++] = (char)strtol(hex, NULL, 16);
            src += 3;
        } else if (*src == '+') {
            dst[i++] = ' ';
            src++;
        } else {
            dst[i++] = *src++;
        }
    }
    dst[i] = '\0';
}

static int get_param(const char *qs, const char *key, char *out, size_t out_sz) {
    if (!qs) return 0;
    size_t klen = strlen(key);
    const char *p = qs;
    while (*p) {
        const char *amp = strchr(p, '&');
        size_t len = amp ? (size_t)(amp - p) : strlen(p);
        if (len > klen && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            char raw[2048];
            size_t vlen = len - klen - 1;
            if (vlen >= sizeof(raw)) vlen = sizeof(raw) - 1;
            memcpy(raw, p + klen + 1, vlen);
            raw[vlen] = '\0';
            url_decode(raw, out, out_sz);
            return 1;
        }
        if (!amp) break;
        p = amp + 1;
    }
    return 0;
}

static int is_admin_user(const char *user) {
    if (!user || !user[0]) return 0;
    if (strcmp(user, "root") == 0 || strcmp(user, "admin") == 0) return 1;
    struct group *gr = getgrnam("administrators");
    if (gr && gr->gr_mem) {
        for (char **m = gr->gr_mem; *m; m++) {
            if (strcmp(*m, user) == 0) return 1;
        }
    }
    struct passwd *pw = getpwnam(user);
    if (pw && gr && pw->pw_gid == gr->gr_gid) return 1;
    return 0;
}

static int authenticate_admin(char *user, size_t user_sz) {
    /* Pass X-SYNO-TOKEN header into QUERY_STRING if missing so authenticate.cgi validates CSRF */
    const char *qs = getenv("QUERY_STRING");
    const char *hdr_tok = getenv("HTTP_X_SYNO_TOKEN");
    if (hdr_tok && hdr_tok[0] && (!qs || !strstr(qs, "SynoToken="))) {
        char new_qs[4096];
        if (qs && qs[0]) {
            snprintf(new_qs, sizeof(new_qs), "%s&SynoToken=%s", qs, hdr_tok);
        } else {
            snprintf(new_qs, sizeof(new_qs), "SynoToken=%s", hdr_tok);
        }
        setenv("QUERY_STRING", new_qs, 1);
    }

    int pfd[2];
    if (pipe(pfd) != 0) return 0;
    pid_t pid = fork();
    if (pid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return 0;
    }
    if (pid == 0) {
        close(pfd[0]);
        dup2(pfd[1], STDOUT_FILENO);
        close(pfd[1]);
        char *a[] = {(char *)AUTH_CGI, NULL};
        execv(AUTH_CGI, a);
        _exit(127);
    }
    close(pfd[1]);
    ssize_t n = read(pfd[0], user, user_sz - 1);
    close(pfd[0]);
    int st = 0;
    waitpid(pid, &st, 0);
    if (n <= 0) {
        user[0] = '\0';
        return 0;
    }
    user[n] = '\0';
    while (n > 0 && (user[n - 1] == '\n' || user[n - 1] == '\r' || user[n - 1] == ' ')) {
        user[--n] = '\0';
    }
    return is_admin_user(user);
}

static int sanitize_countries(const char *in, char *out, size_t out_sz) {
    size_t j = 0;
    for (size_t i = 0; in[i] && j + 1 < out_sz; i++) {
        unsigned char c = (unsigned char)in[i];
        if (isalpha(c)) {
            out[j++] = (char)toupper(c);
        } else if (c == ',' || c == ' ') {
            if (j > 0 && out[j - 1] != ',') out[j++] = ',';
        } else {
            return 0;
        }
    }
    if (j > 0 && out[j - 1] == ',') j--;
    out[j] = '\0';
    return 1;
}

int main(void) {
    setenv("PATH", "/usr/local/bin:/usr/bin:/bin:/usr/syno/bin:/sbin:/usr/sbin", 1);

    const char *method = getenv("REQUEST_METHOD");
    if (!method || strcmp(method, "POST") != 0) {
        send_json_error(405, "Method Not Allowed", "POST required");
        return 0;
    }

    char user[128];
    if (!authenticate_admin(user, sizeof(user))) {
        send_json_error(403, "Forbidden", "Administrator authentication required");
        return 0;
    }

    char body[4096] = {0};
    const char *cl = getenv("CONTENT_LENGTH");
    size_t want = cl ? (size_t)strtoul(cl, NULL, 10) : 0;
    if (want >= sizeof(body)) want = sizeof(body) - 1;
    if (want > 0) {
        size_t got = fread(body, 1, want, stdin);
        body[got] = '\0';
    }

    char action[32] = {0};
    char mode[32] = "all";
    char countries_raw[1024] = {0};
    char countries[1024] = {0};
    char schedule[32] = "off";

    get_param(body, "action", action, sizeof(action));
    get_param(body, "mode", mode, sizeof(mode));
    get_param(body, "countries", countries_raw, sizeof(countries_raw));
    get_param(body, "schedule", schedule, sizeof(schedule));

    if (!sanitize_countries(countries_raw, countries, sizeof(countries))) {
        send_json_error(400, "Bad Request", "Invalid countries parameter");
        return 0;
    }

    char *py_argv[12];
    int idx = 0;
    py_argv[idx++] = (char *)PYTHON_BIN;
    py_argv[idx++] = (char *)UPDATER_PY;
    py_argv[idx++] = (char *)"--json";

    if (strcmp(action, "status") == 0) {
        py_argv[idx++] = (char *)"--status";
    } else if (strcmp(action, "dryrun") == 0) {
        py_argv[idx++] = (char *)"--dry-run";
        if (strcmp(mode, "selected") == 0 && countries[0]) {
            py_argv[idx++] = (char *)"--countries";
            py_argv[idx++] = countries;
        } else {
            py_argv[idx++] = (char *)"--all";
        }
    } else if (strcmp(action, "update") == 0) {
        py_argv[idx++] = (char *)"--reload";
        if (strcmp(mode, "selected") == 0 && countries[0]) {
            py_argv[idx++] = (char *)"--countries";
            py_argv[idx++] = countries;
        } else {
            py_argv[idx++] = (char *)"--all";
        }
    } else if (strcmp(action, "restore") == 0) {
        py_argv[idx++] = (char *)"--restore";
        py_argv[idx++] = (char *)"--reload";
    } else if (strcmp(action, "schedule") == 0) {
        if (strcmp(schedule, "off") != 0 && strcmp(schedule, "weekly") != 0 && strcmp(schedule, "monthly") != 0) {
            send_json_error(400, "Bad Request", "Invalid schedule");
            return 0;
        }
        py_argv[idx++] = (char *)"--set-schedule";
        py_argv[idx++] = schedule;
        if (strcmp(mode, "selected") == 0 && countries[0]) {
            py_argv[idx++] = (char *)"--countries";
            py_argv[idx++] = countries;
        } else {
            py_argv[idx++] = (char *)"--all";
        }
    } else {
        send_json_error(400, "Bad Request", "Unknown action");
        return 0;
    }
    py_argv[idx] = NULL;

    printf("Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n");
    fflush(stdout);

    pid_t pid = fork();
    if (pid < 0) {
        printf("{\"ok\":false,\"error\":\"fork failed\"}\n");
        return 0;
    }
    if (pid == 0) {
        execv(PYTHON_BIN, py_argv);
        _exit(127);
    }
    int st = 0;
    waitpid(pid, &st, 0);
    return 0;
}
