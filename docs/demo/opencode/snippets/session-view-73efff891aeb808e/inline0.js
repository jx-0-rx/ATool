export function openImageBlob(bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function copyImageBytesAsPng(bytes, mime) {
  const clip = typeof navigator !== 'undefined' && navigator.clipboard;
  if (!clip || typeof clip.write !== 'function' || typeof ClipboardItem !== 'function') {
    return false;
  }
  const src = new Blob([bytes], { type: mime });
  const pngPromise = (async () => {
    const toPng = async (source, w, h) => {
      if (!(w > 0 && h > 0 && w <= 8192 && h <= 8192)) throw new Error('invalid image dimensions');
      if (typeof OffscreenCanvas === 'function') {
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('2d context unavailable');
        ctx.drawImage(source, 0, 0);
        return await canvas.convertToBlob({ type: 'image/png' });
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2d context unavailable');
      ctx.drawImage(source, 0, 0);
      return await new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
      );
    };
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(src);
      try {
        return await toPng(bmp, bmp.width, bmp.height);
      } finally {
        bmp.close();
      }
    }
    const url = URL.createObjectURL(src);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await toPng(img, img.naturalWidth, img.naturalHeight);
    } finally {
      URL.revokeObjectURL(url);
    }
  })();
  clip.write([new ClipboardItem({ 'image/png': pngPromise })]).catch(() => {});
  return true;
}
