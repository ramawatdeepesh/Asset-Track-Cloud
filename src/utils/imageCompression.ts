export const MAX_UNIT_PHOTOS = 6;
export const MAX_PHOTO_DATA_URL_CHARS = 195000;
const MAX_INPUT_PHOTO_BYTES = 20 * 1024 * 1024;

export const UNIT_PHOTO_CAPTION_PRESETS = [
  'Living Room',
  'Bedroom',
  'Kitchen',
  'Bathroom',
  'Balcony',
  'Exterior',
] as const;

export interface CompressedPhotoResult {
  dataUrl: string;
  mimeType: 'image/jpeg';
  fileName: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
    img.src = src;
  });
}

function sanitizePhotoFileName(rawName: string): string {
  const base = rawName
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_\-\s]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 120);
  return `${base || 'property-photo'}.jpg`;
}

/**
 * Compresses an uploaded image client-side into a crisp JPEG data URL well within
 * the 220KB Firestore document budget (targeting <= 195,000 chars) so photos sync
 * reliably in real time across devices and share quickly to tenant enquiries.
 */
export async function compressImageFileToDataUrl(
  file: File
): Promise<CompressedPhotoResult> {
  if (!file || file.size <= 0) {
    throw new Error('Please choose a valid photo file.');
  }
  if (file.size > MAX_INPUT_PHOTO_BYTES) {
    throw new Error('Photo file is too large (max 20 MB before compression).');
  }
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Only image files (JPG, PNG, WEBP) are supported for photos.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);

  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;

  const dimensionSteps = [1080, 900, 760, 640, 520, 420];
  const qualitySteps = [0.82, 0.72, 0.62, 0.52, 0.42];

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas is unavailable for image processing.');
  }

  let bestDataUrl = '';
  for (const maxDim of dimensionSteps) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));
    canvas.width = targetW;
    canvas.height = targetH;

    // White backdrop for transparent PNGs converted to JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    for (const quality of qualitySteps) {
      const candidate = canvas.toDataURL('image/jpeg', quality);
      bestDataUrl = candidate;
      if (candidate.length <= MAX_PHOTO_DATA_URL_CHARS) {
        return {
          dataUrl: candidate,
          mimeType: 'image/jpeg',
          fileName: sanitizePhotoFileName(file.name),
        };
      }
    }
  }

  if (bestDataUrl && bestDataUrl.length <= 215000) {
    return {
      dataUrl: bestDataUrl,
      mimeType: 'image/jpeg',
      fileName: sanitizePhotoFileName(file.name),
    };
  }

  throw new Error('Unable to compress this photo small enough for Cloud sync. Try a smaller image.');
}

/**
 * Converts a stored base64 data URL back into a native File object so it can be
 * shared directly to WhatsApp / Messages / Mail via navigator.share({ files })
 * or downloaded cleanly on desktop and mobile.
 */
export function dataUrlToImageFile(
  dataUrl: string,
  fileName: string,
  fallbackMime: string = 'image/jpeg'
): File {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx >= 0 ? dataUrl.slice(0, commaIdx) : '';
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch?.[1] || fallbackMime;

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fileName || 'property-photo.jpg', { type: mimeType });
}
