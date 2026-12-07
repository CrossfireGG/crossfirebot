// A pretend Google spreadsheet for running the real sheet script (docs/schedule-log-apps-script.gs)
// off Google: the registration simulator draws its tabs, and the tests check what the script writes.
// It does what the script uses: values (digits typed into a cell that isn't text-formatted become a
// number, and Sheets rounds past 15 digits), links, number formats, colours, merges, copying a tab
// (also to another spreadsheet), and adding or deleting rows and columns. Rows and columns count
// from 1, as in Apps Script.

// Google's own errors read "Exception: ..." when the script turns them into text.
export function exception(message) {
  const error = new Error(message);
  error.name = 'Exception';
  return error;
}

// Google Sheets turns typed digits into a number (and rounds past 15 digits) unless the cell is
// formatted as text ("@"), which is why the script marks Discord IDs and SteamID64s as text.
export function sheetValue(value, format) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' || format === '@') return value;
  return /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : value;
}

export function displayValue(cell) {
  if (!cell || cell.v === '' || cell.v === null || cell.v === undefined) return '';
  if (typeof cell.v === 'number') return Math.abs(cell.v) >= 1e15 ? cell.v.toExponential(5).replace('e+', 'E+') : String(cell.v);
  if (typeof cell.v === 'boolean') return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.v);
}

function richOf(cell) {
  const rich = { getLinkUrl: () => cell?.link || null, getText: () => displayValue(cell) };
  rich.getRuns = () => [rich];
  return rich;
}

export function newRichTextValue() {
  const rich = { text: '', url: null };
  const builder = {
    setText: (text) => { rich.text = String(text); return builder; },
    // setLinkUrl(url) links the whole text; setLinkUrl(start, end, url) part of it.
    setLinkUrl: (...args) => { rich.url = args.length === 3 ? args[2] : args[0]; return builder; },
    setTextStyle: () => builder,
    build: () => ({ ...rich, getText: () => rich.text, getLinkUrl: () => rich.url })
  };
  return builder;
}

const DEFAULT_ROWS = 1000;
const DEFAULT_COLUMNS = 26;
const DEFAULT_WIDTH = 100;

// onTouch(cell) runs for every cell a call writes (the simulator outlines what the last click changed).
function makeSheet(name, onTouch = () => {}) {
  const sheet = { name, cells: [], frozen: 0, rowHeights: {}, columnWidths: {}, merges: [], maxRows: DEFAULT_ROWS, maxColumns: DEFAULT_COLUMNS };
  const cell = (r, c) => {
    sheet.cells[r] = sheet.cells[r] || [];
    sheet.cells[r][c] = sheet.cells[r][c] || { v: '' };
    sheet.maxRows = Math.max(sheet.maxRows, r);
    sheet.maxColumns = Math.max(sheet.maxColumns, c);
    return sheet.cells[r][c];
  };
  const peek = (r, c) => sheet.cells[r]?.[c] || null;
  const filled = (entry) => entry && entry.v !== '' && entry.v !== null && entry.v !== undefined;
  const lastRow = () => {
    for (let r = sheet.cells.length - 1; r >= 1; r -= 1) if ((sheet.cells[r] || []).some(filled)) return r;
    return 0;
  };
  const lastColumn = () => sheet.cells.reduce((max, row) => (row || []).reduce((most, entry, c) => (filled(entry) ? Math.max(most, c) : most), max), 0);
  const whole = (value) => Number.isInteger(value) && value >= 1;
  const overlaps = (m, r, c, nr, nc) => m.r < r + nr && r < m.r + m.nr && m.c < c + nc && c < m.c + m.nc;
  function range(r, c, nr = 1, nc = 1) {
    if (![r, c, nr, nc].every(whole)) throw exception(`The coordinates or dimensions of the range are invalid (${r}, ${c}, ${nr}, ${nc}).`);
    const each = (fn) => {
      for (let i = 0; i < nr; i += 1) for (let j = 0; j < nc; j += 1) fn(cell(r + i, c + j));
    };
    const grid = (fn) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => fn(peek(r + i, c + j))));
    const sized = (values, what) => {
      if (!Array.isArray(values) || values.length !== nr || values.some((row) => !Array.isArray(row) || row.length !== nc)) {
        throw exception(`The number of rows or columns in the ${what} does not match the range (the range is ${nr} by ${nc}).`);
      }
    };
    const api = {
      _r: r,
      _c: c,
      _nr: nr,
      _nc: nc,
      getRow: () => r,
      getColumn: () => c,
      getNumRows: () => nr,
      getNumColumns: () => nc,
      getValues: () => grid((entry) => (entry ? entry.v : '')),
      getValue: () => peek(r, c)?.v ?? '',
      getDisplayValues: () => grid(displayValue),
      getDisplayValue: () => displayValue(peek(r, c)),
      getRichTextValues: () => grid(richOf),
      getRichTextValue: () => richOf(peek(r, c)),
      getFormulas: () => grid(() => ''),
      getMergedRanges: () => sheet.merges.filter((m) => overlaps(m, r, c, nr, nc)).map((m) => range(m.r, m.c, m.nr, m.nc)),
      setValues: (values) => {
        sized(values, 'data');
        values.forEach((row, i) => row.forEach((value, j) => {
          const entry = cell(r + i, c + j);
          entry.v = sheetValue(value, entry.fmt);
          entry.link = null;
          onTouch(entry);
        }));
        return api;
      },
      // Like Apps Script: every cell of the range gets the value.
      setValue: (value) => { each((entry) => { entry.v = sheetValue(value, entry.fmt); entry.link = null; onTouch(entry); }); return api; },
      setRichTextValue: (rich) => {
        const entry = cell(r, c);
        entry.v = rich.text;
        entry.link = rich.url || null;
        onTouch(entry);
        return api;
      },
      setRichTextValues: (values) => {
        sized(values, 'rich text values');
        values.forEach((row, i) => row.forEach((rich, j) => {
          const entry = cell(r + i, c + j);
          entry.v = rich.text;
          entry.link = rich.url || null;
          onTouch(entry);
        }));
        return api;
      },
      setNumberFormat: (format) => { each((entry) => { entry.fmt = format; }); return api; },
      setFontWeight: (weight) => { each((entry) => { entry.style = { ...(entry.style || {}), bold: weight === 'bold' }; }); return api; },
      setBackground: (color) => { each((entry) => { entry.style = { ...(entry.style || {}), bg: color }; }); return api; },
      setFontColor: (color) => { each((entry) => { entry.style = { ...(entry.style || {}), color }; }); return api; },
      setHorizontalAlignment: () => api,
      setBorder: (...args) => { each((entry) => { entry.style = { ...(entry.style || {}), border: args[6] || '#000000' }; }); return api; },
      setVerticalAlignment: () => api,
      setWrap: () => api,
      merge: () => {
        sheet.merges = sheet.merges.filter((m) => !overlaps(m, r, c, nr, nc));
        if (nr > 1 || nc > 1) sheet.merges.push({ r, c, nr, nc });
        return api;
      },
      breakApart: () => { sheet.merges = sheet.merges.filter((m) => !overlaps(m, r, c, nr, nc)); return api; },
      clearContent: () => { each((entry) => { entry.v = ''; entry.link = null; onTouch(entry); }); return api; },
      clear: () => { each((entry) => { Object.assign(entry, { v: '', link: null, style: null, fmt: null }); onTouch(entry); }); return api; },
      // A destination bigger than this range gets it repeated, as in Sheets.
      copyTo: (dest, type) => {
        const rows = dest._nr > 1 || dest._nc > 1 ? dest._nr : nr;
        const columns = dest._nr > 1 || dest._nc > 1 ? dest._nc : nc;
        const source = Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const from = peek(r + i, c + j);
          return from ? { ...from, style: from.style ? { ...from.style } : null } : null;
        }));
        for (let i = 0; i < rows; i += 1) {
          for (let j = 0; j < columns; j += 1) {
            const from = source[i % nr][j % nc];
            const to = dest._cell(dest._r + i, dest._c + j);
            to.style = from?.style ? { ...from.style } : null;
            to.fmt = from?.fmt ?? null;
            if (type !== 'format') {
              to.v = from?.v ?? '';
              to.link = from?.link ?? null;
            }
            onTouch(to);
          }
        }
        return api;
      },
      _cell: cell
    };
    return api;
  }
  const shiftRows = (from, by) => {
    // Rows at `from` and below move by `by` (negative: deleted rows above them).
    const moved = [];
    sheet.cells.forEach((row, r) => { if (row) moved[r >= from ? r + by : r] = row; });
    sheet.cells = moved;
  };
  sheet.api = {
    getName: () => sheet.name,
    getSheetId: () => sheet.gid ?? 0,
    setName: (next) => { sheet.name = String(next); return sheet.api; },
    getLastRow: lastRow,
    getLastColumn: lastColumn,
    getMaxRows: () => Math.max(sheet.maxRows, lastRow()),
    getMaxColumns: () => Math.max(sheet.maxColumns, lastColumn()),
    getRange: (r, c, nr, nc) => range(r, c, nr ?? 1, nc ?? 1),
    getDataRange: () => range(1, 1, Math.max(1, lastRow()), Math.max(1, lastColumn())),
    setFrozenRows: (count) => { sheet.frozen = count; },
    getFrozenRows: () => sheet.frozen,
    getRowHeight: (row) => sheet.rowHeights[row] || 21,
    setRowHeights: (start, count, height) => { for (let i = 0; i < count; i += 1) sheet.rowHeights[start + i] = height; return sheet.api; },
    getColumnWidth: (column) => sheet.columnWidths[column] || DEFAULT_WIDTH,
    setColumnWidths: (start, count, width) => { for (let i = 0; i < count; i += 1) sheet.columnWidths[start + i] = width; return sheet.api; },
    insertRowsAfter: (after, count) => {
      shiftRows(after + 1, count);
      sheet.merges.forEach((m) => { if (m.r > after) m.r += count; });
      sheet.maxRows += count;
      return sheet.api;
    },
    deleteRows: (start, count) => {
      if (count >= sheet.api.getMaxRows()) throw exception("You can't delete all the rows on the sheet.");
      const kept = [];
      sheet.cells.forEach((row, r) => {
        if (row && r < start) kept[r] = row;
        else if (row && r >= start + count) kept[r - count] = row;
      });
      sheet.cells = kept;
      sheet.merges = sheet.merges.filter((m) => m.r + m.nr <= start || m.r >= start + count).map((m) => (m.r >= start + count ? { ...m, r: m.r - count } : m));
      sheet.maxRows = Math.max(1, sheet.maxRows - count);
      return sheet.api;
    },
    insertColumnsAfter: (after, count) => {
      sheet.cells = sheet.cells.map((row) => {
        if (!row) return row;
        const moved = [];
        row.forEach((entry, c) => { moved[c > after ? c + count : c] = entry; });
        return moved;
      });
      sheet.merges.forEach((m) => { if (m.c > after) m.c += count; });
      const widths = {};
      Object.entries(sheet.columnWidths).forEach(([column, width]) => { widths[Number(column) > after ? Number(column) + count : column] = width; });
      sheet.columnWidths = widths;
      sheet.maxColumns += count;
      return sheet.api;
    },
    // Sheet.copyTo(spreadsheet): a copy named "Copy of <name>", in this or another spreadsheet.
    copyTo: (book) => {
      const copy = book._add(`Copy of ${sheet.name}`);
      copy.cells = sheet.cells.map((row) => row && row.map((entry) => (entry ? { ...entry, style: entry.style ? { ...entry.style } : null } : entry)));
      copy.cells.forEach((row) => (row || []).forEach((entry) => { if (entry) book._touch(entry); }));
      Object.assign(copy, { frozen: sheet.frozen, rowHeights: { ...sheet.rowHeights }, columnWidths: { ...sheet.columnWidths }, merges: sheet.merges.map((m) => ({ ...m })), maxRows: sheet.maxRows, maxColumns: sheet.maxColumns });
      return copy.api;
    }
  };
  return sheet;
}

// A spreadsheet: { id, sheets (in tab order, each { name, cells[r][c], merges, ... }), getSheetByName, insertSheet, getSheets }.
export function makeBook(id = 'sheet', { onTouch = () => {} } = {}) {
  const sheets = [];
  const add = (name) => {
    if (sheets.some((sheet) => sheet.name === name)) throw exception(`A sheet with the name "${name}" already exists.`);
    const sheet = makeSheet(name, onTouch);
    // The tab's ID (the gid in its link): 0 for the first tab, as Google does.
    sheet.gid = sheets.length ? 1000 + sheets.length : 0;
    sheets.push(sheet);
    return sheet;
  };
  return {
    id,
    sheets,
    _add: add,
    _touch: onTouch,
    getId: () => id,
    getSheetByName: (name) => sheets.find((sheet) => sheet.name === name)?.api || null,
    insertSheet: (name) => add(name).api,
    getSheets: () => sheets.map((sheet) => sheet.api),
    // The tab's cells as text, row by row ([] for a tab that isn't there).
    text: (name) => {
      const sheet = sheets.find((entry) => entry.name === name);
      if (!sheet) return [];
      const rows = sheet.api.getLastRow();
      const columns = sheet.api.getLastColumn();
      return rows && columns ? sheet.api.getRange(1, 1, rows, columns).getDisplayValues() : [];
    },
    link: (name, r, c) => sheets.find((entry) => entry.name === name)?.cells[r]?.[c]?.link || null,
    cell: (name, r, c) => sheets.find((entry) => entry.name === name)?.cells[r]?.[c] || null
  };
}

// SpreadsheetApp over some pretend spreadsheets ({ id: book }).
export function fakeSpreadsheetApp(books) {
  return {
    openById: (id) => {
      if (!books[id]) throw exception(`Unexpected error while getting the method or property openById on object SpreadsheetApp (no spreadsheet "${id}").`);
      return books[id];
    },
    CopyPasteType: { PASTE_FORMAT: 'format', PASTE_NORMAL: 'normal', PASTE_VALUES: 'values' },
    BorderStyle: { SOLID: 'solid' },
    newRichTextValue
  };
}
