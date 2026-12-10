#define _POSIX_C_SOURCE 200809L
#include <ctype.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define ORIG_CONVERT "/usr/syno/bin/convert.heic-orig"
#define FALLBACK_CONVERT "/usr/bin/convert"
#define HEIC_THUMB_DEC "/usr/local/bin/heic-thumb-dec"

static int ends_with_ci(const char *s, const char *suffix) {
    size_t slen = strlen(s);
    size_t suflen = strlen(suffix);
    if (slen < suflen) return 0;
    const char *p = s + (slen - suflen);
    for (size_t i = 0; i < suflen; i++) {
        if (tolower((unsigned char)p[i]) != tolower((unsigned char)suffix[i])) {
            return 0;
        }
    }
    return 1;
}

/* Returns 1 if arg is *.heic / *.heif (optionally with [N] frame suffix). */
static int is_heic_arg(const char *arg, char *clean_path, size_t clean_sz) {
    if (!arg || arg[0] == '-') return 0;
    size_t len = strlen(arg);
    if (len >= clean_sz) return 0;

    memcpy(clean_path, arg, len + 1);
    char *bracket = strrchr(clean_path, '[');
    if (bracket && bracket > clean_path && clean_path[len - 1] == ']') {
        *bracket = '\0';
    }

    return ends_with_ci(clean_path, ".heic") || ends_with_ci(clean_path, ".heif");
}

static const char *orig_convert_path(void) {
    if (access(ORIG_CONVERT, X_OK) == 0) return ORIG_CONVERT;
    return FALLBACK_CONVERT;
}

static int run_heif_dec(const char *in_path, const char *out_jpg) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            dup2(devnull, STDOUT_FILENO);
            close(devnull);
        }
        char *dec_argv[] = {
            (char *)HEIC_THUMB_DEC,
            (char *)in_path,
            (char *)out_jpg,
            NULL
        };
        execv(HEIC_THUMB_DEC, dec_argv);
        _exit(127);
    }
    int status = 0;
    if (waitpid(pid, &status, 0) < 0) return -1;
    if (WIFEXITED(status) && WEXITSTATUS(status) == 0) return 0;
    return -1;
}

int main(int argc, char **argv) {
    char clean_path[4096];
    int has_heic = 0;
    for (int i = 1; i < argc; i++) {
        if (is_heic_arg(argv[i], clean_path, sizeof(clean_path))) {
            has_heic = 1;
            break;
        }
    }

    const char *convert_bin = orig_convert_path();
    if (!has_heic) {
        execv(convert_bin, argv);
        perror("execv convert");
        return 127;
    }

    char tmp_dir[] = "/tmp/heic_XXXXXX";
    if (!mkdtemp(tmp_dir)) {
        perror("mkdtemp");
        return 1;
    }

    char **new_argv = calloc((size_t)argc + 1, sizeof(char *));
    char **tmp_files = calloc((size_t)argc + 1, sizeof(char *));
    if (!new_argv || !tmp_files) {
        rmdir(tmp_dir);
        return 1;
    }

    new_argv[0] = (char *)convert_bin;
    int rc = 0;

    for (int i = 1; i < argc; i++) {
        if (is_heic_arg(argv[i], clean_path, sizeof(clean_path)) &&
            access(clean_path, R_OK) == 0) {
            char tmp_jpg[4096];
            char alt_jpg[4096];
            snprintf(tmp_jpg, sizeof(tmp_jpg), "%s/in_%d.jpg", tmp_dir, i);
            if (run_heif_dec(clean_path, tmp_jpg) != 0) {
                rc = 1;
                goto cleanup;
            }
            if (access(tmp_jpg, R_OK) == 0) {
                tmp_files[i] = strdup(tmp_jpg);
            } else {
                snprintf(alt_jpg, sizeof(alt_jpg), "%s/in_%d-1.jpg", tmp_dir, i);
                if (access(alt_jpg, R_OK) == 0) {
                    tmp_files[i] = strdup(alt_jpg);
                } else {
                    rc = 1;
                    goto cleanup;
                }
            }
            new_argv[i] = tmp_files[i];
        } else {
            new_argv[i] = argv[i];
        }
    }

    pid_t pid = fork();
    if (pid < 0) {
        rc = 1;
        goto cleanup;
    }
    if (pid == 0) {
        execv(convert_bin, new_argv);
        _exit(127);
    }

    int status = 0;
    if (waitpid(pid, &status, 0) < 0) {
        rc = 1;
    } else if (WIFEXITED(status)) {
        rc = WEXITSTATUS(status);
    } else {
        rc = 1;
    }

cleanup:
    for (int i = 1; i < argc; i++) {
        free(tmp_files[i]);
    }
    DIR *d = opendir(tmp_dir);
    if (d) {
        struct dirent *ent;
        char fpath[4096];
        while ((ent = readdir(d)) != NULL) {
            if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
            snprintf(fpath, sizeof(fpath), "%s/%s", tmp_dir, ent->d_name);
            unlink(fpath);
        }
        closedir(d);
    }
    rmdir(tmp_dir);
    free(tmp_files);
    free(new_argv);
    return rc;
}
