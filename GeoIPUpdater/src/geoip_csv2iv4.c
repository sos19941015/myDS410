#include <ctype.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

typedef struct {
    uint32_t start;
    uint32_t end;
} Range;

typedef struct {
    Range *items;
    size_t len;
    size_t cap;
} Vec;

static Vec g_cc[26 * 26];
static unsigned char g_filter[26 * 26];
static int g_use_filter = 0;

static int parse_ipv4(const char *s, uint32_t *out) {
    uint32_t parts[4];
    int p = 0;
    const char *cur = s;
    while (p < 4) {
        if (!isdigit((unsigned char)*cur)) return 0;
        uint32_t val = 0;
        while (isdigit((unsigned char)*cur)) {
            val = val * 10 + (uint32_t)(*cur - '0');
            if (val > 255) return 0;
            cur++;
        }
        parts[p++] = val;
        if (p < 4) {
            if (*cur != '.') return 0;
            cur++;
        }
    }
    if (*cur != '\0' && *cur != ',' && *cur != '\r' && *cur != '\n') return 0;
    *out = (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3];
    return 1;
}

static void vec_push(Vec *v, uint32_t s, uint32_t e) {
    if (v->len == v->cap) {
        size_t ncap = v->cap ? v->cap * 2 : 64;
        Range *n = (Range *)realloc(v->items, ncap * sizeof(Range));
        if (!n) {
            fprintf(stderr, "OOM\n");
            exit(2);
        }
        v->items = n;
        v->cap = ncap;
    }
    v->items[v->len].start = s;
    v->items[v->len].end = e;
    v->len++;
}

static int cmp_range(const void *a, const void *b) {
    const Range *ra = (const Range *)a;
    const Range *rb = (const Range *)b;
    if (ra->start < rb->start) return -1;
    if (ra->start > rb->start) return 1;
    if (ra->end < rb->end) return -1;
    if (ra->end > rb->end) return 1;
    return 0;
}

static void write_be32(unsigned char *p, uint32_t v) {
    p[0] = (unsigned char)((v >> 24) & 0xff);
    p[1] = (unsigned char)((v >> 16) & 0xff);
    p[2] = (unsigned char)((v >> 8) & 0xff);
    p[3] = (unsigned char)(v & 0xff);
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <input.csv|-> <output_dir> [CC1,CC2,...]\n", argv[0]);
        return 1;
    }

    const char *in_path = argv[1];
    const char *out_dir = argv[2];

    if (argc >= 4 && argv[3][0] != '\0') {
        g_use_filter = 1;
        const char *p = argv[3];
        while (*p) {
            while (*p == ',' || *p == ' ') p++;
            if (!p[0] || !p[1]) break;
            int c1 = toupper((unsigned char)p[0]);
            int c2 = toupper((unsigned char)p[1]);
            if (c1 >= 'A' && c1 <= 'Z' && c2 >= 'A' && c2 <= 'Z') {
                g_filter[(c1 - 'A') * 26 + (c2 - 'A')] = 1;
            }
            p += 2;
            while (*p && *p != ',') p++;
        }
    }

    FILE *fp = (strcmp(in_path, "-") == 0) ? stdin : fopen(in_path, "r");
    if (!fp) {
        perror("fopen input");
        return 1;
    }

    char line[256];
    while (fgets(line, sizeof(line), fp)) {
        char *c1 = strchr(line, ',');
        if (!c1) continue;
        *c1 = '\0';
        char *c2 = strchr(c1 + 1, ',');
        if (!c2) continue;
        *c2 = '\0';
        char *cc = c2 + 1;
        while (*cc == ' ' || *cc == '"') cc++;
        if (!isalpha((unsigned char)cc[0]) || !isalpha((unsigned char)cc[1])) continue;
        int i1 = toupper((unsigned char)cc[0]) - 'A';
        int i2 = toupper((unsigned char)cc[1]) - 'A';
        if (i1 < 0 || i1 >= 26 || i2 < 0 || i2 >= 26) continue;
        int idx = i1 * 26 + i2;
        if (g_use_filter && !g_filter[idx]) continue;

        uint32_t s = 0, e = 0;
        if (!parse_ipv4(line, &s) || !parse_ipv4(c1 + 1, &e) || s > e) continue;
        vec_push(&g_cc[idx], s, e);
    }
    if (fp != stdin) fclose(fp);

    mkdir(out_dir, 0755);

    int total_countries = 0;
    size_t total_ranges = 0;
    printf("{\"countries\":{");
    int first_json = 1;

    for (int idx = 0; idx < 26 * 26; idx++) {
        Vec *v = &g_cc[idx];
        if (v->len == 0) continue;

        qsort(v->items, v->len, sizeof(Range), cmp_range);

        size_t w = 0;
        for (size_t i = 0; i < v->len; i++) {
            uint32_t s = v->items[i].start;
            uint32_t e = v->items[i].end;
            if (w > 0 && (uint64_t)s <= (uint64_t)v->items[w - 1].end + 1ULL) {
                if (e > v->items[w - 1].end) v->items[w - 1].end = e;
            } else {
                v->items[w].start = s;
                v->items[w].end = e;
                w++;
            }
        }

        /* Verify strict ascending non-overlapping invariant */
        for (size_t i = 0; i < w; i++) {
            if (v->items[i].start > v->items[i].end) return 3;
            if (i > 0 && v->items[i].start <= v->items[i - 1].end) return 3;
        }

        char cc_str[3];
        cc_str[0] = (char)('A' + (idx / 26));
        cc_str[1] = (char)('A' + (idx % 26));
        cc_str[2] = '\0';

        char out_path[512];
        snprintf(out_path, sizeof(out_path), "%s/%s.iv4", out_dir, cc_str);
        FILE *ofp = fopen(out_path, "wb");
        if (!ofp) {
            perror("fopen output");
            return 4;
        }

        unsigned char rec[8];
        for (size_t i = 0; i < w; i++) {
            write_be32(rec, v->items[i].start);
            write_be32(rec + 4, v->items[i].end);
            if (fwrite(rec, 1, 8, ofp) != 8) {
                fclose(ofp);
                return 5;
            }
        }
        fclose(ofp);
        chmod(out_path, 0644);

        if (!first_json) putchar(',');
        first_json = 0;
        printf("\"%s\":%lu", cc_str, (unsigned long)w);
        total_countries++;
        total_ranges += w;
        free(v->items);
    }

    printf("},\"country_count\":%d,\"total_ranges\":%lu}\n",
           total_countries, (unsigned long)total_ranges);
    return 0;
}
