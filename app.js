'use strict';

/* Roamcard 静态版：完全在浏览器运行，订单存 localStorage，适配 GitHub Pages */

const state = {
  character: null,
  gender: 'male',
  photo: null,        // HTMLCanvasElement 3:4 裁剪结果
  photoDataUrl: null, // 裁剪后小图（存订单用）
  cropDataUrl: null,  // 原裁切 PNG（768×1024，"保存原裁切 PNG"用）
  order: null,
  studioOrderId: null,    // 制作页当前展示的订单面板（生成后）
  ordersFilter: 'all',    // 付款与下载列表筛选
  ordersSelectedId: '',   // 付款与下载当前选中的订单详情
  photoHover: false,  // 鼠标悬停在空照片占位区（还原原站 :hover 高亮）
  pointerOver: false, // 鼠标是否在照片框内（切换 pointer 光标）
  // 卡片内就地裁剪状态（与原站一致）
  crop: {
    img: null,        // 原始图片 Image
    base: 1,          // cover 缩放基准
    scale: 1,         // 用户缩放倍数 1..3
    ox: 0, oy: 0,     // 拖动偏移（卡片画布坐标，单位 1580 基准）
    dragging: false,
    moved: false,     // 本次指针交互是否发生过拖动
    sx: 0, sy: 0,
    confirmed: false, // 是否已点过「确认」
  },
};

const STORE_KEY = 'roamcard_studio_orders_v1';
const ORDER_TTL_PENDING = 24 * 60 * 60 * 1000; // 未付款：创建后保留 24 小时
const ORDER_TTL_PAID = 7 * 24 * 60 * 60 * 1000; // 已付款：付款后保留 7 天
const $ = (id) => document.getElementById(id);

const cardCanvas = $('cardCanvas');
const photoInput = $('photoInput');
const authDialog = $('authDialog');

// 原站水印图（服务端 /api/card-background/watermark 的本地化副本，632×400 透明底 RGBA）
// 用真实图片铺满卡片，视觉与官方 100% 一致；加载失败时回退到 canvas 文字水印。
const watermarkImg = new Image();
let watermarkReady = false;
watermarkImg.onload = () => {
  watermarkReady = true;
  if (state.character) renderEditorCanvas();
};
watermarkImg.onerror = () => { watermarkReady = false; };
watermarkImg.src = 'watermark-zh.png';

// 原站真实保护底图（/api/card-background/preview 本地化副本，632×400 预模糊图）
// 加载完成后重绘；未加载完前回退旧自绘模糊底图。
const bgPreviewImg = new Image();
let bgPreviewReady = false;
bgPreviewImg.onload = () => {
  bgPreviewReady = true;
  if (state.character) renderEditorCanvas();
};
bgPreviewImg.onerror = () => { bgPreviewReady = false; };
bgPreviewImg.src = 'card-bg-preview.png';

// 原站真实正面模板（1580×1000，红横幅/鹰徽/车标/地图暗纹/二维码已烘焙）与背面整图（手持 SIM 卡照片）
const frontBaseImg = new Image();
let frontBaseReady = false;
frontBaseImg.onload = () => {
  frontBaseReady = true;
  if (state.character) renderEditorCanvas();
};
frontBaseImg.onerror = () => { frontBaseReady = false; };
frontBaseImg.src = 'card-front-base.jpg';
const backBaseImg = new Image();
let backBaseReady = false;
backBaseImg.onload = () => { backBaseReady = true; };
backBaseImg.onerror = () => { backBaseReady = false; };
backBaseImg.src = 'card-back.jpg';

function waitRealBases(timeout = 2500) {
  if (frontBaseReady && backBaseReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(frontBaseReady && backBaseReady); } };
    const check = () => { if (frontBaseReady && backBaseReady) fin(); };
    frontBaseImg.addEventListener('load', check);
    frontBaseImg.addEventListener('error', check);
    backBaseImg.addEventListener('load', check);
    backBaseImg.addEventListener('error', check);
    setTimeout(fin, timeout);
  });
}

// 原站签名字体（a6 顺序）
const SIGN_FONTS = ['Caveat', 'Kalam', 'Patrick Hand', 'Nanum Pen Script', 'Covered By Your Grace'];
const signFontPromises = new Map();
function signatureFamily(style) {
  const idx = style && Number.isInteger(style.font) ? style.font : 0;
  return SIGN_FONTS[idx] || SIGN_FONTS[0];
}
function ensureSignatureFont(family) {
  const fam = SIGN_FONTS.includes(family) ? family : SIGN_FONTS[0];
  if (signFontPromises.has(fam)) return signFontPromises.get(fam);
  const p = (async () => {
    if (!document.fonts || !document.fonts.load) return false;
    try {
      await document.fonts.load(`100px "${fam}"`);
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
      return document.fonts.check(`100px "${fam}"`);
    } catch { return false; }
  })();
  signFontPromises.set(fam, p);
  return p;
}
function waitBgPreview(timeout = 1500) {
  if (bgPreviewReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    bgPreviewImg.addEventListener('load', () => fin(true), { once: true });
    bgPreviewImg.addEventListener('error', () => fin(false), { once: true });
    setTimeout(() => fin(bgPreviewReady), timeout);
  });
}

// 卡片内照片框（绘制坐标系 1580×1000 中的位置，与 drawCardFace 一致）
// 原站 .HD4bcG_region 实测（CDP）：left 1.1865% / top 36% / width 23.5% / height 49.5067%
// 对应 1580×1000：x≈18.75 y=360 w≈371.3 h≈495.07；aspect-ratio 3/4，border-radius 24%（横向≈89px），绿描边 #39756f
const PHOTO_BOX = { x: 18.75, y: 360, w: 371.3, h: 495.07, r: 89 };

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

// 原站 /api/character-profile 实测规则：城市限定 5 个雅加达行政区，district 必须属于该 city
const CITY_DISTRICTS = {
  'JAKARTA SELATAN': ['CILANDAK', 'KEBAYORAN BARU', 'KEBAYORAN LAMA', 'MAMPANG PRAPATAN', 'PANCORAN', 'PASAR MINGGU', 'PESANGGRAHAN', 'SETIA BUDI', 'TEBET', 'JAGAKARSA'],
  'JAKARTA BARAT': ['CENGKARENG', 'GROGOL PETAMBURAN', 'KALIDERES', 'KEBON JERUK', 'KEMBANGAN', 'PALMERAH', 'TAMBORA', 'TAMAN SARI'],
  'JAKARTA PUSAT': ['CEMPAKA PUTIH', 'GAMBIR', 'JOHAR BARU', 'KEMAYORAN', 'MENTENG', 'SAWAH BESAR', 'SENEN', 'TANAH ABANG'],
  'JAKARTA TIMUR': ['CAKUNG', 'CIPAYUNG', 'CIRACAS', 'DUREN SAWIT', 'JATINEGARA', 'KRAMAT JATI', 'MAKASAR', 'MATRAMAN', 'PASAR REBO', 'PULO GADUNG'],
  'JAKARTA UTARA': ['CILINCING', 'KELAPA GADING', 'KOJA', 'PADEMANGAN', 'PENJARINGAN', 'TANJUNG PRIOK'],
};
// 原站 24 条真实样本中出现的职业（全大写）
const OCCUPATIONS = ['GURU', 'PENULIS', 'PELAJAR / MAHASISWA', 'WIRASWASTA', 'DESAINER', 'PROGRAMMER', 'SENIMAN', 'KARYAWAN SWASTA'];
const BLOOD = ['A', 'B', 'AB', 'O'];
const ISSUED_BY = 'POLRES METRO TANGKOT';
// 印尼式虚构音节池：用于拼姓名（2~3 词）与街道名（2~3 词）
const SYLLABLES = ['BA', 'BE', 'BI', 'BO', 'BU', 'DA', 'DE', 'DI', 'DO', 'DU', 'GA', 'GE', 'GI', 'GO', 'GU', 'HA', 'HE', 'HI', 'HO', 'HU', 'JA', 'JE', 'JI', 'JO', 'JU', 'KA', 'KE', 'KI', 'KO', 'KU', 'LA', 'LE', 'LI', 'LO', 'LU', 'MA', 'ME', 'MI', 'MO', 'MU', 'NA', 'NE', 'NI', 'NO', 'NU', 'PA', 'PE', 'PI', 'PO', 'PU', 'RA', 'RE', 'RI', 'RO', 'RU', 'SA', 'SE', 'SI', 'SO', 'SU', 'TA', 'TE', 'TI', 'TO', 'TU', 'WA', 'WE', 'WI', 'WO', 'YU', 'YE', 'YO'];

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function pad(n, len = 2) { return String(n).padStart(len, '0'); }
function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }
function randomDate(startYear, endYear) {
  const y = startYear + Math.floor(Math.random() * (endYear - startYear + 1));
  const m = 1 + Math.floor(Math.random() * 12);
  const d = 1 + Math.floor(Math.random() * 28);
  return `${pad(d)}-${pad(m)}-${y}`;
}

function pseudoWord() {
  const n = randInt(2, 4);
  let w = '';
  for (let i = 0; i < n; i++) w += pick(SYLLABLES);
  return w;
}

function fakeName() {
  const words = Math.random() < 0.5 ? 2 : 3;
  return Array.from({ length: words }, pseudoWord).join(' ');
}

function fakeStreet() {
  const words = Math.random() < 0.5 ? 2 : 3;
  return `JL. ${Array.from({ length: words }, pseudoWord).join(' ')} NO. ${randInt(1, 9999)}`;
}

function round3(n) { return Math.round(n * 1000) / 1000; }
function randomHex64() {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 32; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// 背面右上角流水号：参考标准卡格式（N 11551502 / M 05217738 / 07041181）——可选字母前缀 + 空格 + 8 位数字
function genBackSerial() {
  const prefix = pick(['N', 'M', '', 'N', 'M']);
  const digits = String(randInt(1, 9)) + String(randInt(0, 9999999)).padStart(7, '0');
  return prefix ? `${prefix} ${digits}` : digits;
}

function genCharacter(gender) {
  const male = gender !== 'female';
  const city = pick(Object.keys(CITY_DISTRICTS));
  const district = pick(CITY_DISTRICTS[city]);
  const validUntil = randomDate(2031, 2031);
  const licenseNo = `E${randInt(100, 999)}C${randInt(1000, 9999)}J${randInt(10, 99)}`;
  const blood = pick(BLOOD);
  const street = fakeStreet();
  return {
    gender: male ? 'male' : 'female',
    genderLabel: male ? '男 · PRIA' : '女 · WANITA',
    sex: male ? 'PRIA' : 'WANITA',
    name: fakeName(),
    birthPlace: city,
    city,
    birthDate: randomDate(1967, 2008),
    blood,
    bloodType: blood,
    address: street,
    street,
    address2: district,
    district,
    address3: city,
    occupation: pick(OCCUPATIONS),
    issuedBy: ISSUED_BY,
    validUntil,
    expiry: validUntil,
    licenseNo,
    characterCode: licenseNo,
    // 正面 No. SIM 行：12 位数字分三组 #### #### ######
    simNumber: `${randInt(1000, 9999)} ${randInt(1000, 9999)} ${randInt(100000, 999999)}`,
    // 背面右上角流水号（参考标准卡）
    backSerial: genBackSerial(),
    // 原站 a9 签名随机样式：size 0.85–1.2 / slant -16–8 / stretch 0.8–1.15 / font 0–4 / weight 0–0.2 / spacing -1–2
    signatureStyle: {
      size: round3(0.85 + Math.random() * 0.35),
      slant: randInt(-16, 8),
      stretch: round3(0.8 + Math.random() * 0.35),
      font: randInt(0, 4),
      weight: round3(Math.random() * 0.2),
      spacing: randInt(-1, 2),
    },
    npcId: randomHex64(),
  };
}

/* ---------------- 订单存储（localStorage） ---------------- */

// 订单数据模型（对齐原站）：
// { id, userLogin, name, country, amount(分), currency, createdAt, paidAt, expiresAt,
//   status:'pending'|'paid', generationState:'confirmed', paymentProvider:'wechat',
//   character, photoDataUrl, cropDataUrl, previewDataUrl }
function hashString32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function seededRandom(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function seededHex64(rnd) {
  let out = '';
  while (out.length < 64) {
    out += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}
// 旧订单若缺 signatureStyle/npcId（及原站别名字段）则按 order.id 确定性补齐，不随刷新变化
function normalizeCharacter(c, orderId) {
  if (!c || typeof c !== 'object') return c || null;
  const ch = { ...c };
  const rnd = seededRandom(hashString32(`${orderId}:char`));
  const ss = ch.signatureStyle && typeof ch.signatureStyle === 'object' ? ch.signatureStyle : {};
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  ch.signatureStyle = {
    size: num(ss.size, round3(0.85 + rnd() * 0.35)),
    slant: num(ss.slant, -16 + Math.floor(rnd() * 25)),
    stretch: num(ss.stretch, round3(0.8 + rnd() * 0.35)),
    font: num(ss.font, Math.floor(rnd() * 5)),
    weight: num(ss.weight, round3(rnd() * 0.2)),
    spacing: num(ss.spacing, -1 + Math.floor(rnd() * 4)),
  };
  if (!/^[0-9a-f]{64}$/i.test(typeof ch.npcId === 'string' ? ch.npcId : '')) {
    ch.npcId = seededHex64(rnd);
  }
  // 旧订单无 simNumber：按 order.id 确定性补齐 #### #### ######
  const seededInt = (min, max) => min + Math.floor(rnd() * (max - min + 1));
  if (!/^\d{4} \d{4} \d{6}$/.test(typeof ch.simNumber === 'string' ? ch.simNumber : '')) {
    ch.simNumber = `${seededInt(1000, 9999)} ${seededInt(1000, 9999)} ${seededInt(100000, 999999)}`;
  }
  // 旧订单无 backSerial：按 order.id 确定性补齐（可选字母前缀 + 8 位数字）
  if (!/^(?:[A-Z] )?\d{8}$/.test(typeof ch.backSerial === 'string' ? ch.backSerial : '')) {
    const pre = ['N', 'M', ''][Math.floor(rnd() * 3)];
    const dg = String(seededInt(1, 9)) + String(seededInt(0, 9999999)).padStart(7, '0');
    ch.backSerial = pre ? `${pre} ${dg}` : dg;
  }
  if (!ch.validUntil) ch.validUntil = ch.expiry || '';
  if (!ch.characterCode) ch.characterCode = ch.licenseNo || '';
  if (!ch.city) ch.city = ch.birthPlace || ch.address3 || '';
  if (!ch.bloodType) ch.bloodType = ch.blood || '';
  if (!ch.street) ch.street = ch.address || '';
  if (!ch.district) ch.district = ch.address2 || '';
  return ch;
}

function normalizeOrder(o) {
  if (!o || typeof o !== 'object' || !o.id) return null;
  const createdAt = o.createdAt || new Date().toISOString();
  const status = o.status === 'paid' ? 'paid' : (o.status === 'pending' ? 'pending' : 'closed');
  const paidAt = o.paidAt || null;
  let expiresAt = o.expiresAt;
  if (!expiresAt) {
    const base = Date.parse(paidAt || createdAt) || Date.now();
    expiresAt = new Date(base + (status === 'paid' ? ORDER_TTL_PAID : ORDER_TTL_PENDING)).toISOString();
  }
  return {
    id: o.id,
    userLogin: o.userLogin || null, // 旧订单无归属，按当前登录用户可见（迁移兼容）
    name: o.name || (o.character && o.character.name) || '',
    country: (!o.country || o.country === '印度尼西亚') ? 'Indonesia' : o.country,
    amount: typeof o.amount === 'number' ? o.amount : 3000,
    currency: o.currency || 'CNY',
    createdAt,
    paidAt,
    expiresAt,
    status,
    flowVersion: 2,
    generationState: o.generationState || 'confirmed',
    // 新订单与旧订单（含旧值 'mock'）统一走原站微信支付分支；'mock' 仅作数据保留支路
    paymentProvider: 'wechat',
    character: normalizeCharacter(o.character, o.id),
    photoDataUrl: o.photoDataUrl || null,
    cropDataUrl: o.cropDataUrl || null,
    previewDataUrl: o.previewDataUrl || null,
  };
}

function loadOrders() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.map(normalizeOrder).filter(Boolean) : [];
  } catch { return []; }
}

// 付款与下载只显示当前登录用户的订单（无归属的历史订单视作用户现有订单）
function loadOrdersFor(login) {
  return loadOrders().filter((o) => !o.userLogin || o.userLogin === login);
}

function saveOrders(orders) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(orders));
    return true;
  } catch {
    return false;
  }
}

function prependOrder(order) {
  const orders = loadOrders();
  orders.unshift(order);
  return saveOrders(orders);
}

function markOrderPaid(id) {
  const orders = loadOrders();
  const idx = orders.findIndex((o) => o.id === id);
  if (idx < 0) return false;
  const paidAt = new Date();
  orders[idx].status = 'paid';
  orders[idx].paidAt = paidAt.toISOString();
  orders[idx].expiresAt = new Date(paidAt.getTime() + ORDER_TTL_PAID).toISOString();
  const ok = saveOrders(orders);
  if (ok) refreshOrder(id);
  else toast('本地存储空间不足，请删除旧订单后重试');
  return ok;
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

// ===== 底图板（会被模糊）：蓝灰渐变、红条、INDONESIA、徽章、右侧人形/条码、底部深色带 =====
function drawCardBackground(ctx, x, y, w, h) {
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

  ctx.fillStyle = '#173e4a';
  ctx.fillRect(0, 930, 1580, 70);
  ctx.fillStyle = '#fff';
  ctx.font = '600 24px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('仅作娱乐用途 · 非有效证件 · NOT A VALID IDENTITY DOCUMENT', 790, 974);
  ctx.restore();
}

// ===== 清晰资料文字层 =====
// 原站卡片字段是清晰 DOM 文本层（Arial 700 #222，filter:none），只有底层底图模糊。
// 几何按原站实测：profile region left 25.5% / top 24.5% / width 48.5%；
// @1440 视口值约 18.29px、标签约 10.42px（卡片显示宽 672 → 1580 坐标系 × 1580/672）。
// 原站 sV.typography：fontSize 43 / fontWeight 700 / color #222222 / lineHeight 1.1 / textAlign left / Arial
const CARD_TEXT = {
  x: 0.255 * 1580,
  y: 0.245 * 1000,
  w: 0.485 * 1580,
  base: 43,
  font: 'Arial, Helvetica, sans-serif',
  color: '#222222',
  lineHeight: 1.1,
};

function lineBaseline(top, fontSize, lineHeightRatio) {
  // Arial 度量：ascent≈0.905em、descent≈0.212em，按 line-height 的 half-leading 计算基线
  return top + (fontSize * lineHeightRatio - fontSize * 1.117) / 2 + fontSize * 0.905;
}

// 返回资料最后一行 issuedBy 的底边 y（1580×1000 坐标），供签名与有效日期共用
function drawCardText(ctx, c, x, y, w, h) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 1580, h / 1000);

  const fs = CARD_TEXT.base;
  const X = CARD_TEXT.x;
  const W = CARD_TEXT.w;
  const font = CARD_TEXT.font;
  const lh = CARD_TEXT.lineHeight;
  ctx.fillStyle = CARD_TEXT.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const labelSize = fs * 0.57;
  const labelLine = labelSize * 1.1;
  const labelGap = labelSize * 0.16;
  const fieldGap = fs * 0.26;
  let cursor = CARD_TEXT.y;

  const valueTop = () => cursor + labelLine + labelGap;
  const drawLabel = (text, lx) => {
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillText(text, lx, lineBaseline(cursor, labelSize, 1.1));
  };
  const drawValue = (text, vx, fontRatio = 1) => {
    const size = fs * fontRatio;
    ctx.font = `700 ${size}px ${font}`;
    ctx.fillText(text, vx, lineBaseline(valueTop(), size, lh));
  };
  const endField = (size, lineHeight, lines = 1) => {
    cursor = valueTop() + size * lineHeight * lines + fieldGap;
  };

  // 1) characterCode 一行（原站 .code 类：粗体、字号明显大于正文）
  const codeSize = fs * 1.32;
  ctx.font = `700 ${codeSize}px ${font}`;
  ctx.fillText(c.characterCode || c.licenseNo || '', X, lineBaseline(cursor, codeSize, 1.1));
  cursor += codeSize * 1.1 + codeSize * 0.32;

  // 2) Nama/Name
  drawLabel('Nama/Name', X);
  drawValue(c.name || '', X);
  endField(fs, lh);

  // 3) Tempat, Tgl Lahir/Place, Date of Birth
  drawLabel('Tempat, Tgl Lahir/Place, Date of Birth', X);
  drawValue(`${c.city || c.birthPlace || ''}, ${c.birthDate || ''}`, X);
  endField(fs, lh);

  // 4) Gol Darah/Blood Type（左列） | Jenis Kelamin/Sex（右列，约文字框 45% 处起）
  const col2 = X + W * 0.45;
  drawLabel('Gol Darah/Blood Type', X);
  drawLabel('Jenis Kelamin/Sex', col2);
  drawValue(c.bloodType || c.blood || '', X);
  drawValue(c.sex || (c.gender === 'male' ? 'PRIA' : 'WANITA'), col2);
  endField(fs, lh);

  // 5) Alamat/Address：3 行 street / district / city（.94em / line-height 1.13），首行超宽时水平缩放适配
  const addrSize = fs * 0.94;
  const addrLh = 1.13;
  drawLabel('Alamat/Address', X);
  ctx.font = `700 ${addrSize}px ${font}`;
  const addrTop = valueTop();
  [c.street || c.address, c.district || c.address2, c.city || c.address3].forEach((line, i) => {
    const by = lineBaseline(addrTop + i * addrSize * addrLh, addrSize, addrLh);
    const text = String(line || '');
    const tw = ctx.measureText(text).width;
    if (tw > W) {
      ctx.save();
      ctx.translate(X, by);
      ctx.scale(W / tw, 1);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(text, X, by);
    }
  });
  endField(addrSize, addrLh, 3);

  // 6) Pekerjaan/Occupation
  drawLabel('Pekerjaan/Occupation', X);
  drawValue(c.occupation || '', X);
  endField(fs, lh);

  // 7) Diterbitkan Oleh/Issued By（最后一项 margin-bottom 0）
  drawLabel('Diterbitkan Oleh/Issued By', X);
  const issuedTop = valueTop();
  ctx.font = `700 ${fs}px ${font}`;
  ctx.fillText(c.issuedBy || '', X, lineBaseline(issuedTop, fs, lh));
  const yBottom = issuedTop + fs * lh;

  ctx.restore();
  return yBottom;
}

// ===== 手写签名层（原站 a9 组件） =====
// 离屏 900×200 绘制后贴到照片框同宽区域；高 8% 卡宽(=126.4)，底边与有效日期共用 yBottom。
function renderSignatureCanvas(c) {
  if (!c) return null;
  const style = c.signatureStyle || {};
  const name = String(c.name || '').trim();
  if (!name) return null;
  const size = Number.isFinite(style.size) ? style.size : 1;
  const slant = Number.isFinite(style.slant) ? style.slant : 0;
  const stretchBase = Number.isFinite(style.stretch) ? style.stretch : 1;
  const weight = Number.isFinite(style.weight) ? style.weight : 0;
  const spacing = Number.isFinite(style.spacing) ? style.spacing : 0;
  const family = signatureFamily(style);
  const text = name.toLowerCase().replace(/\b[a-z]/g, (ch) => ch.toUpperCase());

  const off = document.createElement('canvas');
  off.width = 900;
  off.height = 200;
  const sctx = off.getContext('2d');
  sctx.font = `${110 * size}px "${family}"`;
  if ('letterSpacing' in sctx) sctx.letterSpacing = `${spacing}px`;
  const m = sctx.measureText(text);
  const abLeft = m.actualBoundingBoxLeft || 0;
  const abRight = m.actualBoundingBoxRight || m.width || 0;
  const abAscent = m.actualBoundingBoxAscent || 0;
  const abDescent = m.actualBoundingBoxDescent || 0;
  const stretch = Math.min(stretchBase, 810 / Math.max(1, abLeft + abRight));
  const u = Math.tan((slant * Math.PI) / 180);
  const cL = -abLeft * stretch;
  const dR = abRight * stretch;
  const hU = -abAscent * u;
  const pD = abDescent * u;
  const f = cL + Math.min(hU, pD);
  const mm = dR + Math.max(hU, pD);
  sctx.translate((900 - f - mm) / 2, 198 - abDescent);
  sctx.transform(stretch, 0, u, 1, 0, 0);
  sctx.fillStyle = '#17232c';
  sctx.strokeStyle = '#17232c';
  sctx.lineWidth = weight;
  sctx.lineJoin = 'round';
  if (weight > 0) sctx.strokeText(text, 0, 0);
  sctx.fillText(text, 0, 0);
  return off;
}

function drawSignature(ctx, c, yBottom) {
  const off = renderSignatureCanvas(c);
  if (!off) return;
  const sigH = 0.08 * 1580;
  ctx.save();
  ctx.drawImage(off, PHOTO_BOX.x, yBottom - sigH, PHOTO_BOX.w, sigH);
  ctx.restore();
}

// ===== 有效日期（原站 .bso5iq_validUntil） =====
// 文本 = character.validUntil 原值（不转格式）；Arial 700 #222222 / 2.9cqw×1580 / 右对齐 x=1580*(1-0.078)，底边与签名同高
function drawValidUntil(ctx, c, yBottom) {
  const text = c ? (c.validUntil || c.expiry || '') : '';
  if (!text) return;
  ctx.save();
  ctx.font = `700 ${0.029 * 1580}px ${CARD_TEXT.font}`;
  ctx.fillStyle = '#222222';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(String(text), 1580 * (1 - 0.078), yBottom);
  ctx.restore();
}

// ===== 清晰照片层（沿用 PHOTO_BOX） =====
function drawPhotoInCard(ctx, photo, x, y, w, h) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 1580, h / 1000);
  ctx.save();
  roundRect(ctx, PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.w, PHOTO_BOX.h, PHOTO_BOX.r);
  ctx.clip();
  ctx.drawImage(photo, PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.w, PHOTO_BOX.h);
  ctx.restore();
  // 原站 .bso5iq_photoSlot: 绿描边 #39756f
  ctx.strokeStyle = '#39756f';
  ctx.lineWidth = 3;
  roundRect(ctx, PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.w, PHOTO_BOX.h, PHOTO_BOX.r);
  ctx.stroke();
  ctx.restore();
}

// 底图板：独立画布绘制后模糊（约 6px）铺到底层，模拟原站 backgroundLayer 模糊底图
function drawBlurredBackground(ctx, x, y, w, h) {
  const tmp = document.createElement('canvas');
  tmp.width = 1580;
  tmp.height = 1000;
  drawCardBackground(tmp.getContext('2d'), 0, 0, 1580, 1000);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  // 先铺未模糊底层避免 blur 边缘透出透明，再叠模糊层
  ctx.drawImage(tmp, x, y, w, h);
  ctx.filter = 'blur(6px)';
  ctx.drawImage(tmp, x, y, w, h);
  ctx.filter = 'none';
  ctx.restore();
}

// 正面底图：优先原站真实保护底图铺满；未加载完时回退旧自绘模糊底图
function drawCardFaceBackground(ctx, x, y, w, h) {
  if (bgPreviewReady && bgPreviewImg.complete && bgPreviewImg.naturalWidth) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(bgPreviewImg, x, y, w, h);
    ctx.restore();
    return;
  }
  drawBlurredBackground(ctx, x, y, w, h);
}

function drawCardFace(ctx, c, photo, x, y, w, h) {
  // 1) 正面底图
  drawCardFaceBackground(ctx, x, y, w, h);
  // 2) 照片或占位框
  if (photo) {
    drawPhotoInCard(ctx, photo, x, y, w, h);
  } else {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(w / 1580, h / 1000);
    drawPhotoPlaceholder(ctx, false);
    ctx.restore();
  }
  // 3) 清晰资料文字层 → 返回 issuedBy 行底边
  const yBottom = drawCardText(ctx, c, x, y, w, h);
  // 4) 手写签名 + 有效日期（共用 bottom）
  const bottom = (typeof yBottom === 'number' && yBottom > 0) ? yBottom : 1000 - 0.038 * 1000;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 1580, h / 1000);
  drawSignature(ctx, c, bottom);
  drawValidUntil(ctx, c, bottom);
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

function drawImageCover(ctx, img, x, y, w, h, grayscale = false) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  ctx.save();
  if (grayscale) ctx.filter = 'grayscale(1)';
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

// 原站真实双卡模板：正面（红横幅/鹰徽/车标/二维码）在 1580×1000 基准内叠加照片、灰度小照、No. SIM、6 行资料、签名
function drawRealFront(ctx, c, photo, x, y) {
  if (!frontBaseReady || !frontBaseImg.complete || !frontBaseImg.naturalWidth) {
    drawCardFace(ctx, c, photo, x, y, 1580, 1000);
    return;
  }
  ctx.save();
  roundRect(ctx, x, y, 1580, 1000, 72);
  ctx.clip();
  ctx.drawImage(frontBaseImg, x, y, 1580, 1000);

  // 1) 主照片：圆角裁剪 + cover 铺满（矩形略放大，完整覆盖模板残留样例照片 x62..435 y337..848）
  const pbox = { x: x + 56, y: y + 332, w: 384, h: 519, r: 26 };
  if (photo) {
    ctx.save();
    roundRect(ctx, pbox.x, pbox.y, pbox.w, pbox.h, pbox.r);
    ctx.clip();
    drawImageCover(ctx, photo, pbox.x, pbox.y, pbox.w, pbox.h);
    ctx.restore();

    // 2) 右下角灰度小照（矩形略放大，完整覆盖模板残留样例小照 x1183..1328 y745..936）
    const gbox = { x: x + 1180, y: y + 743, w: 152, h: 196, r: 10 };
    ctx.save();
    roundRect(ctx, gbox.x, gbox.y, gbox.w, gbox.h, gbox.r);
    ctx.clip();
    drawImageCover(ctx, photo, gbox.x, gbox.y, gbox.w, gbox.h, true);
    ctx.restore();
  }

  // 3) No. SIM 行：右对齐 x+1524，基线 y+412
  ctx.fillStyle = '#141414';
  ctx.font = '700 42px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(`No. SIM : ${c.simNumber || ''}`, x + 1524, y + 412);

  // 4) 资料 6 行：序号列 x+453 / 内容列 x+538 / 最大右边界 x+1480，超界自动缩小字号（最小 26px）
  const NUM_X = x + 453;
  const CONTENT_X = x + 538;
  const MAX_RIGHT = x + 1480;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#1b1b1b';
  const drawRow = (num, text, baselineY) => {
    let size = 36;
    ctx.font = `700 ${size}px Arial, Helvetica, sans-serif`;
    const value = String(text || '');
    const avail = MAX_RIGHT - CONTENT_X;
    const tw = ctx.measureText(value).width;
    if (tw > avail) {
      size = Math.max(26, Math.floor((size * avail) / tw));
      ctx.font = `700 ${size}px Arial, Helvetica, sans-serif`;
    }
    if (num) ctx.fillText(num, NUM_X, y + baselineY);
    ctx.fillText(value, CONTENT_X, y + baselineY);
  };
  const city = c.city || c.birthPlace || '';
  const sex = c.sex || (c.gender === 'male' ? 'PRIA' : 'WANITA');
  drawRow('1.', c.name || '', 490);
  drawRow('2.', `${city}, ${c.birthDate || ''}`, 545);
  drawRow('3.', `${c.bloodType || c.blood || ''} - ${sex}`, 596);
  drawRow('4.', c.street || c.address || '', 646);
  drawRow('', c.district || c.address2 || '', 697);
  drawRow('', c.city || c.address3 || '', 748);
  drawRow('5.', `PEKERJAAN : ${c.occupation || ''}`, 800);
  drawRow('6.', `BERLAKU HINGGA : ${c.validUntil || c.expiry || ''}`, 850);

  // 5) 手写签名：照片正下方 (x+115, y+852, 250, 108) 内，保持 900:200 比例居中
  const sig = renderSignatureCanvas(c);
  if (sig) {
    const bw = 250;
    const bh = 108;
    const s = Math.min(bw / 900, bh / 200);
    const dw = 900 * s;
    const dh = 200 * s;
    ctx.drawImage(sig, x + 115 + (bw - dw) / 2, y + 852 + (bh - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function drawRealBack(ctx, x, y, c) {
  if (backBaseReady && backBaseImg.complete && backBaseImg.naturalWidth) {
    ctx.save();
    roundRect(ctx, x, y, 1580, 1000, 72);
    ctx.clip();
    ctx.drawImage(backBaseImg, x, y, 1580, 1000);
    ctx.restore();
    // 背面右上角流水号（动态）
    const serial = c && c.backSerial;
    if (serial) {
      ctx.save();
      ctx.fillStyle = '#33404f';
      ctx.font = '700 44px Arial, Helvetica, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
      ctx.fillText(serial, x + 1508, y + 88);
      ctx.restore();
    }
    return;
  }
  drawCardBackground(ctx, x, y, 1580, 1000);
}

function makeFullCanvas(character, photo) {
  const cv = document.createElement('canvas');
  cv.width = 1740;
  cv.height = 2240;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  drawRealFront(ctx, character, photo, 80, 80);
  drawRealBack(ctx, 80, 1160, character);
  return cv;
}

function drawWatermarks(ctx, w, h, dense = true) {
  // 优先使用原站真实水印图（透明底，铺满卡片），视觉与官方完全一致
  if (watermarkReady && watermarkImg.complete && watermarkImg.naturalWidth) {
    ctx.save();
    ctx.drawImage(watermarkImg, 0, 0, w, h);
    ctx.restore();
    return;
  }
  // 回退：图片未加载时用 canvas 文字水印
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 5.2);
  ctx.font = `600 ${dense ? 34 : 40}px "Segoe UI","Microsoft YaHei",Arial,sans-serif`;
  ctx.fillStyle = dense ? 'rgba(213,213,213,.55)' : 'rgba(213,213,213,.7)';
  ctx.textAlign = 'center';
  const stepX = dense ? 380 : 450;
  const stepY = dense ? 150 : 190;
  const span = Math.max(w, h) * 1.5;
  for (let y = -span; y <= span; y += stepY) {
    const offset = (Math.round(y / stepY) % 2) * (stepX / 2);
    for (let x = -span; x <= span; x += stepX) {
      ctx.fillText('非有效证件 · 仅作娱乐用途', x + offset, y);
    }
  }
  ctx.restore();
}

function makePreviewDataUrl(character, photo) {
  // 与下载共用同一张 1740×2240 干净双卡画布 → 缩到 870×1120 → 整体模糊 → 平铺水印
  const full = makeFullCanvas(character, photo);
  const small = document.createElement('canvas');
  small.width = 870;
  small.height = 1120;
  small.getContext('2d').drawImage(full, 0, 0, 870, 1120);
  const cv = document.createElement('canvas');
  cv.width = 870;
  cv.height = 1120;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.save();
  ctx.filter = 'blur(4px)';
  ctx.drawImage(small, 0, 0);
  ctx.restore();
  // 水印：原站是每张卡各叠一张 632×400 水印图（object-fit:fill 铺满卡片、不拉伸变形）。
  // 双卡预览同样按卡分别铺：正面卡 (40,40)-(830,540)、背面卡 (40,580)-(830,1080)。
  if (watermarkReady && watermarkImg.complete && watermarkImg.naturalWidth) {
    for (const [cx, cy, cw, ch] of [[40, 40, 790, 500], [40, 580, 790, 500]]) {
      ctx.save();
      roundRect(ctx, cx, cy, cw, ch, 36);
      ctx.clip();
      ctx.drawImage(watermarkImg, cx, cy, cw, ch);
      ctx.restore();
    }
  } else {
    drawWatermarks(ctx, 870, 1120, true);
  }
  return cv.toDataURL('image/png');
}

// 空照片占位区：按原站 .bso5iq_photoButton.bso5iq_emptyPhoto 的 CSS 逐项还原
//   background:#f7faf9; border:2px solid #39756f; border-radius:24%; box-shadow:inset 0 0 0 4px #fff
//   hover: background:#edf5f2; border-color:#174d49
//   svg: fill #6d9992, width 48%, max-height 42%, 文字 #174d49
// 必须画在模糊底图与真实水印之上，保持清晰可点（原站该区域是独立 DOM 按钮，不被模糊/水印淹没）
function drawPhotoPlaceholder(ctx, hover) {
  const { x, y, w, h, r } = PHOTO_BOX;
  const bw = 5;    // 2px 边框（画布坐标 1580 基准，显示缩放约 2.35 倍）
  const ring = 9;  // 4px 内白圈
  const border = hover ? '#174d49' : '#39756f';
  const bg = hover ? '#edf5f2' : '#f7faf9';

  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = border;
  ctx.fill();
  roundRect(ctx, x + bw, y + bw, w - 2 * bw, h - 2 * bw, r - bw);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  const inX = x + bw + ring, inY = y + bw + ring;
  const inW = w - 2 * (bw + ring), inH = h - 2 * (bw + ring);
  roundRect(ctx, inX, inY, inW, inH, r - bw - ring);
  ctx.fillStyle = bg;
  ctx.fill();

  // 人形图标：原站 svg viewBox 0 0 100 120，circle(50,40,19) + path M17 110V93c0-38 66-38 66 0v17
  const ih = Math.min(inH * 0.42, inW * 0.48 * 1.2);
  const iw = ih / 1.2;
  const gap = 26;
  const textSize = 26;
  const textH = textSize * 1.4;
  const totalH = ih + gap + textH;
  const top = y + (h - totalH) / 2;
  const ix = x + (w - iw) / 2;

  ctx.save();
  ctx.translate(ix, top);
  ctx.scale(iw / 100, ih / 120);
  ctx.fillStyle = '#6d9992';
  ctx.beginPath();
  ctx.arc(50, 40, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.fill(new Path2D('M17 110V93c0-38 66-38 66 0v17'));
  ctx.restore();

  ctx.fillStyle = '#174d49';
  ctx.font = '400 ' + textSize + 'px "Segoe UI","Microsoft YaHei",Arial,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('点击选择照片', x + w / 2, top + ih + gap + textH / 2);
  ctx.restore();
}

function renderEditorCanvas() {
  const ctx = cardCanvas.getContext('2d');
  ctx.clearRect(0, 0, 1580, 1000);

  // 1) 正面底图：原站真实保护底图（未加载完前回退旧自绘模糊底图）
  drawCardFaceBackground(ctx, 0, 0, 1580, 1000);

  // 2) 照片：在卡片内就地裁剪绘制（不模糊），选中后立即显示，可拖动/滚轮缩放
  if (state.crop.img) {
    ctx.save();
    roundRect(ctx, PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.w, PHOTO_BOX.h, PHOTO_BOX.r);
    ctx.clip();
    drawCroppedPhoto(ctx, state.crop.img, state.crop, PHOTO_BOX);
    ctx.restore();
    ctx.strokeStyle = '#39756f';
    ctx.lineWidth = 3;
    roundRect(ctx, PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.w, PHOTO_BOX.h, PHOTO_BOX.r);
    ctx.stroke();
  }

  // 3) 资料文字层：清晰画在模糊底图之上（原站是 DOM 文本层，filter:none）
  const yBottom = drawCardText(ctx, state.character, 0, 0, 1580, 1000);
  const bottom = (typeof yBottom === 'number' && yBottom > 0) ? yBottom : 1000 - 0.038 * 1000;
  drawSignature(ctx, state.character, bottom);
  drawValidUntil(ctx, state.character, bottom);

  // 4) 未选照片：占位区先画（保持清晰可点），水印最后画在占位区之上（原站 watermarkOverlay z-index:2 在占位之上）
  if (!state.crop.img) drawPhotoPlaceholder(ctx, state.photoHover);

  // 5) 水印盖在最上层，与原站"仅作娱乐用途，非有效证件"斜向铺满一致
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

/* ---------------- 卡片内就地裁剪（对齐原站） ---------------- */

function pointInPhotoBox(e) {
  const rect = cardCanvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width * 1580;
  const y = (e.clientY - rect.top) / rect.height * 1000;
  return x >= PHOTO_BOX.x && x <= PHOTO_BOX.x + PHOTO_BOX.w &&
         y >= PHOTO_BOX.y && y <= PHOTO_BOX.y + PHOTO_BOX.h;
}

// 按 cover + 用户缩放/偏移，把原图画进指定矩形（坐标系与 PHOTO_BOX 一致）
function drawCroppedPhoto(ctx, img, crop, box) {
  const base = Math.max(box.w / img.width, box.h / img.height);
  const w = img.width * base * crop.scale;
  const h = img.height * base * crop.scale;
  const dx = box.x + (box.w - w) / 2 + crop.ox;
  const dy = box.y + (box.h - h) / 2 + crop.oy;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  ctx.drawImage(img, dx, dy, w, h);
  ctx.restore();
}

// 把当前卡片内裁剪结果导出为 3:4 裁剪图
function commitCrop() {
  const img = state.crop.img;
  if (!img) return;
  const cw = 420, ch = 560;
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d');
  const box = { x: 0, y: 0, w: cw, h: ch };
  drawCroppedPhoto(ctx, img, state.crop, box);
  state.photo = cv;
  state.photoDataUrl = cv.toDataURL('image/jpeg', 0.82);

  // 原裁切 PNG（768×1024，付款前「保存原裁切 PNG」与订单 cropDataUrl 用）
  const full = document.createElement('canvas');
  full.width = 768;
  full.height = 1024;
  drawCroppedPhoto(full.getContext('2d'), img, state.crop, { x: 0, y: 0, w: 768, h: 1024 });
  state.cropDataUrl = full.toDataURL('image/png');
}

// 选照片后：直接进入卡片内裁剪，照片立即显示在卡片上
function loadIntoCropper(img) {
  state.crop.img = img;
  state.crop.scale = 1;
  state.crop.ox = 0;
  state.crop.oy = 0;
  state.crop.confirmed = false;
  $('photoEditor').hidden = false;
  renderEditorCanvas();
}

// 卡片照片框内拖动调整位置
cardCanvas.addEventListener('pointerdown', (e) => {
  if (!state.crop.img || !pointInPhotoBox(e)) return;
  state.crop.dragging = true;
  state.crop.moved = false;
  state.crop.sx = e.clientX - state.crop.ox;
  state.crop.sy = e.clientY - state.crop.oy;
  cardCanvas.setPointerCapture(e.pointerId);
});
cardCanvas.addEventListener('pointermove', (e) => {
  // 悬停照片框：切 pointer 光标；空照片时高亮占位区（原站 :hover 效果）
  const over = pointInPhotoBox(e);
  if (over !== state.pointerOver) {
    state.pointerOver = over;
    cardCanvas.style.cursor = over ? 'pointer' : '';
  }
  const hover = over && !state.crop.img;
  if (hover !== state.photoHover) {
    state.photoHover = hover;
    if (!state.crop.dragging) renderEditorCanvas();
  }
  if (!state.crop.dragging) return;
  const rect = cardCanvas.getBoundingClientRect();
  const k = 1580 / rect.width; // CSS 像素 -> 画布坐标
  const nx = (e.clientX - state.crop.sx) * k;
  const ny = (e.clientY - state.crop.sy) * k;
  if (Math.abs(nx - state.crop.ox) + Math.abs(ny - state.crop.oy) > 2) state.crop.moved = true;
  state.crop.ox = nx;
  state.crop.oy = ny;
  renderEditorCanvas();
});
cardCanvas.addEventListener('pointerleave', () => {
  state.pointerOver = false;
  cardCanvas.style.cursor = '';
  if (state.photoHover) {
    state.photoHover = false;
    renderEditorCanvas();
  }
});
function endDrag() { state.crop.dragging = false; }
cardCanvas.addEventListener('pointerup', endDrag);
cardCanvas.addEventListener('pointercancel', endDrag);

// 滚轮缩放，范围 1..3
cardCanvas.addEventListener('wheel', (e) => {
  if (!state.crop.img || !pointInPhotoBox(e)) return;
  e.preventDefault();
  const next = Math.min(3, Math.max(1, state.crop.scale + (e.deltaY < 0 ? 0.08 : -0.08)));
  if (Math.abs(next - state.crop.scale) > 0.001) state.crop.moved = true;
  state.crop.scale = next;
  renderEditorCanvas();
}, { passive: false });

// 双击照片框更换照片（原站行为）
cardCanvas.addEventListener('dblclick', (e) => {
  if (pointInPhotoBox(e)) photoInput.click();
});

// 单击照片框：无照片时选择照片；拖动后不触发（避免调整位置时误弹选图）
cardCanvas.addEventListener('click', (e) => {
  if (!pointInPhotoBox(e)) return;
  if (state.crop.moved) { state.crop.moved = false; return; }
  photoInput.click();
});

photoInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('请选择图片文件'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => loadIntoCropper(img);
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
  photoInput.value = '';
});

// 「确认」按钮：先要授权，未授权弹授权框；授权后生成保护预览
$('confirmCropBtn').addEventListener('click', () => {
  if (!state.crop.img) { toast('请先选择照片'); return; }
  if (!$('consent').checked) { authDialog.showModal(); return; }
  doGenerate();
});

$('authAgree').addEventListener('click', () => {
  $('consent').checked = true;
  authDialog.close();
  doGenerate();
});
$('authBack').addEventListener('click', () => authDialog.close());

/* ---------------- 生成 / 订单面板（原站生成后视图） ---------------- */

async function toJpegDataUrl(dataUrl, quality = 0.9) {
  const img = await loadImage(dataUrl);
  const cv = document.createElement('canvas');
  cv.width = img.width;
  cv.height = img.height;
  cv.getContext('2d').drawImage(img, 0, 0);
  return cv.toDataURL('image/jpeg', quality);
}

async function doGenerate() {
  clearError();
  const user = loadUser();
  if (!user) { toast('请先使用 GitHub 登录'); return; }
  if (!state.character || !state.crop.img || !$('consent').checked) {
    showError('请先选择照片并确认授权');
    return;
  }
  const btn = $('confirmCropBtn');
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = '上传并生成中…';
  try {
    commitCrop();
    await new Promise((r) => setTimeout(r, 1200));
    // 等真实保护底图、双卡模板与签名字体（失败则继续走兜底，不阻塞生成）
    await Promise.all([
      waitBgPreview(1500),
      waitRealBases(2500),
      ensureSignatureFont(signatureFamily(state.character && state.character.signatureStyle)),
    ]);
    const preview = makePreviewDataUrl(state.character, state.photo);
    const now = new Date();
    const id = Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    const order = normalizeOrder({
      id,
      userLogin: user.login,
      name: state.character.name,
      country: 'Indonesia',
      amount: 3000,
      currency: 'CNY',
      createdAt: now.toISOString(),
      paidAt: null,
      expiresAt: new Date(now.getTime() + ORDER_TTL_PENDING).toISOString(),
      status: 'pending',
      flowVersion: 2,
      generationState: 'confirmed',
      paymentProvider: 'wechat',
      character: state.character,
      photoDataUrl: state.photoDataUrl,
      cropDataUrl: state.cropDataUrl,
      previewDataUrl: preview,
    });
    let saved = prependOrder(order);
    if (!saved) {
      // 本地存储容量兜底：预览转 JPEG，裁切图用 photoDataUrl 代替
      const slim = { ...order, cropDataUrl: null, previewDataUrl: await toJpegDataUrl(preview, 0.9) };
      saved = prependOrder(slim);
      if (saved) Object.assign(order, slim);
    }
    if (!saved) throw new Error('本地存储空间不足，请删除旧订单后重试');
    state.order = order;
    state.studioOrderId = order.id;
    // 生成成功后跳转到「付款与下载」页签并直接进入该订单详情（原站 ?tab=orders&order=<id>）
    state.ordersSelectedId = order.id;
    switchView('orders');
  } catch (e) {
    showError(e.message || '生成失败');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function formatAmount(order) {
  return order && typeof order.amount === 'number' && order.currency === 'CNY'
    ? `¥${(order.amount / 100).toFixed(2)}`
    : null;
}

function isOrderExpired(order, now = Date.now()) {
  return !!order.expiresAt && Date.parse(order.expiresAt) <= now;
}

// 原站状态文案 f.b（生成后订单面板 / 订单列表 / 订单详情共用）
function orderStatusText(order) {
  if (isOrderExpired(order)) return order.status === 'paid' ? '已付款 · 下载已到期' : '已过期';
  if (order.generationState === 'failed') return '生成失败';
  if (order.status === 'paid') {
    return order.generationState === 'idle' ? '已付款 · 尚未生成' : '已付款';
  }
  if (order.status !== 'pending') return '已关闭';
  if (order.generationState === 'idle') return '尚未生成';
  if (order.generationState === 'confirmed') return '待付款';
  return '生成待确认';
}

// 原站订单面板标题 C（列表/详情列表行仍用 orderStatusText）
function orderPanelTitle(order) {
  if (isOrderExpired(order)) return order.status === 'paid' ? '已付款 · 下载已到期' : '订单已过期';
  if (order.generationState === 'failed') return '卡片已失效或生成失败';
  if (order.status === 'pending' || order.status === 'paid') {
    if (order.generationState === 'idle') return '卡片尚未生成';
    if (order.generationState === 'confirmed') {
      if (order.status === 'paid') return '付款成功';
      if (order.status === 'pending') return order.paymentProvider === 'mock' ? '本地模拟支付' : '微信支付';
      return '订单已关闭';
    }
    return '订单已关闭';
  }
  return '订单已关闭';
}

// 本地伪二维码（不联网）：25×25 模块 + 3 个 7×7 定位块，按订单号确定性生成
function makePseudoQrDataUrl(seedText) {
  const n = 25, scale = 8, quiet = 4;
  const size = (n + quiet * 2) * scale;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#111';
  let s = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    s ^= seedText.charCodeAt(i);
    s = Math.imul(s, 16777619) >>> 0;
  }
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const mod = (x, y) => ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  const inFinder = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (inFinder(x, y)) continue;
      if (rand() < 0.46) mod(x, y);
    }
  }
  const finder = (ox, oy) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const border = x === 0 || x === 6 || y === 0 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        if (border || core) mod(ox + x, oy + y);
      }
    }
  };
  finder(0, 0);
  finder(n - 7, 0);
  finder(0, n - 7);
  return cv.toDataURL('image/png');
}

const qrCache = new Map();
function qrDataUrl(orderId) {
  if (!qrCache.has(orderId)) qrCache.set(orderId, makePseudoQrDataUrl(orderId));
  return qrCache.get(orderId);
}

// 生成后订单面板（制作页生成后 与 订单详情 共用同一套渲染）
function orderPanelHtml(order) {
  const expired = isOrderExpired(order);
  const confirmed = order.generationState === 'confirmed';
  const pending = order.status === 'pending';
  const paid = order.status === 'paid';
  const idle = order.generationState === 'idle';
  const failed = order.generationState === 'failed';
  const showConfirm = !expired && confirmed;
  const terminal = expired || failed || !(pending || paid);
  const amount = formatAmount(order);
  const title = orderPanelTitle(order);

  const previewHtml = showConfirm && order.previewDataUrl
    ? `<img class="_7Luw2q_preview" alt="卡片保护预览" src="${order.previewDataUrl}">`
    : `<div class="_7Luw2q_placeholder${expired ? ' _7Luw2q_expired' : ''}" role="status">${
      expired ? '文件保留期已结束'
        : failed ? '卡片已失效或生成失败'
          : idle ? '此订单尚无生成文件'
            : '正在读取卡片…'
    }</div>`;

  let body = '';
  if (!terminal) {
    if (pending && showConfirm) {
      if (order.paymentProvider === 'mock') {
        body = `<section aria-label="本地模拟支付">
  <p>仅限本地开发测试，不会扣款。确认后将更新真实本地订单，并下载完整画布。</p>
  <button type="button" class="primary" data-action="mock-pay">模拟支付成功</button>
</section>`;
      } else {
        // 原站 lP 公式：priceLabel=formatAmount(order)，当前无支付错误（err 为空）
        const priceLabel = amount;
        const payErr = '';
        const subtleText = payErr && !priceLabel
          ? '付款结果以服务端确认为准。'
          : priceLabel
            ? '自动查询已结束（最多 3 分钟）。若已付款，请查询订单或联系支持，不要重复付款。'
            : '付款以服务端确认为准；自动查询最多 3 分钟，页面隐藏时暂停。';
        body = `<section class="wechat-checkout" aria-label="微信支付">
  <div class="wechat-checkout-content">
    <img class="wechat-qr" width="256" height="256" alt="微信支付二维码" src="${qrDataUrl(order.id)}">
    <p>请使用微信扫一扫支付 ${priceLabel || '¥30.00'}。</p>
  </div>
  <p class="subtle">${subtleText}</p>
  <button type="button" class="text-button" data-action="check-paid">我已付款，查询订单</button>
</section>`;
      }
    } else if (paid && showConfirm) {
      body = `<div class="_7Luw2q_file">
  <span class="_7Luw2q_fileIcon" aria-hidden="true"><svg viewBox="0 0 32 38"><path d="M5 1h14l8 8v28H5zM19 1v9h8"/><path d="m10 27 5-6 4 4 3-3"/></svg></span>
  <div><strong>卡片原图 · 完整画布</strong><span>PNG · 原始分辨率</span></div>
</div>
<a class="_7Luw2q_download" href="#" data-action="download">下载完整画布 PNG <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg></a>
<p class="_7Luw2q_note">清晰原图，不含预览水印</p>`;
    } else if (idle) {
      body = `<p class="_7Luw2q_note">生成尚未开始或上次未完成，没有可付款或下载的文件。请返回制作卡片。</p>`;
    } else {
      body = `<p class="_7Luw2q_note">正在自动确认生成结果，请稍候，不要重复上传照片。</p>`;
    }
  }

  const stateIcon = paid
    ? `<svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>`
    : `<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="3"/><path d="M4 10h16m-11 5h4"/></svg>`;

  return `<section class="_7Luw2q_stage" aria-label="卡片预览">
  ${previewHtml}
  <div class="_7Luw2q_identity"><strong>${escapeHtml(order.name || '')}</strong><span>${escapeHtml(order.country || 'Indonesia')}</span></div>
</section>
<aside class="_7Luw2q_actions" data-terminal="${terminal}" data-unconfirmed="${!showConfirm}">
  <div class="_7Luw2q_heading">
    <span class="_7Luw2q_stateIcon${paid ? ' _7Luw2q_complete' : ''}" aria-hidden="true">${stateIcon}</span>
    <h2 role="status">${escapeHtml(title)}</h2>
    ${pending && showConfirm && amount ? `<span class="_7Luw2q_amount">${amount}</span>` : ''}
  </div>
  ${body ? `<div class="_7Luw2q_body">${body}</div>` : ''}
  <details class="_7Luw2q_details">
    <summary>订单详情</summary>
    <dl>
      <dt>订单号</dt><dd>${escapeHtml(order.id)}</dd>
      <dt>订单金额</dt><dd>${amount || '—'}</dd>
      ${order.expiresAt ? `<dt>保留至</dt><dd>${escapeHtml(new Date(order.expiresAt).toLocaleDateString())}</dd>` : ''}
    </dl>
  </details>
  <button type="button" class="_7Luw2q_newCard" data-action="new-card">制作新卡片</button>
</aside>`;
}

async function downloadFullPng(order) {
  if (!order || order.status !== 'paid') { toast('订单未支付'); return; }
  try {
    const photo = await loadImage(order.photoDataUrl);
    await Promise.all([
      waitBgPreview(1500),
      waitRealBases(2500),
      ensureSignatureFont(signatureFamily(order.character && order.character.signatureStyle)),
    ]);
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
}

async function downloadCropPng(order) {
  try {
    const src = order.cropDataUrl || order.photoDataUrl;
    if (!src) { toast('没有可保存的裁切照片'); return; }
    const img = await loadImage(src);
    const cv = document.createElement('canvas');
    cv.width = 768;
    cv.height = 1024;
    const ctx = cv.getContext('2d');
    const scale = Math.max(cv.width / img.width, cv.height / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
    const a = document.createElement('a');
    a.href = cv.toDataURL('image/png');
    a.download = 'roamcard-crop.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (err) {
    toast('保存失败：' + err.message);
  }
}

function bindOrderPanel(root, order) {
  root.querySelectorAll('[data-action]').forEach((el) => {
    const action = el.dataset.action;
    if (action === 'check-paid') {
      el.addEventListener('click', async () => {
        if (el.disabled) return;
        el.disabled = true;
        el.textContent = '正在查询…';
        await new Promise((r) => setTimeout(r, 1000));
        if (markOrderPaid(order.id)) toast('付款已确认，可以下载。');
      });
    } else if (action === 'mock-pay') {
      el.addEventListener('click', async () => {
        if (el.disabled) return;
        el.disabled = true;
        el.textContent = '正在确认…';
        await new Promise((r) => setTimeout(r, 600));
        if (markOrderPaid(order.id)) toast('付款已确认，可以下载。');
      });
    } else if (action === 'download') {
      el.addEventListener('click', (e) => { e.preventDefault(); downloadFullPng(order); });
    } else if (action === 'new-card') {
      el.addEventListener('click', goToEditorFresh);
    }
  });
}

function showStudioOrder(order) {
  const ws = $('orderWorkspace');
  ws.classList.add('order-flow');
  ws.innerHTML = orderPanelHtml(order);
  bindOrderPanel(ws, order);
  $('editorWorkspace').hidden = true;
  ws.hidden = false;
}

function refreshOrder(id) {
  const order = loadOrders().find((o) => o.id === id);
  if (!order) return;
  if (state.studioOrderId === id && !$('orderWorkspace').hidden) showStudioOrder(order);
  if (!$('ordersView').hidden) {
    if (state.ordersSelectedId === id) {
      const panel = $('orderPanel');
      panel.innerHTML = renderOrdersDetail(order);
      bindOrdersDetail(panel, order);
    } else if (!state.ordersSelectedId) {
      renderOrdersWorkspace();
    }
  }
}

/* ---------------- 付款与下载视图（原站 wIKf0q_* 列表 + 详情） ---------------- */

const ORDERS_EMPTY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 10h18m-13 5h4"></path></svg>`;

function orderMatchesFilter(order, filter) {
  if (filter === 'pending') return order.status === 'pending' && !isOrderExpired(order);
  if (filter === 'paid') return order.status === 'paid';
  if (filter === 'expired') return isOrderExpired(order);
  return true;
}

function renderOrdersList(all) {
  const filter = state.ordersFilter;
  const list = all.filter((o) => orderMatchesFilter(o, filter));
  const tabs = [['all', '全部'], ['pending', '待付款'], ['paid', '已付款'], ['expired', '失效']];
  const rows = list.map((o) => `<li class="wIKf0q_row" data-id="${escapeHtml(o.id)}">
  <div class="wIKf0q_person">
    <span class="wIKf0q_mini">${ORDERS_EMPTY_ICON}</span>
    <div><strong>${escapeHtml(o.name || '—')}</strong><small>${escapeHtml(o.country || 'Indonesia')}</small></div>
  </div>
  <time class="wIKf0q_date" datetime="${escapeHtml(o.createdAt)}">${escapeHtml(new Date(o.createdAt).toLocaleString())}</time>
  <span class="wIKf0q_money">${escapeHtml(formatAmount(o) || '—')}</span>
  <span class="wIKf0q_state" data-paid="${o.status === 'paid' ? 'true' : 'false'}">${escapeHtml(orderStatusText(o))}</span>
  <button class="wIKf0q_rowAction" type="button" data-id="${escapeHtml(o.id)}">查看详情</button>
</li>`).join('');
  const hasMore = false; // 本地存储无分页
  const emptyInner = filter === 'all'
    ? `${ORDERS_EMPTY_ICON}<p>还没有订单</p><button class="secondary" type="button" data-action="create-card">制作卡片</button>`
    : `${ORDERS_EMPTY_ICON}<p>没有符合条件的订单</p>`;
  return `<div class="wIKf0q_workspace wIKf0q_listWorkspace">
  <section class="wIKf0q_list" aria-label="我的订单">
    <div class="wIKf0q_toolbar">
      <div class="wIKf0q_filters" role="group" aria-label="筛选订单">
        ${tabs.map(([v, label]) => `<button type="button" data-filter="${v}" aria-pressed="${filter === v ? 'true' : 'false'}">${label}</button>`).join('')}
      </div>
      <span class="wIKf0q_count">${list.length}${hasMore ? '+' : ''} 笔订单</span>
    </div>
    <div class="wIKf0q_content" tabindex="0" role="region" aria-label="订单列表">
      ${list.length ? `<div class="wIKf0q_table">
        <div class="wIKf0q_tableHead" aria-hidden="true"><span>卡片</span><span>创建时间</span><span>金额</span><span>状态</span><span></span></div>
        <ul>${rows}</ul>
      </div>` : `<div class="wIKf0q_empty">${emptyInner}</div>`}
    </div>
  </section>
</div>`;
}

function renderOrdersDetail(order) {
  return `<div class="wIKf0q_workspace">
  <section class="wIKf0q_detail" aria-label="订单详情">
    <div class="wIKf0q_detailTop">
      <button class="wIKf0q_back" type="button" data-action="back-list"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m14 6-6 6 6 6"></path></svg><span>返回订单列表</span></button>
      <small>${escapeHtml(order.id)}</small>
    </div>
    <div class="_7Luw2q_workspace order-flow">${orderPanelHtml(order)}</div>
  </section>
</div>`;
}

function bindOrdersDetail(panel, order) {
  const back = panel.querySelector('[data-action="back-list"]');
  if (back) back.addEventListener('click', () => {
    state.ordersSelectedId = '';
    renderOrdersWorkspace();
    syncUrl(ordersUrl(''), false);
  });
  const root = panel.querySelector('._7Luw2q_workspace.order-flow');
  if (root) bindOrderPanel(root, order);
}

function renderOrdersWorkspace() {
  const panel = $('orderPanel');
  const user = loadUser();
  if (!user) { panel.innerHTML = ''; return; }
  const all = loadOrdersFor(user.login);
  if (state.ordersSelectedId) {
    const order = all.find((o) => o.id === state.ordersSelectedId);
    if (order) {
      panel.innerHTML = renderOrdersDetail(order);
      bindOrdersDetail(panel, order);
      return;
    }
    state.ordersSelectedId = '';
    syncUrl(ordersUrl(''), true);
  }
  panel.innerHTML = renderOrdersList(all);
  panel.querySelectorAll('.wIKf0q_filters button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.ordersFilter = btn.dataset.filter;
      state.ordersSelectedId = '';
      renderOrdersWorkspace();
      syncUrl(ordersUrl(''), true);
    });
  });
  panel.querySelectorAll('.wIKf0q_rowAction').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.ordersSelectedId = btn.dataset.id;
      renderOrdersWorkspace();
      syncUrl(ordersUrl(btn.dataset.id), false);
    });
  });
  const createBtn = panel.querySelector('[data-action="create-card"]');
  if (createBtn) createBtn.addEventListener('click', goToEditorFresh);
}

function loadOrdersView() {
  const user = loadUser();
  $('orderPanel').hidden = !user;
  $('ordersEmpty').hidden = !!user;
  if (!user) {
    $('orderPanel').innerHTML = '';
    return;
  }
  renderOrdersWorkspace();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// URL 状态：orders 视图 = ?tab=orders[&order=<id>]，studio = pathname
function ordersUrl(orderId) {
  const id = orderId === undefined ? state.ordersSelectedId : orderId;
  return location.pathname + '?tab=orders' + (id ? '&order=' + encodeURIComponent(id) : '');
}
function syncUrl(url, replace = false) {
  if (!url) return;
  if (location.pathname + location.search === url) return;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
}

function switchView(view, opts = {}) {
  document.querySelectorAll('.nav-button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const orders = view === 'orders';
  $('studioView').hidden = orders;
  $('ordersView').hidden = !orders;
  document.querySelector('.ijUEgG_content').hidden = orders;
  if (orders) {
    loadOrdersView();
    if (!loadUser()) toast('请先使用 GitHub 登录');
  }
  if (opts.syncUrl !== false) syncUrl(orders ? ordersUrl() : location.pathname);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// 按地址栏 ?tab=orders[&order=<id>] 路由（启动 / 前进后退 / 刷新）
function routeFromLocation() {
  const qs = new URLSearchParams(location.search);
  if (qs.get('tab') === 'orders') {
    const orderId = qs.get('order') || '';
    const user = loadUser();
    state.ordersSelectedId = orderId && user && loadOrdersFor(user.login).some((o) => o.id === orderId)
      ? orderId : '';
    switchView('orders', { syncUrl: false });
    return;
  }
  state.ordersSelectedId = '';
  switchView('studio', { syncUrl: false });
}
window.addEventListener('popstate', () => routeFromLocation());

document.querySelectorAll('.nav-button').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// 「制作新卡片」/ 订单空态「制作卡片」：回到全新编辑器
function goToEditorFresh() {
  state.studioOrderId = null;
  state.order = null;
  state.ordersSelectedId = '';
  state.crop.img = null;
  state.crop.scale = 1;
  state.crop.ox = 0;
  state.crop.oy = 0;
  state.crop.moved = false;
  state.crop.confirmed = false;
  state.photo = null;
  state.photoDataUrl = null;
  state.cropDataUrl = null;
  state.photoHover = false;
  state.pointerOver = false;
  $('photoEditor').hidden = true;
  $('consent').checked = false;
  clearError();
  $('orderWorkspace').hidden = true;
  $('orderWorkspace').innerHTML = '';
  $('editorWorkspace').hidden = false;
  switchView('studio');
  newCharacter();
}

$('toastClose').addEventListener('click', () => { $('toast').hidden = true; });

/* ---------------- 意见反馈弹窗（对齐原站） ---------------- */
const feedbackDialog = $('feedbackDialog');
const feedbackStatus = $('feedbackStatus');
document.querySelector('.SRpesq_trigger').addEventListener('click', () => {
  const user = loadUser();
  if (!user) {
    toast('请先使用 GitHub 登录');
    return;
  }
  feedbackStatus.textContent = '已使用 GitHub 账号 ' + (user.login || user.name || '') + ' 登录，可提交反馈。';
  feedbackDialog.showModal();
});
$('feedbackClose').addEventListener('click', () => feedbackDialog.close());

/* ---------------- GitHub OAuth 登录（PKCE + 服务端中转） ---------------- */
const OAUTH_USER_KEY = 'roamcard_github_user_v1';
const PKCE_STATE_KEY = 'roamcard_oauth_pkce_v1';

function b64url(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(digest);
}

function randomVerifier() {
  const arr = crypto.getRandomValues(new Uint8Array(32));
  return b64url(arr.buffer);
}

// 头像兜底：GitHub 头像 CDN 在国内常被阻断（HTTP 000），加载失败时用首字母本地生成图，保证始终有图标
function avatarFallback(login) {
  const letter = String(login || 'U').trim().charAt(0).toUpperCase() || 'U';
  const size = 96;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const c = cv.getContext('2d');
  c.fillStyle = '#176678';
  c.fillRect(0, 0, size, size);
  c.fillStyle = '#fff';
  c.font = '700 48px "Segoe UI",Arial,sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(letter, size / 2, size / 2 + 2);
  return cv.toDataURL('image/png');
}

function renderUser(user) {
  if (user) {
    const avatar = $('userAvatar');
    // 先挂 onerror，CDN 不通时立即切到首字母头像，避免出现裂图/空白
    avatar.onerror = () => { avatar.onerror = null; avatar.src = avatarFallback(user.login); };
    avatar.src = user.avatar_url || avatarFallback(user.login);
    $('userName').textContent = user.name || user.login;
    $('userName').href = user.html_url || ('https://github.com/' + user.login);
    $('userPanel').hidden = false;
    $('githubLoginBtn').hidden = true;
  } else {
    $('userPanel').hidden = true;
    $('githubLoginBtn').hidden = false;
  }
  if ($('ordersView') && !$('ordersView').hidden) loadOrdersView();
}

function loadUser() {
  try {
    const raw = localStorage.getItem(OAUTH_USER_KEY);
    if (!raw) return null;
    const u = JSON.parse(raw);
    return u && u.login ? u : null;
  } catch (_) { return null; }
}

async function startGithubLogin() {
  let cfg;
  try {
    const r = await fetch('/api/oauth/config', { cache: 'no-store' });
    if (!r.ok) throw new Error('config ' + r.status);
    cfg = await r.json();
  } catch (_) {
    toast('当前部署未启用 GitHub 登录，请使用带 OAuth 服务的版本');
    return;
  }
  if (!cfg.enabled || !cfg.client_id) {
    toast('GitHub 登录尚未配置完成');
    return;
  }

  const verifier = randomVerifier();
  const state = randomVerifier();
  const challenge = await pkceChallenge(verifier);
  sessionStorage.setItem(PKCE_STATE_KEY, JSON.stringify({
    verifier, state, ts: Date.now(),
  }));

  const redirectUri = location.origin + location.pathname;
  const params = new URLSearchParams({
    client_id: cfg.client_id,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'read:user',
    allow_signup: 'true',
  });
  location.href = 'https://github.com/login/oauth/authorize?' + params.toString();
}

async function handleOAuthCallback() {
  const qs = new URLSearchParams(location.search);
  const code = qs.get('code');
  const state = qs.get('state');
  const err = qs.get('error');
  if (!code && !err) return; // 普通访问，不是回调

  // 无论成功失败，先把 code/state 从地址栏抹掉
  history.replaceState(null, '', location.pathname);

  if (err) {
    toast('GitHub 授权被取消或失败：' + err);
    return;
  }

  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(PKCE_STATE_KEY) || 'null'); }
  catch (_) { saved = null; }

  if (!saved || !saved.verifier || (state && state !== saved.state)) {
    toast('登录校验失败（state 不匹配），请重试');
    return;
  }
  sessionStorage.removeItem(PKCE_STATE_KEY);

  toast('正在完成登录…');
  try {
    const r = await fetch('/api/oauth/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        state,
        code_verifier: saved.verifier,
        redirect_uri: location.origin + location.pathname,
      }),
    });
    const data = await r.json();
    if (!r.ok || data.error) {
      throw new Error(data.message || data.error || ('HTTP ' + r.status));
    }
    localStorage.setItem(OAUTH_USER_KEY, JSON.stringify(data));
    renderUser(data);
    toast('已使用 GitHub 账号 ' + data.login + ' 登录');
  } catch (e) {
    toast('登录失败：' + e.message);
  }
}

$('githubLoginBtn').addEventListener('click', startGithubLogin);
$('ordersLoginBtn').addEventListener('click', startGithubLogin);
$('logoutBtn').addEventListener('click', () => {
  localStorage.removeItem(OAUTH_USER_KEY);
  renderUser(null);
  toast('已退出登录');
});

// 启动时：先恢复登录态，再处理 OAuth 回调，最后按地址栏 ?tab=orders[&order=] 路由
renderUser(loadUser());
handleOAuthCallback().finally(() => { routeFromLocation(); });

/* ---------------- 启动 ---------------- */
newCharacter();
// 预加载 5 个签名字体，加载完成后按新字体重绘当前卡片
SIGN_FONTS.forEach((fam) => {
  ensureSignatureFont(fam).then(() => { if (state.character) renderEditorCanvas(); });
});
