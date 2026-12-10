#include <libheif/heif.h>
#include <stdio.h>
#include <stdlib.h>
#include <jpeglib.h>

static int write_jpeg(const char *path, const uint8_t *rgb, int w, int h, int stride, int quality) {
    FILE *fp = fopen(path, "wb");
    if (!fp) return -1;

    struct jpeg_compress_struct cinfo;
    struct jpeg_error_mgr jerr;
    cinfo.err = jpeg_std_error(&jerr);
    jpeg_create_compress(&cinfo);
    jpeg_stdio_dest(&cinfo, fp);

    cinfo.image_width = (JDIMENSION)w;
    cinfo.image_height = (JDIMENSION)h;
    cinfo.input_components = 3;
    cinfo.in_color_space = JCS_RGB;

    jpeg_set_defaults(&cinfo);
    jpeg_set_quality(&cinfo, quality, TRUE);
    jpeg_start_compress(&cinfo, TRUE);

    while (cinfo.next_scanline < cinfo.image_height) {
        JSAMPROW row = (JSAMPROW)(rgb + (size_t)cinfo.next_scanline * (size_t)stride);
        jpeg_write_scanlines(&cinfo, &row, 1);
    }

    jpeg_finish_compress(&cinfo);
    jpeg_destroy_compress(&cinfo);
    fclose(fp);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <input.heic> <output.jpg>\n", argv[0]);
        return 1;
    }

    const char *in_path = argv[1];
    const char *out_path = argv[2];

    struct heif_context *ctx = heif_context_alloc();
    if (!ctx) return 1;

    struct heif_error err = heif_context_read_from_file(ctx, in_path, NULL);
    if (err.code != heif_error_Ok) {
        fprintf(stderr, "heif_context_read_from_file: %s\n", err.message);
        heif_context_free(ctx);
        return 1;
    }

    struct heif_image_handle *primary = NULL;
    err = heif_context_get_primary_image_handle(ctx, &primary);
    if (err.code != heif_error_Ok || !primary) {
        fprintf(stderr, "heif_context_get_primary_image_handle: %s\n", err.message);
        heif_context_free(ctx);
        return 1;
    }

    /* Pick the smallest embedded thumbnail if available, else fall back to primary. */
    struct heif_image_handle *best_thumb = NULL;
    long long best_pixels = -1;
    int n_thumbs = heif_image_handle_get_number_of_thumbnails(primary);
    if (n_thumbs > 0) {
        heif_item_id ids[16];
        int count = heif_image_handle_get_list_of_thumbnail_IDs(primary, ids, 16);
        for (int i = 0; i < count; i++) {
            struct heif_image_handle *th = NULL;
            if (heif_image_handle_get_thumbnail(primary, ids[i], &th).code == heif_error_Ok && th) {
                int tw = heif_image_handle_get_width(th);
                int th_h = heif_image_handle_get_height(th);
                long long px = (long long)tw * (long long)th_h;
                if (px > 0 && (best_pixels < 0 || px < best_pixels)) {
                    if (best_thumb) heif_image_handle_release(best_thumb);
                    best_thumb = th;
                    best_pixels = px;
                } else {
                    heif_image_handle_release(th);
                }
            }
        }
    }

    struct heif_image_handle *decode_handle = best_thumb ? best_thumb : primary;
    struct heif_image *img = NULL;
    err = heif_decode_image(decode_handle, &img, heif_colorspace_RGB, heif_chroma_interleaved_RGB, NULL);
    if (err.code != heif_error_Ok || !img) {
        if (best_thumb) {
            /* Fallback to primary if embedded thumbnail decode failed */
            heif_image_handle_release(best_thumb);
            best_thumb = NULL;
            err = heif_decode_image(primary, &img, heif_colorspace_RGB, heif_chroma_interleaved_RGB, NULL);
        }
        if (err.code != heif_error_Ok || !img) {
            fprintf(stderr, "heif_decode_image: %s\n", err.message);
            if (best_thumb) heif_image_handle_release(best_thumb);
            heif_image_handle_release(primary);
            heif_context_free(ctx);
            return 1;
        }
    }

    int w = heif_image_get_width(img, heif_channel_interleaved);
    int h = heif_image_get_height(img, heif_channel_interleaved);
    int stride = 0;
    const uint8_t *rgb = heif_image_get_plane_readonly(img, heif_channel_interleaved, &stride);

    int rc = 0;
    if (!rgb || w <= 0 || h <= 0) {
        rc = 1;
    } else if (write_jpeg(out_path, rgb, w, h, stride, 90) != 0) {
        rc = 1;
    }

    heif_image_release(img);
    if (best_thumb) heif_image_handle_release(best_thumb);
    heif_image_handle_release(primary);
    heif_context_free(ctx);
    return rc;
}
