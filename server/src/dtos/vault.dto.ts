import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { pinCodeRegex } from 'src/dtos/auth.dto.js';

const proof = { password: z.string().min(1).optional(), nativePin: z.string().regex(pinCodeRegex).optional() };
const exactlyOneProof = (dto: { password?: string; nativePin?: string }) =>
  (dto.password !== undefined) !== (dto.nativePin !== undefined);

export class VaultStatusDto extends createZodDto(
  z
    .object({
      configured: z.boolean(),
      unlocked: z.boolean(),
      expiresAt: z.string().nullable(),
    })
    .meta({ id: 'VaultStatusDto' }),
) {}
export class VaultSetupDto extends createZodDto(
  z
    .object({ pin: z.string().regex(pinCodeRegex), ...proof })
    .strict()
    .refine(exactlyOneProof, 'Exactly one account password or native PIN is required')
    .meta({ id: 'VaultSetupDto' }),
) {}
export class VaultUnlockDto extends createZodDto(
  z
    .object({ pin: z.string().regex(pinCodeRegex) })
    .strict()
    .meta({ id: 'VaultUnlockDto' }),
) {}
export class VaultResetDto extends createZodDto(
  z
    .object({ newPin: z.string().regex(pinCodeRegex), ...proof })
    .strict()
    .refine(exactlyOneProof, 'Exactly one account password or native PIN is required')
    .meta({ id: 'VaultResetDto' }),
) {}

export class VaultActivityDto extends createZodDto(z.object({}).strict().meta({ id: 'VaultActivityDto' })) {}
