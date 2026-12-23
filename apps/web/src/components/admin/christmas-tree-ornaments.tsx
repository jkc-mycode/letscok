'use client';

import { useEffect, useRef, useState } from 'react';
import type { InteractiveSegmenter } from '@mediapipe/tasks-vision';

// 누른 곳의 대상(사람, 동물, 사물)을 골라내는 모델 — 장식을 처음 넣을 때 한 번만 받는다(약 30MB)
const SEGMENTER_URL =
  'https://huggingface.co/litert-community/MediaPipe-InteractiveSegmenter-MagicTouch/resolve/main/interactive_segmentation.task';
// 넣은 장식은 이 기기의 브라우저에만 남는다(서버로 보내지 않는다)
const STORAGE_KEY = 'letscok:tree-ornaments';
const MAX_ORNAMENTS = 12;
// 타입 정의에는 BrushMode.POSITIVE가 있지만 실제 묶음 파일은 BrushMode를 내보내지 않는다 — 값(1)을 직접 쓴다
const POSITIVE = 1;
const WORK = 512; // 오려 낼 때 쓰는 사진의 긴 변
const SIZE = 128; // 트리에 다는 장식 그림의 크기

export function loadOrnaments(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === 'string').slice(0, MAX_ORNAMENTS) : [];
  } catch {
    return [];
  }
}

// 저장해 둔 장식 그림을 그리기 루프가 바로 찍을 수 있는 캔버스로 바꾼다
export function ornamentToCanvas(url: string): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      canvas.getContext('2d')?.drawImage(image, 0, 0, SIZE, SIZE);
      resolve(canvas);
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

// 사진에서 alpha가 남은 부분만 잘라 정사각형 장식 그림으로 만든다 — 남은 부분이 거의 없으면 null
function toOrnament(work: HTMLCanvasElement, alpha: Uint8ClampedArray): string | null {
  const { width, height } = work;
  const image = work.getContext('2d')?.getImageData(0, 0, width, height);
  if (!image) return null;
  let [left, top, right, bottom, count] = [width, height, -1, -1, 0];
  for (let k = 0; k < alpha.length; k++) {
    const a = Math.min(image.data[k * 4 + 3], alpha[k]);
    image.data[k * 4 + 3] = a;
    if (a < 40) continue;
    const x = k % width;
    const y = (k / width) | 0;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    count++;
  }
  if (count < width * height * 0.005) return null;
  const cut = document.createElement('canvas');
  cut.width = width;
  cut.height = height;
  cut.getContext('2d')?.putImageData(image, 0, 0);
  const out = document.createElement('canvas');
  out.width = out.height = SIZE;
  const [bw, bh] = [right - left + 1, bottom - top + 1];
  const scale = (SIZE - 8) / Math.max(bw, bh);
  out.getContext('2d')?.drawImage(cut, left, top, bw, bh, (SIZE - bw * scale) / 2, (SIZE - bh * scale) / 2, bw * scale, bh * scale);
  return out.toDataURL('image/png');
}

type Props = { wasmUrl: string; ornaments: string[]; onChange: (next: string[]) => void; onClose: () => void };

export function OrnamentPanel({ wasmUrl, ornaments, onChange, onClose }: Props) {
  const previewRef = useRef<HTMLCanvasElement>(null);
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const alphaRef = useRef<Uint8ClampedArray | null>(null);
  const toolRef = useRef<InteractiveSegmenter | null>(null);
  // edit: 사진을 넣고 오려 낼 대상을 고르는 중. pick이 true면 사진을 눌러 대상을 다시 고를 수 있다
  const [edit, setEdit] = useState<{ pick: boolean; note: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => () => toolRef.current?.close(), []);

  // 고른 부분은 그대로, 나머지는 어둡게 보여 준다
  const showPreview = () => {
    const work = workRef.current;
    const preview = previewRef.current;
    const alpha = alphaRef.current;
    const image = work?.getContext('2d')?.getImageData(0, 0, work.width, work.height);
    if (!work || !preview || !alpha || !image) return;
    for (let k = 0; k < alpha.length; k++) {
      if (alpha[k] >= 128) continue;
      for (let c = 0; c < 3; c++) image.data[k * 4 + c] *= 0.25;
      image.data[k * 4 + 3] = Math.max(image.data[k * 4 + 3], 150);
    }
    preview.width = work.width;
    preview.height = work.height;
    preview.getContext('2d')?.putImageData(image, 0, 0);
  };

  // (x, y)는 사진 안의 위치(0~1) — 그 자리에 있는 대상의 윤곽을 받아 온다
  const pickAt = (x: number, y: number) => {
    const work = workRef.current;
    const tool = toolRef.current;
    if (!work || !tool) return;
    // 점 하나만 넘기면 그래픽 가속에서는 대상을 찾지 못한다 — 누른 자리를 지나는 짧은 선으로 넘긴다
    const point = [-2, -1, 0, 1, 2].map((k) => ({ x: Math.min(1, Math.max(0, x + k * 0.008)), y }));
    const mask = tool.segment([{ brushMode: POSITIVE, point, isCompleted: true }]);
    const values = mask.getAsFloat32Array();
    const alpha = new Uint8ClampedArray(work.width * work.height);
    for (let py = 0; py < work.height; py++) {
      const row = Math.min(mask.height - 1, ((py / work.height) * mask.height) | 0) * mask.width;
      for (let px = 0; px < work.width; px++) {
        const value = values[row + Math.min(mask.width - 1, ((px / work.width) * mask.width) | 0)];
        alpha[py * work.width + px] = (value - 0.35) * 850; // 테두리는 흐리게 해 오려 낸 자국이 덜 보이게 한다
      }
    }
    mask.close();
    alphaRef.current = alpha;
    showPreview();
  };

  const openFile = async (file: File) => {
    setError('');
    setBusy('사진을 읽고 있어요…');
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, WORK / Math.max(bitmap.width, bitmap.height));
      const work = document.createElement('canvas');
      work.width = Math.max(1, Math.round(bitmap.width * scale));
      work.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = work.getContext('2d');
      if (!ctx) throw new Error('canvas');
      ctx.drawImage(bitmap, 0, 0, work.width, work.height);
      bitmap.close();
      workRef.current = work;
      const pixels = ctx.getImageData(0, 0, work.width, work.height).data;
      const total = work.width * work.height;
      let clear = 0;
      for (let k = 0; k < total; k++) if (pixels[k * 4 + 3] < 16) clear++;
      // 배경이 이미 투명한 그림은 오려 낼 필요가 없다 — 모양 그대로 단다
      if (clear > total * 0.05) {
        alphaRef.current = new Uint8ClampedArray(total).fill(255);
        setEdit({ pick: false, note: '배경이 투명한 그림이라 모양 그대로 달아요.' });
        return;
      }
      try {
        if (!toolRef.current) {
          setBusy('오려 내는 도구를 받고 있어요… (처음 한 번, 30MB)');
          const { FilesetResolver, InteractiveSegmenter: Segmenter } = await import('@mediapipe/tasks-vision');
          const fileset = await FilesetResolver.forVisionTasks(wasmUrl);
          const create = (delegate: 'GPU' | 'CPU') =>
            Segmenter.createFromOptions(fileset, { baseOptions: { modelAssetPath: SEGMENTER_URL, delegate } });
          toolRef.current = await create('GPU').catch(() => create('CPU'));
        }
        setBusy('대상을 오려 내고 있어요…');
        toolRef.current.setImage(work);
        setEdit({ pick: true, note: '가운데 있는 대상을 골랐어요. 다른 것을 달려면 사진에서 눌러 주세요.' });
      } catch {
        // 도구를 못 받았거나 기기가 못 돌리면 동그랗게 잘라 공 장식처럼 단다
        const radius = Math.min(work.width, work.height) / 2;
        const alpha = new Uint8ClampedArray(total);
        for (let k = 0; k < total; k++) {
          const gap = radius - Math.hypot((k % work.width) - work.width / 2, ((k / work.width) | 0) - work.height / 2);
          alpha[k] = gap * 128;
        }
        alphaRef.current = alpha;
        setEdit({ pick: false, note: '자동으로 오려 내지 못해서 동그랗게 잘랐어요.' });
      }
    } catch {
      setError('이 사진은 열 수 없어요. 다른 사진으로 해 주세요.');
    } finally {
      setBusy('');
    }
  };

  // 미리 보기 캔버스가 화면에 올라온 뒤에 그린다 — 오려 낼 사진이면 가운데부터 골라 본다
  useEffect(() => {
    if (!edit) return;
    if (edit.pick) pickAt(0.5, 0.5);
    else showPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit]);

  const save = (next: string[]) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      return setError('이 기기에 저장할 공간이 모자라요. 다른 장식을 지우고 다시 해 주세요.');
    }
    setError('');
    onChange(next);
  };
  const attach = () => {
    const url = workRef.current && alphaRef.current ? toOrnament(workRef.current, alphaRef.current) : null;
    if (!url) return setError('고른 부분이 너무 작아요. 사진에서 다른 곳을 눌러 주세요.');
    save([...ornaments, url]);
    setEdit(null);
  };
  const button = 'rounded-full px-4 py-2 text-body-sm font-bold transition-opacity hover:opacity-80 disabled:opacity-40';
  const full = ornaments.length >= MAX_ORNAMENTS;

  return (
    <div className="absolute inset-x-4 bottom-20 mx-auto flex max-h-[75vh] max-w-md flex-col gap-3 overflow-y-auto rounded-2xl bg-black/80 p-4 text-white backdrop-blur">
      {edit ? (
        <>
          <p className="text-body-sm">{edit.note}</p>
          <canvas
            ref={previewRef}
            onPointerDown={(e) => {
              if (!edit.pick) return;
              const box = e.currentTarget.getBoundingClientRect();
              pickAt((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
            }}
            className={`mx-auto max-h-[45vh] max-w-full rounded-xl ${edit.pick ? 'cursor-pointer' : ''}`}
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEdit(null)} className={`${button} bg-white/15`}>
              취소
            </button>
            <button type="button" onClick={attach} className={`${button} bg-white text-black`}>
              트리에 달기
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-body-sm">
            사진을 넣으면 사람, 동물, 물건을 오려서 트리에 달아요. 이 기기에만 저장돼요. ({ornaments.length}/{MAX_ORNAMENTS})
          </p>
          {ornaments.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {ornaments.map((url, index) => (
                <li key={url.slice(-32) + index} className="relative rounded-xl bg-white/10 p-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`넣은 장식 ${index + 1}`} className="h-14 w-14" />
                  <button
                    type="button"
                    aria-label={`넣은 장식 ${index + 1} 지우기`}
                    onClick={() => save(ornaments.filter((_, i) => i !== index))}
                    className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-white text-caption font-bold text-black"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={`${button} bg-white/15`}>
              닫기
            </button>
            <label className={`${button} bg-white text-black ${full || busy ? 'pointer-events-none opacity-40' : 'cursor-pointer'}`}>
              {busy || (full ? '장식이 가득 찼어요' : '사진 고르기')}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                disabled={full || Boolean(busy)}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ''; // 같은 사진을 다시 골라도 반응하게 비운다
                  if (file) void openFile(file);
                }}
              />
            </label>
          </div>
        </>
      )}
      {error && <p className="text-body-sm text-red-300">{error}</p>}
    </div>
  );
}
