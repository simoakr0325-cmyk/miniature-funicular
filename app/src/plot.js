// 図を図面（PDF）にする。紙の上の寸法は縮尺どおり。

import { KINDS, live, sortedForDraw, measure, liveUnderlays } from './model.js';
import { centroid, dist, bbox, polygonArea, densify } from './geometry.js';
import { layout, worldToPaper, scaleBarLength, fitToBox, sheetOf } from './sheet.js';
import { pixelToWorld } from './underlay.js';
import { Page, buildPdf } from './pdfwriter.js';
import { SvgPage, buildSvg } from './svgwriter.js';
import { contoursOf, labelSpot, fmtH } from './terrain.js';
import { plantSchedule, fmtM } from './planting.js';
import { drawJomon, jomonStrip, jomonCorner, JOMON } from './jomon.js';

// 山波の色：新緑・紅葉・樹皮
const BRAND = { green: '#5A9F4D', momiji: '#E68823', bark: '#6B4C33' };

const BASE = {
  ink: '#1c211e',
  muted: '#4a524d',
  bldg: '#dcdcd6',
  pave: '#ece9e1',
  paveInk: '#8c8676',
  plant: '#dbe9d4',
  plantInk: '#4f7a43',
  tree: '#d3e4cc',
  treeInk: '#3e6b35',
  stone: '#cbc4b5',
  stoneInk: '#5b5345',
  wall: '#3a3f3b',
  curb: '#6c716d',
  note: '#2c4a6b',
  ground: '#8a5a2b',
  plan: '#a8432f',
  white: '#ffffff',
};

// 提案の描き方の色（平面図に色を付ける）
const TEIAN = {
  bldg: '#6f6a64', pave: '#d6d4ce', paveInk: '#9a948a', plant: '#a9cf8f', plantInk: BRAND.green,
  tree: '#8cbf72', treeInk: '#3f7a35', stone: '#a59f92', stoneInk: '#6b6458',
};
const MATERIAL_FILL = {
  芝: '#8fc06f', 人工芝: '#7ab85c', 砂利: '#bdb8ae', 防草シート砂利敷: '#b5b0a6', 洗い出し: '#d8c9aa', タイル: '#dccbb2',
  インターロッキング: '#c9a27f', 平板: '#d0c8b9', 土間コンクリート: '#d9d7d1', ウッドデッキ: '#8a6446',
};
// 今の描き方の色（drawSheet で入れ替える）
const C = { ...BASE };
let teian = false;

const TXT = 2.2; // 注記の文字の高さ（紙の mm）

// 平行線で塗る。spacing は紙の mm。細かすぎて潰れるときは描かない。
function hatch(pg, poly, angle, spacing, { hex = C.muted, width = 0.1, dash = null } = {}) {
  if (spacing < 0.7 || poly.length < 3) return;
  const b = bbox(poly);
  const c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const R = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + spacing;
  const a = (angle * Math.PI) / 180;
  const d = [Math.cos(a), Math.sin(a)], nr = [-Math.sin(a), Math.cos(a)];
  pg.save().path(poly, true).clip();
  pg.stroke(hex).lineWidth(width).joins(1, 1);
  if (dash) pg.dash(dash);
  for (let t = -R; t <= R; t += spacing) {
    pg.moveTo([c[0] + nr[0] * t - d[0] * R, c[1] + nr[1] * t - d[1] * R]);
    pg.lineTo([c[0] + nr[0] * t + d[0] * R, c[1] + nr[1] * t + d[1] * R]);
  }
  pg.doStroke().restore();
}

function paveHatch(pg, poly, material, scale) {
  const w = (mm) => mm / scale; // 図の mm を紙の mm に
  switch (material) {
    case '洗い出し': return hatch(pg, poly, 45, 1.2, { width: 0.08 });
    case 'インターロッキング': hatch(pg, poly, 0, w(100)); return hatch(pg, poly, 90, w(200));
    case '平板': hatch(pg, poly, 0, w(300)); return hatch(pg, poly, 90, w(300));
    case '砂利': return hatch(pg, poly, 135, 1.0, { width: 0.25, dash: [0.01, 1.1], hex: C.paveInk });
    case 'タイル': hatch(pg, poly, 0, w(300)); return hatch(pg, poly, 90, w(300));
    case '防草シート砂利敷': return hatch(pg, poly, 135, 1.0, { width: 0.25, dash: [0.01, 1.1], hex: C.paveInk });
    case '人工芝':
    case '芝': return hatch(pg, poly, 90, 1.6, { width: 0.12, dash: [0.6, 1.2], hex: C.plantInk });
    case 'ウッドデッキ': return hatch(pg, poly, 0, w(120), { width: 0.12 });
    default: return null;
  }
}

// 樹冠：円を十二の小さな弧で波打たせる。
function crown(pg, [cx, cy], r) {
  const k = 12;
  const at = (ang, rr) => [cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr];
  pg.moveTo(at(0, r));
  for (let i = 0; i < k; i++) {
    const a0 = (i / k) * Math.PI * 2, a1 = ((i + 1) / k) * Math.PI * 2;
    const p0 = at(a0, r), p1 = at(a1, r), q = at((a0 + a1) / 2, r * 1.16);
    pg.curveTo(
      [p0[0] + (2 / 3) * (q[0] - p0[0]), p0[1] + (2 / 3) * (q[1] - p0[1])],
      [p1[0] + (2 / 3) * (q[0] - p1[0]), p1[1] + (2 / 3) * (q[1] - p1[1])],
      p1,
    );
  }
  return pg.close();
}

function drawElement(pg, el, P, sheet) {
  const g = KINDS[el.kind].geom;
  const pts = (g === 'polygon' || g === 'polyline' ? densify(el.pts, el.b, g === 'polygon', 24) : el.pts).map(P);
  switch (el.kind) {
    case 'shikichi':
      pg.save().stroke(C.ink).lineWidth(0.35).dash([4, 0.8, 0.6, 0.8]).path(pts, true).doStroke().restore();
      return;
    case 'tatemono':
      pg.save().fill(C.bldg).stroke(C.ink).lineWidth(0.5).path(pts, true).doFillStroke().restore();
      if (!teian) hatch(pg, pts, 45, 2.5, { width: 0.1 });
      pg.save().stroke(C.ink).lineWidth(0.5).path(pts, true).doStroke().restore();
      return;
    case 'hoso': {
      const green = el.props.材料 === '芝' || el.props.材料 === '人工芝';
      const fill = teian ? MATERIAL_FILL[el.props.材料] || C.pave : green ? C.plant : C.pave;
      pg.save().fill(fill).path(pts, true).doFill().restore();
      paveHatch(pg, pts, el.props.材料, sheet.scale);
      pg.save().stroke(green ? C.plantInk : C.paveInk).lineWidth(0.25).path(pts, true).doStroke().restore();
      return;
    }
    case 'shokusaitai':
      pg.save().fill(C.plant).stroke(C.plantInk).lineWidth(0.25).path(pts, true).doFillStroke().restore();
      return;
    case 'keiseki':
      pg.save().fill(C.stone).stroke(C.stoneInk).lineWidth(0.4).joins(1, 1).path(pts, true).doFillStroke().restore();
      return;
    case 'hei':
      pg.save().stroke(C.wall).lineWidth(0.8).joins(0, 0).path(pts).doStroke().restore();
      return;
    case 'enseki':
      pg.save().stroke(C.curb).lineWidth(0.4).joins(1, 1).path(pts).doStroke().restore();
      return;
    case 'jumoku': {
      const c = pts[0], r = el.r / sheet.scale;
      pg.save().alpha(0.85).fill(C.tree).stroke(C.treeInk).lineWidth(0.2);
      crown(pg, c, r).doFillStroke().restore();
      const t = Math.min(0.8, r * 0.3);
      pg.save().stroke(C.treeInk).lineWidth(0.15).moveTo([c[0] - t, c[1]]).lineTo([c[0] + t, c[1]]).moveTo([c[0], c[1] - t]).lineTo([c[0], c[1] + t]).doStroke().restore();
      return;
    }
    case 'takasa': {
      const [x, y] = pts[0];
      const ink = el.props.区分 === '計画' ? C.plan : C.note;
      pg.save().stroke(ink).lineWidth(0.15).moveTo([x - 1.2, y]).lineTo([x + 1.2, y]).moveTo([x, y - 1.2]).lineTo([x, y + 1.2]).doStroke();
      if (el.props.区分 === '計画') pg.rect(x - 0.5, y - 0.5, 1, 1).doStroke();
      pg.restore();
      return;
    }
    case 'sunpo':
      return drawDim(pg, pts);
    case 'moji':
      pg.text(el.props.文字, pts[0], 3, { hex: C.ink, halo: C.white });
      return;
    default:
      if (g === 'polygon') pg.save().stroke(C.ink).lineWidth(0.25).path(pts, true).doStroke().restore();
  }
}

function drawDim(pg, [a, b, o]) {
  if (!a || !b) return;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const off = o ? (o[0] - a[0]) * nx + (o[1] - a[1]) * ny : 0;
  const a2 = [a[0] + nx * off, a[1] + ny * off], b2 = [b[0] + nx * off, b[1] + ny * off];
  const tick = (p) => pg.moveTo([p[0] - 0.8, p[1] + 0.8]).lineTo([p[0] + 0.8, p[1] - 0.8]);
  pg.save().stroke(C.note).lineWidth(0.13);
  pg.moveTo(a).lineTo(a2).moveTo(b).lineTo(b2).moveTo(a2).lineTo(b2);
  tick(a2);
  tick(b2);
  pg.doStroke().restore();
}

function drawLabels(pg, el, P, sheet, sched) {
  const g = KINDS[el.kind].geom;
  const pts = (g === 'polygon' ? densify(el.pts, el.b, true) : el.pts).map(P);
  if (g === 'polygon' && pts.length >= 3 && ['hoso', 'shokusaitai', 'tatemono', 'keiseki'].includes(el.kind)) {
    if (polygonArea(pts) < 120) return;
    const c = centroid(pts);
    const name = el.kind === 'hoso' ? el.props.材料 : el.kind === 'tatemono' ? el.props.名前 || '建物' : el.kind === 'keiseki' ? el.props.石種 || '景石' : el.props.内容 || '植栽帯';
    pg.text(name, [c[0], c[1]], TXT, { align: 'middle', halo: C.white });
    if (el.kind !== 'keiseki') pg.text(`${(measure(el).area / 1e6).toFixed(2)}㎡`, [c[0], c[1] + TXT * 1.3], TXT * 0.85, { align: 'middle', hex: C.muted, halo: C.white });
  } else if (el.kind === 'jumoku' && sched?.numberOf.has(el.id)) {
    // 植栽仕様表の記号：白い丸に番号
    const [x, y] = pts[0];
    const no = String(sched.numberOf.get(el.id));
    const r = no.length > 1 ? 1.75 : 1.5;
    pg.save().fill(C.white).stroke(BRAND.green).lineWidth(0.2).circle([x, y], r).doFillStroke().restore();
    pg.text(no, [x, y + 0.7], 1.9, { align: 'middle', hex: C.ink });
  } else if (el.kind === 'jumoku' && el.props.樹種) {
    const [x, y] = pts[0];
    pg.text(el.props.樹種, [x, y + el.r / sheet.scale + TXT * 1.1], TXT * 0.9, { align: 'middle', hex: C.treeInk, halo: C.white });
  } else if (el.kind === 'takasa') {
    const [x, y] = pts[0];
    const h = Number(el.props.高さ) || 0;
    const plan = el.props.区分 === '計画';
    pg.text((plan ? 'FH' : 'GL') + (h >= 0 ? '+' : '') + h, [x + 1.4, y - 0.8], TXT, { hex: plan ? C.plan : C.note, halo: C.white });
  } else if (el.kind === 'hei' && pts.length >= 2 && dist(pts[0], pts[1]) > 15) {
    const [a, b] = pts;
    pg.text(`${el.props.種類 || ''} H${el.props.高さ}`, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 1.2], TXT * 0.9, { align: 'middle', angle: uprightAngle(a, b), hex: C.muted, halo: C.white });
  } else if (el.kind === 'sunpo' && pts.length >= 2) {
    const [a, b, o] = pts;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const off = o ? (o[0] - a[0]) * nx + (o[1] - a[1]) * ny : 0;
    const mid = [(a[0] + b[0]) / 2 + nx * off, (a[1] + b[1]) / 2 + ny * off];
    const ang = uprightAngle(a, b);
    const r = (ang * Math.PI) / 180;
    // 寸法線の少し上（文字の向きで見た上）に置く。
    const pos = [mid[0] - Math.sin(r) * 0.8, mid[1] - Math.cos(r) * 0.8];
    pg.text(String(Math.round(dist(el.pts[0], el.pts[1]))), pos, TXT, { align: 'middle', angle: ang, hex: C.note, halo: C.white });
  }
}

// 紙の上で a→b の向き（反時計回りの度）。文字が逆さにならないよう ±90° に収める。
function uprightAngle(a, b) {
  let ang = (-Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  if (ang > 90) ang -= 180;
  if (ang <= -90) ang += 180;
  return ang;
}

function drawUnderlays(pg, doc, sheet, L, images) {
  if (!sheet.underlays) return;
  for (const u of liveUnderlays(doc)) {
    const img = images.get(u.blob);
    if (!u.visible || !img) continue;
    const P = (px) => worldToPaper(sheet, L, pixelToWorld(u, px));
    if (img.vec) {
      drawVecUnderlay(pg, img.vec, P, u);
      continue;
    }
    const m = pg.imageMatrix(P([0, u.h]), P([u.w, u.h]), P([0, 0]));
    pg.save().alpha(u.opacity, 'Multiply').image(img.bytes, img.w, img.h, m).restore();
  }
}

// 等高線。現況は破線、計画は実線。主曲線と、紙の上で長い線に高さを添える。
function drawContours(pg, doc, P) {
  const c = contoursOf(doc);
  for (const [list, hex, dash, pre] of [[c.existing, C.ground, [1.2, 0.6], 'GL'], [c.planned, C.plan, [], 'FH']]) {
    for (const lv of list) {
      pg.save().stroke(hex).lineWidth(lv.major ? 0.25 : 0.1).joins(1, 1).dash(dash);
      for (const line of lv.lines) pg.path(line.map(P));
      pg.doStroke().restore();
      for (const line of lv.lines) {
        const s = labelSpot(line.map(P));
        if (!s || s.length < (lv.major ? 20 : 60)) continue;
        let ang = (-s.angle * 180) / Math.PI; // 紙は y 下向き、文字の角度は反時計回り
        if (ang > 90) ang -= 180;
        if (ang <= -90) ang += 180;
        pg.text(pre + fmtH(lv.h), s.p, TXT * 0.8, { align: 'middle', angle: ang, hex, halo: C.white });
      }
    }
  }
}

// DXF の下図：線のまま、細い灰色で描く。
function drawVecUnderlay(pg, geo, P, u) {
  pg.save().alpha(u.opacity).stroke('#6b6f6c').lineWidth(0.13).joins(1, 1);
  for (const p of geo.paths) pg.path(p.pts.map(P), p.closed);
  pg.doStroke();
  for (const c of geo.circles) {
    const a = P(c.c), b = P([c.c[0] + c.r, c.c[1]]);
    pg.circle(a, dist(a, b));
  }
  pg.doStroke();
  for (const t of geo.texts) {
    const a = P(t.p), b = P([t.p[0] + t.h, t.p[1]]);
    const size = dist(a, b);
    if (size < 0.8) continue;
    // 下図の向き（rot、画面で時計回り）も文字の角度に足す。
    String(t.s).split('\n').forEach((line, i) => {
      const q = P([t.p[0], t.p[1] + (i * 1.6 + (t.top || 0)) * t.h]);
      pg.text(line, q, size, { angle: t.rot - u.rot, align: t.align, hex: '#6b6f6c' });
    });
  }
  pg.restore();
}

function northArrow(pg, [cx, cy], deg) {
  const r = 6;
  const a = (deg * Math.PI) / 180;
  const R = ([x, y]) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
  pg.save().stroke(C.ink).lineWidth(0.2).circle([cx, cy], r).doStroke().restore();
  pg.save().fill(C.ink).path([R([0, -r + 0.6]), R([2, r * 0.45]), R([0, r * 0.15]), R([-2, r * 0.45])], true).doFill().restore();
  const t = R([0, -r - 2.2]);
  pg.text('N', [t[0], t[1] + 1.2], 3, { align: 'middle' });
}

function scaleBar(pg, [x, y], scale) {
  const lenW = scaleBarLength(scale);
  const lenP = lenW / scale;
  const seg = lenP / 4;
  pg.save().stroke(C.ink).lineWidth(0.15);
  for (let i = 0; i < 4; i++) {
    pg.fill(i % 2 ? C.white : C.ink).rect(x + i * seg, y, seg, 1.5).doFillStroke();
  }
  pg.restore();
  const lbl = (v) => (lenW >= 1000 ? `${v / 1000}` : `${v}`);
  pg.text('0', [x, y + 4.4], 2, { align: 'middle' });
  pg.text(lbl(lenW / 2), [x + lenP / 2, y + 4.4], 2, { align: 'middle' });
  pg.text(lbl(lenW) + (lenW >= 1000 ? 'm' : 'mm'), [x + lenP, y + 4.4], 2, { align: 'middle' });
}

function titleBlock(pg, doc, sheet, L, dateText, logo) {
  const t = L.title;
  pg.save().fill(C.white).stroke(C.ink).lineWidth(0.5).rect(t.x, t.y, t.w, t.h).doFillStroke().restore();
  const rowH = t.h / 4;
  const labelW = 16, rightLabelW = 13, rightW = 30;
  const xr = t.x + t.w - rightW; // 右の値の欄
  pg.save().stroke(C.ink).lineWidth(0.15);
  for (let i = 1; i < 4; i++) pg.moveTo([t.x, t.y + rowH * i]).lineTo([t.x + t.w, t.y + rowH * i]);
  pg.moveTo([t.x + labelW, t.y + rowH]).lineTo([t.x + labelW, t.y + t.h]);
  pg.moveTo([xr - rightLabelW, t.y + rowH]).lineTo([xr - rightLabelW, t.y + t.h]);
  pg.moveTo([xr, t.y + rowH]).lineTo([xr, t.y + t.h]);
  pg.doStroke().restore();
  const base = (row) => t.y + rowH * row + rowH * 0.68;
  const label = (s, x, row) => pg.text(s, [x + 1.5, base(row)], 2.2, { hex: C.muted });
  const value = (s, x, row, size = 2.8) => pg.text(fitText(s, size, (row === 0 ? t.w : x >= xr ? rightW : xr - rightLabelW - x) - 3), [x + 1.5, base(row)], size);
  if (logo) {
    const lh = rowH * 0.78, lw = (logo.w / logo.h) * lh;
    pg.placeImage(logo.bytes, logo.w, logo.h, t.x + (t.w - lw) / 2, t.y + (rowH - lh) / 2, lw, lh);
  } else pg.text(sheet.company || '', [t.x + t.w / 2, base(0)], 3.6, { align: 'middle' });
  const site = [doc.siteName, doc.siteId && `（${doc.siteId}）`].filter(Boolean).join('');
  label('現場', t.x, 1); value(site || '—', t.x + labelW, 1);
  label('図番', xr - rightLabelW, 1); value(sheet.number || '—', xr, 1);
  label('図名', t.x, 2); value(sheet.title || '—', t.x + labelW, 2);
  label('縮尺', xr - rightLabelW, 2); value(`1/${sheet.scale}`, xr, 2);
  label('日付', t.x, 3); value(dateText, t.x + labelW, 3);
  label('用紙', xr - rightLabelW, 3); value(sheet.paper, xr, 3);
}

// 欄に収まらない文字は末尾を「…」にする。
function fitText(s, size, maxW) {
  const chars = [...String(s)];
  const w = (cs) => cs.reduce((a, c) => a + (c.charCodeAt(0) < 0x80 ? 0.5 : 1), 0) * size;
  if (w(chars) <= maxW) return s;
  while (chars.length && w(chars) + size > maxW) chars.pop();
  return chars.join('') + '…';
}

// images: Map(blob の指紋 → { bytes: JPEG の Uint8Array, w, h } か { vec: DXF の線 })
export function plotSheet(doc, sheet, opts = {}) {
  return plotSheets(doc, [sheet], { ...opts, title: `${doc.siteName || doc.siteId || '無題'} ${sheet.title || ''}` });
}

// 何枚かの図面を一つの PDF にする（一枚が一頁）。
// species：樹種ライブラリ（植栽仕様表の C に使う）。logo：会社のロゴ（{ bytes: JPEG, w, h }、会社名が山波創苑のとき使う）
export function plotSheets(doc, sheets, { images = new Map(), date = new Date(), species = [], logo = null, title = `${doc.siteName || doc.siteId || '無題'} 図面` } = {}) {
  const pages = sheets.map((sheet) => {
    const L = layout(sheet);
    const pg = new Page(L.W, L.H);
    drawSheet(pg, doc, sheet, images, date, species, logo);
    return pg;
  });
  return buildPdf(pages, { title, author: sheets[0]?.company || '' });
}

// ノートに添える絵（SVG）。図面の設定の用紙で、部材が全部入る縮尺を選ぶ。下図は描かない。部材が無ければ null。
export function figureSvg(doc, { date = new Date(), species = [], logo = null } = {}) {
  const pts = live(doc).flatMap((e) => (e.r ? [[e.pts[0][0] - e.r, e.pts[0][1] - e.r], [e.pts[0][0] + e.r, e.pts[0][1] + e.r]] : e.pts));
  if (!pts.length) return null;
  const sheet = fitToBox({ ...sheetOf(doc), underlays: false }, bbox(pts));
  const L = layout(sheet);
  const pg = new SvgPage(L.W, L.H);
  drawSheet(pg, doc, sheet, new Map(), date, species, logo);
  return buildSvg(pg, { title: `${doc.siteName || doc.siteId || '無題'} ${sheet.title || ''}` });
}

function drawSheet(pg, doc, sheet, images, date, species = [], logo = null) {
  teian = sheet.style === 'teian';
  Object.assign(C, BASE, teian ? TEIAN : {});
  try {
    drawSheetBody(pg, doc, sheet, images, date, species, useLogo(sheet, logo));
  } finally {
    teian = false;
    Object.assign(C, BASE);
  }
}

// ロゴは、会社名が山波創苑のときだけ（ほかの名前に変えたら文字で）
const useLogo = (sheet, logo) => (logo && /山波創苑/.test(sheet.company || '') ? logo : null);

function drawSheetBody(pg, doc, sheet, images, date, species, logo) {
  const L = layout(sheet);
  const P = (p) => worldToPaper(sheet, L, p);
  const f = L.frame;
  const hidden = new Set(doc.settings.hiddenLayers || []);
  const els = sortedForDraw(live(doc)).filter((e) => !hidden.has(KINDS[e.kind].layer) && e.kind !== 'memo');

  pg.save().rect(f.x, f.y, f.w, f.h).clip();
  drawUnderlays(pg, doc, sheet, L, images);
  for (const el of els) drawElement(pg, el, P, sheet);
  drawContours(pg, doc, P);
  const sched = sheet.plantTable !== false ? plantSchedule(doc, species) : null;
  const useSched = sched && sched.rows.length ? sched : null;
  for (const el of els) drawLabels(pg, el, P, sheet, useSched);
  pg.restore();

  pg.save().stroke(C.ink).lineWidth(teian ? 0.35 : 0.7).rect(f.x, f.y, f.w, f.h).doStroke().restore();
  // 提案：枠の上の二隅に渦巻コーナー（J-32）を、樹皮の色で大きく（下は題の帯の入組双渦帯が受ける）
  if (teian) for (const [cx, cy, k] of [[f.x, f.y, 'tl'], [f.x + f.w, f.y, 'tr']]) jomonCorner(pg, 'J-32', [cx + (k === 'tl' ? 2 : -2), cy + 2], 26, k, BRAND.bark);
  // 提案では右上の角に文様があるので、方位記号はその内側へ寄せる
  const nx = teian ? f.x + f.w - 44 : f.x + f.w - 12;
  northArrow(pg, [nx, f.y + 14], sheet.north || 0);
  const p2 = (v) => String(v).padStart(2, '0');
  const dateText = `${date.getFullYear()}.${p2(date.getMonth() + 1)}.${p2(date.getDate())}`;
  if (teian) {
    pg.text(`平面プラン　1/${sheet.scale}`, [nx, f.y + 26], 2.6, { align: 'middle', hex: C.ink });
    scaleBar(pg, [f.x + 8, L.title.y - 9], sheet.scale);
    if (useSched) plantTable(pg, useSched.rows, [f.x + 6, L.title.y - 17]);
    teianBand(pg, doc, sheet, L, dateText, logo);
  } else {
    scaleBar(pg, [f.x + 8, f.y + f.h - 10], sheet.scale);
    if (useSched) plantTable(pg, useSched.rows, [f.x + 6, f.y + f.h - 18]);
    titleBlock(pg, doc, sheet, L, dateText, logo);
  }
}

// 植栽仕様表。bottomLeft：表の左下（紙の mm）
function plantTable(pg, rows, [x0, yb]) {
  const cols = [['記号', 8], ['樹木名', 26], ['H', 9], ['C', 9], ['W', 9], ['数量', 9], ['備考', 14]];
  const rh = 4.2, size = 2.3;
  const w = cols.reduce((s, c) => s + c[1], 0);
  const h = rh * (rows.length + 1);
  const y0 = yb - h;
  pg.text('植栽仕様表', [x0 + w / 2, y0 - 1.6], 2.8, { align: 'middle', hex: C.ink, mincho: teian });
  pg.save().fill(C.white).rect(x0, y0, w, h).doFill().restore();
  pg.save().fill(teian ? BRAND.green : '#e6f0e1').rect(x0, y0, w, rh).doFill().restore();
  pg.save().stroke(C.ink).lineWidth(0.12);
  for (let i = 0; i <= rows.length + 1; i++) pg.moveTo([x0, y0 + rh * i]).lineTo([x0 + w, y0 + rh * i]);
  let x = x0;
  for (const [, cw] of cols) { pg.moveTo([x, y0]).lineTo([x, y0 + h]); x += cw; }
  pg.moveTo([x, y0]).lineTo([x, y0 + h]);
  pg.doStroke().restore();
  const put = (s, ci, row, opts = {}) => {
    const cx = x0 + cols.slice(0, ci).reduce((a, c) => a + c[1], 0);
    const cw = cols[ci][1];
    pg.text(fitText(String(s), size, cw - 1.5), [cx + cw / 2, y0 + rh * row + rh * 0.7], size, { align: 'middle', ...opts });
  };
  cols.forEach(([t], i) => put(t, i, 0, { hex: teian ? C.white : C.ink }));
  rows.forEach((r, i) => {
    const row = i + 1;
    [r.記号, r.樹木名, fmtM(r.H), fmtM(r.C), fmtM(r.W), r.数量, r.備考 || ''].forEach((v, ci) => put(v, ci, row));
  });
}

// 提案の下の帯：新緑と紅葉の線、明朝の題、会社名と日付
function teianBand(pg, doc, sheet, L, dateText, logo) {
  const t = L.title;
  // 帯の上に新緑の線。帯の左には入組双渦帯（J-12）を樹皮の色で大きく、その頭に眉月渦文（J-39）を紅葉で
  pg.save().stroke(BRAND.green).lineWidth(0.6).moveTo([t.x, t.y]).lineTo([t.x + t.w, t.y]).doStroke().restore();
  const sh = t.h - 7, top = t.y + 3.5;
  const mk = sh / JOMON['J-39'].h;
  drawJomon(pg, 'J-39', (x, y) => [t.x + 5 + x * mk, top + y * mk], BRAND.momiji);
  const unit = (JOMON['J-12'].w / JOMON['J-12'].h) * sh;
  const room = t.w * 0.42 - 26;
  if (room >= unit) jomonStrip(pg, 'J-12', [t.x + 26, top], Math.min(room, unit * 2), sh, BRAND.bark);
  const who = String(doc.siteName || '').trim().replace(/様?邸$/, '');
  const title = sheet.title && sheet.title !== '平面図' ? sheet.title : '外構プラン';
  const main = who ? `${who}様　${title}` : title;
  const right = t.x + t.w - 4;
  pg.text(fitText(main, 8, t.w - 70), [right - 58, t.y + t.h * 0.66], 8, { align: 'end', hex: C.ink, mincho: true });
  pg.save().stroke(BRAND.bark).lineWidth(0.2).moveTo([right - 54, t.y + 4]).lineTo([right - 54, t.y + t.h - 4]).doStroke().restore();
  if (logo) {
    const lh = 8.5, lw = (logo.w / logo.h) * lh;
    pg.placeImage(logo.bytes, logo.w, logo.h, right - 50, t.y + 3.2, Math.min(lw, 46), Math.min(lw, 46) / lw * lh);
  } else pg.text(sheet.company || '', [right - 50, t.y + t.h * 0.42], 3.6, { hex: BRAND.bark, mincho: true });
  pg.text(`${dateText}　縮尺 1/${sheet.scale}　${sheet.paper}${sheet.number ? `　${sheet.number}` : ''}`, [right - 50, t.y + t.h - 4.5], 2.2, { hex: C.muted });
}
