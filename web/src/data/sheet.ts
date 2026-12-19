import { read, utils } from 'xlsx'
import { type Table, VIEW_COLUMNS, VIEW_ROWS, VIEW_SHEETS } from './preview.js'

/**
 * A workbook's first sheets, as tables.
 *
 * In a chunk of its own: nothing imports this but the one `import()` in
 * `preview.ts`, so SheetJS (0.20.3, from SheetJS's own CDN) arrives the
 * first time a workbook is opened and not before (`vite.config.ts`,
 * `assets/later/`). Rows past the first five hundred are never parsed
 * (`sheetRows`), formulas and styles are not read, and what comes out is
 * each cell's text as the file formats it — drawn as text.
 */
export function readSheets(bytes: Uint8Array): Table[] {
  const book = read(bytes, {
    type: 'array',
    sheetRows: VIEW_ROWS + 1,
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookVBA: false,
    bookFiles: false,
    WTF: false,
  })
  return book.SheetNames.slice(0, VIEW_SHEETS).map((name) => {
    const sheet = book.Sheets[name]
    const whole = sheet?.['!fullref'] ?? sheet?.['!ref']
    if (!sheet || !whole) return { name, rows: [], totalRows: 0, totalColumns: 0 }
    const all = utils.decode_range(whole)
    const totalRows = all.e.r + 1
    const totalColumns = all.e.c + 1
    /* From the sheet's first cell, as a spreadsheet shows it: row 1 and
       column A, even when the first filled cell is further in. */
    const rows = utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: true,
      range: { s: { r: 0, c: 0 }, e: { r: Math.min(all.e.r, VIEW_ROWS - 1), c: Math.min(all.e.c, VIEW_COLUMNS - 1) } },
    })
    return { name, rows: rows.map((r) => r.map((c) => String(c ?? ''))), totalRows, totalColumns }
  })
}
