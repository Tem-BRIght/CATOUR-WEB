import { Injectable } from '@angular/core';

export interface SheetSpec {
  name: string;
  rows?: any[][];
  json?: Record<string, any>[];
  colWidths?: number[];
}

@Injectable({ providedIn: 'root' })
export class ExportService {
  buildWorkbook(sheets: SheetSpec[]): any {
    // dynamic import to avoid build-time dependency requirement
    // caller must have 'xlsx' installed to actually use download()
    // returning an object representing the workbook for callers that
    // choose to manipulate it further.
    // Note: We use `any` to avoid depending on xlsx types here.
    // The actual sheet creation happens in `download` below.
    return { sheets };
  }

  async download(sheets: SheetSpec[], filename = 'export.xlsx'): Promise<void> {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    for (const sheet of sheets) {
      const ws = sheet.json
        ? XLSX.utils.json_to_sheet(sheet.json)
        : XLSX.utils.aoa_to_sheet(sheet.rows || []);
      if (sheet.colWidths) ws['!cols'] = sheet.colWidths.map(wch => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, sheet.name);
    }
    XLSX.writeFile(wb, filename);
  }

  async generateWithDelay(fn: () => void, delayMs = 400): Promise<void> {
    await new Promise(res => setTimeout(res, delayMs));
    fn();
  }
}
