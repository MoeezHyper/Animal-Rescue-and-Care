#ifndef ONDEVICE_AI_JPEG_DECODER_H
#define ONDEVICE_AI_JPEG_DECODER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/// A decoded photo: `width` x `height` pixels packed as 0x00RRGGBB (malloc'ed; caller frees).
typedef struct {
  int32_t width;
  int32_t height;
  uint32_t *pixels;
} OndeviceJpegImage;

/// Decodes a JPEG file to the same pixels as libjpeg(-turbo): see JpegDecoder.c.
/// Returns 0 on success. Anything else (unsupported kind of JPEG, damaged or cut-off data, more than
/// `maxPixels`, no memory) leaves `out` empty; the caller then uses the system decoder.
int32_t OndeviceJpegDecode(const uint8_t *data, size_t size, int64_t maxPixels, OndeviceJpegImage *out);

#ifdef __cplusplus
}
#endif

#endif
