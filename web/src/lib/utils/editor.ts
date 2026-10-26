import { AssetEditAction, MirrorAxis, type MirrorParameters, type RotateParameters } from '@immich/sdk';
import { compose, flipX, flipY, identity, rotate } from 'transformation-matrix';
import type { EditActions } from '$lib/managers/edit/edit-manager.svelte';

const isCloseToZero = (x: number, epsilon: number = 1e-15) => Math.abs(x) < epsilon;

export const normalizeTransformEdits = (
  edits: EditActions,
): {
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
} => {
  const { a, b, c, d } = buildAffineFromEdits(edits);
  const rotation = ((isCloseToZero(a) ? Math.asin(c) : Math.acos(a)) * 180) / Math.PI;

  return {
    rotation: rotation < 0 ? 360 + rotation : rotation,
    mirrorHorizontal: false,
    mirrorVertical: isCloseToZero(a) ? b === c : a === -d,
  };
};

export const buildAffineFromEdits = (edits: EditActions) =>
  compose(
    identity(),
    ...edits.map((edit) => {
      switch (edit.action) {
        case 'rotate': {
          const parameters = edit.parameters as RotateParameters;
          const angleInRadians = (-parameters.angle * Math.PI) / 180;
          return rotate(angleInRadians);
        }
        case 'mirror': {
          const parameters = edit.parameters as MirrorParameters;
          return parameters.axis === 'horizontal' ? flipY() : flipX();
        }
        default: {
          return identity();
        }
      }
    }),
  );

// Adds a 90° step to existing edits, keeping crop first and mirror before rotate (same order as the editor)
export const addRotationToEdits = (edits: EditActions, angle: number): EditActions => {
  const crop = edits.filter((edit) => edit.action === AssetEditAction.Crop);
  const transforms = edits.filter((edit) => edit.action !== AssetEditAction.Crop);
  const normalized = normalizeTransformEdits(transforms);
  const rotation = (((Math.round((normalized.rotation + angle) / 90) * 90) % 360) + 360) % 360;

  const result: EditActions = crop.map(({ action, parameters }) => ({ action, parameters }));
  if (normalized.mirrorVertical) {
    result.push({ action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Vertical } });
  }
  if (rotation !== 0) {
    result.push({ action: AssetEditAction.Rotate, parameters: { angle: rotation } });
  }

  return result;
};
