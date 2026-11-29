'use strict';
// QR image decoding for the authenticator import. Pure JS (jsqr), no native code. The decoded text is returned to the caller
// and never logged; the image buffer is not kept. Input is a bitmap as Electron's nativeImage.toBitmap() gives it (BGRA on
// little-endian platforms) or plain RGBA.

const jsQR = /** @type {any} */ (require('jsqr'));

const MAX_SIDE = 1600;   // larger images are downscaled by the caller (nativeImage.resize); this is the sanity limit

/** BGRA → RGBA in a new buffer (swaps the red and blue bytes). */
function bgraToRgba(bgra) {
  const out = new Uint8ClampedArray(bgra.length);
  for (let i = 0; i + 3 < bgra.length; i += 4) { out[i] = bgra[i + 2]; out[i + 1] = bgra[i + 1]; out[i + 2] = bgra[i]; out[i + 3] = bgra[i + 3]; }
  return out;
}

/** Decodes a QR code from a bitmap. → the text, or null when no code was found. */
function decodeQr({ data, width, height, format = 'bgra' }) {
  if (!data || !(width > 0) || !(height > 0) || data.length < width * height * 4) throw new Error('the image is empty or unreadable');
  if (width > MAX_SIDE * 4 || height > MAX_SIDE * 4) throw new Error('the image is too large');
  const rgba = format === 'bgra' ? bgraToRgba(data) : new Uint8ClampedArray(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + width * height * 4) : data);
  const r = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
  return r && r.data ? r.data : null;
}

/** A nativeImage (or anything with isEmpty/getSize/resize/toBitmap) → the QR text or null. */
function decodeNativeImage(img) {
  if (!img || img.isEmpty()) throw new Error('the image is empty or this format cannot be read (try a PNG or JPG screenshot; HEIC is not supported on every system)');
  let im = img;
  const { width, height } = im.getSize();
  if (Math.max(width, height) > MAX_SIDE) im = im.resize(width >= height ? { width: MAX_SIDE } : { height: MAX_SIDE });
  const size = im.getSize();
  return decodeQr({ data: im.toBitmap(), width: size.width, height: size.height, format: 'bgra' });
}

module.exports = { bgraToRgba, decodeQr, decodeNativeImage };
