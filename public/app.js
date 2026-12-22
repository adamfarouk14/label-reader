'use strict';

// The free Gemini tier allows about 15 images a minute. One request every
// MIN_GAP_MS keeps the batch under that, with a retry for the odd 429.
const MIN_GAP_MS = 5000;
const ATTEMPTS = 4;
const MAX_EDGE = 2000;
const RETRY_EDGE = 2200;

const $ = id => document.getElementById(id);

const fileInput = $('file');
const picked = $('picked');
const go = $('go');
const barWrap = $('barwrap');
const bar = $('bar');
const result = $('result');
const stat = $('stat');
const table = $('table');
const download = $('download');
const again = $('again');

let files = [];
let rows = [];
let lastRequestAt = 0;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

fileInput.addEventListener('change', () => {
  files = Array.from(fileInput.files || []);
  picked.textContent = files.length ? `اتاختارت ${files.length} صورة` : '';
  go.disabled = !files.length;
  result.hidden = true;
});

go.addEventListener('click', async () => {
  if (!files.length) return;
  go.disabled = true;
  result.hidden = true;
  rows = new Array(files.length);
  barWrap.hidden = false;
  bar.style.width = '0%';

  // First pass over every photo, then one more pass over whatever came back
  // empty: the same photo, enlarged and sharpened, with a more tolerant prompt.
  await runPass(1, files.map((_, i) => i));
  const missing = files.map((_, i) => i).filter(i => !(rows[i] && rows[i].readable));
  if (missing.length) await runPass(2, missing);

  barWrap.hidden = true;
  go.disabled = false;
  go.textContent = 'حوّل';
  render();
});

async function runPass(pass, indexes) {
  const label = pass === 1 ? 'بيقرا...' : 'بيحاول تاني في اللي مش ظاهر...';
  for (let n = 0; n < indexes.length; n++) {
    const i = indexes[n];
    setProgress(n, indexes.length, label);
    rows[i] = await readOne(files[i], pass);
    setProgress(n + 1, indexes.length, label);
  }
}

function setProgress(done, total, label) {
  bar.style.width = Math.round((done / total) * 100) + '%';
  if (done < total) {
    go.textContent = `${label} ${done} من ${total}`;
  } else {
    go.textContent = 'خلص، بيعرض النتيجة';
  }
}

async function readOne(file, pass) {
  const name = file.name || 'image.jpg';
  let payload;

  try {
    payload = await prepare(file, pass);
  } catch (e) {
    return failed(name, e.message);
  }
  payload.pass = pass;

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await pace();
      const response = await fetch('/api/one', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));

      if (response.status === 429 || response.status === 503) {
        await sleep(8000 + attempt * 5000);
        continue;
      }
      if (!response.ok) return failed(name, data.error || ('HTTP ' + response.status));
      const row = Object.assign({ file: name }, data);
      row.retried = pass === 2 && row.readable === true;
      return row;
    } catch (e) {
      if (attempt === ATTEMPTS) return failed(name, e.message);
      await sleep(4000);
    }
  }

  return failed(name, 'rate limit');
}

function failed(name, reason) {
  return { file: name, serial: '', model: '', readable: false, note: 'error: ' + reason };
}

async function pace() {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

async function prepare(file, pass) {
  const edge = pass === 2 ? RETRY_EDGE : MAX_EDGE;
  const quality = pass === 2 ? 0.92 : 0.9;
  let blob = await shrink(file, edge, quality, pass === 2);
  let dataUrl = await toDataUrl(blob);

  // Vercel caps a request body at 4.5 MB, so a photo that is still too big
  // after the first pass gets a smaller, softer copy.
  if (dataUrl.length > 5_200_000) {
    blob = await shrink(file, 1400, 0.8, false);
    dataUrl = await toDataUrl(blob);
  }

  return {
    filename: file.name || 'image.jpg',
    type: blob.type || 'image/jpeg',
    image: dataUrl.slice(dataUrl.indexOf(',') + 1)
  };
}

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch (e) {
      // fall through to the <img> path
    }
  }

  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

// Unsharp mask, 3x3 kernel. Only used on the retry pass, on photos the model
// could not read the first time.
function sharpen(context, width, height) {
  const source = context.getImageData(0, 0, width, height);
  const src = source.data;
  const out = context.createImageData(width, height);
  const dst = out.data;
  const k = [0, -1, 0, -1, 5, -1, 0, -1, 0];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let ky = -1; ky <= 1; ky++) {
        const py = Math.min(height - 1, Math.max(0, y + ky));
        for (let kx = -1; kx <= 1; kx++) {
          const px = Math.min(width - 1, Math.max(0, x + kx));
          const j = (py * width + px) * 4;
          const w = k[(ky + 1) * 3 + (kx + 1)];
          r += src[j] * w;
          g += src[j + 1] * w;
          b += src[j + 2] * w;
        }
      }
      dst[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      dst[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      dst[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      dst[i + 3] = src[i + 3];
    }
  }

  context.putImageData(out, 0, 0);
}

async function shrink(file, maxEdge, quality, enhance) {
  const source = await decode(file);
  if (!source) return file;

  const width = source.width || source.naturalWidth;
  const height = source.height || source.naturalHeight;
  const scale = Math.min(1, maxEdge / Math.max(width, height));

  if (scale === 1 && file.size <= 900 * 1024 && !enhance) {
    if (source.close) source.close();
    return file;
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  if (source.close) source.close();

  if (enhance) {
    try {
      sharpen(context, canvas.width, canvas.height);
    } catch (e) {
      // a browser that refuses getImageData still gets the enlarged copy
    }
  }

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!enhance && blob && blob.size >= file.size) return file;
  return blob || file;
}

function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

download.addEventListener('click', async () => {
  download.disabled = true;
  download.textContent = 'بيجهز...';
  try {
    const response = await fetch('/api/sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows: buildRows() })
    });
    if (!response.ok) throw new Error('sheet ' + response.status);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'serials.xlsx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (e) {
    alert('حصل خطأ في تجهيز الإكسيل: ' + e.message);
  } finally {
    download.disabled = false;
    download.textContent = 'نزّل الإكسيل';
  }
});

again.addEventListener('click', () => {
  files = [];
  rows = [];
  fileInput.value = '';
  picked.textContent = '';
  go.disabled = true;
  result.hidden = true;
});

function buildRows() {
  return rows.map(row => {
    if (!row) return row;
    return {
      file: row.file,
      serial: row.serial || '',
      model: row.model || '',
      readable: row.readable === true,
      note: row.note || '',
      retried: Boolean(row.retried)
    };
  });
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]
  ));
}

function rowHtml(n, row, isBad) {
  const why = isBad && row.note ? `<div class="why">${esc(row.note)}</div>` : '';
  const retry = row.retried ? '<div class="why retrytag">اتقرأ في المحاولة التانية · راجعه</div>' : '';
  const cls = isBad ? ' class="badrow"' : (row.retried ? ' class="retryrow"' : '');
  const serialOrFile = isBad ? row.file : row.serial;
  return `<tr${cls}>` +
    `<td>${n}</td>` +
    `<td class="serial">${esc(serialOrFile) || '—'}</td>` +
    `<td class="model">${esc(row.model) || '—'}${retry}${why}</td>` +
    '</tr>';
}

function render() {
  const built = buildRows();
  const ok = built.filter(row => row && row.readable);
  const bad = built.filter(row => !row || !row.readable);

  stat.innerHTML = `ظاهر: <b>${ok.length}</b> &nbsp;·&nbsp; غير ظاهر: <b class="bad">${bad.length}</b>`;

  let html = '<tr><th>م</th><th>السيريال</th><th>الموديل</th></tr>';
  ok.sort((a, b) => (a.model + a.serial).localeCompare(b.model + b.serial));
  ok.forEach((row, i) => { html += rowHtml(i + 1, row, false); });

  if (bad.length) {
    html += '<tr class="badhead"><th colspan="3">غير ظاهر</th></tr>';
    bad.forEach((row, i) => { html += rowHtml(i + 1, row, true); });
  }

  table.innerHTML = html;

  result.hidden = false;
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
