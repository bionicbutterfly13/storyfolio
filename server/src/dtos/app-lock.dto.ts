import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { pinCodeRegex } from 'src/dtos/auth.dto.js';

// fork: app-wide PIN lock

export class AppLockStatusDto extends createZodDto(
  z
    .object({
      enforced: z.boolean().describe('Whether the PIN lock applies to this session'),
      unlocked: z.boolean().describe('Whether this session currently holds an unlock grant'),
      expiresAt: z.string().nullable().describe('When the unlock grant expires without activity'),
    })
    .meta({ id: 'AppLockStatusDto' }),
) {}

export class AppLockUnlockDto extends createZodDto(
  z
    .object({ pinCode: z.string().regex(pinCodeRegex) })
    .strict()
    .meta({ id: 'AppLockUnlockDto' }),
) {}

export class AppLockResetDto extends createZodDto(
  z
    .object({
      password: z.string().min(1).describe('The account login password'),
      newPinCode: z.string().regex(pinCodeRegex).describe('New PIN code (6 digits)'),
    })
    .strict()
    .meta({ id: 'AppLockResetDto' }),
) {}
