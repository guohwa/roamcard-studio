'use strict';

/* Roamcard 静态版：完全在浏览器运行，订单存 localStorage，适配 GitHub Pages */

const state = {
  character: null,
  gender: 'male',
  photo: null,        // HTMLCanvasElement 3:4 裁剪结果
  photoDataUrl: null, // 裁剪后小图（存订单用）
  order: null,
  crop: { img: null, scale: 1, ox: 0, oy: 0, dragging: false, sx: 0, sy: 0 },
};

const STORE_KEY = 'roamcard_studio_orders_v1';
const $ = (id) => document.getElementById(id);

const cardCanvas = $('cardCanvas');
const cropCanvas = $('cropCanvas');
const cropCtx = cropCanvas.getContext('2d');
const photoInput = $('photoInput');
const authDialog = $('authDialog');
const cropDialog = $('cropDialog');

/* ---------------- 提示 ---------------- */

let toastTimer = null;
function toast(text) {
  $('toastText').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3600);
}

function showError(text) {
  const el = $('formError');
  el.textContent = text;
  el.hidden = false;
}
function clearError() { $('formError').hidden = true; }

/* ---------------- 虚构角色生成（原后端逻辑，移至前端） ---------------- */

const FIRST_M = ['SIPA', 'YODO', 'RIZKY', 'BAYU', 'AGUS', 'DWI', 'JOKO', 'HENDRA', 'RANGga', 'FARHAN', 'ARDHI', 'BAGAS', 'PRATAMA', 'NOVA', 'REZA', 'DONI', 'EKA', 'TEGUH', 'SLAMET', 'YUSUF', 'ALDI', 'RAFI', 'DIMAS', 'GILANG', 'AJI', 'BIMA', 'Cahyo', 'DENI', 'Fajar', 'Ganang'];
const FIRST_F = ['RAYU', 'SARI', 'DEWI', 'PUTRI', 'NIA', 'RINA', 'AYU', 'MAYA', 'SITI', 'WATI', 'LARAS', 'MEGA', 'DINA', 'TUTI', 'ESTI', 'WULAN', 'PUSPITA', 'GITA', 'INTAN', 'LILI', 'NUR', 'RAHMA', 'SEKAR', 'TRI', 'WINDA', 'YANTI', 'ZILLA', 'AMELIA', 'BERNADETTE', 'CINDY'];
const LAST = ['KEPU', 'PRATAMA', 'SANTOSO', 'WIDODO', 'NUGROHO', 'HARYANTO', 'KUSUMA', 'SETIAWAN', 'PERMANA', 'LESTARI', 'HUTAGALUNG', 'SIREGAR', 'MANIK', 'MARPAUNG', 'PANGARIBUAN', 'SITORUS', 'HASAN', 'KAMAL', 'RAMADHAN', 'MAULANA', 'FIRDAUS', 'NURDIN', 'SULAEMAN', 'HENDRAWAN', 'WINATA', 'KURNIAWAN', 'JAYA', 'LATIEF', 'ANSARI', 'BAHTIAR'];
const AREAS = ['JAKARTA SELATAN', 'JAKARTA UTARA', 'JAKARTA BARAT', 'JAKARTA TIMUR', 'JAKARTA PUSAT', 'TEBET', 'PADEMANGAN', 'MENTENG', 'KEMANG', 'SENAYAN', 'TANAH ABANG', 'PANCORAN', 'KEBAYORAN', 'CILANDAK', 'MATRAMAN'];
const STREETS = ['JL. MEHI MUJENO', 'JL. HAMODE KESESU BODON', 'JL. SUDIRMAN', 'JL. THAMRIN', 'JL. GATOT SUBROTO', 'JL. CABANG BUNGUR', 'JL. KEBON JERUK', 'JL. RAYA JOGLO', 'JL. CIPETE RAYA', 'JL. TEBET RAYA', 'JL. PATTIMURA', 'JL. MT HARYONO'];
const JOBS = ['GURU', 'DESAINER', 'KARYAWAN', 'WIRASWASTA', 'PEGASI', 'DOKTER', 'AKUNTAN', 'TEKNISI', 'PENULIS', 'PENYANYI', 'SOPIR', 'BURUH', 'MANAJER', 'PENELITI', 'ARSITEK'];
const POLICE = ['POLRES METRO TANGKOT', 'POLRES METRO JAKSEL', 'POLRES METRO JAKUT', 'POLRES METRO JAKBAR', 'POLRES METRO JAKTIM', 'POLRES METRO JAKPUS'];
const BLOOD = ['A', 'B', 'AB', 'O'];

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function pad(n, len = 2) { return String(n).padStart(len, '0'); }
function randomDate(startYear, endYear) {
  const y = startYear + Math.floor(Math.random() * (endYear - startYear + 1));
  const m = 1 + Math.floor(Math.random() * 12);
  const d = 1 + Math.floor(Math.random() * 28);
  return `${pad(d)}-${pad(m)}-${y}`;
}

function genCharacter(gender) {
  const male = gender !== 'female';
  const first = male ? pick(FIRST_M) : pick(FIRST_F);
  const last = pick(LAST);
  const area = pick(AREAS);
  const no = 1000 + Math.floor(Math.random() * 9000);
  const letter = String.fromCharCode(65 + Math.floor(Math.random() * 26));
  return {
    gender: male ? 'male' : 'female',
    genderLabel: male ? '男 · PRIA' : '女 · WANITA',
    sex: male ? 'PRIA' : 'WANITA',
    name: `${first} ${last}`,
    birthPlace: area,
    birthDate: randomDate(1970, 2004),
    blood: pick(BLOOD),
    address: `${pick(STREETS)} NO. ${no}`,
    address2: pick(AREAS),
    address3: area,
    occupation: pick(JOBS),
    issuedBy: pick(POLICE),
    expiry: randomDate(2029, 2036),
    licenseNo: `E${100 + Math.floor(Math.random() * 900)}${letter}${no}J${10 + Math.floor(Math.random() * 90)}`,
  };
}

/* ---------------- 订单存储（localStorage） ---------------- */

function loadOrders() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveOrders(orders) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(orders));
    return true;
  } catch {
    toast('本地存储空间不足，请删除旧订单后重试');
    return false;
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/* ---------------- 卡片绘制 ---------------- */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawWrapped(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const chars = String(text).split('');
  let line = '';
  let lines = 0;
  for (const ch of chars) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + lines * lineHeight);
      lines++;
      line = ch;
      if (lines >= maxLines - 1) break;
    } else {
      line = test;
    }
  }
  ctx.fillText(line, x, y + lines * lineHeight);
}

function drawEmblem(ctx, cx, cy, r) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = '#f2c14e';
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#c99b2b';
  ctx.lineWidth = r * 0.08;
  ctx.stroke();
  ctx.fillStyle = '#b8891c';
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.6);
  ctx.lineTo(r * 0.45, -r * 0.1);
  ctx.lineTo(r * 0.2, -r * 0.05);
  ctx.lineTo(r * 0.55, r * 0.45);
  ctx.lineTo(0, r * 0.2);
  ctx.lineTo(-r * 0.55, r * 0.45);
  ctx.lineTo(-r * 0.2, -r * 0.05);
  ctx.lineTo(-r * 0.45, -r * 0.1);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawBarcode(ctx, x, y, w, h, seed) {
  ctx.save();
  ctx.fillStyle = '#173e4a';
  let pos = x;
  let s = seed || 1;
  while (pos < x + w) {
    const rand = (s = (s * 9301 + 49297) % 233280) / 233280;
    const bw = 2 + Math.floor(rand * 6);
    if (rand > 0.42) ctx.fillRect(pos, y, bw, h);
    pos += bw + 2;
  }
  ctx.restore();
}

function field(ctx, label, value, x, y, opts = {}) {
  ctx.fillStyle = '#52717a';
  ctx.font = '500 20px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.fillText(label, x, y);
  ctx.fillStyle = '#174d49';
  ctx.font = `${opts.weight || 600} ${opts.size || 30}px "Segoe UI","Microsoft YaHei",Arial,sans-serif`;
  if (opts.maxWidth) drawWrapped(ctx, value, x, y + 38, opts.maxWidth, 34, opts.lines || 2);
  else ctx.fillText(value, x, y + 38);
}

function drawCardFace(ctx, c, photo, x, y, w, h) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 1580, h / 1000);

  const bg = ctx.createLinearGradient(0, 0, 1580, 1000);
  bg.addColorStop(0, '#dfe9ea');
  bg.addColorStop(0.55, '#cddadc');
  bg.addColorStop(1, '#b9cbce');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1580, 1000);

  const red = ctx.createLinearGradient(0, 0, 1580, 0);
  red.addColorStop(0, '#a8101c');
  red.addColorStop(0.5, '#c8212c');
  red.addColorStop(1, '#9c0d18');
  ctx.fillStyle = red;
  ctx.fillRect(0, 0, 1580, 190);
  ctx.fillStyle = 'rgba(255,255,255,.14)';
  ctx.font = '700 96px "Segoe UI",Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('INDONESIA', 790, 132);
  ctx.textAlign = 'left';
  ctx.font = '500 20px "Segoe UI",Arial,sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,.55)';
  ctx.fillText('REPUBLIK INDONESIA', 1230, 60);
  drawEmblem(ctx, 150, 92, 56);

  ctx.save();
  roundRect(ctx, 64, 226, 420, 560, 18);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.clip();
  if (photo) {
    ctx.drawImage(photo, 64, 226, 420, 560);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(64, 226, 420, 560);
    ctx.fillStyle = '#6fae8d';
    ctx.beginPath();
    ctx.arc(274, 430, 62, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(274, 600, 130, 90, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#52717a';
    ctx.font = '600 22px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('点击选择照片', 274, 710);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(23,102,120,.35)';
  ctx.lineWidth = 3;
  roundRect(ctx, 64, 226, 420, 560, 18);
  ctx.stroke();

  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.fillStyle = '#5d7d82';
  ctx.beginPath();
  ctx.arc(1400, 300, 62, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(1400, 470, 110, 84, 0, Math.PI, 0);
  ctx.fill();
  ctx.restore();
  drawBarcode(ctx, 1330, 640, 190, 110, 7);

  ctx.fillStyle = '#174d49';
  ctx.font = '700 56px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.fillText(c.licenseNo, 540, 300);
  field(ctx, 'Nama/Name', c.name, 540, 355, { size: 34 });
  field(ctx, 'Tempat, Tgl Lahir/Place, Date of Birth', `${c.birthPlace}, ${c.birthDate}`, 540, 435, { size: 28, maxWidth: 700 });
  field(ctx, 'Gol Darah/Blood Type', c.blood, 540, 520, { size: 32 });
  field(ctx, 'Jenis Kelamin/Sex', c.sex, 960, 520, { size: 32 });
  field(ctx, 'Alamat/Address', c.address, 540, 600, { size: 28, maxWidth: 720, lines: 2 });
  ctx.fillStyle = '#174d49';
  ctx.font = '600 28px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.fillText(c.address2, 540, 705);
  ctx.fillText(c.address3, 540, 740);
  field(ctx, 'Pekerjaan/Occupation', c.occupation, 540, 790, { size: 28 });
  ctx.fillStyle = '#52717a';
  ctx.font = '500 20px "Segoe UI",Arial,sans-serif';
  ctx.fillText('Diterbitkan Oleh/Issued By', 960, 790);
  ctx.fillStyle = '#174d49';
  ctx.font = '600 25px "Segoe UI",Arial,sans-serif';
  ctx.fillText(c.issuedBy, 960, 828);
  ctx.fillStyle = '#174d49';
  ctx.font = '700 34px "Segoe UI",Arial,sans-serif';
  ctx.fillText(c.expiry, 1300, 890);

  ctx.fillStyle = '#173e4a';
  ctx.fillRect(0, 930, 1580, 70);
  ctx.fillStyle = '#fff';
  ctx.font = '600 24px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('仅作娱乐用途 · 非有效证件 · NOT A VALID IDENTITY DOCUMENT', 790, 974);
  ctx.restore();
}

function drawCardBack(ctx, c, x, y, w, h) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 1580, h / 1000);
  const bg = ctx.createLinearGradient(0, 0, 0, 1000);
  bg.addColorStop(0, '#eaf1f1');
  bg.addColorStop(1, '#d3e0e1');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1580, 1000);
  ctx.fillStyle = '#173e4a';
  ctx.fillRect(0, 0, 1580, 130);
  ctx.fillStyle = '#fff';
  ctx.font = '700 46px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.fillText('虚拟角色卡 · VIRTUAL CHARACTER CARD', 70, 86);
  ctx.fillStyle = '#174d49';
  ctx.font = '600 34px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  [
    '本卡片由 Roamcard 复刻版生成，仅用于虚拟游戏与角色扮演。',
    '卡片上的姓名、出生信息、地址与证件号码均为虚构，不对应任何真实人物或证件。',
    '本卡片没有真实法律效力，不能用于驾驶、身份验证或冒充真实证件。',
    '照片仅在你明确授权后使用，生成结果保存在本机浏览器中。',
  ].forEach((line, i) => ctx.fillText(line, 90, 240 + i * 74));
  drawBarcode(ctx, 90, 640, 500, 150, 13);
  ctx.fillStyle = '#52717a';
  ctx.font = '500 24px "Segoe UI",Arial,sans-serif';
  ctx.fillText(c.licenseNo, 90, 850);
  ctx.fillText(c.expiry, 1300, 850);
  ctx.fillStyle = '#173e4a';
  ctx.fillRect(0, 930, 1580, 70);
  ctx.fillStyle = '#fff';
  ctx.font = '600 24px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('仅作娱乐用途 · 非有效证件 · NOT A VALID IDENTITY DOCUMENT', 790, 974);
  ctx.restore();
}

function makeFullCanvas(character, photo) {
  const cv = document.createElement('canvas');
  cv.width = 1740;
  cv.height = 2240;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  drawCardFace(ctx, character, photo, 80, 80, 1580, 1000);
  drawCardBack(ctx, character, 80, 1160, 1580, 1000);
  return cv;
}

function drawWatermarks(ctx, w, h, dense = true) {
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 5.2);
  ctx.font = `600 ${dense ? 34 : 40}px "Segoe UI","Microsoft YaHei",Arial,sans-serif`;
  ctx.fillStyle = dense ? 'rgba(255,255,255,.42)' : 'rgba(255,255,255,.55)';
  ctx.textAlign = 'center';
  const stepX = dense ? 380 : 450;
  const stepY = dense ? 150 : 190;
  const span = Math.max(w, h) * 1.5;
  for (let y = -span; y <= span; y += stepY) {
    const offset = (Math.round(y / stepY) % 2) * (stepX / 2);
    for (let x = -span; x <= span; x += stepX) {
      ctx.fillText('仅作娱乐用途，非有效证件', x + offset, y);
    }
  }
  ctx.restore();
}

function makePreviewDataUrl(character, photo) {
  const cv = document.createElement('canvas');
  cv.width = 1580;
  cv.height = 1000;
  const ctx = cv.getContext('2d');
  const face = document.createElement('canvas');
  face.width = 1580;
  face.height = 1000;
  drawCardFace(face.getContext('2d'), character, photo, 0, 0, 1580, 1000);
  ctx.filter = 'blur(5px)';
  ctx.drawImage(face, 0, 0);
  ctx.filter = 'none';
  drawWatermarks(ctx, 1580, 1000, true);
  return cv.toDataURL('image/png');
}

function renderEditorCanvas() {
  const ctx = cardCanvas.getContext('2d');
  ctx.clearRect(0, 0, 1580, 1000);
  const tmp = document.createElement('canvas');
  tmp.width = 1580;
  tmp.height = 1000;
  drawCardFace(tmp.getContext('2d'), state.character, state.photo, 0, 0, 1580, 1000);
  ctx.filter = 'blur(1.2px)';
  ctx.drawImage(tmp, 0, 0);
  ctx.filter = 'none';
  drawWatermarks(ctx, 1580, 1000, true);
}

/* ---------------- 角色与表单 ---------------- */

function newCharacter() {
  state.character = genCharacter(state.gender);
  renderEditorCanvas();
}

$('randomBtn').addEventListener('click', () => {
  newCharacter();
  toast('已生成新的虚构角色资料');
});

$('gender').addEventListener('change', (e) => {
  state.gender = e.target.value;
  newCharacter();
});

/* ---------------- 裁剪 ---------------- */

function openCropper(img) {
  state.crop.img = img;
  const cw = cropCanvas.width, ch = cropCanvas.height;
  const base = Math.max(cw / img.width, ch / img.height);
  state.crop.scale = 1;
  state.crop.ox = 0;
  state.crop.oy = 0;
  state.crop.base = base;
  $('zoomRange').value = '100';
  renderCrop();
  cropDialog.showModal();
}

function renderCrop() {
  const { img, base, scale, ox, oy } = state.crop;
  if (!img) return;
  const cw = cropCanvas.width, ch = cropCanvas.height;
  cropCtx.clearRect(0, 0, cw, ch);
  cropCtx.fillStyle = '#edf3f2';
  cropCtx.fillRect(0, 0, cw, ch);
  const w = img.width * base * scale;
  const h = img.height * base * scale;
  cropCtx.drawImage(img, (cw - w) / 2 + ox, (ch - h) / 2 + oy, w, h);
}

$('zoomRange').addEventListener('input', (e) => {
  state.crop.scale = Number(e.target.value) / 100;
  renderCrop();
});

cropCanvas.addEventListener('pointerdown', (e) => {
  state.crop.dragging = true;
  state.crop.sx = e.clientX - state.crop.ox;
  state.crop.sy = e.clientY - state.crop.oy;
  cropCanvas.setPointerCapture(e.pointerId);
});
cropCanvas.addEventListener('pointermove', (e) => {
  if (!state.crop.dragging) return;
  state.crop.ox = e.clientX - state.crop.sx;
  state.crop.oy = e.clientY - state.crop.sy;
  renderCrop();
});
cropCanvas.addEventListener('pointerup', () => { state.crop.dragging = false; });
$('cropCancel').addEventListener('click', () => cropDialog.close());

$('cropConfirm').addEventListener('click', () => {
  const cv = document.createElement('canvas');
  cv.width = 360;
  cv.height = 480;
  cv.getContext('2d').drawImage(cropCanvas, 0, 0);
  state.photo = cv;
  state.photoDataUrl = cv.toDataURL('image/jpeg', 0.82);
  $('photoHint').textContent = '照片已在本地裁剪并保留';
  updateGenerateButton();
  cropDialog.close();
  if (!$('consent').checked) authDialog.showModal();
});

$('authAgree').addEventListener('click', () => {
  $('consent').checked = true;
  authDialog.close();
  updateGenerateButton();
  toast('已确认授权，可以生成保护预览');
});
$('authBack').addEventListener('click', () => authDialog.close());

function pickPhoto() { photoInput.click(); }
$('choosePhotoBtn').addEventListener('click', pickPhoto);
cardCanvas.addEventListener('click', (e) => {
  const rect = cardCanvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width * 1580;
  const y = (e.clientY - rect.top) / rect.height * 1000;
  if (x >= 64 && x <= 484 && y >= 226 && y <= 786) pickPhoto();
});

photoInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('请选择图片文件'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => openCropper(img);
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
  photoInput.value = '';
});

$('consent').addEventListener('change', updateGenerateButton);
function updateGenerateButton() {
  $('generateBtn').disabled = !(state.photo && $('consent').checked);
}

/* ---------------- 生成 / 支付 / 下载 ---------------- */

$('generateBtn').addEventListener('click', async () => {
  clearError();
  if (!state.character || !state.photo || !$('consent').checked) {
    showError('请先选择照片并确认授权');
    return;
  }
  const btn = $('generateBtn');
  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    const preview = makePreviewDataUrl(state.character, state.photo);
    const id = Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    const order = {
      id,
      createdAt: new Date().toISOString(),
      status: 'pending',
      paidAt: null,
      character: state.character,
      photoDataUrl: state.photoDataUrl,
      previewDataUrl: preview,
    };
    const orders = loadOrders();
    orders.unshift(order);
    if (!saveOrders(orders)) throw new Error('本地存储空间不足');
    state.order = order;
    $('generatedBox').hidden = false;
    $('generatedPreview').src = preview;
    $('generatedId').textContent = `订单 ${id.slice(0, 12)}`;
    $('previewState').textContent = '保护预览已生成';
    $('payBtn').hidden = false;
    $('downloadLink').hidden = true;
    $('payState').textContent = '';
    toast('保护预览已生成，付款后可下载原件');
  } catch (e) {
    showError(e.message || '生成失败');
  } finally {
    btn.textContent = '生成保护预览';
    updateGenerateButton();
  }
});

$('payBtn').addEventListener('click', async () => {
  if (!state.order) return;
  const btn = $('payBtn');
  btn.disabled = true;
  btn.textContent = '处理中…';
  try {
    const orders = loadOrders();
    const idx = orders.findIndex((o) => o.id === state.order.id);
    if (idx >= 0) {
      orders[idx].status = 'paid';
      orders[idx].paidAt = new Date().toISOString();
      saveOrders(orders);
      state.order = orders[idx];
    }
    $('payBtn').hidden = true;
    $('downloadLink').hidden = false;
    $('downloadLink').dataset.id = state.order.id;
    $('payState').textContent = '模拟支付已完成，可下载 PNG 原件';
    toast('模拟支付成功，下载已解锁');
  } catch (e) {
    showError(e.message);
    btn.disabled = false;
    btn.textContent = '模拟支付 ¥30.00';
  }
});

$('downloadLink').addEventListener('click', async (e) => {
  e.preventDefault();
  const id = e.currentTarget.dataset.id;
  const order = loadOrders().find((o) => o.id === id);
  if (!order || order.status !== 'paid') { toast('订单未支付'); return; }
  try {
    const photo = await loadImage(order.photoDataUrl);
    const full = makeFullCanvas(order.character, photo);
    const a = document.createElement('a');
    a.href = full.toDataURL('image/png');
    a.download = `roamcard-${order.id}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (err) {
    toast('下载失败：' + err.message);
  }
});

/* ---------------- 订单视图 ---------------- */

async function loadOrdersView() {
  const box = $('orderList');
  const orders = loadOrders();
  if (!orders.length) {
    box.innerHTML = '<p class="subtle" style="margin-top:24px">暂无订单。先在「制作卡片」页生成一张保护预览。</p>';
    return;
  }
  box.innerHTML = orders.map((o) => `
    <div class="order-card" data-id="${o.id}">
      <img src="${o.previewDataUrl}" alt="预览">
      <div class="order-meta">
        <strong>${escapeHtml(o.character.name)}</strong>
        <span class="subtle">${escapeHtml(o.character.licenseNo)} · ${new Date(o.createdAt).toLocaleString('zh-CN')}</span>
        <span class="badge ${o.status === 'paid' ? 'paid' : ''}">${o.status === 'paid' ? '已支付' : '待支付'}</span>
      </div>
      <div>
        ${o.status === 'paid'
          ? `<button class="primary download-order" data-id="${o.id}">下载 PNG</button>`
          : `<button class="primary pay-order" data-id="${o.id}">模拟支付 ¥30.00</button>`}
      </div>
    </div>`).join('');
  box.querySelectorAll('.pay-order').forEach((b) => b.addEventListener('click', () => {
    const orders = loadOrders();
    const idx = orders.findIndex((o) => o.id === b.dataset.id);
    if (idx >= 0) {
      orders[idx].status = 'paid';
      orders[idx].paidAt = new Date().toISOString();
      saveOrders(orders);
      toast('模拟支付成功');
      loadOrdersView();
    }
  }));
  box.querySelectorAll('.download-order').forEach((b) => b.addEventListener('click', async () => {
    const order = loadOrders().find((o) => o.id === b.dataset.id);
    if (!order) return;
    try {
      const photo = await loadImage(order.photoDataUrl);
      const full = makeFullCanvas(order.character, photo);
      const a = document.createElement('a');
      a.href = full.toDataURL('image/png');
      a.download = `roamcard-${order.id}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast('下载失败：' + err.message);
    }
  }));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

document.querySelectorAll('.nav-button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-button').forEach((b) => b.classList.toggle('active', b === btn));
    const orders = btn.dataset.view === 'orders';
    $('studioView').hidden = orders;
    $('ordersView').hidden = !orders;
    document.querySelector('.ijUEgG_content').hidden = orders;
    if (orders) loadOrdersView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

$('toastClose').addEventListener('click', () => { $('toast').hidden = true; });
document.querySelector('.SRpesq_trigger').addEventListener('click', () => toast('本静态版所有数据保存在你的浏览器本地'));

/* ---------------- 启动 ---------------- */
newCharacter();
