import test from 'node:test';
import assert from 'node:assert/strict';
import { simplify, sketchToShape, setEdgeLength, straightenEdge, edgeLength, squareUp } from '../app/src/sketch.js';

const near = (a, b, e = 1) => Math.abs(a - b) <= e;

// 震えた手描きの四角（約 4000 × 3000、少し傾き・はみ出し）
function wobblyRect() {
  const out = [];
  const corners = [[0, 0], [4000, 60], [4040, 3000], [-30, 2960], [10, 20]];
  for (let c = 0; c + 1 < corners.length; c++) {
    const [a, b] = [corners[c], corners[c + 1]];
    for (let t = 0; t < 1; t += 0.05) out.push([a[0] + (b[0] - a[0]) * t + Math.sin(t * 40) * 25, a[1] + (b[1] - a[1]) * t + Math.cos(t * 37) * 25]);
  }
  out.push([10, 20]);
  return out;
}

test('間引き：一直線の点は両端だけ残る', () => {
  assert.equal(simplify([[0, 0], [1, 0.01], [2, 0], [3, 0]], 0.1).length, 2);
});

test('手描きの四角は、水平・垂直の四つの角に整う', () => {
  const p = sketchToShape(wobblyRect(), { closed: true, style: 'straight', tol: 120 });
  assert.equal(p.length, 4);
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4];
    assert.ok(near(a[0], b[0], 1e-6) || near(a[1], b[1], 1e-6), `辺 ${i} が水平でも垂直でもない`);
  }
});

test('曲線のままなら点を細かく残す', () => {
  const circle = Array.from({ length: 80 }, (_, i) => [Math.cos((i / 80) * Math.PI * 2) * 2000, Math.sin((i / 80) * Math.PI * 2) * 2000]);
  const p = sketchToShape(circle, { closed: true, style: 'curve', tol: 100 });
  assert.ok(p.length >= 10, String(p.length));
});

test('斜めの辺は斜めのまま', () => {
  const p = squareUp([[0, 0], [3000, 1500], [3000, 3000]], false, 8);
  assert.deepEqual(p[1], [3000, 1500]);
});

test('辺の長さを実測に：向きは保ち、先の点が同じだけずれる', () => {
  const pts = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];
  const q = setEdgeLength(pts, 0, 4500, true);
  assert.deepEqual(q[1], [4500, 0]);
  assert.deepEqual(q[2], [4500, 3000]);
  assert.deepEqual(q[0], [0, 0]);
  // 順に入れていくと、最後に閉じる辺が合う
  const r = setEdgeLength(q, 1, 2500, true);
  assert.deepEqual(r[2], [4500, 2500]);
  const s = setEdgeLength(r, 2, 4500, true);
  assert.deepEqual(s[3], [0, 2500]);
  assert.ok(near(edgeLength(s, 3), 2500));
});

test('閉じる辺を入れると始点の側が動く', () => {
  const q = setEdgeLength([[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 3, 2000, true);
  assert.ok(near(edgeLength(q, 3), 2000));
  assert.deepEqual(q[3], [0, 3000]);
});

test('辺を水平・垂直にそろえる', () => {
  const q = straightenEdge([[0, 0], [3000, 200], [3000, 2000]], 0, false);
  assert.ok(near(q[1][1], 0, 1e-6));
  assert.ok(near(q[1][0], Math.hypot(3000, 200), 1e-6));
});
