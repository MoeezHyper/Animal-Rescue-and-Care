// JPEG decoder with exactly libjpeg(-turbo)'s arithmetic: accurate integer IDCT (islow), "fancy"
// chroma upsampling and its fixed-point YCbCr conversion. Those are the pixels Pillow/OpenCV give the
// server and BitmapFactory gives the Android app.
//
// Why not ImageIO: Apple's decoder rounds differently. The difference is only +-1 per channel, but
// the breed model reacts to it: dog_stray.jpg scored 0.64 instead of 0.68, and cat_kitten.jpg was
// rejected as "confidence too low" although the server names its breed.
//
// Supports 8-bit baseline, extended and progressive Huffman JPEGs, grey or YCbCr, with chroma at
// full or half resolution on either axis (what cameras, phones and image pickers write). Everything
// else returns an error and the caller falls back to ImageIO, as do damaged files.
//
// Checked bit for bit against Pillow and OpenCV; also run on damaged files with guarded memory.

#include "JpegDecoder.h"

#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

enum { kOk = 0, kUnsupported = 1, kCorrupt = 2, kNoMemory = 3 };

static const uint8_t kZigzag[64] = {
  0,  1,  8,  16, 9,  2,  3,  10, 17, 24, 32, 25, 18, 11, 4,  5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6,  7,  14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
};

#define LOOKUP_BITS 9

typedef struct {
  bool defined;
  uint8_t symbols[256];
  int32_t maxCode[18];     // largest code of each length, -1 when none; [17] ends the search
  int32_t valueOffset[17]; // symbol index = code + valueOffset[length]
  uint16_t lookup[1 << LOOKUP_BITS]; // length << 8 | symbol, 0 when the code is longer
} HuffmanTable;

typedef struct {
  int id, h, v, quantIndex;
  int width, height;             // real samples
  int blocksWide, blocksHigh;    // blocks that cover them
  int storedWide, storedHigh;    // blocks in whole MCUs
  int16_t *coefficients;
  uint8_t *samples;              // storedWide * 8 per row
  int predictor;
  int dcTable, acTable;
  uint16_t quant[64];            // natural order, latched at the component's first scan
  bool quantLatched;
} Component;

typedef struct {
  const uint8_t *data;
  size_t size, pos;
  uint64_t bits;
  int bitCount;
  int paddingBits; // zero bits added after the entropy-coded data ran out

  int width, height, componentCount, maxH, maxV;
  bool progressive, haveFrame;
  int adobeTransform; // -1 when there is no Adobe marker
  bool jfif;
  int restartInterval;
  uint16_t quant[4][64]; // natural order
  bool quantDefined[4];
  HuffmanTable dc[4], ac[4];
  Component components[3];

  // Current scan.
  int scanCount, scanIndex[3];
  int spectralStart, spectralEnd, approxHigh, approxLow;
  uint32_t eobRun;
} Decoder;

// MARK: - Bits

static void fillBits(Decoder *d) {
  while (d->bitCount <= 56) {
    uint8_t byte = 0;
    if (d->pos < d->size) {
      byte = d->data[d->pos];
      if (byte != 0xFF) {
        d->pos++;
      } else if (d->pos + 1 < d->size && d->data[d->pos + 1] == 0) {
        d->pos += 2;
      } else { // a marker (or the end of the file): feed zeros and stay in front of it
        byte = 0;
        d->paddingBits += 8;
      }
    } else {
      d->paddingBits += 8;
    }
    d->bits |= (uint64_t)byte << (56 - d->bitCount);
    d->bitCount += 8;
  }
}

static void resetBits(Decoder *d) {
  d->bits = 0;
  d->bitCount = 0;
  d->paddingBits = 0;
}

/// True once bits beyond the real data have been used.
static bool ranOut(const Decoder *d) { return d->bitCount < d->paddingBits; }

static int readBits(Decoder *d, int count) { // count 0...16
  if (count == 0) return 0;
  if (d->bitCount < count) fillBits(d);
  int value = (int)(d->bits >> (64 - count));
  d->bits <<= count;
  d->bitCount -= count;
  return value;
}

/// JPEG's sign-extended value of `count` bits.
static int readSigned(Decoder *d, int count) {
  if (count == 0) return 0;
  int value = readBits(d, count);
  return value < (1 << (count - 1)) ? value - (1 << count) + 1 : value;
}

static int readSymbol(Decoder *d, const HuffmanTable *table) { // -1 when the code is invalid
  if (d->bitCount < 16) fillBits(d);
  uint16_t entry = table->lookup[d->bits >> (64 - LOOKUP_BITS)];
  int length;
  int symbol;
  if (entry) {
    length = entry >> 8;
    symbol = entry & 0xFF;
  } else {
    length = LOOKUP_BITS + 1;
    while (length <= 16 && (int32_t)(d->bits >> (64 - length)) > table->maxCode[length]) length++;
    if (length > 16) return -1;
    int index = (int)(d->bits >> (64 - length)) + table->valueOffset[length];
    if (index < 0 || index > 255) return -1;
    symbol = table->symbols[index];
  }
  d->bits <<= length;
  d->bitCount -= length;
  return symbol;
}

// MARK: - Entropy-coded blocks (coefficients are stored in natural order)

static bool decodeBaselineBlock(Decoder *d, Component *c, int16_t *block) {
  int size = readSymbol(d, &d->dc[c->dcTable]);
  if (size < 0 || size > 15) return false;
  c->predictor = (int16_t)(c->predictor + readSigned(d, size));
  block[0] = (int16_t)c->predictor;
  const HuffmanTable *ac = &d->ac[c->acTable];
  for (int k = 1; k < 64; k++) {
    int symbol = readSymbol(d, ac);
    if (symbol < 0) return false;
    int run = symbol >> 4;
    int bits = symbol & 15;
    if (bits == 0) {
      if (run != 15) break;
      k += 15;
      continue;
    }
    k += run;
    if (k > 63) return false;
    block[kZigzag[k]] = (int16_t)readSigned(d, bits);
  }
  return true;
}

static bool decodeDcFirst(Decoder *d, Component *c, int16_t *block) {
  int size = readSymbol(d, &d->dc[c->dcTable]);
  if (size < 0 || size > 15) return false;
  c->predictor = (int16_t)(c->predictor + readSigned(d, size));
  block[0] = (int16_t)(c->predictor * (1 << d->approxLow));
  return true;
}

static bool decodeDcRefine(Decoder *d, int16_t *block) {
  if (readBits(d, 1)) block[0] = (int16_t)(block[0] | (1 << d->approxLow));
  return true;
}

static bool decodeAcFirst(Decoder *d, Component *c, int16_t *block) {
  if (d->eobRun > 0) {
    d->eobRun--;
    return true;
  }
  const HuffmanTable *ac = &d->ac[c->acTable];
  for (int k = d->spectralStart; k <= d->spectralEnd; k++) {
    int symbol = readSymbol(d, ac);
    if (symbol < 0) return false;
    int run = symbol >> 4;
    int bits = symbol & 15;
    if (bits == 0) {
      if (run != 15) {
        d->eobRun = (1u << run) - 1 + (uint32_t)readBits(d, run);
        break;
      }
      k += 15;
      continue;
    }
    k += run;
    if (k > 63) return false;
    block[kZigzag[k]] = (int16_t)(readSigned(d, bits) * (1 << d->approxLow));
  }
  return true;
}

/// Adds one more bit of precision to a coefficient that is already non-zero.
static void refineCoefficient(Decoder *d, int16_t *value) {
  int bit = 1 << d->approxLow;
  if (readBits(d, 1) && (*value & bit) == 0) *value = (int16_t)(*value + (*value >= 0 ? bit : -bit));
}

static bool decodeAcRefine(Decoder *d, Component *c, int16_t *block) {
  const HuffmanTable *ac = &d->ac[c->acTable];
  int bit = 1 << d->approxLow;
  int k = d->spectralStart;
  if (d->eobRun == 0) {
    for (; k <= d->spectralEnd; k++) {
      int symbol = readSymbol(d, ac);
      if (symbol < 0) return false;
      int run = symbol >> 4;
      int value = 0;
      if ((symbol & 15) != 0) {
        if ((symbol & 15) != 1) return false;
        value = readBits(d, 1) ? bit : -bit;
      } else if (run != 15) {
        d->eobRun = (1u << run) + (uint32_t)readBits(d, run);
        break;
      }
      // Skip `run` zero coefficients, refining the non-zero ones on the way.
      for (; k <= d->spectralEnd; k++) {
        int16_t *coefficient = &block[kZigzag[k]];
        if (*coefficient != 0) {
          refineCoefficient(d, coefficient);
        } else {
          if (run == 0) break;
          run--;
        }
      }
      if (value != 0) {
        if (k > d->spectralEnd) return false;
        block[kZigzag[k]] = (int16_t)value;
      }
    }
  }
  if (d->eobRun > 0) {
    for (; k <= d->spectralEnd; k++) {
      int16_t *coefficient = &block[kZigzag[k]];
      if (*coefficient != 0) refineCoefficient(d, coefficient);
    }
    d->eobRun--;
  }
  return true;
}

static bool decodeBlock(Decoder *d, Component *c, int column, int row) {
  int16_t *block = c->coefficients + ((size_t)row * (size_t)c->storedWide + (size_t)column) * 64;
  if (!d->progressive) return decodeBaselineBlock(d, c, block);
  if (d->spectralStart == 0) return d->approxHigh == 0 ? decodeDcFirst(d, c, block) : decodeDcRefine(d, block);
  return d->approxHigh == 0 ? decodeAcFirst(d, c, block) : decodeAcRefine(d, c, block);
}

/// Moves past the expected RSTn marker and resets the entropy decoder.
static bool restart(Decoder *d, int number) {
  while (d->pos + 1 < d->size && d->data[d->pos] == 0xFF && d->data[d->pos + 1] == 0xFF) d->pos++;
  if (d->pos + 1 >= d->size || d->data[d->pos] != 0xFF || d->data[d->pos + 1] != 0xD0 + number) return false;
  d->pos += 2;
  resetBits(d);
  d->eobRun = 0;
  for (int i = 0; i < d->componentCount; i++) d->components[i].predictor = 0;
  return true;
}

static int decodeScan(Decoder *d) {
  resetBits(d);
  d->eobRun = 0;
  for (int i = 0; i < d->componentCount; i++) d->components[i].predictor = 0;

  // A scan of one component is not interleaved: its units are the blocks that cover real samples.
  Component *only = d->scanCount == 1 ? &d->components[d->scanIndex[0]] : NULL;
  int columns = only ? only->blocksWide : d->components[0].storedWide / d->components[0].h;
  int rows = only ? only->blocksHigh : d->components[0].storedHigh / d->components[0].v;
  int untilRestart = d->restartInterval;
  int restartNumber = 0;

  for (int row = 0; row < rows; row++) {
    for (int column = 0; column < columns; column++) {
      if (d->restartInterval > 0) {
        if (untilRestart == 0) {
          if (!restart(d, restartNumber)) return kCorrupt;
          restartNumber = (restartNumber + 1) & 7;
          untilRestart = d->restartInterval;
        }
        untilRestart--;
      }
      if (only) {
        if (!decodeBlock(d, only, column, row)) return kCorrupt;
      } else {
        for (int i = 0; i < d->scanCount; i++) {
          Component *c = &d->components[d->scanIndex[i]];
          for (int y = 0; y < c->v; y++) {
            for (int x = 0; x < c->h; x++) {
              if (!decodeBlock(d, c, column * c->h + x, row * c->v + y)) return kCorrupt;
            }
          }
        }
      }
      if (ranOut(d)) return kCorrupt;
    }
  }
  return kOk;
}

// MARK: - Headers

static int u16At(const uint8_t *p) { return p[0] << 8 | p[1]; }

static int readQuantTables(Decoder *d, const uint8_t *p, int length) {
  while (length > 0) {
    int precision = p[0] >> 4;
    int index = p[0] & 15;
    int bytes = precision ? 128 : 64;
    if (precision > 1 || index > 3 || length < 1 + bytes) return kCorrupt;
    for (int i = 0; i < 64; i++) {
      d->quant[index][kZigzag[i]] = (uint16_t)(precision ? u16At(p + 1 + i * 2) : p[1 + i]);
    }
    d->quantDefined[index] = true;
    p += 1 + bytes;
    length -= 1 + bytes;
  }
  return kOk;
}

static int readHuffmanTables(Decoder *d, const uint8_t *p, int length) {
  while (length > 0) {
    if (length < 17) return kCorrupt;
    int tableClass = p[0] >> 4;
    int index = p[0] & 15;
    if (tableClass > 1 || index > 3) return kCorrupt;
    int total = 0;
    for (int i = 1; i <= 16; i++) total += p[i];
    if (total > 256 || length < 17 + total) return kCorrupt;
    HuffmanTable *table = tableClass ? &d->ac[index] : &d->dc[index];
    memset(table, 0, sizeof(*table));
    memcpy(table->symbols, p + 17, (size_t)total);
    int32_t code = 0;
    int k = 0;
    for (int bits = 1; bits <= 16; bits++) {
      int count = p[bits];
      if (code + count > (1 << bits)) return kCorrupt; // more codes than this length can hold
      table->valueOffset[bits] = k - code;
      for (int i = 0; i < count; i++, k++, code++) {
        if (bits > LOOKUP_BITS) continue;
        int shift = LOOKUP_BITS - bits;
        for (int fill = 0; fill < (1 << shift); fill++) {
          table->lookup[(code << shift) | fill] = (uint16_t)(bits << 8 | table->symbols[k]);
        }
      }
      table->maxCode[bits] = count ? code - 1 : -1;
      code <<= 1;
    }
    table->defined = true;
    p += 17 + total;
    length -= 17 + total;
  }
  return kOk;
}

static int readFrame(Decoder *d, const uint8_t *p, int length, int64_t maxPixels) {
  if (d->haveFrame || length < 6) return kCorrupt;
  if (p[0] != 8) return kUnsupported;
  d->height = u16At(p + 1);
  d->width = u16At(p + 3);
  d->componentCount = p[5];
  if (d->width == 0 || d->height == 0) return kUnsupported; // height given later (DNL)
  if ((int64_t)d->width * d->height > maxPixels) return kUnsupported;
  if (d->componentCount != 1 && d->componentCount != 3) return kUnsupported;
  if (length < 6 + d->componentCount * 3) return kCorrupt;
  d->maxH = d->maxV = 1;
  for (int i = 0; i < d->componentCount; i++) {
    Component *c = &d->components[i];
    c->id = p[6 + i * 3];
    c->h = p[7 + i * 3] >> 4;
    c->v = p[7 + i * 3] & 15;
    c->quantIndex = p[8 + i * 3];
    if (c->h < 1 || c->h > 4 || c->v < 1 || c->v > 4 || c->quantIndex > 3) return kCorrupt;
    if (d->componentCount == 1) c->h = c->v = 1; // one component is never subsampled
    if (c->h > d->maxH) d->maxH = c->h;
    if (c->v > d->maxV) d->maxV = c->v;
  }
  int mcusWide = (d->width + d->maxH * 8 - 1) / (d->maxH * 8);
  int mcusHigh = (d->height + d->maxV * 8 - 1) / (d->maxV * 8);
  int blocksPerMcu = 0;
  for (int i = 0; i < d->componentCount; i++) {
    Component *c = &d->components[i];
    // Luma at full resolution, chroma at full or half.
    if (d->maxH % c->h != 0 || d->maxV % c->v != 0) return kUnsupported;
    int ratioH = d->maxH / c->h;
    int ratioV = d->maxV / c->v;
    if (i == 0 ? (ratioH != 1 || ratioV != 1) : (ratioH > 2 || ratioV > 2)) return kUnsupported;
    blocksPerMcu += c->h * c->v;
    c->width = (d->width * c->h + d->maxH - 1) / d->maxH;
    c->height = (d->height * c->v + d->maxV - 1) / d->maxV;
    c->blocksWide = (c->width + 7) / 8;
    c->blocksHigh = (c->height + 7) / 8;
    c->storedWide = mcusWide * c->h;
    c->storedHigh = mcusHigh * c->v;
  }
  if (d->componentCount > 1 && blocksPerMcu > 10) return kUnsupported;
  for (int i = 0; i < d->componentCount; i++) {
    Component *c = &d->components[i];
    c->coefficients = calloc((size_t)c->storedWide * (size_t)c->storedHigh * 64, sizeof(int16_t));
    if (!c->coefficients) return kNoMemory;
  }
  d->haveFrame = true;
  return kOk;
}

static int readScanHeader(Decoder *d, const uint8_t *p, int length) {
  if (!d->haveFrame || length < 1) return kCorrupt;
  d->scanCount = p[0];
  if (d->scanCount < 1 || d->scanCount > d->componentCount || length < 4 + d->scanCount * 2) return kCorrupt;
  for (int i = 0; i < d->scanCount; i++) {
    int found = -1;
    for (int j = 0; j < d->componentCount; j++) {
      if (d->components[j].id == p[1 + i * 2]) { found = j; break; }
    }
    if (found < 0) return kCorrupt;
    for (int j = 0; j < i; j++) if (d->scanIndex[j] == found) return kCorrupt;
    d->scanIndex[i] = found;
    d->components[found].dcTable = p[2 + i * 2] >> 4;
    d->components[found].acTable = p[2 + i * 2] & 15;
    if (d->components[found].dcTable > 3 || d->components[found].acTable > 3) return kCorrupt;
  }
  const uint8_t *tail = p + 1 + d->scanCount * 2;
  d->spectralStart = tail[0];
  d->spectralEnd = tail[1];
  d->approxHigh = tail[2] >> 4;
  d->approxLow = tail[2] & 15;
  if (d->progressive) {
    bool dcScan = d->spectralStart == 0;
    if (dcScan ? d->spectralEnd != 0 : (d->spectralEnd < d->spectralStart || d->spectralEnd > 63 || d->scanCount != 1)) {
      return kCorrupt;
    }
    if (d->approxLow > 13 || (d->approxHigh != 0 && d->approxHigh != d->approxLow + 1)) return kCorrupt;
  }
  for (int i = 0; i < d->scanCount; i++) {
    Component *c = &d->components[d->scanIndex[i]];
    bool needsDc = !d->progressive || (d->spectralStart == 0 && d->approxHigh == 0);
    bool needsAc = !d->progressive || d->spectralStart > 0;
    if ((needsDc && !d->dc[c->dcTable].defined) || (needsAc && !d->ac[c->acTable].defined)) return kCorrupt;
    if (!c->quantLatched) { // libjpeg keeps the table in force at the component's first scan
      if (!d->quantDefined[c->quantIndex]) return kCorrupt;
      memcpy(c->quant, d->quant[c->quantIndex], sizeof(c->quant));
      c->quantLatched = true;
    }
  }
  return kOk;
}

/// libjpeg's default_decompress_parms: is a 3-component file YCbCr (true) or RGB?
static bool isYcc(const Decoder *d) {
  if (d->jfif) return true;
  if (d->adobeTransform >= 0) return d->adobeTransform != 0;
  const Component *c = d->components;
  return !(c[0].id == 'R' && c[1].id == 'G' && c[2].id == 'B');
}

static int readFile(Decoder *d, int64_t maxPixels) {
  if (d->size < 4 || d->data[0] != 0xFF || d->data[1] != 0xD8) return kUnsupported;
  d->pos = 2;
  for (;;) {
    // After a scan the position is in front of the next marker (skipping unread fill bytes).
    while (d->pos < d->size && d->data[d->pos] != 0xFF) d->pos++;
    while (d->pos < d->size && d->data[d->pos] == 0xFF) d->pos++;
    if (d->pos >= d->size) return kCorrupt; // cut off before EOI
    int marker = d->data[d->pos++];
    if (marker == 0x00 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
    if (marker == 0xD9) break;
    if (marker == 0xD8 || d->pos + 2 > d->size) return kCorrupt;
    int length = u16At(d->data + d->pos);
    if (length < 2 || d->pos + (size_t)length > d->size) return kCorrupt;
    const uint8_t *p = d->data + d->pos + 2;
    int body = length - 2;
    d->pos += (size_t)length;

    int status = kOk;
    switch (marker) {
      case 0xC0: case 0xC1: case 0xC2:
        d->progressive = marker == 0xC2;
        status = readFrame(d, p, body, maxPixels);
        break;
      case 0xC3: case 0xC5: case 0xC6: case 0xC7: case 0xC9: case 0xCA: case 0xCB: case 0xCC:
      case 0xCD: case 0xCE: case 0xCF: // lossless, hierarchical or arithmetic-coded
        return kUnsupported;
      case 0xC4: status = readHuffmanTables(d, p, body); break;
      case 0xDB: status = readQuantTables(d, p, body); break;
      case 0xDD:
        if (body < 2) return kCorrupt;
        d->restartInterval = u16At(p);
        break;
      case 0xE0:
        if (body >= 5 && memcmp(p, "JFIF", 5) == 0) d->jfif = true;
        break;
      case 0xEE:
        if (body >= 12 && memcmp(p, "Adobe", 5) == 0) d->adobeTransform = p[11];
        break;
      case 0xDA:
        status = readScanHeader(d, p, body);
        if (status == kOk) status = decodeScan(d);
        break;
      default: break;
    }
    if (status != kOk) return status;
  }
  if (!d->haveFrame) return kCorrupt;
  for (int i = 0; i < d->componentCount; i++) if (!d->components[i].quantLatched) return kCorrupt;
  if (d->componentCount == 3 && !isYcc(d)) return kUnsupported;
  return kOk;
}

// MARK: - Pixels

static uint8_t clampByte(int64_t v) { return v < 0 ? 0 : (v > 255 ? 255 : (uint8_t)v); }

static int64_t descale(int64_t v, int n) { return (v + ((int64_t)1 << (n - 1))) >> n; }

/// One pass of jpeg_idct_islow over 8 rows or columns (64-bit, so no input can overflow it).
static void inverseDct(int64_t *b, int s, int next, int shift) {
  for (int i = 0; i < 8; i++, b += next) {
    int64_t e = (b[2 * s] + b[6 * s]) * 4433;
    int64_t t2 = e - b[6 * s] * 15137;
    int64_t t3 = e + b[2 * s] * 6270;
    int64_t t0 = (b[0] + b[4 * s]) * 8192;
    int64_t t1 = (b[0] - b[4 * s]) * 8192;
    int64_t t10 = t0 + t3, t13 = t0 - t3, t11 = t1 + t2, t12 = t1 - t2;

    int64_t c7 = b[7 * s], c5 = b[5 * s], c3 = b[3 * s], c1 = b[s];
    int64_t z5 = (c7 + c3 + c5 + c1) * 9633;
    int64_t z1 = (c7 + c1) * -7373;
    int64_t z2 = (c5 + c3) * -20995;
    int64_t z3 = (c7 + c3) * -16069 + z5;
    int64_t z4 = (c5 + c1) * -3196 + z5;
    int64_t a0 = c7 * 2446 + z1 + z3;
    int64_t a1 = c5 * 16819 + z2 + z4;
    int64_t a2 = c3 * 25172 + z2 + z3;
    int64_t a3 = c1 * 12299 + z1 + z4;

    b[0] = descale(t10 + a3, shift);
    b[7 * s] = descale(t10 - a3, shift);
    b[s] = descale(t11 + a2, shift);
    b[6 * s] = descale(t11 - a2, shift);
    b[2 * s] = descale(t12 + a1, shift);
    b[5 * s] = descale(t12 - a1, shift);
    b[3 * s] = descale(t13 + a0, shift);
    b[4 * s] = descale(t13 - a0, shift);
  }
}

/// Dequantises and transforms every block of a component, then drops its coefficients.
static bool reconstruct(Component *c) {
  size_t stride = (size_t)c->storedWide * 8;
  c->samples = malloc(stride * (size_t)c->storedHigh * 8);
  if (!c->samples) return false;
  const int16_t *in = c->coefficients;
  for (int row = 0; row < c->storedHigh; row++) {
    for (int column = 0; column < c->storedWide; column++, in += 64) {
      uint8_t *out = c->samples + (size_t)row * 8 * stride + (size_t)column * 8;
      int64_t b[64];
      bool flat = true;
      for (int i = 0; i < 64; i++) {
        b[i] = (int64_t)in[i] * c->quant[i];
        if (i > 0 && in[i] != 0) flat = false;
      }
      if (flat) { // same result as the full transform
        uint8_t value = clampByte(descale(b[0], 3) + 128);
        for (int y = 0; y < 8; y++) memset(out + (size_t)y * stride, value, 8);
        continue;
      }
      inverseDct(b, 8, 1, 11);
      inverseDct(b, 1, 8, 18);
      for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) out[(size_t)y * stride + (size_t)x] = clampByte(b[y * 8 + x] + 128);
      }
    }
  }
  free(c->coefficients);
  c->coefficients = NULL;
  return true;
}

/// One full-resolution row of a chroma component (libjpeg's h2v1 / h1v2 / h2v2 "fancy" upsampling:
/// 3/4 of the nearer sample and 1/4 of the further one on each halved axis).
/// `out` has room for 2 * c->width samples.
static void upsampleRow(const Decoder *d, const Component *c, int y, uint8_t *out) {
  bool halfWide = d->maxH / c->h == 2;
  bool halfHigh = d->maxV / c->v == 2;
  size_t stride = (size_t)c->storedWide * 8;
  int w = c->width;
  int nearRow = halfHigh ? y / 2 : y;
  const uint8_t *a = c->samples + (size_t)nearRow * stride;
  if (!halfWide && !halfHigh) {
    memcpy(out, a, (size_t)w);
    return;
  }
  if (halfWide && w <= 2) { // libjpeg replicates instead of filtering very narrow images
    for (int x = 0; x < w; x++) out[2 * x] = out[2 * x + 1] = a[x];
    return;
  }
  bool lower = halfHigh && (y & 1);
  int farRow = lower ? nearRow + 1 : nearRow - 1;
  if (farRow < 0) farRow = 0;
  if (farRow > c->height - 1) farRow = c->height - 1;
  const uint8_t *f = c->samples + (size_t)farRow * stride;
  if (!halfWide) {
    int bias = lower ? 2 : 1;
    for (int x = 0; x < w; x++) out[x] = (uint8_t)((a[x] * 3 + f[x] + bias) >> 2);
    return;
  }
  if (!halfHigh) {
    for (int x = 0; x < w; x++) {
      out[2 * x] = x == 0 ? a[0] : (uint8_t)((a[x] * 3 + a[x - 1] + 1) >> 2);
      out[2 * x + 1] = x == w - 1 ? a[x] : (uint8_t)((a[x] * 3 + a[x + 1] + 2) >> 2);
    }
    return;
  }
  int last = 0;
  int current = a[0] * 3 + f[0];
  for (int x = 0; x < w; x++) {
    int following = x == w - 1 ? 0 : a[x + 1] * 3 + f[x + 1];
    out[2 * x] = (uint8_t)(x == 0 ? (current * 4 + 8) >> 4 : (current * 3 + last + 8) >> 4);
    out[2 * x + 1] = (uint8_t)(x == w - 1 ? (current * 4 + 7) >> 4 : (current * 3 + following + 7) >> 4);
    last = current;
    current = following;
  }
}

static int renderPixels(Decoder *d, OndeviceJpegImage *out) {
  for (int i = 0; i < d->componentCount; i++) if (!reconstruct(&d->components[i])) return kNoMemory;
  size_t w = (size_t)d->width;
  uint32_t *pixels = malloc(w * (size_t)d->height * sizeof(uint32_t));
  uint8_t *chroma = malloc((w + 2) * 2); // a row of Cb, then a row of Cr
  if (!pixels || !chroma) {
    free(pixels);
    free(chroma);
    return kNoMemory;
  }
  uint8_t *cb = chroma;
  uint8_t *cr = chroma + w + 2;
  size_t stride = (size_t)d->components[0].storedWide * 8;
  for (int y = 0; y < d->height; y++) {
    const uint8_t *luma = d->components[0].samples + (size_t)y * stride;
    uint32_t *to = pixels + (size_t)y * w;
    if (d->componentCount == 1) {
      for (size_t x = 0; x < w; x++) to[x] = (uint32_t)luma[x] * 0x010101u;
      continue;
    }
    upsampleRow(d, &d->components[1], y, cb);
    upsampleRow(d, &d->components[2], y, cr);
    for (size_t x = 0; x < w; x++) {
      int l = luma[x];
      int u = cb[x] - 128;
      int v = cr[x] - 128;
      uint32_t r = clampByte(l + ((91881 * v + 32768) >> 16));
      uint32_t g = clampByte(l + ((-22554 * u - 46802 * v + 32768) >> 16));
      uint32_t b = clampByte(l + ((116130 * u + 32768) >> 16));
      to[x] = r << 16 | g << 8 | b;
    }
  }
  free(chroma);
  out->width = d->width;
  out->height = d->height;
  out->pixels = pixels;
  return kOk;
}

int32_t OndeviceJpegDecode(const uint8_t *data, size_t size, int64_t maxPixels, OndeviceJpegImage *out) {
  memset(out, 0, sizeof(*out));
  Decoder *d = calloc(1, sizeof(Decoder));
  if (!d) return kNoMemory;
  d->data = data;
  d->size = size;
  d->adobeTransform = -1;
  int status = readFile(d, maxPixels);
  if (status == kOk) status = renderPixels(d, out);
  for (int i = 0; i < 3; i++) {
    free(d->components[i].coefficients);
    free(d->components[i].samples);
  }
  free(d);
  return status;
}
