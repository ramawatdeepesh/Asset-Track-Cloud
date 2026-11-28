import { Capacitor } from '@capacitor/core';

/**
 * Cross-platform file export helper for Web, PWA, Android WebView, and iOS WKWebView.
 * Uses native OS Share Sheet when available on mobile so landlords can save to Files / Drive,
 * with clean blob download fallback on desktop browsers.
 */
export async function saveOrShareExportFile(params: {
  content: BlobPart;
  fileName: string;
  mimeType: string;
}): Promise<'shared' | 'downloaded'> {
  const blob =
    params.content instanceof Blob
      ? params.content
      : new Blob([params.content], { type: params.mimeType });

  if (
    Capacitor.isNativePlatform() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const shareFile = new File([blob], params.fileName, { type: params.mimeType });
      if (!navigator.canShare || navigator.canShare({ files: [shareFile] })) {
        await navigator.share({
          files: [shareFile],
          title: params.fileName,
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Save / Share was cancelled.');
      }
      // Fall through to standard anchor download if WebView share is blocked
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = params.fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return 'downloaded';
}
