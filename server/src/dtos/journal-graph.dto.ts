// fork: journal graph - the people, places, events, groups and things named on journal pages, and the relations
// between them, read through the pages the viewer may see.
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { AssetResponseSchema } from 'src/dtos/asset-response.dto.js';
import { AssetOrderSchema } from 'src/enum.js';

const MAX_INT = 2_147_483_647;
export const JOURNAL_GRAPH_MAX_PAGE_SIZE = 250;
export const JOURNAL_GRAPH_QUERY_MAX_LENGTH = 200;

const MIN_INT = -2_147_483_648;
const EntityIdSchema = z.int().min(MIN_INT).max(MAX_INT);
const EntityTypeSchema = z.string().describe('Entity type: person, place, event, group or thing');
const PageDateSchema = z.string().nullable().describe('Local date (YYYY-MM-DD) of a page');
const PartialDateSchema = z.string().nullable().describe('Partial ISO date: YYYY, YYYY-MM or YYYY-MM-DD');

export const JournalGraphEntityIdParamSchema = z
  .object({
    id: z.coerce.number().int().min(MIN_INT).max(MAX_INT).describe('Entity ID'),
  })
  .meta({ id: 'JournalGraphEntityIdParamDto' });
export class JournalGraphEntityIdParamDto extends createZodDto(JournalGraphEntityIdParamSchema) {}

export const JournalGraphStatusResponseSchema = z
  .object({
    available: z
      .boolean()
      .describe("Whether any of the caller's pages holds part of the journal graph (the web shows the graph then)"),
  })
  .meta({ id: 'JournalGraphStatusResponseDto' });
export class JournalGraphStatusResponseDto extends createZodDto(JournalGraphStatusResponseSchema) {}

const pageField = z.int().min(1).optional().describe('Page number, from 1');
const sizeField = z
  .int()
  .min(1)
  .max(JOURNAL_GRAPH_MAX_PAGE_SIZE)
  .default(100)
  .describe(`Number of pages to return (at most ${JOURNAL_GRAPH_MAX_PAGE_SIZE})`);
const withExifField = z.boolean().optional().describe('Include EXIF data (the page text) in response');

const JournalGraphEntityRefSchema = z
  .object({
    id: EntityIdSchema,
    type: EntityTypeSchema,
    name: z.string(),
  })
  .meta({ id: 'JournalGraphEntityRefDto' });

const JournalGraphPageEntitySchema = z
  .object({
    id: EntityIdSchema,
    type: EntityTypeSchema,
    name: z.string(),
    kind: z.string().nullable(),
    note: z.string().nullable(),
    nameOnPage: z.string().describe('The name as written on this page'),
    unsure: z.boolean().describe('Whether it is unsure that this page names the entity'),
    pageCount: z.int().min(0).describe('Pages that name the entity or are evidence for one of its relations'),
  })
  .meta({ id: 'JournalGraphPageEntityDto' });

const JournalGraphPageRelationSchema = z
  .object({
    id: EntityIdSchema,
    type: z.string().describe('Relation type'),
    src: JournalGraphEntityRefSchema,
    dst: JournalGraphEntityRefSchema,
    start: PartialDateSchema,
    end: PartialDateSchema,
    whenText: z.string().nullable().describe('When, as this page gives it'),
    unsure: z.boolean().describe('Whether it is unsure that this page is evidence for the relation'),
  })
  .meta({ id: 'JournalGraphPageRelationDto' });

export const JournalGraphAssetResponseSchema = z
  .object({
    entities: z
      .array(JournalGraphPageEntitySchema)
      .describe('Entities named on the page: person, place, event, group, thing, then by name'),
    relations: z.array(JournalGraphPageRelationSchema).describe('Relations the page is evidence for'),
  })
  .meta({ id: 'JournalGraphAssetResponseDto' });
export class JournalGraphAssetResponseDto extends createZodDto(JournalGraphAssetResponseSchema) {}

const JournalGraphConnectionTypeSchema = z
  .object({
    type: z.string().describe('Relation type'),
    outgoing: z.boolean().describe('Whether this entity is the source of the relation'),
  })
  .meta({ id: 'JournalGraphConnectionTypeDto' });

const JournalGraphConnectionSchema = z
  .object({
    entity: z
      .object({ id: EntityIdSchema, type: EntityTypeSchema, name: z.string(), kind: z.string().nullable() })
      .meta({ id: 'JournalGraphConnectionEntityDto' }),
    types: z.array(JournalGraphConnectionTypeSchema).describe('Distinct relation types between the two'),
    pageCount: z.int().min(0).describe('Pages that are evidence for a relation between the two or name both'),
    firstDate: PageDateSchema,
    lastDate: PageDateSchema,
  })
  .meta({ id: 'JournalGraphConnectionDto' });

export const JournalGraphEntityResponseSchema = z
  .object({
    id: EntityIdSchema,
    type: EntityTypeSchema,
    name: z.string(),
    kind: z.string().nullable(),
    note: z.string().nullable(),
    aliases: z.array(z.string()),
    pageCount: z.int().min(0).describe('Pages that name the entity or are evidence for one of its relations'),
    firstDate: PageDateSchema,
    lastDate: PageDateSchema,
    connections: z
      .array(JournalGraphConnectionSchema)
      .describe('Entities linked by a relation, most pages first, then by name (at most 200)'),
  })
  .meta({ id: 'JournalGraphEntityResponseDto' });
export class JournalGraphEntityResponseDto extends createZodDto(JournalGraphEntityResponseSchema) {}

export const JournalGraphEntityPagesSchema = z
  .object({
    page: pageField,
    size: sizeField,
    withEntityId: EntityIdSchema.optional().describe(
      'Only pages that name both entities or are evidence for a relation between them',
    ),
    order: AssetOrderSchema.optional().describe('Page date order (default asc, oldest first)'),
    withExif: withExifField,
  })
  .meta({ id: 'JournalGraphEntityPagesDto' });
export class JournalGraphEntityPagesDto extends createZodDto(JournalGraphEntityPagesSchema) {}

const JournalGraphAssetsSchema = z
  .object({
    items: z.array(AssetResponseSchema),
    nextPage: z.string().nullable().describe('Next page number, or null on the last page'),
  })
  .meta({ id: 'JournalGraphAssetsDto' });

export const JournalGraphPagesResponseSchema = z
  .object({
    assets: JournalGraphAssetsSchema,
    total: z.int().min(0).describe('Number of pages in all'),
  })
  .meta({ id: 'JournalGraphPagesResponseDto' });
export class JournalGraphPagesResponseDto extends createZodDto(JournalGraphPagesResponseSchema) {}

export const JournalGraphSearchSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(JOURNAL_GRAPH_QUERY_MAX_LENGTH)
      .describe(
        'Name to look for: equal to an entity name or alias, or whole words of one (ann matches Ann Lee, not ' +
          'Joanne), case- and accent-insensitive',
      ),
    page: pageField,
    size: sizeField,
    albumId: z.uuidv4().optional().describe('Only pages in this album (timeline and archived, as the album shows)'),
    order: AssetOrderSchema.optional().describe('Page date order (default asc, oldest first)'),
    withExif: withExifField,
  })
  .meta({ id: 'JournalGraphSearchDto' });
export class JournalGraphSearchDto extends createZodDto(JournalGraphSearchSchema) {}

const JournalGraphSearchEntitySchema = z
  .object({
    id: EntityIdSchema,
    type: EntityTypeSchema,
    name: z.string(),
    kind: z.string().nullable(),
    note: z.string().nullable(),
    pageCount: z.int().min(0).describe('Pages that name the entity or are evidence for one of its relations'),
  })
  .meta({ id: 'JournalGraphSearchEntityDto' });

export const JournalGraphSearchResponseSchema = z
  .object({
    entities: z
      .array(JournalGraphSearchEntitySchema)
      .describe('Entities the query names, most pages first (at most 25)'),
    assets: JournalGraphAssetsSchema,
    total: z.int().min(0).describe('Number of pages in all'),
  })
  .meta({ id: 'JournalGraphSearchResponseDto' });
export class JournalGraphSearchResponseDto extends createZodDto(JournalGraphSearchResponseSchema) {}
