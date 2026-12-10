#define _POSIX_C_SOURCE 200809L
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define ORIG_THUMB_CGI "/usr/syno/synoman/webapi/FileStation/file_thumb.cgi.heic-orig"
#define AUTH_CGI "/usr/syno/synoman/webman/modules/authenticate.cgi"
#define HEIC_THUMB_DEC "/usr/local/bin/heic-thumb-dec"
#define REAL_CONVERT "/usr/bin/convert"

static int ends_with_ci(const char *s, const char *suf) {
    size_t sl = strlen(s), tl = strlen(suf);
    if (sl < tl) return 0;
    const char *p = s + (sl - tl);
    for (size_t i = 0; i < tl; i++) {
        if (tolower((unsigned char)p[i]) != tolower((unsigned char)suf[i])) return 0;
    }
    return 1;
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

static int get_qs_param(const char *qs, const char *key, char *out, size_t out_sz) {
    if (!qs) return 0;
    size_t klen = strlen(key);
    const char *p = qs;
    while (*p) {
        const char *amp = strchr(p, '&');
        size_t seg_len = amp ? (size_t)(amp - p) : strlen(p);
        if (seg_len > klen && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            char raw[4096];
            size_t vlen = seg_len - klen - 1;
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

static int has_dotdot(const char *p) {
    return strstr(p, "/../") != NULL || strcmp(p, "..") == 0 ||
           strncmp(p, "../", 3) == 0 || ends_with_ci(p, "/..");
}

static int check_auth(const char *qs, char *user, size_t user_sz) {
    const char *cookie = getenv("HTTP_COOKIE");
    char sid[256];
    if ((!cookie || !strstr(cookie, "id=")) && get_qs_param(qs, "_sid", sid, sizeof(sid)) && sid[0]) {
        char new_cookie[320];
        snprintf(new_cookie, sizeof(new_cookie), "id=%s", sid);
        setenv("HTTP_COOKIE", new_cookie, 1);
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
    return user[0] != '\0';
}

static int resolve_fs_path(const char *vpath, const char *user, char *out, size_t out_sz) {
    if (!vpath || vpath[0] != '/' || has_dotdot(vpath)) return 0;
    struct stat st;

    if (strncmp(vpath, "/home/", 6) == 0 && user[0]) {
        snprintf(out, out_sz, "/var/services/homes/%s/%s", user, vpath + 6);
        if (stat(out, &st) == 0 && S_ISREG(st.st_mode)) return 1;
    }

    for (int v = 1; v <= 4; v++) {
        snprintf(out, out_sz, "/volume%d%s", v, vpath);
        if (stat(out, &st) == 0 && S_ISREG(st.st_mode)) return 1;
    }

    snprintf(out, out_sz, "/var/services%s", vpath);
    if (stat(out, &st) == 0 && S_ISREG(st.st_mode)) return 1;

    return 0;
}

static int run_cmd(char *const argv[]) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        execv(argv[0], argv);
        _exit(127);
    }
    int st = 0;
    if (waitpid(pid, &st, 0) < 0) return -1;
    return (WIFEXITED(st) && WEXITSTATUS(st) == 0) ? 0 : -1;
}

static void stream_jpeg(const char *path) {
    struct stat st;
    FILE *fp = fopen(path, "rb");
    if (!fp || fstat(fileno(fp), &st) != 0) {
        if (fp) fclose(fp);
        puts("Status: 404 Not Found\r\n\r");
        return;
    }
    printf("Content-Type: image/jpeg\r\nContent-Length: %lld\r\nCache-Control: private, max-age=3600\r\n\r\n",
           (long long)st.st_size);
    fflush(stdout);
    char buf[16384];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), fp)) > 0) {
        fwrite(buf, 1, n, stdout);
    }
    fflush(stdout);
    fclose(fp);
}

static void copy_file_best_effort(const char *src, const char *dst) {
    FILE *in = fopen(src, "rb");
    if (!in) return;
    FILE *out = fopen(dst, "wb");
    if (!out) {
        fclose(in);
        return;
    }
    char buf[16384];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), in)) > 0) {
        fwrite(buf, 1, n, out);
    }
    fclose(out);
    fclose(in);
}

int main(int argc, char **argv) {
    (void)argc;
    const char *qs = getenv("QUERY_STRING");
    char vpath[4096];
    if (!get_qs_param(qs, "path", vpath, sizeof(vpath)) ||
        (!ends_with_ci(vpath, ".heic") && !ends_with_ci(vpath, ".heif"))) {
        execv(ORIG_THUMB_CGI, argv);
        perror("execv file_thumb.cgi");
        return 127;
    }

    char user[128];
    if (!check_auth(qs, user, sizeof(user))) {
        puts("Status: 403 Forbidden\r\n\r");
        return 0;
    }

    char real_path[4096];
    if (!resolve_fs_path(vpath, user, real_path, sizeof(real_path))) {
        puts("Status: 404 Not Found\r\n\r");
        return 0;
    }

    char size_str[32] = "small";
    get_qs_param(qs, "size", size_str, sizeof(size_str));
    const char *geom = "120x120^";
    const char *cache_tag = "SYNOFILE_THUMB_S.jpg";
    if (strcasecmp(size_str, "medium") == 0) {
        geom = "320x320^";
        cache_tag = "SYNOFILE_THUMB_M.jpg";
    } else if (strcasecmp(size_str, "large") == 0 || strcasecmp(size_str, "original") == 0) {
        geom = "800x800^";
        cache_tag = "SYNOFILE_THUMB_L.jpg";
    }

    /* Check @eaDir cache first */
    char dir_buf[4096], base_buf[4096];
    snprintf(dir_buf, sizeof(dir_buf), "%s", real_path);
    snprintf(base_buf, sizeof(base_buf), "%s", real_path);
    char *dname = dirname(dir_buf);
    char *bname = basename(base_buf);

    char ea_root[4096], ea_item[4096], ea_file[4096];
    snprintf(ea_root, sizeof(ea_root), "%s/@eaDir", dname);
    snprintf(ea_item, sizeof(ea_item), "%s/@eaDir/%s", dname, bname);
    snprintf(ea_file, sizeof(ea_file), "%s/@eaDir/%s/%s", dname, bname, cache_tag);

    struct stat src_st, cache_st;
    if (stat(real_path, &src_st) == 0 && stat(ea_file, &cache_st) == 0 &&
        cache_st.st_mtime >= src_st.st_mtime && access(ea_file, R_OK) == 0) {
        stream_jpeg(ea_file);
        return 0;
    }

    char tmp_dir[] = "/tmp/heic_t_XXXXXX";
    if (!mkdtemp(tmp_dir)) {
        puts("Status: 500 Internal Server Error\r\n\r");
        return 0;
    }
    char tmp_dec[4096], tmp_out[4096];
    snprintf(tmp_dec, sizeof(tmp_dec), "%s/dec.jpg", tmp_dir);
    snprintf(tmp_out, sizeof(tmp_out), "%s/out.jpg", tmp_dir);

    char *dec_argv[] = {(char *)HEIC_THUMB_DEC, real_path, tmp_dec, NULL};
    if (run_cmd(dec_argv) != 0 || access(tmp_dec, R_OK) != 0) {
        unlink(tmp_dec);
        rmdir(tmp_dir);
        puts("Status: 404 Not Found\r\n\r");
        return 0;
    }

    char *conv_argv[] = {(char *)REAL_CONVERT, "-flatten", "-sample", (char *)geom, tmp_dec, tmp_out, NULL};
    const char *final_jpg = (run_cmd(conv_argv) == 0 && access(tmp_out, R_OK) == 0) ? tmp_out : tmp_dec;

    mkdir(ea_root, 0755);
    mkdir(ea_item, 0755);
    copy_file_best_effort(final_jpg, ea_file);

    stream_jpeg(final_jpg);

    unlink(tmp_dec);
    unlink(tmp_out);
    rmdir(tmp_dir);
    return 0;
}
