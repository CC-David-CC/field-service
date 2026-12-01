BEGIN;
CREATE SCHEMA webos_field_service;

-- Shape, ordered membership and primitive values each have their own
-- visibility periods. No object, array or portable project is stored as a value.
CREATE TABLE webos_field_service.field_fact (
    subject text, item uuid, path text[] CHECK (cardinality(path)<=28 AND octet_length(path::text)<=1050),
    since bigint, until bigint, slot integer CHECK(slot>0),
    kind text NOT NULL CHECK(kind IN ('object','array','scalar','date','time','money')),
    value jsonb, civil_day date, clock_time time, minor bigint,
    PRIMARY KEY(subject,item,path,since),
    FOREIGN KEY(subject,item) REFERENCES webos_files.item,
    FOREIGN KEY(subject,item,since) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(subject,item,until) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    CHECK(until>since),
    CHECK(CASE WHEN kind='scalar' THEN value IS NOT NULL AND jsonb_typeof(value) IN ('string','number','boolean','null')
        ELSE value IS NULL END),
    CHECK((kind='date')=(civil_day IS NOT NULL)),
    CHECK((kind='time')=(clock_time IS NOT NULL)),
    CHECK((kind='money')=(minor IS NOT NULL)),
    CHECK(abs(minor::numeric)<=9007199254740991)
);
CREATE UNIQUE INDEX field_service_current_field ON webos_field_service.field_fact(subject,item,path) WHERE until IS NULL;

-- A sibling branch can use the same relative attachment path independently.
CREATE TABLE webos_field_service.attachment (
    subject text, item uuid, branch text, path text, digest text NOT NULL REFERENCES webos_files.content,
    PRIMARY KEY(subject,item,branch,path),
    FOREIGN KEY(subject,item) REFERENCES webos_files.item
);
CREATE TABLE webos_field_service.attachment_period (
    subject text, item uuid, branch text, path text, since bigint, until bigint,
    PRIMARY KEY(subject,item,branch,path,since),
    FOREIGN KEY(subject,item,branch,path) REFERENCES webos_field_service.attachment,
    FOREIGN KEY(subject,item,since) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(subject,item,until) REFERENCES webos_files.revision(subject,id,ordinal) DEFERRABLE INITIALLY DEFERRED,
    CHECK(until>since)
);
CREATE UNIQUE INDEX field_service_current_attachment ON webos_field_service.attachment_period(subject,item,branch,path) WHERE until IS NULL;

ALTER TABLE webos_field_service.field_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE webos_field_service.attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE webos_field_service.attachment_period ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION webos_field_service.branches(doc jsonb) RETURNS TABLE(branch text,profile jsonb,book jsonb)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT '@primary',doc->'branch',doc
    UNION ALL SELECT e#>>'{branch,id}',e->'branch',e->'document'
    FROM jsonb_array_elements(doc->'branches') e
$$;

CREATE FUNCTION webos_field_service.validate_book(book jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE lists jsonb:=book#>'{backup,collections}'; records jsonb; name text; job jsonb; invoice jsonb; visit jsonb;
BEGIN
    IF jsonb_typeof(book) IS DISTINCT FROM 'object'
       OR book#>'{backup,format}' IS DISTINCT FROM '"field-service-backup"'
       OR book#>'{backup,version}' IS DISTINCT FROM '1'
       OR jsonb_typeof(lists) IS DISTINCT FROM 'object'
       OR jsonb_typeof(book#>'{backup,settings}') IS DISTINCT FROM 'object'
       OR jsonb_typeof(book->'files') IS DISTINCT FROM 'object'
       OR coalesce(book#>>'{backup,settings,currency}','USD') !~ '^[A-Z]{3}$' THEN
        RAISE EXCEPTION 'Expected a Field Service backup with settings and original attachments' USING ERRCODE='22023';
    END IF;
    FOREACH name IN ARRAY ARRAY['clients','requests','quotes','jobs','invoices','payments','expenses','timeEntries','events','team','products']
    LOOP
        records:=lists->name;
        IF jsonb_typeof(records) IS DISTINCT FROM 'array'
           OR EXISTS(SELECT FROM jsonb_array_elements(records) r
               WHERE jsonb_typeof(r) IS DISTINCT FROM 'object'
                  OR coalesce(r->>'id','') !~ '^[A-Za-z0-9_-]{1,64}$'
                  OR jsonb_typeof(r->'id') IS DISTINCT FROM 'string'
                  OR name IN ('team','products') AND jsonb_typeof(r->'name') IS DISTINCT FROM 'string')
           OR EXISTS(SELECT r->>'id' FROM jsonb_array_elements(records) r GROUP BY 1 HAVING count(*)>1) THEN
            RAISE EXCEPTION 'Invalid Field Service records in %',name USING ERRCODE='22023';
        END IF;
        IF name IN ('jobs','invoices','payments') AND EXISTS(
            SELECT FROM jsonb_array_elements(records) r
            WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(lists->'clients') c WHERE c->'id'=r->'clientId')
        ) THEN
            RAISE EXCEPTION 'A Field Service % record refers to an unknown client',name USING ERRCODE='22023';
        END IF;
    END LOOP;
    FOR invoice IN SELECT value FROM jsonb_array_elements(lists->'invoices') LOOP
        FOREACH name IN ARRAY ARRAY['jobIds','visitIds'] LOOP
            records:=invoice->name;
            IF records IS NULL OR records='null' THEN CONTINUE; END IF;
            IF jsonb_typeof(records)<>'array' OR EXISTS(SELECT FROM jsonb_array_elements(records) r
                    WHERE jsonb_typeof(r)<>'string' OR r#>>'{}' !~ '^[A-Za-z0-9_-]{1,128}$')
               OR EXISTS(SELECT value FROM jsonb_array_elements(records) GROUP BY value HAVING count(*)>1) THEN
                RAISE EXCEPTION 'Invalid Field Service invoice job or visit references' USING ERRCODE='22023';
            END IF;
        END LOOP;
    END LOOP;
    FOR job IN SELECT value FROM jsonb_array_elements(lists->'jobs') LOOP
        IF jsonb_typeof(job->'visits') IS DISTINCT FROM 'array'
           OR EXISTS(SELECT FROM jsonb_array_elements(job->'visits') v
               WHERE jsonb_typeof(v->'id') IS DISTINCT FROM 'string' OR v->>'id' !~ '^[A-Za-z0-9_-]{1,128}$')
           OR EXISTS(SELECT v->>'id' FROM jsonb_array_elements(job->'visits') v GROUP BY 1 HAVING count(*)>1) THEN
            RAISE EXCEPTION 'Invalid or duplicated Field Service visit' USING ERRCODE='22023';
        END IF;
        FOR visit IN SELECT value FROM jsonb_array_elements(job->'visits') LOOP
            IF nullif(visit->>'date','') IS NOT NULL AND
               (visit->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT pg_input_is_valid(visit->>'date','date')) THEN
                RAISE EXCEPTION 'Invalid Field Service visit date' USING ERRCODE='22023';
            END IF;
            IF nullif(visit->>'completedAt','') IS NOT NULL AND
               (visit->>'completedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
                OR NOT pg_input_is_valid(visit->>'completedAt','timestamptz')) THEN
                RAISE EXCEPTION 'Invalid Field Service visit completion time' USING ERRCODE='22023';
            END IF;
            IF nullif(visit->>'invoiceId','') IS NOT NULL AND NOT EXISTS(
                SELECT FROM jsonb_array_elements(lists->'invoices') i
                WHERE i->'id'=visit->'invoiceId' AND i->'clientId'=job->'clientId'
                   AND (i->'jobIds')?(job->>'id') AND (i->'visitIds')?(visit->>'id')
            ) THEN
                RAISE EXCEPTION 'A visit refers to an unrelated Field Service invoice' USING ERRCODE='22023';
            END IF;
        END LOOP;
    END LOOP;
    IF EXISTS(SELECT FROM jsonb_array_elements(lists->'quotes') q WHERE nullif(q->>'jobId','') IS NOT NULL
                  AND NOT EXISTS(SELECT FROM jsonb_array_elements(lists->'jobs') j WHERE j->'id'=q->'jobId'))
       OR EXISTS(SELECT FROM jsonb_array_elements(lists->'payments') p WHERE nullif(p->>'invoiceId','') IS NOT NULL
                  AND NOT EXISTS(SELECT FROM jsonb_array_elements(lists->'invoices') i
                      WHERE i->'id'=p->'invoiceId' AND i->'clientId'=p->'clientId')) THEN
        RAISE EXCEPTION 'A Field Service quote or payment refers to a missing or unrelated record' USING ERRCODE='22023';
    END IF;
END
$$;

CREATE FUNCTION webos_field_service.validate_project(doc jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE b record;
BEGIN
    IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc->'app' IS DISTINCT FROM '"field-service"'
       OR doc->'version' IS DISTINCT FROM '1' OR jsonb_typeof(doc->'projectId') IS DISTINCT FROM 'string'
       OR doc->>'projectId' !~ '^[A-Za-z0-9_-]{1,128}$'
       OR doc?'branches' AND (jsonb_typeof(doc->'branches') IS DISTINCT FROM 'array' OR NOT doc?'branch') THEN
        RAISE EXCEPTION 'Invalid Field Service project or schema' USING ERRCODE='22023';
    END IF;
    FOR b IN SELECT * FROM webos_field_service.branches(doc) LOOP
        IF b.branch IS DISTINCT FROM '@primary' OR doc?'branch' THEN
            IF jsonb_typeof(b.profile) IS DISTINCT FROM 'object'
               OR jsonb_typeof(b.profile->'id') IS DISTINCT FROM 'string' OR b.profile->>'id' !~ '^[A-Za-z0-9_-]{1,128}$'
               OR jsonb_typeof(b.profile->'name') IS DISTINCT FROM 'string'
               OR length(btrim(b.profile->>'name')) NOT BETWEEN 1 AND 80
               OR NOT EXISTS(SELECT FROM pg_catalog.pg_timezone_names t WHERE t.name=b.profile->>'zone')
               OR b.branch IS DISTINCT FROM '@primary' AND (b.book?'branch' OR b.book?'branches') THEN
                RAISE EXCEPTION 'Invalid Field Service branch profile' USING ERRCODE='22023';
            END IF;
        END IF;
        PERFORM webos_field_service.validate_book(b.book);
    END LOOP;
    IF EXISTS(SELECT candidate.profile->>'id' FROM webos_field_service.branches(doc) candidate WHERE candidate.profile IS NOT NULL
              GROUP BY 1 HAVING count(*)>1)
       OR EXISTS(SELECT lower(btrim(candidate.profile->>'name')) FROM webos_field_service.branches(doc) candidate
                 WHERE candidate.profile IS NOT NULL GROUP BY 1 HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Duplicate Field Service branch ID or name' USING ERRCODE='22023';
    END IF;
END
$$;
CREATE FUNCTION webos_field_service.fragments(doc jsonb)
RETURNS TABLE(path text[],slot integer,kind text,value jsonb)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    WITH RECURSIVE tree(path,slot,data) AS (
        SELECT ARRAY[]::text[],NULL::integer,doc
        UNION ALL
        SELECT t.path||e.key,e.slot,e.data FROM tree t
        CROSS JOIN LATERAL (
            SELECT 'k:'||k,NULL::integer,v
                FROM jsonb_each(CASE WHEN jsonb_typeof(t.data)='object' THEN t.data ELSE '{}' END) x(k,v)
            UNION ALL
            SELECT CASE
                WHEN v->>'id' ~ '^[A-Za-z0-9_-]{1,128}$' AND count(*) OVER(PARTITION BY v->>'id')=1 THEN 'i:'||(v->>'id')
                WHEN t.path[cardinality(t.path)]='k:branches' THEN 'b:'||(v#>>'{branch,id}')
                WHEN t.path[cardinality(t.path)]=ANY(ARRAY['k:assignees','k:jobIds','k:visitIds']) AND v#>>'{}' ~ '^[A-Za-z0-9_-]{1,128}$'
                    AND count(*) OVER(PARTITION BY v)=1 THEN 'm:'||(v#>>'{}')
                ELSE 'n:'||n::text END,n::integer,v
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.data)='array' THEN t.data ELSE '[]' END) WITH ORDINALITY x(v,n)
        ) e(key,slot,data)
        WHERE cardinality(t.path)<29
    )
    SELECT t.path,t.slot,CASE
        WHEN jsonb_typeof(t.data) IN ('object','array') THEN jsonb_typeof(t.data)
        WHEN t.path[cardinality(t.path)]=ANY(ARRAY['k:date','k:startDate','k:endDate','k:dueDate','k:issueDate'])
             AND t.data#>>'{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(t.data#>>'{}','date') THEN 'date'
        WHEN t.path[cardinality(t.path)]=ANY(ARRAY['k:start','k:end']) AND t.data#>>'{}' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN 'time'
        WHEN t.path[cardinality(t.path)]=ANY(ARRAY['k:amount','k:unitPrice','k:unitCost','k:laborRate'])
             AND jsonb_typeof(t.data)='number' THEN 'money'
        ELSE 'scalar' END,t.data
    FROM tree t
$$;

CREATE FUNCTION webos_field_service.attachment_refs(book jsonb) RETURNS TABLE(path text,size jsonb)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT att->>'path',att->'size'
    FROM jsonb_each(book#>'{backup,collections}') c
    CROSS JOIN LATERAL jsonb_array_elements(c.value) r
    CROSS JOIN LATERAL jsonb_array_elements(nullif(r->'attachments','null')) att
    WHERE c.key IN ('clients','requests','quotes','jobs','invoices')
    UNION ALL
    SELECT e#>>'{receipt,path}',e#>'{receipt,size}'
    FROM jsonb_array_elements(book#>'{backup,collections,expenses}') e WHERE e->'receipt'<>'null'
$$;
CREATE FUNCTION webos_field_service.store_attachments(who text,file_id uuid,edition bigint,doc jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ref record; raw bytea; checksum text;
BEGIN
    FOR ref IN
        WITH declared AS (
            SELECT c.branch,r.path,r.size FROM webos_field_service.branches(doc) c
            CROSS JOIN LATERAL webos_field_service.attachment_refs(c.book) r
        ), explicit AS (
            SELECT c.branch,f.key AS path,f.value AS encoded FROM webos_field_service.branches(doc) c
            CROSS JOIN LATERAL jsonb_each(c.book->'files') f
        )
        SELECT branch,path,min(d.size::text)::jsonb AS size,e.encoded,
               count(d.size)=count(*) AND count(DISTINCT d.size)=1 AS valid_size
        FROM declared d FULL JOIN explicit e USING(branch,path) GROUP BY branch,path,e.encoded
    LOOP
        IF NOT ref.valid_size OR jsonb_typeof(ref.size) IS DISTINCT FROM 'number'
           OR jsonb_typeof(ref.encoded) IS DISTINCT FROM 'string'
           OR ref.path IS NULL OR octet_length(ref.path)>256
           OR ref.path !~ '^(files/(clients|requests|quotes|jobs|invoices)|receipts)/[A-Za-z0-9_ .-]{1,160}$'
           OR strpos(ref.path,'..')>0 THEN
            RAISE EXCEPTION 'Missing, unreferenced or unsafe Field Service attachment' USING ERRCODE='22023';
        END IF;
        BEGIN
            raw:=decode(ref.encoded#>>'{}','base64');
        EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation THEN
            RAISE EXCEPTION 'Field Service attachment is not valid base64' USING ERRCODE='22023';
        END;
        IF octet_length(raw)>26214400 OR ref.size IS DISTINCT FROM to_jsonb(octet_length(raw))
           OR replace(encode(raw,'base64'),chr(10),'') IS DISTINCT FROM ref.encoded#>>'{}' THEN
            RAISE EXCEPTION 'Field Service attachment bytes differ from submitted metadata' USING ERRCODE='22023';
        END IF;
        checksum:=encode(sha256(raw),'hex');
        IF EXISTS(SELECT FROM webos_field_service.attachment a WHERE (a.subject,a.item,a.branch,a.path)=(who,file_id,ref.branch,ref.path)
                  AND a.digest<>checksum) THEN
            RAISE EXCEPTION 'A replacement file needs a new attachment path' USING ERRCODE='WF409';
        END IF;
        INSERT INTO webos_files.content(bytes) VALUES(raw) ON CONFLICT(digest) DO NOTHING;
        IF NOT EXISTS(SELECT FROM webos_files.content c WHERE c.digest=checksum AND c.bytes=raw) THEN
            RAISE EXCEPTION 'Field Service attachment digest differs from the original';
        END IF;
        INSERT INTO webos_field_service.attachment VALUES(who,file_id,ref.branch,ref.path,checksum) ON CONFLICT DO NOTHING;
    END LOOP;
    UPDATE webos_field_service.attachment_period a SET until=edition
    WHERE (a.subject,a.item)=(who,file_id) AND a.until IS NULL AND NOT EXISTS(
        SELECT FROM webos_field_service.branches(doc) c WHERE c.branch=a.branch AND (c.book->'files')?a.path);
    INSERT INTO webos_field_service.attachment_period(subject,item,branch,path,since)
    SELECT who,file_id,c.branch,f.path,edition FROM webos_field_service.branches(doc) c
    CROSS JOIN LATERAL jsonb_object_keys(c.book->'files') f(path)
    WHERE NOT EXISTS(SELECT FROM webos_field_service.attachment_period a
        WHERE (a.subject,a.item,a.branch,a.path)=(who,file_id,c.branch,f.path) AND a.until IS NULL);
END;
$$;

CREATE FUNCTION webos_field_service.read_attachments(who text,file_id uuid,edition bigint,scope text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT coalesce(jsonb_object_agg(p.path,replace(encode(c.bytes,'base64'),chr(10),'')),'{}')
    FROM webos_field_service.attachment_period p JOIN webos_field_service.attachment a USING(subject,item,branch,path)
    JOIN webos_files.content c ON c.digest=a.digest
    WHERE (p.subject,p.item,p.branch)=(who,file_id,scope) AND p.since<=edition AND (p.until IS NULL OR p.until>edition)
$$;

CREATE FUNCTION webos_field_service.portable_files(doc jsonb,who text,file_id uuid,edition bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT (doc||jsonb_build_object('files',webos_field_service.read_attachments(who,file_id,edition,'@primary')))
        || CASE WHEN doc?'branches' THEN jsonb_build_object('branches',(
            SELECT coalesce(jsonb_agg(jsonb_set(x,'{document,files}',
                webos_field_service.read_attachments(who,file_id,edition,x#>>'{branch,id}')) ORDER BY n),'[]')
            FROM jsonb_array_elements(doc->'branches') WITH ORDINALITY e(x,n))) ELSE '{}' END
$$;

CREATE FUNCTION webos_field_service.without_files(doc jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT (doc-'files') || CASE WHEN doc?'branches' THEN jsonb_build_object('branches',(
        SELECT coalesce(jsonb_agg(jsonb_set(x,'{document}',(x->'document')-'files') ORDER BY n),'[]')
        FROM jsonb_array_elements(doc->'branches') WITH ORDINALITY e(x,n))) ELSE '{}' END
$$;

CREATE FUNCTION webos_field_service.read_fields(who text,file_id uuid,edition bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog SET jit=off AS $$
DECLARE rows jsonb; layer jsonb:='{}'; depth integer; height integer;
BEGIN
    SELECT max(cardinality(n.path)),jsonb_agg(jsonb_build_object('path',n.path,'slot',n.slot,'kind',n.kind,'value',
        CASE n.kind WHEN 'date' THEN to_jsonb(to_char(n.civil_day,'YYYY-MM-DD'))
        WHEN 'time' THEN to_jsonb(to_char(DATE '2000-01-01'+n.clock_time,'HH24:MI'))
        WHEN 'money' THEN to_jsonb(n.minor) ELSE n.value END))
    INTO height,rows FROM webos_field_service.field_fact n
    WHERE (n.subject,n.item)=(who,file_id) AND n.since<=edition AND (n.until IS NULL OR n.until>edition);
    IF height IS NULL THEN RAISE EXCEPTION 'Missing accepted Field Service edition'; END IF;
    FOR depth IN REVERSE height..0 LOOP
        WITH nodes AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(rows) AS n(path text[],slot integer,kind text,value jsonb)),
        children AS (
            SELECT n.path[1:depth] AS parent,
                jsonb_object_agg(substr(n.path[depth+1],3),layer->n.path::text) FILTER(WHERE n.slot IS NULL) AS object_members,
                jsonb_agg(layer->n.path::text ORDER BY n.slot) FILTER(WHERE n.slot IS NOT NULL) AS array_members
            FROM nodes n WHERE cardinality(n.path)=depth+1 GROUP BY 1
        )
        SELECT coalesce(jsonb_object_agg(n.path::text,CASE n.kind WHEN 'object' THEN coalesce(c.object_members,'{}')
                 WHEN 'array' THEN coalesce(c.array_members,'[]') ELSE coalesce(n.value,'null') END),'{}')
        INTO layer FROM nodes n LEFT JOIN children c ON c.parent=n.path WHERE cardinality(n.path)=depth;
    END LOOP;
    RETURN layer->'{}';
END;
$$;

CREATE FUNCTION webos_field_service.read_native(who text,file_id uuid,edition bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT webos_field_service.portable_files(webos_field_service.read_fields(who,file_id,edition),who,file_id,edition)
$$;

CREATE FUNCTION webos_field_service.write_native(who text,file_id uuid,edition bigint,doc jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
DECLARE old_doc jsonb;
BEGIN
    PERFORM webos_field_service.validate_project(doc);
    IF EXISTS(
        SELECT FROM webos_field_service.branches(doc) b
        CROSS JOIN LATERAL webos_field_service.fragments(b.book-'files'-'branches') f
        WHERE f.path[cardinality(f.path)]=ANY(ARRAY['k:amount','k:unitPrice','k:unitCost','k:laborRate'])
          AND CASE jsonb_typeof(f.value) WHEN 'null' THEN false WHEN 'number' THEN
                f.value::numeric<>trunc(f.value::numeric) OR abs(f.value::numeric)>9007199254740991
                OR b.book#>>'{backup,settings,currency}'='JPY' AND mod(f.value::numeric,100)<>0
              ELSE true END
    ) THEN
        RAISE EXCEPTION 'Field Service amounts must be exact integers in the branch currency' USING ERRCODE='22023';
    END IF;
    IF EXISTS(SELECT FROM webos_field_service.field_fact f WHERE (f.subject,f.item)=(who,file_id)) THEN
        old_doc:=webos_field_service.read_fields(who,file_id,edition-1);
        IF old_doc->>'projectId' IS NOT NULL AND old_doc->>'projectId' IS DISTINCT FROM doc->>'projectId' THEN
            RAISE EXCEPTION 'Field Service project identity cannot change' USING ERRCODE='WF409';
        END IF;
    END IF;
    WITH incoming AS MATERIALIZED (
        SELECT p.path,p.slot,p.kind,CASE WHEN p.kind='scalar' THEN coalesce(p.value,'null') END AS value,
            CASE WHEN p.kind='date' THEN (p.value#>>'{}')::date END AS civil_day,
            CASE WHEN p.kind='time' THEN (p.value#>>'{}')::time END AS clock_time,
            CASE WHEN p.kind='money' THEN p.value::numeric::bigint END AS minor
        FROM webos_field_service.fragments(webos_field_service.without_files(doc)) p
    ), ended AS (
        UPDATE webos_field_service.field_fact n SET until=edition
        WHERE (n.subject,n.item)=(who,file_id) AND n.until IS NULL AND NOT EXISTS(
            SELECT FROM incoming p WHERE p.path=n.path AND (n.slot,n.kind,n.value,n.civil_day,n.clock_time,n.minor)
                IS NOT DISTINCT FROM (p.slot,p.kind,p.value,p.civil_day,p.clock_time,p.minor))
        RETURNING n.path
    )
    INSERT INTO webos_field_service.field_fact(subject,item,path,since,slot,kind,value,civil_day,clock_time,minor)
    SELECT who,file_id,p.path,edition,p.slot,p.kind,p.value,p.civil_day,p.clock_time,p.minor
    FROM incoming p LEFT JOIN ended e USING(path) WHERE e.path IS NOT NULL OR NOT EXISTS(
        SELECT FROM webos_field_service.field_fact n WHERE (n.subject,n.item,n.path)=(who,file_id,p.path) AND n.until IS NULL);
    PERFORM webos_field_service.store_attachments(who,file_id,edition,doc);
EXCEPTION WHEN data_exception OR integrity_constraint_violation OR raise_exception THEN
    RAISE EXCEPTION 'Invalid Field Service register (%).',SQLERRM USING ERRCODE='22023';
END;
$$;

CREATE VIEW webos_field_service.native_editions AS
    SELECT r.subject AS owner_subject,r.id AS item,r.ordinal,n.value#>>'{}' AS document_key
    FROM webos_files.revision r JOIN webos_field_service.field_fact n ON (n.subject,n.item,n.path)=(r.subject,r.id,ARRAY['k:projectId'])
        AND n.since<=r.ordinal AND (n.until IS NULL OR n.until>r.ordinal)
    WHERE r.codec='field-service/1-json-1';
INSERT INTO webos_files.project_codec VALUES('field-service/1-json-1','field-service','webos_field_service','write_native','read_native');
INSERT INTO webos_files.project_extension VALUES('.fieldservice','field-service/1-json-1');
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA webos_field_service FROM PUBLIC;
COMMIT;
