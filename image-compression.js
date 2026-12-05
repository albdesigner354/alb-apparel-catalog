/* Browser-side image preparation shared by both admin dashboards. */
(function () {
  'use strict';

  const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
  const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
  const TARGET_BYTES = Math.floor(4.8 * 1024 * 1024);
  const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

  async function sniffMime(file) {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const ascii = (start, length) => String.fromCharCode(...bytes.slice(start, start + length));
    if (bytes[0] === 0x89 && ascii(1, 3) === 'PNG') return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
    return '';
  }

  function failure(code, message, file) {
    const error = new Error(message);
    error.code = code;
    error.fileName = file.name || '';
    error.fileSize = file.size;
    return error;
  }

  async function decode(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch (_) { return createImageBitmap(file); }
    }

    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function encode(bitmap, width, height, type, quality) {
    return new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { alpha: true });
      if (!context) {
        canvas.width = canvas.height = 0;
        reject(new Error('Browser could not create an image canvas.'));
        return;
      }
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      canvas.toBlob((blob) => {
        canvas.width = canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new Error('Browser could not encode the compressed image.'));
      }, type, quality);
    });
  }

  async function prepare(file, onStatus) {
    if (!file) throw new Error('Choose an image first.');
    if (file.size >= MAX_SOURCE_BYTES) {
      throw failure('IMAGE_TOO_LARGE', 'Image files must be smaller than 10 MiB.', file);
    }
    if (file.size <= MAX_UPLOAD_BYTES) return { file, compressed: false, originalSize: file.size };

    const sourceType = await sniffMime(file);
    if (!EXTENSIONS[sourceType]) {
      throw failure('IMAGE_COMPRESSION_FAILED', 'This file is not a valid PNG, JPEG or WebP image.', file);
    }

    let bitmap;
    try {
      if (onStatus) onStatus('Membaca gambar dan mempertahankan orientasinya…');
      bitmap = await decode(file);
      if (!bitmap.width || !bitmap.height) throw new Error('Image dimensions could not be read.');

      const outputType = sourceType === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
      const qualitySteps = [0.92, 0.86, 0.80, 0.74, 0.68];
      let bestBlob = null;
      let bestWidth = bitmap.width;
      let bestHeight = bitmap.height;

      for (const scale of [1, 0.95, 0.90, 0.85, 0.80, 0.75]) {
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const qualities = scale === 1 ? qualitySteps : [0.84, 0.76, 0.68];
        for (const quality of qualities) {
          if (onStatus) onStatus(`Mengompres gambar pada kualitas ${Math.round(quality * 100)}%…`);
          const blob = await encode(bitmap, width, height, outputType, quality);
          if (!EXTENSIONS[blob.type]) throw new Error('Browser returned an unsupported image format.');
          if (!bestBlob || blob.size < bestBlob.size) {
            bestBlob = blob;
            bestWidth = width;
            bestHeight = height;
          }
          if (blob.size <= TARGET_BYTES) {
            const extension = EXTENSIONS[blob.type];
            const baseName = file.name.replace(/\.[^.]+$/, '');
            const result = new File([blob], `${baseName}.${extension}`, {
              type: blob.type,
              lastModified: file.lastModified,
            });
            if (result.size > TARGET_BYTES || result.size > MAX_UPLOAD_BYTES) {
              throw new Error('Compressed image exceeded the safe upload size.');
            }
            return { file: result, compressed: true, originalSize: file.size };
          }
          if (blob.type === 'image/png') break;
        }
      }

      const resultSize = bestBlob ? bestBlob.size : 0;
      throw failure(
        'IMAGE_COMPRESSION_TOO_LARGE',
        `Compression could not reduce the image to 4.8 MiB without reducing its resolution by more than 25%. Best result: ${resultSize} bytes at ${bestWidth}×${bestHeight}px.`,
        file
      );
    } catch (error) {
      if (error.code) throw error;
      throw failure('IMAGE_COMPRESSION_FAILED', `Image compression failed: ${error.message || 'unknown browser error'}`, file);
    } finally {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    }
  }

  window.ALBImageCompression = { prepare, MAX_UPLOAD_BYTES, MAX_SOURCE_BYTES, TARGET_BYTES };
})();
