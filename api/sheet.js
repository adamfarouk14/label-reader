'use strict';

const { readJson, sendJson, sendXlsx } = require('../lib/http');
const { buildWorkbook } = require('../lib/excel');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: 'invalid json body' });
  }

  const rows = Array.isArray(body && body.rows) ? body.rows : [];
  if (!rows.length) return sendJson(res, 400, { error: 'no rows' });

  const buffer = await buildWorkbook(rows);
  return sendXlsx(res, buffer, 'serials.xlsx');
};

module.exports.config = { maxDuration: 60 };
