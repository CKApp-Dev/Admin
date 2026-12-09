// The positioned text of a PDF, for calendar-pdf.ts. pdf.js (about 1.6 MB with
// its worker) loads only when someone imports a file, not with the site.
import type { TextFragment } from './calendar-pdf.ts';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PAGES = 12;

export async function readPdfText(file: File): Promise<TextFragment[][]> {
  if (file.size > MAX_BYTES) throw new Error('PDF 檔案超過 20 MB，請確認是否為學校行事曆。');
  const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  GlobalWorkerOptions.workerSrc = worker.default;
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw new Error(`PDF 超過 ${MAX_PAGES} 頁，請確認是否為學校行事曆。`);
    const pages: TextFragment[][] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const content = await (await pdf.getPage(number)).getTextContent();
      pages.push(content.items.flatMap(item => {
        if (!('str' in item)) return [];
        const text = item.str.trim();
        // Rounded as tools/convert_calendar_pdf.py rounds, so fragments typeset
        // on one baseline group into one line.
        return text ? [{ x: Math.round(item.transform[4] * 10) / 10, y: Math.round(item.transform[5] * 10) / 10, text }] : [];
      }));
    }
    return pages;
  } finally {
    // Also stops the worker when the file failed to open.
    await task.destroy();
  }
}
