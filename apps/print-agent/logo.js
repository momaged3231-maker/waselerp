/*
 * Logo to a thermal printer's raster: the only image path the print agent has.
 *
 * The agent carries no image library (iconv-lite is its only dependency), so
 * this file decodes the PNG itself with node:zlib and packs the result into the
 * 1-bit rows an ESC/POS printer wants (GS v 0). Anything it cannot read is not
 * an error: it returns null and the receipt prints without a logo.
 *
 * Limits, all on purpose: a logo can never make a receipt fail, widen the
 * paper, or eat a roll of paper.
 */
const zlib = require('node:zlib');

const MAX_INPUT_BYTES = 2 * 1024 * 1024; // a logo, not a photograph
const MAX_DOTS_WIDE = 576; // 80mm at 203dpi; 58mm asks for 384
const MAX_DOTS_HIGH = 400; // ~50mm of logo, whatever the file says
const THRESHOLD = 170; // luminance above this prints white

/** `data:image/png;base64,...` or a bare base64 PNG -> Buffer, or null. */
function decodeDataUri(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const match = /^data:([a-z]+\/[a-z0-9.+-]+)?(;base64)?,(.*)$/i.exec(text);
  if (match) {
    const mime = (match[1] || '').toLowerCase();
    if (mime && mime !== 'image/png') return null; // no JPEG decoder here, on purpose
    if (!match[2]) return null; // not base64
    if (match[3].length > MAX_INPUT_BYTES) return null;
    try {
      return Buffer.from(match[3], 'base64');
    } catch {
      return null;
    }
  }
  if (text.length > MAX_INPUT_BYTES) return null;
  try {
    return Buffer.from(text, 'base64');
  } catch {
    return null;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Minimal PNG reader: 8-bit gray / RGB / palette / alpha, non-interlaced. */
function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let offset = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) return null;
    const data = buffer.subarray(start, end);
    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = end + 4; // skip CRC
  }
  if (!header || !idat.length) return null;
  if (header.compression !== 0 || header.filter !== 0 || header.interlace !== 0) return null;
  if (![8].includes(header.bitDepth)) return null;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[header.colorType];
  if (!channels) return null;
  if (header.colorType === 3 && !palette) return null;
  if (header.width < 1 || header.height < 1) return null;
  if (header.width > 4096 || header.height > 4096) return null;

  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = header.width * channels;
  if (raw.length < (stride + 1) * header.height) return null;

  const out = Buffer.alloc(stride * header.height);
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[rowStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[rowStart - stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[rowStart + x] = value & 0xff;
    }
  }

  // Luminance with alpha composited on white: a transparent logo prints white.
  const gray = new Uint8Array(header.width * header.height);
  for (let i = 0; i < gray.length; i += 1) {
    let r; let g; let b; let a = 255;
    if (header.colorType === 0) { r = g = b = out[i]; }
    else if (header.colorType === 4) { r = g = b = out[i * 2]; a = out[i * 2 + 1]; }
    else if (header.colorType === 2) { r = out[i * 3]; g = out[i * 3 + 1]; b = out[i * 3 + 2]; }
    else if (header.colorType === 6) { r = out[i * 4]; g = out[i * 4 + 1]; b = out[i * 4 + 2]; a = out[i * 4 + 3]; }
    else { // palette
      const index = out[i];
      if (!palette || index * 3 + 2 >= palette.length) return null;
      r = palette[index * 3]; g = palette[index * 3 + 1]; b = palette[index * 3 + 2];
      if (transparency && index < transparency.length) a = transparency[index];
    }
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = Math.round((lum * a + 255 * (255 - a)) / 255);
  }
  return { width: header.width, height: header.height, gray };
}

/**
 * Packs the image into a printer raster at exactly `dotsWide` columns:
 * scaled down if wider (never clipped), centred with white padding, height
 * capped so a tall logo cannot waste a roll.
 */
function toRaster(image, dotsWide = MAX_DOTS_WIDE) {
  if (!image || !image.width || !image.height) return null;
  const targetWidth = Math.min(MAX_DOTS_WIDE, Math.max(64, Math.trunc(dotsWide)));
  const scale = Math.min(1, targetWidth / image.width);
  const scaledWidth = Math.max(1, Math.round(image.width * scale));
  const scaledHeight = Math.max(1, Math.round(image.height * scale));
  if (scaledHeight > MAX_DOTS_HIGH) return null; // a banner, not a logo: print text instead

  const widthBytes = Math.ceil(targetWidth / 8);
  const data = Buffer.alloc(widthBytes * scaledHeight);
  const xPad = Math.floor((targetWidth - scaledWidth) / 2);
  const boxW = image.width / scaledWidth;
  const boxH = image.height / scaledHeight;

  for (let y = 0; y < scaledHeight; y += 1) {
    const y0 = Math.floor(y * boxH);
    const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor((y + 1) * boxH)));
    for (let x = 0; x < scaledWidth; x += 1) {
      const x0 = Math.floor(x * boxW);
      const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor((x + 1) * boxW)));
      let sum = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          sum += image.gray[sy * image.width + sx];
          count += 1;
        }
      }
      const value = count ? sum / count : 255;
      if (value >= THRESHOLD) continue; // white: leave the bit clear
      const dotX = xPad + x;
      data[y * widthBytes + (dotX >> 3)] |= 0x80 >> (dotX & 7);
    }
  }
  return { widthBytes, widthDots: targetWidth, heightDots: scaledHeight, data };
}

/** data URI -> raster, or null for anything unreadable. Never throws. */
function rasterFromLogo(value, dotsWide = MAX_DOTS_WIDE) {
  try {
    const buffer = decodeDataUri(value);
    if (!buffer) return null;
    const image = decodePng(buffer);
    if (!image) return null;
    return toRaster(image, dotsWide);
  } catch {
    return null;
  }
}

module.exports = { rasterFromLogo, decodePng, decodeDataUri, toRaster, MAX_DOTS_WIDE, MAX_DOTS_HIGH };
