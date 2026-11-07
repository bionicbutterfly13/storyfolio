// fork: sequence navigation (Command-click on the viewer's ‹ ›). Own file so upstream merges stay clean.
import { createZodDto } from 'nestjs-zod';
import z from 'zod';

const SequenceNeighboursResponseSchema = z
  .object({
    previous: z.string().optional().describe('ID of the asset immediately earlier in the main timeline order'),
    next: z.string().optional().describe('ID of the asset immediately later in the main timeline order'),
  })
  .meta({ id: 'SequenceNeighboursResponseDto' });

export class SequenceNeighboursResponseDto extends createZodDto(SequenceNeighboursResponseSchema) {}
