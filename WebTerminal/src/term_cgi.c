#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <unistd.h>
#include <signal.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/wait.h>
#include <poll.h>

#define SYNO_AUTH_1 "/usr/syno/synoman/webman/modules/authenticate.cgi"
#define SYNO_AUTH_2 "/usr/syno/synoman/webman/authenticate.cgi"
#define MAX_BODY 16384
#define MAX_OUT  131072
#define CMD_TIMEOUT_SEC 25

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
            char *raw = malloc(vlen + 1);
            if (!raw) return;
            memcpy(raw, val, vlen);
            raw[vlen] = '\0';
            url_decode(raw, out, max_len);
            free(raw);
            return;
        }
        const char *next = strchr(p, '&');
        if (!next) break;
        p = next + 1;
    }
}

static void json_print_str(const char *s) {
    putchar('"');
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"') fputs("\\\"", stdout);
        else if (c == '\\') fputs("\\\\", stdout);
        else if (c == '\b') fputs("\\b", stdout);
        else if (c == '\f') fputs("\\f", stdout);
        else if (c == '\n') fputs("\\n", stdout);
        else if (c == '\r') fputs("\\r", stdout);
        else if (c == '\t') fputs("\\t", stdout);
        else if (c < 0x20) printf("\\u%04x", c);
        else putchar(c);
    }
    putchar('"');
}

static int is_admin_user(const char *user) {
    if (!user || !user[0]) return 0;
    if (strcmp(user, "admin") == 0 || strcmp(user, "root") == 0) return 1;
    FILE *fp = fopen("/etc/group", "r");
    if (!fp) return 0;
    char line[1024];
    int found = 0;
    while (fgets(line, sizeof(line), fp)) {
        if (strncmp(line, "administrators:", 15) == 0) {
            char *p = strrchr(line, ':');
            if (p) {
                p++;
                char *tok = strtok(p, ",\r\n");
                while (tok) {
                    if (strcmp(tok, user) == 0) {
                        found = 1;
                        break;
                    }
                    tok = strtok(NULL, ",\r\n");
                }
            }
            break;
        }
    }
    fclose(fp);
    return found;
}

static int check_dsm_admin(char *user_out, size_t max_len) {
    user_out[0] = '\0';
    const char *auth_bin = NULL;
    if (access(SYNO_AUTH_1, X_OK) == 0) auth_bin = SYNO_AUTH_1;
    else if (access(SYNO_AUTH_2, X_OK) == 0) auth_bin = SYNO_AUTH_2;
    else return 0;

    int pfd[2];
    if (pipe(pfd) != 0) return 0;
    pid_t pid = fork();
    if (pid == 0) {
        close(pfd[0]);
        dup2(pfd[1], STDOUT_FILENO);
        close(pfd[1]);
        int dn = open("/dev/null", O_WRONLY);
        if (dn >= 0) { dup2(dn, STDERR_FILENO); close(dn); }
        char *argv[] = { (char *)auth_bin, NULL };
        execv(auth_bin, argv);
        _exit(127);
    }
    close(pfd[1]);
    ssize_t n = read(pfd[0], user_out, max_len - 1);
    close(pfd[0]);
    if (pid > 0) waitpid(pid, NULL, 0);
    if (n > 0) {
        user_out[n] = '\0';
        size_t len = strlen(user_out);
        while (len > 0 && (user_out[len - 1] == '\n' || user_out[len - 1] == '\r')) {
            user_out[--len] = '\0';
        }
    }
    return is_admin_user(user_out);
}

int main(void) {
    const char *method = getenv("REQUEST_METHOD");
    if (!method || strcmp(method, "POST") != 0) {
        printf("Status: 405 Method Not Allowed\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{\"success\":false,\"error\":\"POST required\"}\n");
        return 0;
    }

    char user[128] = {0};
    if (!check_dsm_admin(user, sizeof(user))) {
        printf("Status: 403 Forbidden\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{\"success\":false,\"error\":\"Unauthorized (administrators only)\"}\n");
        return 0;
    }

    char body[MAX_BODY + 1] = {0};
    const char *cl = getenv("CONTENT_LENGTH");
    long len = cl ? strtol(cl, NULL, 10) : 0;
    if (len > MAX_BODY) len = MAX_BODY;
    if (len > 0) {
        size_t n = fread(body, 1, (size_t)len, stdin);
        body[n] = '\0';
    }

    char cwd[1024] = {0};
    char cmd[8192] = {0};
    get_param(body, "cwd", cwd, sizeof(cwd));
    get_param(body, "cmd", cmd, sizeof(cmd));
    if (!cwd[0]) strcpy(cwd, "/root");

    if (setgid(0) != 0 || setuid(0) != 0) {
        printf("Content-Type: application/json; charset=utf-8\r\n\r\n{\"success\":false,\"error\":\"setuid(0) failed\"}\n");
        return 0;
    }

    setenv("HOME", "/root", 1);
    setenv("USER", "root", 1);
    setenv("TERM", "xterm", 1);
    setenv("PATH", "/sbin:/bin:/usr/sbin:/usr/bin:/usr/syno/sbin:/usr/syno/bin:/usr/local/sbin:/usr/local/bin:/var/packages/WireGuardServer/target/bin:/var/packages/WireGuardServer/target/sbin", 1);

    if (!cmd[0]) {
        char host[128] = "DS410";
        gethostname(host, sizeof(host) - 1);
        printf("Content-Type: application/json; charset=utf-8\r\n\r\n{\"success\":true,\"user\":");
        json_print_str(user);
        printf(",\"host\":");
        json_print_str(host);
        printf(",\"cwd\":");
        json_print_str(cwd);
        printf(",\"code\":0,\"output\":\"\"}\n");
        return 0;
    }

    /* Wrap command to capture final pwd even after cd */
    const char *marker = "\n__WT_PWD_9f3a__:";
    size_t wlen = strlen(cmd) + 128;
    char *wrapped = malloc(wlen);
    if (!wrapped) {
        printf("Content-Type: application/json; charset=utf-8\r\n\r\n{\"success\":false,\"error\":\"OOM\"}\n");
        return 0;
    }
    snprintf(wrapped, wlen, "%s\n__wt_rc=$?\nprintf '\\n__WT_PWD_9f3a__:%%s\\n' \"$PWD\"\nexit $__wt_rc\n", cmd);

    int pipefd[2];
    if (pipe(pipefd) != 0) {
        free(wrapped);
        printf("Content-Type: application/json; charset=utf-8\r\n\r\n{\"success\":false,\"error\":\"pipe failed\"}\n");
        return 0;
    }

    pid_t pid = fork();
    if (pid == 0) {
        setsid();
        close(pipefd[0]);
        dup2(pipefd[1], STDOUT_FILENO);
        dup2(pipefd[1], STDERR_FILENO);
        close(pipefd[1]);
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) { dup2(devnull, STDIN_FILENO); close(devnull); }
        if (chdir(cwd) != 0) chdir("/root");
        execl("/bin/sh", "sh", "-c", wrapped, (char *)NULL);
        _exit(127);
    }

    free(wrapped);
    close(pipefd[1]);

    char *out = malloc(MAX_OUT + 64);
    size_t total = 0;
    int timed_out = 0;
    if (out) {
        int flags = fcntl(pipefd[0], F_GETFL, 0);
        fcntl(pipefd[0], F_SETFL, flags | O_NONBLOCK);
        int elapsed = 0;
        while (total < MAX_OUT) {
            struct pollfd pfd;
            pfd.fd = pipefd[0];
            pfd.events = POLLIN;
            pfd.revents = 0;
            int r = poll(&pfd, 1, 1000);
            if (r > 0) {
                ssize_t n = read(pipefd[0], out + total, MAX_OUT - total);
                if (n > 0) {
                    total += (size_t)n;
                } else if (n == 0) {
                    break;
                } else if (errno != EAGAIN && errno != EINTR) {
                    break;
                }
            } else if (r == 0) {
                elapsed++;
                if (elapsed >= CMD_TIMEOUT_SEC) {
                    timed_out = 1;
                    kill(-pid, SIGKILL);
                    break;
                }
                int st = 0;
                if (waitpid(pid, &st, WNOHANG) == pid) {
                    /* Drain remaining bytes */
                    ssize_t n;
                    while (total < MAX_OUT && (n = read(pipefd[0], out + total, MAX_OUT - total)) > 0) {
                        total += (size_t)n;
                    }
                    break;
                }
            } else if (errno != EINTR) {
                break;
            }
        }
        out[total] = '\0';
    }
    close(pipefd[0]);

    int status = 0;
    waitpid(pid, &status, 0);
    int exit_code = WIFEXITED(status) ? WEXITSTATUS(status) : 128;

    char new_cwd[1024];
    strncpy(new_cwd, cwd, sizeof(new_cwd) - 1);
    new_cwd[sizeof(new_cwd) - 1] = '\0';

    if (out) {
        char *mpos = strstr(out, marker);
        if (mpos) {
            *mpos = '\0';
            char *p = mpos + strlen(marker);
            char *nl = strchr(p, '\n');
            if (nl) *nl = '\0';
            if (p[0] == '/') {
                strncpy(new_cwd, p, sizeof(new_cwd) - 1);
                new_cwd[sizeof(new_cwd) - 1] = '\0';
            }
        }
        if (timed_out) {
            strncat(out, "\n[Timeout: command killed after 25s]\n", MAX_OUT + 63 - strlen(out));
            exit_code = 124;
        }
    }

    printf("Content-Type: application/json; charset=utf-8\r\n\r\n");
    printf("{\"success\":true,\"user\":");
    json_print_str(user);
    printf(",\"cwd\":");
    json_print_str(new_cwd);
    printf(",\"code\":%d,\"output\":", exit_code);
    json_print_str(out ? out : "");
    printf("}\n");

    free(out);
    return 0;
}
