'use strict';

const ExcelJS = require('exceljs');

const NAVY = 'FF1F3864';
const GREY = 'FFE6E6E6';
const STRIPE = 'FFF2F5FA'; // the plain column on odd rows, a whisper of grey-blue
const KEY_A = 'FFDCE6F6'; // serial and model cells, even rows
const KEY_B = 'FFC6D6F1'; // serial and model cells, odd rows
const REVIEW = 'FFFCE9B6'; // a row the model only read on the second, sharpened pass

function uniqueBySerial(rows) {
  const seen = new Set();
  return rows.filter(row => {
    const serial = String(row.serial || '').trim();
    if (!serial) return true;
    if (seen.has(serial)) return false;
    seen.add(serial);
    return true;
  });
}

function sortRows(rows) {
  return rows.slice().sort((a, b) => (a.model + a.serial).localeCompare(b.model + b.serial));
}

function styleHeader(row, fill) {
  row.height = 26;
  row.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } } };
  });
}

function styleBody(ws) {
  ws.eachRow((row, index) => {
    if (index === 1) return;
    row.eachCell(cell => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = { bottom: { style: 'thin', color: { argb: GREY } } };
    });
  });
}

function sheetOf(workbook) {
  const ok = sortRows(workbook.ok);

  const ws = workbook.wb.addWorksheet('الشيت', { views: [{ rightToLeft: true }] });
  ws.columns = [
    { header: 'م', key: 'n', width: 6 },
    { header: 'السيريال نمبر', key: 'serial', width: 22 },
    { header: 'الموديل', key: 'model', width: 24 }
  ];
  ok.forEach((row, i) => ws.addRow({ n: i + 1, serial: row.serial, model: row.model }));

  styleHeader(ws.getRow(1), NAVY);
  styleBody(ws);

  // Zebra rows, with the serial and model cells in their own blue so the two
  // columns the accountant reads stand out from the row they sit in. The blue
  // comes in two tints so the banding still runs across the whole table, and a
  // row the model only read on the retry pass is amber: check it by eye.
  ok.forEach((row, i) => {
    const odd = i % 2 === 1;
    const excelRow = ws.getRow(i + 2);
    const keyFill = row.retried ? REVIEW : (odd ? KEY_B : KEY_A);
    for (let c = 1; c <= 3; c++) {
      const cell = excelRow.getCell(c);
      const argb = c === 1 ? (odd ? STRIPE : 'FFFFFFFF') : keyFill;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
    }
    excelRow.getCell(2).font = { name: 'Consolas', size: 11 };
    excelRow.getCell(3).font = { name: 'Consolas', size: 11 };
  });

  const last = Math.max(ok.length + 1, 2);
  const models = [...new Set(ok.map(row => row.model))].sort();
  if (models.length) {
    for (let r = 2; r <= last + 30; r++) {
      ws.getCell(`C${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"' + models.join(',') + '"']
      };
    }
  }
  // A row the model only read on the sharpened second pass is amber. Say so
  // under the table, so the colour means something when the sheet is opened
  // weeks later.
  if (ok.some(row => row.retried)) {
    const noteRow = ws.getRow(last + 2);
    noteRow.getCell(1).value = 'الصفوف الملوّنة بالأصفر اتقرت في المحاولة التانية بعد تحسين الصورة. راجعها قبل ما تعتمد الشيت.';
    noteRow.getCell(1).font = { size: 9, italic: true, color: { argb: 'FF8A6100' } };
    noteRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
    noteRow.height = 34;
    ws.mergeCells(`A${last + 2}:C${last + 2}`);
  }

  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: `C${last}` };
  ws.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitles: { rows: '1:1' } };

  return ws;
}

async function buildWorkbook(rows) {
  const ok = uniqueBySerial(rows.filter(row => row && row.readable));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Label Reader';
  wb.lastModifiedBy = 'Label Reader';

  sheetOf({ wb, ok });

  return wb.xlsx.writeBuffer();
}

module.exports = { buildWorkbook };
