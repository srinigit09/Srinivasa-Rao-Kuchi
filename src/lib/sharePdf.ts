import { Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';

// expo-print on web ignores `html` and prints the whole page, so print the document in a hidden iframe.
// The browser uses the document title as the suggested PDF file name.
const printHtmlOnWeb = (html: string, title: string) =>
  new Promise<void>(resolve => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    const prevTitle = document.title;
    iframe.onload = () => {
      const win = iframe.contentWindow!;
      document.title = title;
      win.document.title = title;
      win.focus();
      win.print();
      setTimeout(() => { document.title = prevTitle; iframe.remove(); resolve(); }, 1000);
    };
    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });

/** Letters, numbers and underscores only, so the name is safe as a file name. */
export const safeFileName = (...parts: (string | null | undefined)[]): string =>
  parts.filter(Boolean).join('_').replace(/[^a-zA-Z0-9_]/g, '_');

/**
 * Makes a PDF from `html` and opens the phone's share sheet (WhatsApp, Gmail, Drive ...).
 * On the web there is no share sheet: it opens the browser's print dialog, where the PDF can be saved.
 * Returns false when sharing is not available on the device.
 */
export async function sharePdf(html: string, fileName: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    await printHtmlOnWeb(html, fileName);
    return true;
  }
  const { uri } = await Print.printToFileAsync({ html });
  const named = new File(uri);
  await named.move(new File(Paths.cache, `${fileName}.pdf`), { overwrite: true });
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(named.uri, { mimeType: 'application/pdf', dialogTitle: fileName, UTI: 'com.adobe.pdf' });
  return true;
}

/** Opens the print dialog for `html` (system print dialog on a phone, browser print dialog on the web). */
export async function printHtml(html: string, fileName: string): Promise<void> {
  if (Platform.OS === 'web') {
    await printHtmlOnWeb(html, fileName);
    return;
  }
  await Print.printAsync({ html });
}
