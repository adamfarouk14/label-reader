'use strict';

const { GoogleGenAI } = require('@google/genai');

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const ATTEMPTS = 3;

const RULES = `- Copy only what is printed. Never guess, never complete a partial value, never infer a model from another field.
- Ignore barcodes, material codes, lot numbers, dates, addresses and the manufacturer block.
- The serial is letters and digits, usually two letters then digits, with no spaces.
- The model looks like DS-D5B86RB/EP: letters, digits, dashes, a slash and a short suffix.`;

const PROMPT = `This is a photo of a Hikvision interactive flat panel carton label.

Read two fields exactly as printed:
- serial: the value after "Serial No."
- model: the value after "Model:"

Rules:
${RULES}
- If the label is not visible, is blurry, or either field cannot be read with confidence, set readable to false and leave the unreadable field empty.`;

// Second pass, used only for photos that came back empty the first time.
const RETRY_PROMPT = `This is a photo of a Hikvision interactive flat panel carton label. The photo may be poor: dark, at an angle, partly covered by plastic, or with glare.

Read two fields exactly as printed on the black label:
- serial: the value after "Serial No."
- model: the value after "Model:"

Rules:
${RULES}
- The two fields sit in the upper left area of the label, above the barcodes.
- If you can make out both values, return them and set readable to true, even when the photo is imperfect.
- Return a value only when you can actually see it. Never invent or complete a serial or a model, and if a character is unclear leave the field empty and set readable to false.
- Only set readable to false when the photo is not a carton label at all, or a value truly is not there.`;

const SCHEMA = {
  type: 'object',
  properties: {
    serial: { type: 'string' },
    model: { type: 'string' },
    readable: { type: 'boolean' },
    note: { type: 'string' }
  },
  required: ['serial', 'model', 'readable', 'note']
};

// Letters and digits only, 6 to 20 of them, with at least one digit.
const SERIAL_RE = /^(?=.*\d)[A-Z0-9]{6,20}$/;
// Hikvision style: two to five letters, a dash, then the code with at least one digit.
const MODEL_RE = /^(?=.*\d)[A-Z]{2,5}-[A-Z0-9][A-Z0-9\/\-.]{2,28}$/;

// The lite model sometimes wraps its JSON in a code fence, or adds a sentence
// around it. A parse error used to throw the whole photo away as غير ظاهر.
function parseJson(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) throw new Error('empty model response');
  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('unreadable model response');
  }
}

let client = null;

function genai() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
  if (!client) client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isRetriable(message) {
  return /429|RESOURCE_EXHAUSTED|quota|503|UNAVAILABLE|500|timeout|ECONNRESET/i.test(message);
}

async function generate(parts) {
  let wait = 3000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await genai().models.generateContent({
        model: MODEL,
        contents: [{ role: 'user', parts }],
        config: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 }
      });
    } catch (e) {
      const message = String((e && e.message) || e);
      if (attempt >= ATTEMPTS || !isRetriable(message)) throw e;
      await sleep(wait);
      wait *= 3;
    }
  }
}

function toLatinDigits(value) {
  return String(value || '').replace(/[\u0660-\u0669\u06F0-\u06F9]/g, ch => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06F0 ? code - 0x06F0 : code - 0x0660);
  });
}

function cleanSerial(value) {
  return toLatinDigits(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function cleanModel(value) {
  return toLatinDigits(value)
    .toUpperCase()
    .replace(/[^A-Z0-9\/\-. ]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*([\/\-.])\s*/g, '$1')
    .trim();
}

// A correct read used to be thrown away whenever the model was shy about the
// photo and sent readable:false, or whenever it wrote the serial with a space.
// Decide from the values themselves now; the format checks are what keep
// genuine garbage out.
function normalize(out) {
  const serial = cleanSerial(out && out.serial);
  const model = cleanModel(out && out.model);
  const readable = SERIAL_RE.test(serial) && MODEL_RE.test(model);
  return {
    serial: readable ? serial : '',
    model: readable ? model : '',
    readable,
    note: readable ? '' : String((out && out.note) || '').trim() || 'not readable'
  };
}

async function readLabelDetailed(buffer, filename, mimeType, pass) {
  const mime = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
  const prompt = pass === 2 ? RETRY_PROMPT : PROMPT;
  try {
    const response = await generate([
      { inlineData: { mimeType: mime, data: buffer.toString('base64') } },
      { text: prompt }
    ]);
    const raw = response.parsed || parseJson(response.text);
    return Object.assign({ file: filename }, normalize(raw), { raw });
  } catch (e) {
    return {
      file: filename,
      serial: '',
      model: '',
      readable: false,
      note: 'error: ' + String((e && e.message) || e),
      raw: null
    };
  }
}

async function readLabel(buffer, filename, mimeType, pass) {
  const result = await readLabelDetailed(buffer, filename, mimeType, pass);
  return {
    file: result.file,
    serial: result.serial,
    model: result.model,
    readable: result.readable,
    note: result.note
  };
}

module.exports = { readLabel, readLabelDetailed, normalize, MODEL };
