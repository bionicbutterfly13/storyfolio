// fork: filtered-upload duplicate detection. Synthetic, deterministic test images (never real photos).
import sharp from 'sharp';

const mulberry32 = (seed: number) => () => {
  seed = Math.trunc(seed);
  seed = Math.imul(seed + 0x6d_2b_79_f5, 1); // int32 wrap-around
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

type Shape = { kind: 'ellipse' | 'rect'; cx: number; cy: number; rx: number; ry: number; color: number[] };

const sceneShapes = (seed: number) => {
  const random = mulberry32(seed);
  const color = () => [Math.floor(random() * 255), Math.floor(random() * 255), Math.floor(random() * 255)];
  const background = [color(), color()];
  const shapes: Shape[] = [];
  for (let i = 0; i < 18; i++) {
    shapes.push({
      kind: random() < 0.5 ? 'ellipse' : 'rect',
      cx: random(),
      cy: random(),
      rx: 0.03 + random() * 0.15,
      ry: 0.03 + random() * 0.15,
      color: color(),
    });
  }
  const waves = { fx: 3 + random() * 9, fy: 3 + random() * 9, phase: random() * Math.PI * 2 };
  return { background, shapes, waves };
};

/**
 * Renders a resolution-independent synthetic scene (gradient, texture and 18 shapes) for `seed`.
 * `shift` moves the camera (fraction of the frame), `moveShape` displaces one shape (burst-like near miss).
 */
export const renderScene = (
  seed: number,
  width: number,
  height: number,
  { shift = 0, moveShape = false }: { shift?: number; moveShape?: boolean } = {},
) => {
  const { background, shapes, waves } = sceneShapes(seed);
  if (moveShape) {
    shapes[3] = { ...shapes[3], cx: (shapes[3].cx + 0.3) % 1, cy: (shapes[3].cy + 0.2) % 1 };
  }
  const data = Buffer.alloc(width * height * 3);
  const aspect = width / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width + shift;
      const v = y / height;
      const texture = 18 * Math.sin(u * waves.fx * Math.PI * 2 + waves.phase) * Math.cos(v * waves.fy * Math.PI * 2);
      let rgb = background[0].map((c, i) => c * (1 - v) + background[1][i] * v + texture);
      for (const shape of shapes) {
        const dx = (u - shape.cx) * aspect;
        const dy = v - shape.cy;
        const inside =
          shape.kind === 'ellipse'
            ? (dx / shape.rx) ** 2 + (dy / shape.ry) ** 2 <= 1
            : Math.abs(dx) <= shape.rx && Math.abs(dy) <= shape.ry;
        if (inside) {
          rgb = shape.color.map((c) => c + texture / 2);
        }
      }
      const offset = (y * width + x) * 3;
      for (let i = 0; i < 3; i++) {
        data[offset + i] = Math.max(0, Math.min(255, Math.round(rgb[i])));
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
};

export type ClassifyFixtures = Record<
  | 'original'
  | 'downscaled'
  | 'upscaled'
  | 'cropped'
  | 'colorEdited'
  | 'croppedColorEdited'
  | 'grayscale'
  // fork: rotation — pixel-rotated copies, without EXIF orientation.
  | 'rotated90'
  | 'rotated180'
  | 'burst'
  | 'unrelated',
  Buffer
>;

/** The acceptance fixture set, all derived in code from the synthetic original (1200x900 JPEG). */
export const makeClassifyFixtures = async (): Promise<ClassifyFixtures> => {
  const original = await renderScene(1, 1200, 900).jpeg({ quality: 92 }).toBuffer();
  const downscaled = await sharp(original).resize(600, 450).jpeg({ quality: 80 }).toBuffer();
  const upscaled = await sharp(downscaled).resize(1800, 1350).jpeg({ quality: 90 }).toBuffer();
  const cropped = await sharp(original).extract({ left: 300, top: 150, width: 700, height: 600 }).jpeg().toBuffer();
  const colorEdited = await sharp(original)
    .modulate({ saturation: 0.4, brightness: 1.15 })
    .tint({ r: 255, g: 220, b: 180 })
    .jpeg()
    .toBuffer();
  const croppedColorEdited = await sharp(original)
    .extract({ left: 100, top: 100, width: 900, height: 700 })
    .modulate({ saturation: 1.6 })
    .linear(1.2, -20)
    .jpeg()
    .toBuffer();
  const grayscale = await sharp(original).grayscale().jpeg().toBuffer();
  // fork: rotation
  const rotated90 = await sharp(original).rotate(90).jpeg({ quality: 92 }).toBuffer();
  const rotated180 = await sharp(original).rotate(180).jpeg({ quality: 92 }).toBuffer();
  const burst = await renderScene(1, 1200, 900, { shift: 0.04, moveShape: true }).jpeg({ quality: 92 }).toBuffer();
  const unrelated = await renderScene(2, 1200, 900).jpeg({ quality: 92 }).toBuffer();
  return {
    original,
    downscaled,
    upscaled,
    cropped,
    colorEdited,
    croppedColorEdited,
    grayscale,
    rotated90,
    rotated180,
    burst,
    unrelated,
  };
};
