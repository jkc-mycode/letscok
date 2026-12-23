'use client';

import type { HandLandmarker, NormalizedLandmark, PoseLandmarker } from '@mediapipe/tasks-vision';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { BULB_COLORS, makeSprites, noise, type Sprites, TAU } from '@/components/admin/christmas-tree-sprites';
import { OrnamentPanel, loadOrnaments, ornamentToCanvas } from '@/components/admin/christmas-tree-ornaments';

// 크리스마스 트리 놀이 — 공용 태블릿·노트북 카메라 앞에 선 사람(최대 4명)의 몸에 장식 줄을 감아 트리로 꾸민다
// 사람 인식은 브라우저 안에서만 돌고, 카메라 화면은 기기 밖으로 나가지 않는다

// 인식 엔진 파일은 설치된 패키지와 같은 버전이어야 한다 — package.json의 @mediapipe/tasks-vision을 올리면 같이 올린다
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
// 가벼운 모델로도 충분히 따라오고, 한 프레임을 빨리 끝내야 움직임에 바로 반응한다
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
// 손만 따로 찾는 모델 — 자세 모델은 폰을 가까이 들어 몸이 화면 밖이면 손목을 엉뚱한 곳에 둔다
const HAND_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MAX_PEOPLE = 4;
// 인식 한 번이 이보다 오래 걸리면 느린 기기로 보고 인식을 가볍게 낮춘다(최대 인원을 줄이고, 그래도 느리면 사람 윤곽을 끈다)
const SLOW_MS = 45;
const DETECT_WIDTH = 480; // 인식에 넘기는 화면 폭 — 작게 줄여야 사람 윤곽을 읽어 오는 일이 가볍다
const TURNS = 10; // 줄 하나가 몸을 감는 횟수 — 줄 여러 개를 엇갈려 감아 촘촘하게 보인다
const TILT = 0.24; // 위에서 살짝 내려다보는 것처럼 고리의 앞쪽을 아래로 내린다
const ROWS = 28; // 머리 위에서 아래까지 사람 윤곽의 폭을 재는 높이의 수

type Point = { x: number; y: number };
// 트리 한 그루의 뼈대 — 머리 위에서 엉덩이 아래까지의 축과 폭
// brow ~ face: 축에서 머리 꼭대기와 턱이 놓이는 위치(0 꼭대기 ~ 1 아래) — 그 사이는 얼굴이 보이게 줄을 성기게 감는다
// arms: 양팔의 어깨 → 팔꿈치 → 손목 → 손끝 — 줄이 손이 있는 데까지 늘어난다
type Body = { top: Point; bottom: Point; headHalf: number; shoulderHalf: number; brow: number; face: number; arms: Point[][] };
type Node = { p: Point; v: Point };
// 높이마다 잰 사람 윤곽 — 줄이 감길 고리의 중심과 반지름
type Shape = { centers: Point[]; halves: number[] };
// 인식 결과(target, goal)를 화면에 그리는 값(cur, nodes, halves)이 용수철처럼 따라간다
type Track = { cur: Body; target: Body; goal: Shape; missing: number; nodes: Node[]; halves: number[]; halfV: number[]; star: Node };
type Item = { kind: 'green' | 'red' | 'gold' | 'pearl' | 'bulb' | 'ornament'; s: number; offset: number; n: number; order: number };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: Point, b: Point, t: number): Point => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function unit(v: Point, fallback: Point): Point {
  const len = Math.hypot(v.x, v.y);
  return len < 1e-3 ? fallback : { x: v.x / len, y: v.y / len };
}
const blend = (a: Body, b: Body, t: number): Body => ({
  top: mix(a.top, b.top, t),
  bottom: mix(a.bottom, b.bottom, t),
  headHalf: lerp(a.headHalf, b.headHalf, t),
  shoulderHalf: lerp(a.shoulderHalf, b.shoulderHalf, t),
  brow: lerp(a.brow, b.brow, t),
  face: lerp(a.face, b.face, t),
  arms: b.arms.map((arm, i) => (a.arms[i]?.length === arm.length ? arm.map((p, k) => mix(a.arms[i][k], p, t)) : arm)),
});
// 인식 결과는 가만히 서 있어도 매번 조금씩 다르다 — 작은 변화는 많이 걸러 내고(잔떨림), 큰 변화는 fast만큼 바로 따라간다(움직임)
// change: 이번 인식에서 달라진 거리, size: 그 사람의 어깨 반폭(멀리 선 사람은 같은 떨림도 작게 보이므로 몸 크기에 견준다)
const settle = (change: number, size: number, fast: number) => lerp(0.15, fast, clamp((change / size - 0.08) / 0.4, 0, 1));
// 용수철 한 걸음 — stiffness가 클수록 빨리 따라가고, damping이 작을수록 오래 출렁인다
function spring(node: Node, goal: Point, stiffness: number, damping: number, dt: number) {
  node.v.x += ((goal.x - node.p.x) * stiffness * stiffness - node.v.x * 2 * damping * stiffness) * dt;
  node.v.y += ((goal.y - node.p.y) * stiffness * stiffness - node.v.y * 2 * damping * stiffness) * dt;
  node.p.x += node.v.x * dt;
  node.p.y += node.v.y * dt;
}

// 트리에 그릴 것들을 위(0)에서 아래(1) 순서로 미리 늘어놓는다 — 아래 줄이 윗줄을 덮어 층이 진 것처럼 보인다
// 전구와 장식은 줄에 묻히지 않게 줄을 다 그린 뒤에 얹는다
const ITEMS: Item[] = (() => {
  const items: Item[] = [];
  const add = (kind: Item['kind'], s: number, offset: number, n: number, bias = 0) =>
    items.push({ kind, s, offset, n, order: s + bias });
  const count = TURNS * 64;
  for (let i = 0; i <= count; i++) {
    const s = i / count;
    add('green', s, 0, i);
    // 둘째 초록 줄은 첫 줄의 반 바퀴 뒤를 따라 감는다(맨 꼭대기는 좁아서 한 줄만)
    if (s > 0.06) add('green', s, Math.PI, i + 7);
    if (s > 0.3 && s < 0.47) add('red', s, Math.PI / 2, i);
    if (s > 0.62 && s < 0.8) add('gold', s, Math.PI / 2, i);
    if (i % 8 === 4) add('bulb', s, 0, i >> 3, 10);
  }
  const pearls = TURNS * 60;
  for (let i = 0; i <= pearls; i++) add('pearl', i / pearls, Math.PI * 1.5, i, 0.001);
  for (let i = 0; i < 34; i++) add('ornament', 0.14 + (i / 33) * 0.84, noise(i + 50) * TAU, i, 20);
  return items.sort((a, b) => a.order - b.order);
})();

// 관절 좌표(영상 기준 0~1)를 화면 좌표로 바꿔 트리 뼈대를 만든다 — 어깨가 안 보이면 꾸미지 않는다
// hands: 이 사람의 손(손목, 가운뎃손가락 뿌리, 가운뎃손가락 끝)
function toBody(lm: NormalizedLandmark[], place: (p: NormalizedLandmark) => Point, hands: Point[][]): Body | null {
  // 손이 어깨 앞을 지나거나 영상이 번지면 어깨의 "보이는 정도"가 잠깐 떨어진다 — 기준이 높으면 그때마다 트리가 통째로 꺼진다
  if ((lm[11].visibility ?? 0) < 0.1 || (lm[12].visibility ?? 0) < 0.1) return null;
  const [nose, leftEar, rightEar, ls, rs, lh, rh] = [0, 7, 8, 11, 12, 23, 24].map((i) => place(lm[i]));
  const shoulderMid = mix(ls, rs, 0.5);
  const hipMid = mix(lh, rh, 0.5);
  const torso = { x: hipMid.x - shoulderMid.x, y: hipMid.y - shoulderMid.y };
  // 옆으로 서면 어깨 폭이 거의 0이 된다 — 그때는 몸통 길이로 폭을 잡아 트리가 가늘어지지 않게 한다
  const shoulderW = Math.max(distance(ls, rs), Math.hypot(torso.x, torso.y) * 0.55);
  if (shoulderW < 24) return null;
  const headW = Math.max(distance(leftEar, rightEar), shoulderW * 0.4);
  // 코는 옆을 보면 머리 중심에서 벗어난다 — 두 귀의 가운데를 머리 중심으로 쓴다
  const head = mix(mix(leftEar, rightEar, 0.5), nose, 0.25);
  const up = unit({ x: head.x - shoulderMid.x, y: head.y - shoulderMid.y }, { x: 0, y: -1 });
  const down = unit(torso, { x: -up.x, y: -up.y });
  // 엉덩이가 화면 밖이면 추정값이 튄다 — 몸통 길이를 어깨 폭 기준으로 묶어 둔다
  const length = clamp(Math.hypot(torso.x, torso.y), shoulderW, shoulderW * 2) * 1.2;
  const top = { x: head.x + up.x * headW * 1.25, y: head.y + up.y * headW * 1.25 };
  const bottom = { x: shoulderMid.x + down.x * length, y: shoulderMid.y + down.y * length };
  // 관절마다 따로 본다 — 폰을 가까이 들면 팔꿈치는 화면 밖이라 안 보이고 손만 보이는데, 그때도 손까지 줄을 늘여야 한다
  // 기준(0.15)은 낮게 잡는다: 손이 빠르게 움직이면 영상이 번져 모델이 "보이는 정도"를 낮게 매긴다
  const arms = [
    [11, 13, 15, 19],
    [12, 14, 16, 20],
  ].map(([shoulder, ...rest]) => [place(lm[shoulder]), ...rest.filter((i) => (lm[i].visibility ?? 0) >= 0.15).map((i) => place(lm[i]))]);
  // 손 모델이 찾은 손이 있으면 자세 모델의 손목 대신 쓴다. 두 손이면 어깨까지의 거리 합이 짧게 짝짓고, 한 손이면 가까운 어깨에 붙인다
  const [first, second] = hands;
  const swap = second
    ? distance(first[0], ls) + distance(second[0], rs) > distance(first[0], rs) + distance(second[0], ls)
    : Boolean(first) && distance(first[0], rs) < distance(first[0], ls);
  hands.slice(0, 2).forEach((hand, k) => {
    const side = swap ? 1 - k : k;
    const elbow = lm[side === 0 ? 13 : 14];
    arms[side] = [side === 0 ? ls : rs, ...((elbow.visibility ?? 0) >= 0.5 ? [place(elbow)] : []), ...hand];
  });
  // 손을 머리 위로 들면 트리 꼭대기도 손 위까지 따라 올라간다
  const crown = top.y;
  top.y = Math.min(top.y, ...arms.flat().map((p) => p.y - headW * 0.4));
  const whole = distance(top, bottom);
  const [brow, face] = [crown, crown + headW * 2].map((y) => clamp((y - top.y) / whole, 0, 0.85));
  return { top, bottom, headHalf: headW / 2, shoulderHalf: shoulderW / 2, brow, face, arms };
}

// 사람 윤곽(mask)에서 높이마다 몸의 왼쪽 끝과 오른쪽 끝을 찾아, 줄이 감길 고리의 중심과 반지름을 만든다
// 윤곽을 못 읽은 높이(머리 위, 화면 밖)는 관절 위치로 어림한 원뿔 모양으로 메운다
function toShape(
  body: Body,
  mask: { data: Float32Array; width: number; height: number } | null,
  toMask: (p: Point) => Point,
  fromMaskX: (x: number) => number,
): Shape {
  const { top, bottom, headHalf, shoulderHalf, arms } = body;
  // 팔을 따라 촘촘히 찍은 점들 — 그 높이를 지나는 점까지 고리를 넓힌다
  const armPoints = arms.flatMap((arm) => arm.slice(1).flatMap((p, k) => [0.2, 0.4, 0.6, 0.8, 1].map((t) => mix(arm[k], p, t))));
  const rowGap = (distance(top, bottom) / (ROWS - 1)) * 1.3;
  const centers: Point[] = [];
  const halves: number[] = [];
  const seen: boolean[] = [];
  for (let k = 0; k < ROWS; k++) {
    const s = k / (ROWS - 1);
    const axis = mix(top, bottom, s);
    let center = axis.x;
    let half = s < 0.25 ? lerp(headHalf * 0.3, shoulderHalf * 1.05, s / 0.25) : shoulderHalf * lerp(1.05, 1.5, (s - 0.25) / 0.75);
    let hit = false;
    if (mask) {
      const at = toMask(axis);
      const row = Math.round(at.y);
      if (row >= 0 && row < mask.height) {
        const inside = (x: number) => mask.data[row * mask.width + x] > 0.5;
        const start = clamp(Math.round(at.x), 0, mask.width - 1);
        // 팔을 벌려도 고리가 한없이 넓어지지 않게 축에서 잴 수 있는 거리를 묶어 둔다
        const reach = Math.ceil(Math.abs(toMask({ x: axis.x + shoulderHalf * 2.4, y: axis.y }).x - at.x));
        let seed = start;
        for (let d = 1; !inside(seed) && d <= reach / 2; d++) {
          if (start - d >= 0 && inside(start - d)) seed = start - d;
          else if (start + d < mask.width && inside(start + d)) seed = start + d;
        }
        if (inside(seed)) {
          let left = seed;
          let right = seed;
          while (left > 0 && inside(left - 1) && start - left < reach) left--;
          while (right < mask.width - 1 && inside(right + 1) && right - start < reach) right++;
          const x1 = fromMaskX(left);
          const x2 = fromMaskX(right + 1);
          center = (x1 + x2) / 2;
          half = Math.abs(x1 - x2) / 2;
          hit = true;
        }
      }
    }
    // 손과 팔이 이 높이에 있으면 거기까지 쭉 늘인다(왼쪽과 오른쪽을 따로 늘여 한쪽 팔만 뻗어도 따라간다)
    let left = center - half;
    let right = center + half;
    for (const p of armPoints) {
      if (Math.abs(p.y - axis.y) > rowGap) continue;
      left = Math.min(left, p.x - shoulderHalf * 0.3);
      right = Math.max(right, p.x + shoulderHalf * 0.3);
    }
    centers.push({ x: (left + right) / 2, y: axis.y });
    halves.push((right - left) / 2);
    seen.push(hit);
  }
  // 화면 아래로 잘려 윤곽이 끊긴 높이는 마지막으로 읽은 폭에서 이어 간다
  const last = seen.lastIndexOf(true);
  for (let k = last + 1; last >= 0 && k < ROWS; k++) {
    centers[k].x = centers[last].x;
    halves[k] = Math.max(halves[k], halves[last]);
  }
  // 줄은 몸 바로 바깥에 감기고 아래로 갈수록 조금 퍼진다. 이웃 높이와 섞어 울퉁불퉁함을 고른다
  const pad = (distance(top, bottom) / (TURNS * 2)) * 0.4;
  const widened = halves.map((half, k) => (half * 1.08 + pad) * lerp(1, 1.2, k / (ROWS - 1)));
  const smooth = <T,>(list: T[], pick: (v: T) => number, put: (v: T, n: number) => T) =>
    list.map((v, k) => put(v, (pick(list[Math.max(k - 1, 0)]) + pick(v) * 2 + pick(list[Math.min(k + 1, ROWS - 1)])) / 4));
  return {
    centers: smooth(centers, (c) => c.x, (c, x) => ({ x, y: c.y })),
    halves: smooth(widened, (h) => h, (_, h) => h),
  };
}

// pass: 'back'은 몸 뒤로 돌아간 줄(사람을 덧그리기 전에 그려 사람에게 가려진다), 'front'는 몸 앞의 줄과 장식
function drawTree(ctx: CanvasRenderingContext2D, sprites: Sprites, custom: HTMLCanvasElement[], track: Track, time: number, lit: boolean, dpr: number, pass: 'back' | 'front') {
  const { top, bottom, headHalf, shoulderHalf, brow, face } = track.cur;
  const { nodes, halves } = track;
  const length = distance(top, bottom);
  const omega = TURNS * TAU;
  const phase = time * 0.35; // 줄이 천천히 돌면서 몸을 감는다
  // 줄 사이 간격에 맞춘 굵기 — 줄끼리 살짝 겹쳐 빈틈이 거의 없다
  const thick = (length / (TURNS * 2)) * 0.62;
  // stretch: 줄 토막을 줄 방향으로 늘여 토막 사이에 빈틈이 생기지 않게 한다
  const stamp = (image: HTMLCanvasElement, x: number, y: number, size: number, rotation = 0, stretch = 1) => {
    const cos = Math.cos(rotation) * dpr;
    const sin = Math.sin(rotation) * dpr;
    ctx.setTransform(cos, sin, -sin, cos, x * dpr, y * dpr);
    ctx.drawImage(image, (-size * stretch) / 2, -size / 2, size * stretch, size);
  };

  for (const item of ITEMS) {
    const angle = item.s * omega + phase + item.offset;
    // depth > 0 이면 몸 앞쪽, depth < 0 이면 몸 뒤쪽
    const depth = Math.cos(angle);
    if (pass === 'front' ? depth < -0.08 : depth > 0.08 || item.kind === 'bulb' || item.kind === 'ornament' || item.kind === 'pearl') continue;
    // 얼굴 높이에서는 초록 줄 두 가닥만 가늘게 감아 얼굴이 줄 사이로 보이게 한다(구슬 줄은 뺀다)
    const onFace = item.s < face && item.s >= brow - 0.02;
    if (onFace && item.kind === 'pearl') continue;
    // 그 높이의 윤곽(위아래 두 높이 사이를 잇는다) — 마디가 늦게 따라오면 트리가 휘고 늘어난다
    const f = item.s * (ROWS - 1);
    const i = Math.min(Math.floor(f), ROWS - 2);
    const a = nodes[i];
    const b = nodes[i + 1];
    const half = lerp(halves[i], halves[i + 1], f - i);
    const x = lerp(a.p.x, b.p.x, f - i) + Math.sin(angle) * half;
    const y = lerp(a.p.y, b.p.y, f - i) + depth * half * TILT;
    const size = thick * (onFace ? 0.6 : 1);
    if (item.kind === 'pearl') {
      if (depth > 0) stamp(sprites.pearl, x, y, size * 0.42);
    } else if (item.kind === 'bulb') {
      if (depth < 0) continue;
      const color = item.n % BULB_COLORS.length;
      if (lit) {
        const twinkle = 0.6 + 0.4 * Math.sin(time * 3 + item.n * 1.7);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = twinkle;
        stamp(sprites.glows[color], x, y, size * 4.2);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
      stamp(sprites.bulbs[color], x, y, size * 0.9);
    } else if (item.kind === 'ornament') {
      if (depth < 0.15) continue;
      // 넣은 장식이 있으면 장식 둘 중 하나는 그것으로 단다(잘 보이게 조금 크게)
      const mine = custom.length > 0 && item.n % 2 === 0 ? custom[(item.n >> 1) % custom.length] : null;
      const r = thick * (onFace ? 0.9 : 1.2 + noise(item.n) * 0.9) * (0.8 + 0.2 * depth) * (mine ? 1.35 : 1);
      // 매달린 장식은 트리가 움직이는 반대쪽으로 늦게 딸려 오며 흔들린다
      const vx = lerp(a.v.x, b.v.x, f - i);
      const sway = clamp(-vx / (shoulderHalf * 10), -0.7, 0.7) + Math.sin(time * 1.5 + item.n) * 0.1;
      const image = mine ?? sprites.ornaments[(noise(item.n + 9) * sprites.ornaments.length) | 0];
      stamp(image, x - vx * 0.035, y + r * 0.8, r * 2.2, sway);
    } else {
      // 줄이 뻗는 방향으로 토막을 눕힌다. 가장자리와 뒤쪽은 어둡게 해 둥근 느낌을 낸다
      const rotation = Math.atan2(length - Math.sin(angle) * omega * half * TILT, depth * omega * half);
      const dark = lit || depth < 0.35;
      const set = sprites[`${item.kind}${dark ? 'Dark' : ''}` as 'green' | 'greenDark'];
      const width = size * (item.kind === 'green' ? 3 : 1.9);
      // 고리가 넓어지면 토막 사이가 벌어진다 — 벌어진 만큼 토막을 늘여 줄이 끊기지 않고 쭉 늘어나 보이게 한다
      const stretch = clamp(((TAU * half) / 64) * 1.2 / (width * 0.46), 1.45, 7);
      stamp(set[item.n % set.length], x, y, width, rotation + (item.n % 2 ? Math.PI : 0), stretch);
    }
  }
  if (pass === 'front') {
    const starSize = clamp(headHalf * 1.4, 30, 140) * (1 + 0.04 * Math.sin(time * 2.4));
    const starX = track.star.p.x;
    const starY = track.star.p.y - starSize * 0.25;
    if (lit) {
      ctx.globalCompositeOperation = 'lighter';
      stamp(sprites.glows[1], starX, starY, starSize * 2.6);
      ctx.globalCompositeOperation = 'source-over';
    }
    stamp(sprites.star, starX, starY, starSize, clamp(track.star.v.x / (headHalf * 12), -0.6, 0.6));
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function ChristmasTree() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lightsRef = useRef(false); // 그리기 루프가 매 프레임 읽는다 — state로 두면 루프를 다시 만들어야 한다
  const [lightsOn, setLightsOn] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [people, setPeople] = useState(0);
  // 주소 끝에 ?debug 를 붙이거나 위쪽 문구를 빠르게 세 번 누르면 인식 시간과 설정을 화면에 보여 준다(설치된 앱에는 주소창이 없다)
  const [debug, setDebug] = useState('');
  const debugRef = useRef(false);
  const taps = useRef({ count: 0, at: 0 });
  const [canFullscreen, setCanFullscreen] = useState(false);
  // 사진을 넣어 만든 장식 — 그리기 루프는 캔버스로 바꿔 둔 customRef를 읽는다
  const [ornaments, setOrnaments] = useState<string[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  const customRef = useRef<HTMLCanvasElement[]>([]);

  useEffect(() => setOrnaments(loadOrnaments()), []);
  useEffect(() => {
    let stale = false;
    void Promise.all(ornaments.map(ornamentToCanvas)).then((list) => {
      if (!stale) customRef.current = list.filter((canvas) => canvas !== null);
    });
    return () => {
      stale = true;
    };
  }, [ornaments]);

  useEffect(() => {
    setCanFullscreen(Boolean(document.documentElement.requestFullscreen));
    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let landmarker: PoseLandmarker | null = null;
    let handLandmarker: HandLandmarker | null = null;
    let delegate = 'GPU';
    let wakeLock: WakeLockSentinel | null = null;
    const fail = (message: string) => {
      if (cancelled) return;
      setError(message);
      setStatus('error');
    };

    const start = async () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!video || !canvas || !ctx) return;
      if (!navigator.mediaDevices?.getUserMedia) return fail('이 브라우저에서는 카메라를 쓸 수 없어요.');
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (e) {
        const name = e instanceof DOMException ? e.name : '';
        if (name === 'NotAllowedError') return fail('카메라 권한이 꺼져 있어요. 브라우저 주소창에서 카메라를 허용해 주세요.');
        if (name === 'NotFoundError') return fail('이 기기에서 카메라를 찾지 못했어요.');
        return fail('카메라를 켜지 못했어요. 다른 앱이 카메라를 쓰고 있는지 확인해 주세요.');
      }
      if (cancelled) return stream.getTracks().forEach((track) => track.stop());
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      try {
        const { FilesetResolver, PoseLandmarker: Landmarker, HandLandmarker: Hands } = await import('@mediapipe/tasks-vision');
        const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
        const create = (delegate: 'GPU' | 'CPU') =>
          Landmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate },
            runningMode: 'VIDEO',
            numPoses: MAX_PEOPLE,
            outputSegmentationMasks: true,
            // 이미 찾은 사람은 흐릿해져도 쉽게 놓치지 않게 낮추고, 새로 찾는 기준은 그대로 둔다(낮추면 얼굴을 가린 손을 사람으로 잘못 찾는다)
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.3,
            minTrackingConfidence: 0.3,
          });
        // 그래픽 가속이 안 되는 기기는 CPU로 돌린다(느리지만 동작한다)
        // 주소에 ?cpu 를 붙이면 그래픽 가속 없이 돌린다 — 그래픽 가속의 인식 결과가 이상한 기기인지 비교해 볼 때 쓴다
        const forceCpu = new URLSearchParams(window.location.search).has('cpu');
        landmarker = await (forceCpu ? Promise.reject() : create('GPU')).catch(() => {
          delegate = 'CPU';
          return create('CPU');
        });
        // 손 모델은 화면을 먼저 띄운 뒤에 받는다 — 못 받아도 트리는 자세 모델만으로 그대로 돈다
        // 그래픽 가속으로 돌리면 일부 안드로이드 폰에서 손을 하나도 못 찾는다(오류 없이 빈 결과) — 느려도 CPU로 고정한다
        void Hands.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: MAX_PEOPLE,
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.4,
          minTrackingConfidence: 0.4,
        })
          .then((made) => (cancelled ? made.close() : (handLandmarker = made)))
          .catch(() => undefined);
      } catch {
        return fail('사람 인식 파일을 받지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요.');
      }
      if (cancelled) return landmarker.close();
      setStatus('ready');
      // 세워 두고 쓰는 화면이라 기기가 잠들지 않게 한다(지원하지 않는 브라우저는 그냥 넘어간다)
      wakeLock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;

      const sprites = makeSprites();
      const snow = Array.from({ length: 70 }, (_, i) => ({
        x: noise(i + 1),
        y: noise(i + 101),
        r: 1 + noise(i + 201) * 2.4,
        speed: 0.03 + noise(i + 301) * 0.06,
      }));
      // small: 인식에 넘길 작은 화면, maskCanvas: 사람 윤곽, person: 윤곽 모양으로 오려 낸 사람
      const [small, maskCanvas, person] = [0, 1, 2].map(() => document.createElement('canvas'));
      const smallCtx = small.getContext('2d');
      const maskCtx = maskCanvas.getContext('2d');
      const personCtx = person.getContext('2d');
      if (!smallCtx || !maskCtx || !personCtx) return fail('이 브라우저에서는 화면을 그릴 수 없어요.');
      let maskImage: ImageData | null = null;
      let hasMask = false;
      let tracks: Track[] = [];
      let lastVideoTime = -1;
      let lastCount = -1;
      // 인식 품질 — 느린 기기에서는 한 단계씩 낮추고 다시 올리지 않는다(오르내리면 트리가 깜빡인다)
      const query = new URLSearchParams(window.location.search);
      if (query.has('debug')) debugRef.current = true;
      const slowMs = Number(query.get('slow')) || SLOW_MS;
      let quality = { poses: MAX_PEOPLE, masks: true };
      let switching = false;
      let detectMs = 0;
      let detections = 0;
      let [shown, frames, detected] = [performance.now(), 0, 0];
      let joints = '';
      // 수치를 켰을 때 화면에 찍는 관절(코, 귀, 어깨, 팔꿈치, 손목, 손끝, 엉덩이) — 모델이 내놓은 위치 그대로
      let dots: { p: Point; seen: number }[] = [];
      let handDots: Point[] = [];
      // 손 모델은 인식 시간을 두 배로 늘린다 — 자세 모델이 손목을 자신 없어 할 때부터 2초 동안만 돌린다
      let handUntil = 0;
      let handMs = 0;
      let heldHands: Point[][] = [];
      let sparseHands = false;
      let previous = performance.now();

      const render = (now: number) => {
        frame = requestAnimationFrame(render);
        const dt = Math.min(0.1, (now - previous) / 1000);
        previous = now;
        frames++;
        if (debugRef.current && now - shown > 1000) {
          const per = 1000 / (now - shown);
          setDebug(
            `인식 ${detectMs.toFixed(0)}ms · 인식 ${(detected * per).toFixed(0)}회/초 · 화면 ${(frames * per).toFixed(0)}장/초 · 최대 ${quality.poses}명 · 윤곽 ${quality.masks ? '켬' : '끔'} · 영상 ${video.videoWidth}x${video.videoHeight} · 사람 ${tracks.length} · 손 ${!handLandmarker ? '없음' : performance.now() < handUntil ? `${handDots.length / 3}(${handMs.toFixed(0)}ms${sparseHands ? ' 1/4' : ''})` : '쉼'} · 어깨/손목 ${joints} · ${delegate}`,
          );
          [shown, frames, detected] = [now, 0, 0];
        }
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const cw = canvas.clientWidth;
        const ch = canvas.clientHeight;
        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
          canvas.width = Math.round(cw * dpr);
          canvas.height = Math.round(ch * dpr);
        }
        if (!video.videoWidth || !cw || !ch) return;
        // 영상은 화면을 꽉 채우고 거울처럼 좌우를 뒤집는다
        const scale = Math.max(cw / video.videoWidth, ch / video.videoHeight);
        const dw = video.videoWidth * scale;
        const dh = video.videoHeight * scale;
        const ox = (cw - dw) / 2;
        const oy = (ch - dh) / 2;
        const place = (p: { x: number; y: number }): Point => ({ x: cw - (ox + p.x * dw), y: oy + p.y * dh });

        if (landmarker && !switching && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          const began = performance.now();
          small.width = DETECT_WIDTH;
          small.height = Math.round((DETECT_WIDTH * video.videoHeight) / video.videoWidth);
          smallCtx.drawImage(video, 0, 0, small.width, small.height);
          const result = landmarker.detectForVideo(small, now);
          // 떨어져 서면 자세 모델의 손목이 정확하다(0.9 이상). 가까이 들거나 손이 번지면 값이 떨어지고, 그때 손 모델이 필요하다
          if (result.landmarks.some((lm) => Math.min(lm[15].visibility ?? 0, lm[16].visibility ?? 0) < 0.85)) handUntil = now + 2000;
          const handBegan = performance.now();
          // 느린 기기에서는 손을 네 번에 한 번만 찾고, 건너뛴 번에는 직전에 찾은 손을 그대로 쓴다
          // 한 번 느리다고 본 기기는 계속 그렇게 둔다 — 덜 찾아서 빨라진 것을 보고 되돌리면 빨라졌다 느려졌다를 되풀이한다
          if (now < handUntil && detectMs > slowMs) sparseHands = true;
          const handModel = now < handUntil && !(sparseHands && detections % 4) ? handLandmarker : null;
          if (handModel) heldHands = handModel.detectForVideo(small, now).landmarks.map((hand) => [0, 9, 12].map((i) => place(hand[i])));
          const hands = now < handUntil ? heldHands : [];
          if (handModel) handMs = lerp(handMs, performance.now() - handBegan, 0.1);
          handDots = hands.flat();
          // 손은 어깨 가운데가 가장 가까운 사람의 것으로 본다
          const mids = result.landmarks.map((lm) => mix(place(lm[11]), place(lm[12]), 0.5));
          const owner = hands.map((hand) => mids.reduce((best, mid, i) => (distance(hand[0], mid) < distance(hand[0], mids[best]) ? i : best), 0));
          const found: { body: Body; shape: Shape }[] = [];
          hasMask = false;
          result.landmarks.forEach((lm, index) => {
            if (index === 0) {
              joints = [11, 12, 15, 16].map((i) => (lm[i].visibility ?? 0).toFixed(2)).join(' ');
              if (debugRef.current) dots = [0, 7, 8, 11, 12, 13, 14, 15, 16, 19, 20, 23, 24].map((i) => ({ p: place(lm[i]), seen: lm[i].visibility ?? 0 }));
            }
            const body = toBody(lm, place, hands.filter((_, k) => owner[k] === index));
            const mask = result.segmentationMasks?.[index];
            if (body && mask) {
              const data = mask.getAsFloat32Array();
              const { width, height } = mask;
              if (!maskImage || maskImage.width !== width || maskImage.height !== height) maskImage = new ImageData(width, height);
              if (!hasMask) maskImage.data.fill(0);
              hasMask = true;
              // 여러 사람의 윤곽을 한 장에 모은다 — 테두리는 흐리게 해 오려 낸 자국이 덜 보이게 한다
              const pixels = maskImage.data;
              for (let k = 0; k < data.length; k++) {
                const alpha = (data[k] - 0.35) * 850;
                if (alpha > pixels[k * 4 + 3]) pixels[k * 4 + 3] = alpha;
              }
              const toMask = (p: Point): Point => ({ x: ((cw - p.x - ox) / dw) * width, y: ((p.y - oy) / dh) * height });
              found.push({ body, shape: toShape(body, { data, width, height }, toMask, (x) => place({ x: x / width, y: 0 }).x) });
            } else if (body) found.push({ body, shape: toShape(body, null, (p) => p, (x) => x) });
            mask?.close();
          });
          if (hasMask && maskImage) {
            maskCanvas.width = maskImage.width;
            maskCanvas.height = maskImage.height;
            maskCtx.putImageData(maskImage, 0, 0);
          }
          // 가장 가까운 이전 사람과 짝지어 이어 간다 — 인식 순서가 프레임마다 바뀌어도 트리가 서로 바뀌지 않는다
          // 인식이 느린 기기는 인식 결과가 이미 늦게 온다 — 이전 값과 덜 섞어 바로 따라가게 한다
          const follow = lerp(0.65, 1, clamp((detectMs - 25) / 40, 0, 1));
          const free = new Set(tracks);
          const next: Track[] = [];
          for (const { body, shape } of found) {
            let match: Track | null = null;
            for (const track of free) {
              const gap = distance(track.target.top, body.top);
              if (gap < body.shoulderHalf * 4 && (!match || gap < distance(match.target.top, body.top))) match = track;
            }
            if (match) {
              free.delete(match);
              // 윤곽은 프레임마다 조금씩 흔들린다 — 이전 값과 섞어 떨림을 줄인다
              const size = body.shoulderHalf;
              const goal = {
                centers: shape.centers.map((c, k) => mix(match.goal.centers[k], c, settle(distance(match.goal.centers[k], c), size, follow))),
                halves: shape.halves.map((h, k) => lerp(match.goal.halves[k], h, settle(Math.abs(h - match.goal.halves[k]), size, follow))),
              };
              const shift = Math.max(distance(match.target.top, body.top), distance(match.target.bottom, body.bottom));
              next.push({ ...match, target: blend(match.target, body, settle(shift, size, 1)), goal, missing: 0 });
            } else
              next.push({
                cur: body,
                target: body,
                goal: shape,
                missing: 0,
                nodes: shape.centers.map((c) => ({ p: { ...c }, v: { x: 0, y: 0 } })),
                halves: [...shape.halves],
                halfV: shape.halves.map(() => 0),
                star: { p: { ...body.top }, v: { x: 0, y: 0 } },
              });
          }
          // 한두 프레임 놓쳐도 트리가 깜빡이지 않게 잠깐 그대로 둔다
          // missing: 처음 놓친 시각 — 인식이 느린 기기도 같은 시간(1.5초)만큼 기다리도록 횟수가 아니라 시간으로 센다
          for (const track of free) if (now - (track.missing || now) < 1500) next.push({ ...track, missing: track.missing || now });
          tracks = next.sort((a, b) => a.cur.top.y - b.cur.top.y); // 뒤(위쪽)에 선 사람부터 그린다
          if (tracks.length !== lastCount) {
            lastCount = tracks.length;
            setPeople(tracks.length);
          }
          // 처음 몇 번은 준비하느라 느리므로 빼고, 그 뒤의 인식 시간을 평균 낸다
          const took = performance.now() - began;
          detections++;
          detected++;
          if (detections > 10) detectMs = detectMs ? lerp(detectMs, took, 0.1) : took;
          if (detections > 40 && detectMs > slowMs) {
            // 지금 서 있는 사람 수까지만 인원을 줄이고, 더 줄일 인원이 없으면 윤곽을 끈다
            const need = Math.max(1, found.length);
            const next =
              quality.poses > Math.max(2, need)
                ? { ...quality, poses: Math.max(2, need) }
                : quality.poses > need
                  ? { ...quality, poses: need }
                  : quality.masks
                    ? { ...quality, masks: false }
                    : null;
            if (next) {
              quality = next;
              switching = true;
              [detections, detectMs] = [0, 0];
              void landmarker
                .setOptions({ numPoses: next.poses, outputSegmentationMasks: next.masks })
                .then(() => handLandmarker?.setOptions({ numHands: Math.min(MAX_PEOPLE, next.poses * 2) }))
                .catch(() => undefined)
                .finally(() => (switching = false));
            }
          }
        }

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.save();
        ctx.translate(cw, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(video, ox, oy, dw, dh);
        ctx.restore();
        const lit = lightsRef.current;
        const shade = 'rgba(4, 10, 8, 0.74)';
        if (lit) {
          ctx.fillStyle = shade;
          ctx.fillRect(0, 0, cw, ch);
        }
        const time = now / 1000;
        for (const track of tracks) {
          const moved = distance(track.cur.top, track.target.top) / (track.target.shoulderHalf * 2);
          const cur = (track.cur = blend(track.cur, track.target, 1 - Math.exp(-dt * lerp(14, 40, clamp(moved * 4, 0, 1)))));
          // 용수철은 걸음이 크면 튀므로 한 프레임을 잘게 나눠 계산한다
          // 느린 기기에서는 출렁임을 줄이고 빨리 따라간다(늦은 인식에 용수철의 늦음이 겹치면 손을 못 따라간다)
          const boost = lerp(1, 2.2, clamp((detectMs - 25) / 40, 0, 1));
          const steps = Math.ceil(dt / 0.006);
          for (let step = 0; step < steps; step++) {
            const h = dt / steps;
            // 머리 쪽은 단단하게, 아래로 갈수록 무르게 — 아래쪽이 늦게 따라오며 또잉또잉 출렁인다
            track.nodes.forEach((node, k) => {
              const s = k / (ROWS - 1);
              spring(node, track.goal.centers[k], lerp(32, 17, s) * boost, Math.min(1, lerp(0.62, 0.34, s) * boost), h);
              const stiff = 18 * boost;
              track.halfV[k] += ((track.goal.halves[k] - track.halves[k]) * stiff * stiff - track.halfV[k] * 2 * Math.min(1, 0.45 * boost) * stiff) * h;
              track.halves[k] += track.halfV[k] * h;
            });
            spring(track.star, cur.top, 22, 0.2, h);
          }
          // 윤곽이 꺼져 있으면 몸 뒤로 돌아간 줄을 가려 줄 수 없다 — 그리면 얼굴과 몸을 덮으므로 뒤쪽 줄은 그리지 않는다
          if (hasMask) drawTree(ctx, sprites, customRef.current, track, time, lit, dpr, 'back');
        }
        // 몸 뒤로 돌아간 줄 위에 사람만 다시 그린다 — 줄이 몸을 실제로 감은 것처럼 보인다
        if (hasMask) {
          person.width = Math.round(cw);
          person.height = Math.round(ch);
          personCtx.save();
          personCtx.translate(cw, 0);
          personCtx.scale(-1, 1);
          personCtx.drawImage(maskCanvas, ox, oy, dw, dh);
          personCtx.globalCompositeOperation = 'source-in';
          personCtx.drawImage(video, ox, oy, dw, dh);
          personCtx.restore();
          if (lit) {
            personCtx.globalCompositeOperation = 'source-atop';
            personCtx.fillStyle = shade;
            personCtx.fillRect(0, 0, cw, ch);
          }
          ctx.drawImage(person, 0, 0, cw, ch);
        }
        for (const track of tracks) drawTree(ctx, sprites, customRef.current, track, time, lit, dpr, 'front');
        // 초록: 잘 보임, 노랑: 흐릿하지만 씀, 빨강: 안 보여서 안 씀
        if (debugRef.current)
          for (const dot of dots) {
            ctx.fillStyle = dot.seen >= 0.5 ? '#39ff14' : dot.seen >= 0.15 ? '#ffe600' : '#ff2d2d';
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(dot.p.x, dot.p.y, 7, 0, TAU);
            ctx.fill();
            ctx.stroke();
          }
        // 하늘색: 손 모델이 찾은 손
        if (debugRef.current)
          for (const p of handDots) {
            ctx.fillStyle = '#00e5ff';
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 7, 0, TAU);
            ctx.fill();
            ctx.stroke();
          }
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        for (const flake of snow) {
          flake.y += flake.speed * dt;
          if (flake.y > 1.02) flake.y = -0.02;
          const x = (flake.x + Math.sin(time * 0.6 + flake.r * 9) * 0.012) * cw;
          ctx.beginPath();
          ctx.arc(x, flake.y * ch, flake.r, 0, TAU);
          ctx.fill();
        }
      };
      frame = requestAnimationFrame(render);
    };
    void start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      landmarker?.close();
      handLandmarker?.close();
      void wakeLock?.release().catch(() => undefined);
    };
  }, []);

  const tapTitle = () => {
    const now = performance.now();
    taps.current = { count: now - taps.current.at < 600 ? taps.current.count + 1 : 1, at: now };
    if (taps.current.count < 3) return;
    taps.current.count = 0;
    debugRef.current = !debugRef.current;
    if (!debugRef.current) setDebug('');
  };
  const toggleLights = () => {
    lightsRef.current = !lightsRef.current;
    setLightsOn(lightsRef.current);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  };
  const chip = 'rounded-full bg-black/55 px-4 py-2 text-body-sm font-bold text-white backdrop-blur transition-opacity hover:opacity-80';

  return (
    <main className="fixed inset-0 overflow-hidden bg-black">
      {/* 영상은 인식과 그리기의 재료로만 쓰고, 보이는 화면은 캔버스다 */}
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas ref={canvasRef} className="h-full w-full" />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center gap-0.5 p-4 text-white">
        <span onClick={tapTitle} className="pointer-events-auto font-mono text-caption tracking-[0.4em] opacity-80">
          MERRY CHRISTMAS
        </span>
        <span className="text-heading font-bold">렛츠콕 🏸</span>
      </div>
      {/* 설치된 관제판 앱에는 브라우저 뒤로가기가 없다 — 이 링크로 운영 화면에 돌아간다 */}
      <Link href="/admin" className={`absolute left-4 top-4 ${chip}`}>
        ← 운영 화면
      </Link>
      {debug && (
        <p className="pointer-events-none absolute inset-x-2 top-20 rounded-lg bg-black/80 px-3 py-2 text-center font-mono text-body-sm font-bold leading-relaxed text-white">
          {debug}
        </p>
      )}
      {status !== 'ready' && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <p className="max-w-sm rounded-2xl bg-black/70 px-5 py-4 text-center text-body text-white">
            {status === 'loading' ? '카메라와 사람 인식을 준비하고 있어요…' : error}
          </p>
        </div>
      )}
      {status === 'ready' && people === 0 && (
        <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-heading font-bold text-white drop-shadow">
          카메라 앞에 서면 트리가 돼요 🎄 (최대 {MAX_PEOPLE}명)
        </p>
      )}
      {status === 'ready' && (
        <div className="absolute inset-x-0 bottom-6 flex justify-center gap-3">
          <button type="button" onClick={toggleLights} className={chip}>
            {lightsOn ? '전구 끄기' : '전구 켜기 💡'}
          </button>
          <button type="button" onClick={() => setPanelOpen((open) => !open)} className={chip}>
            장식 넣기 🖼️
          </button>
          {canFullscreen && (
            <button type="button" onClick={toggleFullscreen} className={chip}>
              전체 화면
            </button>
          )}
        </div>
      )}
      {status === 'ready' && panelOpen && (
        <OrnamentPanel wasmUrl={WASM_URL} ornaments={ornaments} onChange={setOrnaments} onClose={() => setPanelOpen(false)} />
      )}
    </main>
  );
}
