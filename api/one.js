'use strict';

const { readJson, sendJson } = require('../lib/http');
const { readLabel } = require('../lib/label');

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { error: 'invalid json body' });
  }

  if (!body || !body.image) return sendJson(res, 400, { error: 'no image' });

  const buffer = Buffer.from(String(body.image), 'base64');
  if (!buffer.length) return sendJson(res, 400, { error: 'empty image' });
  if (buffer.length > MAX_IMAGE_BYTES) return sendJson(res, 413, { error: 'image too large' });

  // pass 2 means the page already sharpened and enlarged a photo that came back
  // empty on the first run, so read it with the more tolerant prompt.
  const pass = Number(body.pass) === 2 ? 2 : 1;
  const row = await readLabel(buffer, body.filename || 'image.jpg', body.type, pass);
  return sendJson(res, 200, Object.assign({}, row, { pass }));
};

module.exports.config = { maxDuration: 60 };
