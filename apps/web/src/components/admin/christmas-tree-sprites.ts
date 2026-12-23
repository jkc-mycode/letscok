// 크리스마스 트리 화면의 그림 재료 — 반짝이 줄 토막, 장식, 별, 전구를 작은 캔버스에 미리 그려 둔다

export const TAU = Math.PI * 2;
export const BULB_COLORS = ['#ff6b57', '#ffd76e', '#6db8ff', '#ff8fab', '#ffffff'];
// 같은 번호에는 늘 같은 값이 나오는 난수 — 프레임마다 모양이 바뀌지 않게 한다
export const noise = (i: number) => {
  const v = Math.sin(i * 12.9898) * 43758.5453;
  return v - Math.floor(v);
};

function makeCanvas(size: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  if (c) draw(c);
  return canvas;
}

// 반짝이 줄 한 토막 — 가운데 선에서 위아래로 뻗는 가는 잎을 겹쳐 그린다. 이 토막을 줄을 따라 이어 붙인다
// colors는 어두운 색에서 밝은 색 순서 — 길고 어두운 잎을 먼저 깔고 짧고 밝은 잎을 위에 얹어 두께감을 낸다
const makeTinsel = (colors: string[], seed: number) =>
  makeCanvas(96, (c) => {
    c.lineCap = 'round';
    colors.forEach((color, layer) => {
      const depth = layer / Math.max(1, colors.length - 1); // 0 맨 아래 층 ~ 1 맨 위 층
      c.strokeStyle = color;
      for (let i = 0; i < 70; i++) {
        const k = seed + layer * 131 + i;
        const x = 26 + noise(k) * 44;
        const angle = (i % 2 ? 1 : -1) * (Math.PI / 2 + (noise(k * 3) - 0.5) * 1.5);
        const len = (9 + noise(k * 5) * 15) * (1.05 - depth * 0.45);
        c.lineWidth = 2.6 - depth * 1.2;
        c.beginPath();
        c.moveTo(x, 48);
        c.lineTo(x + Math.cos(angle) * len, 48 + Math.sin(angle) * len);
        c.stroke();
      }
    });
  });

const makeBall = (color: string) =>
  makeCanvas(128, (c) => {
    c.strokeStyle = '#c9a23a';
    c.lineWidth = 3;
    c.beginPath();
    c.arc(64, 9, 6, 0, TAU);
    c.stroke();
    c.fillStyle = '#c9a23a';
    c.fillRect(54, 13, 20, 12);
    c.fillStyle = color;
    c.beginPath();
    c.arc(64, 72, 50, 0, TAU);
    c.fill();
    const shade = c.createRadialGradient(52, 58, 10, 64, 72, 50);
    shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.6)');
    c.fillStyle = shade;
    c.fill();
    const shine = c.createRadialGradient(46, 50, 0, 46, 50, 26);
    shine.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
    shine.addColorStop(1, 'rgba(255, 255, 255, 0)');
    c.fillStyle = shine;
    c.fill();
  });

// 셔틀콕 — 깃털이 위, 코르크가 아래
const makeShuttle = () =>
  makeCanvas(128, (c) => {
    const feathers = c.createLinearGradient(0, 14, 0, 86);
    feathers.addColorStop(0, '#ffffff');
    feathers.addColorStop(1, '#d9ddd2');
    c.fillStyle = feathers;
    c.strokeStyle = '#aeb5a8';
    c.lineWidth = 2.5;
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(48, 86);
    c.lineTo(16, 20);
    c.quadraticCurveTo(64, 4, 112, 20);
    c.lineTo(80, 86);
    c.closePath();
    c.fill();
    c.stroke();
    for (const k of [-0.66, -0.33, 0, 0.33, 0.66]) {
      c.beginPath();
      c.moveTo(64 + k * 22, 86);
      c.lineTo(64 + k * 66, 16);
      c.stroke();
    }
    c.fillStyle = '#ff6b57';
    c.fillRect(46, 80, 36, 10);
    c.fillStyle = '#f4f1e6';
    c.beginPath();
    c.arc(64, 90, 18, 0, Math.PI);
    c.fill();
    c.stroke();
  });

const makeRacket = () =>
  makeCanvas(128, (c) => {
    c.translate(64, 64);
    c.rotate(-0.6);
    c.lineCap = 'round';
    c.beginPath();
    c.ellipse(0, -24, 25, 31, 0, 0, TAU);
    c.save();
    c.clip();
    c.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    c.lineWidth = 1.2;
    for (let k = -28; k <= 28; k += 7) {
      c.beginPath();
      c.moveTo(k, -58);
      c.lineTo(k, 10);
      c.moveTo(-28, -24 + k);
      c.lineTo(28, -24 + k);
      c.stroke();
    }
    c.restore();
    c.strokeStyle = '#3ecf7a';
    c.lineWidth = 6;
    c.beginPath();
    c.ellipse(0, -24, 25, 31, 0, 0, TAU);
    c.stroke();
    c.strokeStyle = '#dfe4e6';
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(0, 8);
    c.lineTo(0, 34);
    c.stroke();
    c.strokeStyle = '#2b2b2b';
    c.lineWidth = 9;
    c.beginPath();
    c.moveTo(0, 34);
    c.lineTo(0, 56);
    c.stroke();
  });

const makeGift = () =>
  makeCanvas(128, (c) => {
    const box = c.createLinearGradient(0, 44, 0, 116);
    box.addColorStop(0, '#e2463d');
    box.addColorStop(1, '#a3211c');
    c.fillStyle = box;
    c.fillRect(24, 50, 80, 66);
    c.fillStyle = '#ef5a50';
    c.fillRect(18, 38, 92, 18);
    c.fillStyle = '#ffd76e';
    c.fillRect(57, 38, 14, 78);
    c.strokeStyle = '#ffd76e';
    c.lineWidth = 6;
    for (const side of [-1, 1]) {
      c.beginPath();
      c.ellipse(64 + side * 15, 26, 14, 9, side * 0.5, 0, TAU);
      c.stroke();
    }
  });

const makeCane = () =>
  makeCanvas(128, (c) => {
    const path = () => {
      c.beginPath();
      c.moveTo(82, 114);
      c.lineTo(82, 48);
      c.arc(60, 48, 22, 0, Math.PI, true);
    };
    c.lineWidth = 17;
    c.lineCap = 'round';
    c.strokeStyle = '#ffffff';
    path();
    c.stroke();
    c.lineCap = 'butt';
    c.setLineDash([10, 12]);
    c.strokeStyle = '#e2463d';
    path();
    c.stroke();
  });

const makeSnowflake = () =>
  makeCanvas(128, (c) => {
    c.translate(64, 64);
    c.strokeStyle = '#e6f4ff';
    c.lineWidth = 6;
    c.lineCap = 'round';
    for (let arm = 0; arm < 6; arm++) {
      c.rotate(TAU / 6);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(0, -50);
      for (const y of [-22, -36]) {
        c.moveTo(-12, y - 10);
        c.lineTo(0, y);
        c.lineTo(12, y - 10);
      }
      c.stroke();
    }
  });

const makeStar = () =>
  makeCanvas(128, (c) => {
    const star = (r: number) => {
      c.beginPath();
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const radius = i % 2 === 0 ? r : r * 0.45;
        c.lineTo(64 + Math.cos(angle) * radius, 66 + Math.sin(angle) * radius);
      }
      c.closePath();
    };
    const gold = c.createLinearGradient(20, 10, 108, 118);
    gold.addColorStop(0, '#fff3b0');
    gold.addColorStop(0.5, '#ffc93c');
    gold.addColorStop(1, '#d98f14');
    c.fillStyle = gold;
    c.strokeStyle = '#b97a12';
    c.lineWidth = 4;
    c.lineJoin = 'round';
    star(58);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 255, 255, 0.4)';
    star(30);
    c.fill();
  });

// 색이 가운데에서 바깥으로 옅어지는 동그라미 — 구슬·전구·빛 번짐에 쓴다
const makeOrb = (size: number, stops: [number, string][]) =>
  makeCanvas(size, (c) => {
    const half = size / 2;
    const fill = c.createRadialGradient(half * 0.8, half * 0.8, 0, half, half, half);
    for (const [at, color] of stops) fill.addColorStop(at, color);
    c.fillStyle = fill;
    c.beginPath();
    c.arc(half, half, half, 0, TAU);
    c.fill();
  });

// 그림 재료는 화면을 열 때 한 번만 만들고, 매 프레임은 찍어 붙이기만 한다
export function makeSprites() {
  const tinsel = (colors: string[], seed: number) => [0, 1, 2].map((k) => makeTinsel(colors, seed + k * 997));
  return {
    green: tinsel(['#0f4a29', '#17693a', '#229150', '#34b368', '#6fdc9a'], 1),
    greenDark: tinsel(['#082e19', '#0f4526', '#176137', '#23804a'], 2),
    red: tinsel(['#8f1d19', '#c22a26', '#e2463d', '#ff8a7b'], 3),
    redDark: tinsel(['#5c110f', '#7a1815', '#9c2420', '#b8433a'], 4),
    gold: tinsel(['#a87a1c', '#d9a22b', '#ffd76e', '#fff3c4'], 5),
    goldDark: tinsel(['#6e5013', '#8f6a1c', '#b98a2a', '#d1aa4a'], 6),
    ornaments: [makeBall('#d8362f'), makeShuttle(), makeBall('#d9a22b'), makeRacket(), makeGift(), makeSnowflake(), makeBall('#c8ccd4'), makeCane()],
    star: makeStar(),
    pearl: makeOrb(24, [
      [0, '#ffffff'],
      [0.5, '#efe4c8'],
      [1, '#a8997a'],
    ]),
    bulbs: BULB_COLORS.map((color) =>
      makeOrb(32, [
        [0, '#ffffff'],
        [0.4, color],
        [1, color],
      ]),
    ),
    glows: BULB_COLORS.map((color) =>
      makeOrb(64, [
        [0, color],
        [0.25, `${color}aa`],
        [1, `${color}00`],
      ]),
    ),
  };
}
export type Sprites = ReturnType<typeof makeSprites>;
