// 手描きを図形に整える・実測の寸法を辺に入れる（現場で「ざっと描いて、測って入れる」ための計算）。
// 座標は世界（mm）。画面に依らない量（tol など）は呼ぶ側が mm に直して渡す。

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (a) => Math.hypot(a[0], a[1]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 線分 ab から点 p までの距離
function segDist(p, a, b) {
  const ab = sub(b, a), l2 = ab[0] ** 2 + ab[1] ** 2;
  if (!l2) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2));
  return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]);
}

// 間引き（Ramer–Douglas–Peucker）。tol 以内のずれは直線とみなす。
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(pts[k], pts[i], pts[j]);
      if (d > best) { best = d; bi = k; }
    }
    if (best > tol) {
      keep[bi] = 1;
      stack.push([i, bi], [bi, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

// 手の震えをならす（前後の点との平均を数回）
export function smooth(pts, passes = 2, closed = false) {
  let p = pts.slice();
  const n = p.length;
  if (n < 3) return p;
  for (let s = 0; s < passes; s++) {
    p = p.map((q, i) => {
      if (!closed && (i === 0 || i === n - 1)) return q;
      const a = p[(i - 1 + n) % n], b = p[(i + 1) % n];
      return [(a[0] + 2 * q[0] + b[0]) / 4, (a[1] + 2 * q[1] + b[1]) / 4];
    });
  }
  return p;
}

// 一直線に並んだ点を除く（角が無い所の点）
function dropCollinear(pts, closed, tol) {
  let p = pts.slice();
  let changed = true;
  while (changed && p.length > (closed ? 3 : 2)) {
    changed = false;
    const n = p.length;
    for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
      const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n];
      if (segDist(b, a, c) <= tol) {
        p.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return p;
}

// 手描きの筆跡を図形の点に直す。
//   style 'straight'：直線の図形に（水平・垂直に近い辺はそろえる）。境界・建物・舗装・塀など
//   style 'curve'：なめらかな曲線のまま（点を細かく残す）。植栽帯・景石など
//   style 'raw'：ほぼそのまま（手書きメモ）
// tol は手描きの許し幅（mm、画面で 6〜8px ほど）。closed なら閉じた形（始点と終点が近ければ一つに）。
export function sketchToShape(stroke, { closed = true, style = 'straight', tol = 100, angleTol = 8 } = {}) {
  let pts = stroke.filter((p, i) => i === 0 || dist(p, stroke[i - 1]) > tol * 0.05);
  if (pts.length < 2) return pts;
  if (closed && pts.length > 3 && dist(pts[0], pts.at(-1)) < tol * 4) pts = pts.slice(0, -1);
  if (style === 'raw') return simplify(pts, tol * 0.15);
  if (style === 'curve') {
    const s = simplify(smooth(pts, 3, closed), tol * 0.25);
    return closed && s.length > 3 && dist(s[0], s.at(-1)) < tol ? s.slice(0, -1) : s;
  }
  let p = simplify(pts, tol);
  if (closed && p.length > 3 && dist(p[0], p.at(-1)) < tol * 2) p = p.slice(0, -1);
  p = dropCollinear(p, closed, tol * 0.6);
  p = squareUp(p, closed, angleTol);
  // 短すぎる辺は前の点にまとめる
  p = p.filter((q, i) => i === 0 || dist(q, p[i - 1]) > tol * 0.5);
  return p;
}

// 水平・垂直に近い辺（angleTol 度以内）を、まっすぐにそろえる。辺の中点を軸に回すので、形のずれは小さい。
export function squareUp(pts, closed, angleTol = 8) {
  const p = pts.map((q) => q.slice());
  const n = p.length;
  const segs = closed ? n : n - 1;
  const t = Math.tan((angleTol * Math.PI) / 180);
  // 辺ごとに「水平」「垂直」「そのまま」を決め、角の点を両側の辺の交点に置き直す
  const kind = [];
  for (let i = 0; i < segs; i++) {
    const d = sub(p[(i + 1) % n], p[i]);
    kind.push(Math.abs(d[1]) <= Math.abs(d[0]) * t ? 'h' : Math.abs(d[0]) <= Math.abs(d[1]) * t ? 'v' : '');
  }
  // 各辺の通る値（水平なら y、垂直なら x）は、両端の平均
  const val = kind.map((k, i) => {
    const a = pts[i], b = pts[(i + 1) % n];
    return k === 'h' ? (a[1] + b[1]) / 2 : k === 'v' ? (a[0] + b[0]) / 2 : null;
  });
  for (let i = 0; i < n; i++) {
    const prev = closed ? (i - 1 + segs) % segs : i - 1; // 点 i に入る辺
    const next = closed ? i % segs : i < segs ? i : -1; // 点 i から出る辺
    for (const s of [prev, next]) {
      if (s < 0 || !kind[s]) continue;
      if (kind[s] === 'h') p[i][1] = val[s];
      else p[i][0] = val[s];
    }
  }
  return p;
}

// 辺 i（点 i → 点 i+1）の長さを L にする。辺の向きは変えず、その先の点を同じだけずらす。
// 閉じた形では最後の辺（閉じる辺）がずれを受け持つ。閉じる辺そのものを入れたときは、始点の側を動かす。
export function setEdgeLength(pts, i, L, closed) {
  const n = pts.length;
  const a = pts[i], b = pts[(i + 1) % n];
  const d = sub(b, a), cur = len(d);
  if (!(cur > 0) || !(L > 0)) return pts.slice();
  const k = (L - cur) / cur;
  const mv = [d[0] * k, d[1] * k];
  const out = pts.map((q) => q.slice());
  if (closed && i === n - 1) {
    // 閉じる辺：始点を辺の向きに伸ばす（向きは保つ）
    out[0] = [a[0] + d[0] * (L / cur), a[1] + d[1] * (L / cur)];
    return out;
  }
  const last = n - 1;
  for (let j = i + 1; j <= last; j++) out[j] = [out[j][0] + mv[0], out[j][1] + mv[1]];
  return out;
}

// 辺 i を水平か垂直（近い方）にそろえる。点 i を軸に、その先の点を一緒に回す。
export function straightenEdge(pts, i, closed) {
  const n = pts.length;
  const a = pts[i], b = pts[(i + 1) % n];
  const d = sub(b, a);
  const ang = Math.atan2(d[1], d[0]);
  const target = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
  const rot = target - ang;
  if (Math.abs(rot) < 1e-9) return pts.slice();
  const c = Math.cos(rot), s = Math.sin(rot);
  const turn = (q) => { const v = sub(q, a); return [a[0] + v[0] * c - v[1] * s, a[1] + v[0] * s + v[1] * c]; };
  const out = pts.map((q) => q.slice());
  if (closed && i === n - 1) {
    out[0] = turn(b); // 閉じる辺：始点（b = 点 0）を回す
    return out;
  }
  for (let j = i + 1; j < n; j++) out[j] = turn(out[j]);
  return out;
}

// 閉じた形の、閉じる辺の今の長さ（実測を順に入れたときの「残り」の目安）
export const edgeLength = (pts, i) => dist(pts[i], pts[(i + 1) % pts.length]);
