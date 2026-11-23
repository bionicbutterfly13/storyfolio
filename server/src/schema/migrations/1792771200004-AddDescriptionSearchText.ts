import { Kysely, sql } from 'kysely';

// fork: search text - transcription markers out of the searched page text, and trigram indexes for the all-text
// ILIKE pre-filter: f_search_text, f_strip_page_markers, the description_search_text table (stored search form of
// asset_exif.description, kept by two triggers) with its trigram index, and a trigram index on f_search_text(ocr text).
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE OR REPLACE FUNCTION f_search_text(text)
  RETURNS text
  PARALLEL SAFE STRICT IMMUTABLE LANGUAGE SQL
    RETURN regexp_replace(f_unaccent($1), '\\m([[:alpha:]])\\.', '\\1', 'g')`.execute(db);
  await sql`CREATE OR REPLACE FUNCTION f_strip_page_markers(text, boolean)
  RETURNS text
  PARALLEL SAFE STRICT IMMUTABLE LANGUAGE PLPGSQL
  AS $$
    DECLARE
      page text := regexp_replace($1, '[\\u0001-\\u0008\\u000b\\u000c\\u000e-\\u001f]', '', 'g');
      tokens text[];
      tok text;
      kinds text[] := '{}';
      partner int[] := '{}';
      fam int[] := '{}';
      next_fam int[] := '{}';
      last_fam int[] := '{0,0,0,0,0,0}';
      ntok int;
      stack int[] := '{}';
      top int := 0;
      i int := 0;
      j int;
      inner_text text;
      head text;
      colon int;
      skip_until int := 0;
      pkind text[] := '{}';
      ptext text[] := '{}';
      m int := 0;
      out_text text[] := '{}';
      outn int := 0;
      k int := 1;
      q int;
      r int;
      had_space boolean;
      trimmed text;
      before_char text;
      after_char text;
    BEGIN
      SELECT array_agg(t.match[1] ORDER BY t.n) INTO tokens
      FROM regexp_matches(page, '(\\[[^\\[\\]]*\\]|[^\\[]+|\\[)', 'g') WITH ORDINALITY AS t(match, n);

      FOREACH tok IN ARRAY coalesce(tokens, '{}') LOOP
        i := i + 1;
        partner[i] := 0;
        fam[i] := 0;
        next_fam[i] := 0;
        kinds[i] := 'text';
        CONTINUE WHEN left(tok, 1) <> '[' OR length(tok) < 2 OR right(tok, 1) <> ']';
        inner_text := substr(tok, 2, length(tok) - 2);
        IF inner_text ~ '^[ \\t]*\\?+[ \\t]*$' THEN
          kinds[i] := 'remove';
        ELSIF inner_text ~ '^[ \\t]*(?:\\.{2,}|…+)[ \\t]*$' THEN
          kinds[i] := 'barrier';
        ELSIF inner_text ~* '^[ \\t]*(?:/[ \\t]*)?(?:strike(?:[ \\t-]*(?:through|out))?|stroke[ \\t-]*out|cross[ \\t-]*through|del(?:eted)?|s)[ \\t]*$' THEN
          IF inner_text ~ '^[ \\t]*/' THEN
            kinds[i] := 'close';
            IF top > 0 THEN
              j := stack[top];
              top := top - 1;
              partner[i] := j;
              partner[j] := i;
            END IF;
          ELSE
            kinds[i] := 'open';
            top := top + 1;
            stack[top] := i;
          END IF;
        ELSE
          colon := strpos(inner_text, ':');
          head := CASE WHEN colon > 0 THEN left(inner_text, colon - 1) ELSE inner_text END;
          IF head !~* '^[ \\t]*(?:/[ \\t]*)?(?:(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)[ \\t/-]+)*(?:(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)|(?:illegible|unclear|cut[ \\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)|(?:(?:left|right)[ \\t-]*page))(?:[ \\t/-]+(?:(?:(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)|(?:illegible|unclear|cut[ \\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)|(?:(?:left|right)[ \\t-]*page))|(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)))*\\??[ \\t]*$' THEN
            kinds[i] := 'text';
          ELSIF colon > 0 AND substr(inner_text, colon + 1) !~ '^[ \\t\\r\\n]*$' THEN
            kinds[i] := CASE WHEN $2 AND head ~* '(?:^|[^a-z])(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)(?:[^a-z]|$)' THEN 'barrier' ELSE 'content' END;
          ELSIF head ~* '(?:^|[^a-z])(?:illegible|unclear|cut[ \\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)(?:[^a-z]|$)' THEN
            kinds[i] := 'barrier';
          ELSIF head ~* '(?:^|[^a-z])(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)(?:[^a-z]|$)' THEN
            kinds[i] := CASE WHEN head ~ '^[ \\t]*/' THEN 'close' ELSE 'open' END;
            fam[i] := array_position('{cross,struck,strike,stroke,scratch,del}'::text[], lower((regexp_match(head, '(cross|struck|strike|stroke|scratch|del)', 'i'))[1]));
          ELSE
            kinds[i] := 'remove';
          END IF;
        END IF;
      END LOOP;
      ntok := i;

      -- descriptive labels: an opener pairs with the next label of its family only when that one is a closer
      FOR i IN REVERSE ntok..1 LOOP
        IF fam[i] > 0 THEN
          next_fam[i] := last_fam[fam[i]];
          last_fam[fam[i]] := i;
        END IF;
      END LOOP;
      FOR i IN 1..ntok LOOP
        IF kinds[i] = 'open' AND fam[i] > 0 AND next_fam[i] > 0 AND kinds[next_fam[i]] = 'close' THEN
          partner[i] := next_fam[i];
          partner[next_fam[i]] := i;
        END IF;
      END LOOP;

      i := 0;
      FOREACH tok IN ARRAY coalesce(tokens, '{}') LOOP
        i := i + 1;
        CONTINUE WHEN i <= skip_until;
        IF kinds[i] = 'text' THEN
          m := m + 1; pkind[m] := 'text'; ptext[m] := tok;
        ELSIF kinds[i] = 'remove' THEN
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        ELSIF kinds[i] = 'barrier' THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
        ELSIF kinds[i] = 'content' THEN
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
          inner_text := left(substr(tok, strpos(tok, ':') + 1), -1);
          IF inner_text <> '' THEN
            m := m + 1; pkind[m] := 'text'; ptext[m] := inner_text;
          END IF;
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        ELSIF partner[i] = 0 THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
        ELSIF $2 THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
          skip_until := partner[i];
        ELSE
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        END IF;
      END LOOP;

      WHILE k <= m LOOP
        IF pkind[k] <> 'sentinel' THEN
          outn := outn + 1;
          out_text[outn] := ptext[k];
          k := k + 1;
          CONTINUE;
        END IF;
        r := k;
        q := k + 1;
        LOOP
          WHILE q <= m AND pkind[q] = 'text' AND ptext[q] ~ '^[ \\t]*$' LOOP
            q := q + 1;
          END LOOP;
          EXIT WHEN q > m OR pkind[q] <> 'sentinel';
          r := q;
          q := q + 1;
        END LOOP;
        had_space := false;
        WHILE outn > 0 LOOP
          trimmed := rtrim(out_text[outn], E' \\t');
          EXIT WHEN trimmed = out_text[outn];
          had_space := true;
          IF trimmed = '' THEN
            outn := outn - 1;
          ELSE
            out_text[outn] := trimmed;
            EXIT;
          END IF;
        END LOOP;
        before_char := CASE WHEN outn > 0 THEN right(out_text[outn], 1) END;
        after_char := CASE WHEN r < m THEN left(ptext[r + 1], 1) END;
        IF after_char ~ '[[:alnum:]\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe00-\\ufe0f\\ufe20-\\ufe2f-]' AND (had_space OR before_char ~ '[[:alnum:]\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe00-\\ufe0f\\ufe20-\\ufe2f-]') THEN
          outn := outn + 1;
          out_text[outn] := ' ';
        END IF;
        k := r + 1;
      END LOOP;

      RETURN coalesce(array_to_string(out_text[1:outn], ''), '');
    END
  $$;`.execute(db);
  await sql`CREATE OR REPLACE FUNCTION description_search_text_sync()
  RETURNS TRIGGER
  LANGUAGE PLPGSQL
  AS $$
    BEGIN
      IF NEW.description IS NULL OR NEW.description = '' THEN
        DELETE FROM description_search_text WHERE "assetId" = NEW."assetId";
      ELSE
        INSERT INTO description_search_text ("assetId", "text")
        VALUES (NEW."assetId", f_search_text(f_strip_page_markers(NEW.description, false)))
        ON CONFLICT ("assetId") DO UPDATE SET "text" = excluded."text";
      END IF;
      RETURN NULL;
    END
  $$;`.execute(db);
  await sql`CREATE TABLE "description_search_text" (
  "assetId" uuid NOT NULL,
  "text" text NOT NULL,
  CONSTRAINT "description_search_text_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset_exif" ("assetId") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "description_search_text_pkey" PRIMARY KEY ("assetId")
);`.execute(db);
  // fork: search text - the stored search form of every existing description (the triggers keep it from here on)
  await sql`INSERT INTO "description_search_text" ("assetId", "text")
  SELECT "assetId", f_search_text(f_strip_page_markers("description", false))
  FROM "asset_exif"
  WHERE "description" IS NOT NULL AND "description" <> '';`.execute(db);
  await sql`CREATE INDEX "description_search_text_trgm_idx" ON "description_search_text" USING gin ("text" gin_trgm_ops);`.execute(db);
  await sql`CREATE INDEX "idx_ocr_search_search_text" ON "ocr_search" USING gin (f_search_text("text") gin_trgm_ops);`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "asset_exif_description_search_text_insert"
  AFTER INSERT ON "asset_exif"
  FOR EACH ROW
  WHEN (NEW.description IS NOT NULL AND NEW.description <> '')
  EXECUTE FUNCTION description_search_text_sync();`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "asset_exif_description_search_text_update"
  AFTER UPDATE ON "asset_exif"
  FOR EACH ROW
  WHEN (OLD.description IS DISTINCT FROM NEW.description)
  EXECUTE FUNCTION description_search_text_sync();`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('function_f_search_text', '{"type":"function","name":"f_search_text","sql":"CREATE OR REPLACE FUNCTION f_search_text(text)\\n  RETURNS text\\n  PARALLEL SAFE STRICT IMMUTABLE LANGUAGE SQL\\n    RETURN regexp_replace(f_unaccent($1), ''\\\\m([[:alpha:]])\\\\.'', ''\\\\1'', ''g'')"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('function_f_strip_page_markers', '{"type":"function","name":"f_strip_page_markers","sql":"CREATE OR REPLACE FUNCTION f_strip_page_markers(text, boolean)\\n  RETURNS text\\n  PARALLEL SAFE STRICT IMMUTABLE LANGUAGE PLPGSQL\\n  AS $$\\n    DECLARE\\n      page text := regexp_replace($1, ''[\\\\u0001-\\\\u0008\\\\u000b\\\\u000c\\\\u000e-\\\\u001f]'', '''', ''g'');\\n      tokens text[];\\n      tok text;\\n      kinds text[] := ''{}'';\\n      partner int[] := ''{}'';\\n      fam int[] := ''{}'';\\n      next_fam int[] := ''{}'';\\n      last_fam int[] := ''{0,0,0,0,0,0}'';\\n      ntok int;\\n      stack int[] := ''{}'';\\n      top int := 0;\\n      i int := 0;\\n      j int;\\n      inner_text text;\\n      head text;\\n      colon int;\\n      skip_until int := 0;\\n      pkind text[] := ''{}'';\\n      ptext text[] := ''{}'';\\n      m int := 0;\\n      out_text text[] := ''{}'';\\n      outn int := 0;\\n      k int := 1;\\n      q int;\\n      r int;\\n      had_space boolean;\\n      trimmed text;\\n      before_char text;\\n      after_char text;\\n    BEGIN\\n      SELECT array_agg(t.match[1] ORDER BY t.n) INTO tokens\\n      FROM regexp_matches(page, ''(\\\\[[^\\\\[\\\\]]*\\\\]|[^\\\\[]+|\\\\[)'', ''g'') WITH ORDINALITY AS t(match, n);\\n\\n      FOREACH tok IN ARRAY coalesce(tokens, ''{}'') LOOP\\n        i := i + 1;\\n        partner[i] := 0;\\n        fam[i] := 0;\\n        next_fam[i] := 0;\\n        kinds[i] := ''text'';\\n        CONTINUE WHEN left(tok, 1) <> ''['' OR length(tok) < 2 OR right(tok, 1) <> '']'';\\n        inner_text := substr(tok, 2, length(tok) - 2);\\n        IF inner_text ~ ''^[ \\\\t]*\\\\?+[ \\\\t]*$'' THEN\\n          kinds[i] := ''remove'';\\n        ELSIF inner_text ~ ''^[ \\\\t]*(?:\\\\.{2,}|…+)[ \\\\t]*$'' THEN\\n          kinds[i] := ''barrier'';\\n        ELSIF inner_text ~* ''^[ \\\\t]*(?:/[ \\\\t]*)?(?:strike(?:[ \\\\t-]*(?:through|out))?|stroke[ \\\\t-]*out|cross[ \\\\t-]*through|del(?:eted)?|s)[ \\\\t]*$'' THEN\\n          IF inner_text ~ ''^[ \\\\t]*/'' THEN\\n            kinds[i] := ''close'';\\n            IF top > 0 THEN\\n              j := stack[top];\\n              top := top - 1;\\n              partner[i] := j;\\n              partner[j] := i;\\n            END IF;\\n          ELSE\\n            kinds[i] := ''open'';\\n            top := top + 1;\\n            stack[top] := i;\\n          END IF;\\n        ELSE\\n          colon := strpos(inner_text, '':'');\\n          head := CASE WHEN colon > 0 THEN left(inner_text, colon - 1) ELSE inner_text END;\\n          IF head !~* ''^[ \\\\t]*(?:/[ \\\\t]*)?(?:(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)[ \\\\t/-]+)*(?:(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)|(?:illegible|unclear|cut[ \\\\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)|(?:(?:left|right)[ \\\\t-]*page))(?:[ \\\\t/-]+(?:(?:(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)|(?:illegible|unclear|cut[ \\\\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)|(?:(?:left|right)[ \\\\t-]*page))|(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)))*\\\\??[ \\\\t]*$'' THEN\\n            kinds[i] := ''text'';\\n          ELSIF colon > 0 AND substr(inner_text, colon + 1) !~ ''^[ \\\\t\\\\r\\\\n]*$'' THEN\\n            kinds[i] := CASE WHEN $2 AND head ~* ''(?:^|[^a-z])(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)(?:[^a-z]|$)'' THEN ''barrier'' ELSE ''content'' END;\\n          ELSIF head ~* ''(?:^|[^a-z])(?:illegible|unclear|cut[ \\\\t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)(?:[^a-z]|$)'' THEN\\n            kinds[i] := ''barrier'';\\n          ELSIF head ~* ''(?:^|[^a-z])(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)(?:[^a-z]|$)'' THEN\\n            kinds[i] := CASE WHEN head ~ ''^[ \\\\t]*/'' THEN ''close'' ELSE ''open'' END;\\n            fam[i] := array_position(''{cross,struck,strike,stroke,scratch,del}''::text[], lower((regexp_match(head, ''(cross|struck|strike|stroke|scratch|del)'', ''i''))[1]));\\n          ELSE\\n            kinds[i] := ''remove'';\\n          END IF;\\n        END IF;\\n      END LOOP;\\n      ntok := i;\\n\\n      -- descriptive labels: an opener pairs with the next label of its family only when that one is a closer\\n      FOR i IN REVERSE ntok..1 LOOP\\n        IF fam[i] > 0 THEN\\n          next_fam[i] := last_fam[fam[i]];\\n          last_fam[fam[i]] := i;\\n        END IF;\\n      END LOOP;\\n      FOR i IN 1..ntok LOOP\\n        IF kinds[i] = ''open'' AND fam[i] > 0 AND next_fam[i] > 0 AND kinds[next_fam[i]] = ''close'' THEN\\n          partner[i] := next_fam[i];\\n          partner[next_fam[i]] := i;\\n        END IF;\\n      END LOOP;\\n\\n      i := 0;\\n      FOREACH tok IN ARRAY coalesce(tokens, ''{}'') LOOP\\n        i := i + 1;\\n        CONTINUE WHEN i <= skip_until;\\n        IF kinds[i] = ''text'' THEN\\n          m := m + 1; pkind[m] := ''text''; ptext[m] := tok;\\n        ELSIF kinds[i] = ''remove'' THEN\\n          m := m + 1; pkind[m] := ''sentinel''; ptext[m] := '''';\\n        ELSIF kinds[i] = ''barrier'' THEN\\n          m := m + 1; pkind[m] := ''barrier''; ptext[m] := chr(2);\\n        ELSIF kinds[i] = ''content'' THEN\\n          m := m + 1; pkind[m] := ''sentinel''; ptext[m] := '''';\\n          inner_text := left(substr(tok, strpos(tok, '':'') + 1), -1);\\n          IF inner_text <> '''' THEN\\n            m := m + 1; pkind[m] := ''text''; ptext[m] := inner_text;\\n          END IF;\\n          m := m + 1; pkind[m] := ''sentinel''; ptext[m] := '''';\\n        ELSIF partner[i] = 0 THEN\\n          m := m + 1; pkind[m] := ''barrier''; ptext[m] := chr(2);\\n        ELSIF $2 THEN\\n          m := m + 1; pkind[m] := ''barrier''; ptext[m] := chr(2);\\n          skip_until := partner[i];\\n        ELSE\\n          m := m + 1; pkind[m] := ''sentinel''; ptext[m] := '''';\\n        END IF;\\n      END LOOP;\\n\\n      WHILE k <= m LOOP\\n        IF pkind[k] <> ''sentinel'' THEN\\n          outn := outn + 1;\\n          out_text[outn] := ptext[k];\\n          k := k + 1;\\n          CONTINUE;\\n        END IF;\\n        r := k;\\n        q := k + 1;\\n        LOOP\\n          WHILE q <= m AND pkind[q] = ''text'' AND ptext[q] ~ ''^[ \\\\t]*$'' LOOP\\n            q := q + 1;\\n          END LOOP;\\n          EXIT WHEN q > m OR pkind[q] <> ''sentinel'';\\n          r := q;\\n          q := q + 1;\\n        END LOOP;\\n        had_space := false;\\n        WHILE outn > 0 LOOP\\n          trimmed := rtrim(out_text[outn], E'' \\\\t'');\\n          EXIT WHEN trimmed = out_text[outn];\\n          had_space := true;\\n          IF trimmed = '''' THEN\\n            outn := outn - 1;\\n          ELSE\\n            out_text[outn] := trimmed;\\n            EXIT;\\n          END IF;\\n        END LOOP;\\n        before_char := CASE WHEN outn > 0 THEN right(out_text[outn], 1) END;\\n        after_char := CASE WHEN r < m THEN left(ptext[r + 1], 1) END;\\n        IF after_char ~ ''[[:alnum:]\\\\u0300-\\\\u036f\\\\u1ab0-\\\\u1aff\\\\u1dc0-\\\\u1dff\\\\u20d0-\\\\u20ff\\\\ufe00-\\\\ufe0f\\\\ufe20-\\\\ufe2f-]'' AND (had_space OR before_char ~ ''[[:alnum:]\\\\u0300-\\\\u036f\\\\u1ab0-\\\\u1aff\\\\u1dc0-\\\\u1dff\\\\u20d0-\\\\u20ff\\\\ufe00-\\\\ufe0f\\\\ufe20-\\\\ufe2f-]'') THEN\\n          outn := outn + 1;\\n          out_text[outn] := '' '';\\n        END IF;\\n        k := r + 1;\\n      END LOOP;\\n\\n      RETURN coalesce(array_to_string(out_text[1:outn], ''''), '''');\\n    END\\n  $$;"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('function_description_search_text_sync', '{"type":"function","name":"description_search_text_sync","sql":"CREATE OR REPLACE FUNCTION description_search_text_sync()\\n  RETURNS TRIGGER\\n  LANGUAGE PLPGSQL\\n  AS $$\\n    BEGIN\\n      IF NEW.description IS NULL OR NEW.description = '''' THEN\\n        DELETE FROM description_search_text WHERE \\"assetId\\" = NEW.\\"assetId\\";\\n      ELSE\\n        INSERT INTO description_search_text (\\"assetId\\", \\"text\\")\\n        VALUES (NEW.\\"assetId\\", f_search_text(f_strip_page_markers(NEW.description, false)))\\n        ON CONFLICT (\\"assetId\\") DO UPDATE SET \\"text\\" = excluded.\\"text\\";\\n      END IF;\\n      RETURN NULL;\\n    END\\n  $$;"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_asset_exif_description_search_text_update', '{"type":"trigger","name":"asset_exif_description_search_text_update","sql":"CREATE OR REPLACE TRIGGER \\"asset_exif_description_search_text_update\\"\\n  AFTER UPDATE ON \\"asset_exif\\"\\n  FOR EACH ROW\\n  WHEN (OLD.description IS DISTINCT FROM NEW.description)\\n  EXECUTE FUNCTION description_search_text_sync();"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_asset_exif_description_search_text_insert', '{"type":"trigger","name":"asset_exif_description_search_text_insert","sql":"CREATE OR REPLACE TRIGGER \\"asset_exif_description_search_text_insert\\"\\n  AFTER INSERT ON \\"asset_exif\\"\\n  FOR EACH ROW\\n  WHEN (NEW.description IS NOT NULL AND NEW.description <> '''')\\n  EXECUTE FUNCTION description_search_text_sync();"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_description_search_text_trgm_idx', '{"type":"index","name":"description_search_text_trgm_idx","sql":"CREATE INDEX \\"description_search_text_trgm_idx\\" ON \\"description_search_text\\" USING gin (\\"text\\" gin_trgm_ops);"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_idx_ocr_search_search_text', '{"type":"index","name":"idx_ocr_search_search_text","sql":"CREATE INDEX \\"idx_ocr_search_search_text\\" ON \\"ocr_search\\" USING gin (f_search_text(\\"text\\") gin_trgm_ops);"}'::jsonb);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TRIGGER "asset_exif_description_search_text_update" ON "asset_exif";`.execute(db);
  await sql`DROP TRIGGER "asset_exif_description_search_text_insert" ON "asset_exif";`.execute(db);
  await sql`DROP INDEX "idx_ocr_search_search_text";`.execute(db);
  await sql`DROP TABLE "description_search_text";`.execute(db);
  await sql`DROP FUNCTION description_search_text_sync;`.execute(db);
  await sql`DROP FUNCTION f_strip_page_markers;`.execute(db);
  await sql`DROP FUNCTION f_search_text;`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'function_f_search_text';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'function_f_strip_page_markers';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'function_description_search_text_sync';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_asset_exif_description_search_text_update';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_asset_exif_description_search_text_insert';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_description_search_text_trgm_idx';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_idx_ocr_search_search_text';`.execute(db);
}
