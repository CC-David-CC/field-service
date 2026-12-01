BEGIN;
CREATE TABLE webos_field_service.charge_withdrawal (
    subject text, item uuid, branch text, job text, charge text,
    edition bigint NOT NULL, decision_digest text NOT NULL CHECK (decision_digest ~ '^[0-9a-f]{64}$'),
    source text NOT NULL CHECK (source IN ('imported','recorded')),
    PRIMARY KEY (subject,item,branch,job,charge),
    FOREIGN KEY (subject,item,edition) REFERENCES webos_files.revision(subject,id,ordinal)
);
ALTER TABLE webos_field_service.charge_withdrawal ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION webos_field_service.draft_charges(doc jsonb)
RETURNS TABLE(branch text,job text,charge text,detail jsonb,currency text,digest text)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
    SELECT b.branch,j->>'id',c->>'id',c,coalesce(b.book#>>'{backup,settings,currency}','USD'),
        encode(sha256(convert_to(jsonb_build_array(coalesce(b.book#>>'{backup,settings,currency}','USD'),c)::text,'UTF8')),'hex')
    FROM webos_field_service.branches(doc) b
    CROSS JOIN LATERAL jsonb_array_elements(b.book#>'{backup,collections,jobs}') j
    CROSS JOIN LATERAL jsonb_array_elements(j->'extraCharges') c
$$;

CREATE FUNCTION webos_field_service.record_charge_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE candidate jsonb; prior jsonb; signed record; has_prior boolean;
BEGIN
    IF NEW.codec IS DISTINCT FROM 'field-service/1-json-1' THEN RETURN NEW; END IF;
    candidate:=webos_field_service.read_fields(NEW.subject,NEW.id,NEW.ordinal);
    IF EXISTS(
        SELECT FROM webos_field_service.branches(candidate) b
        CROSS JOIN LATERAL jsonb_array_elements(b.book#>'{backup,collections,jobs}') j
        CROSS JOIN LATERAL jsonb_array_elements(j->'extraCharges') c
        WHERE jsonb_typeof(c) IS DISTINCT FROM 'object'
            OR jsonb_typeof(c->'id') IS DISTINCT FROM 'string' OR c->>'id' !~ '^[A-Za-z0-9_-]{1,128}$'
            OR jsonb_typeof(c->'title') IS DISTINCT FROM 'string' OR length(btrim(c->>'title')) NOT BETWEEN 1 AND 120
            OR jsonb_typeof(c->'reason') IS DISTINCT FROM 'string' OR length(btrim(c->>'reason')) NOT BETWEEN 1 AND 500
            OR jsonb_typeof(c->'amount') IS DISTINCT FROM 'number'
            OR CASE WHEN jsonb_typeof(c->'amount')='number' THEN (c->'amount')::numeric<=0 ELSE true END
            OR c?'withdrawal' AND (jsonb_typeof(c->'withdrawal') IS DISTINCT FROM 'string'
                OR length(btrim(c->>'withdrawal')) NOT BETWEEN 1 AND 500)
            OR c?'evidence' AND (jsonb_typeof(c->'evidence') IS DISTINCT FROM 'string' OR NOT EXISTS(
                SELECT FROM jsonb_array_elements(nullif(j->'attachments','null')) a WHERE a->'path'=c->'evidence'))
    ) OR EXISTS(
        SELECT c.branch,c.job,c.charge FROM webos_field_service.draft_charges(candidate) c GROUP BY 1,2,3 HAVING count(*)>1
    ) THEN RAISE EXCEPTION 'Invalid or duplicated Field Service disputed charge' USING ERRCODE='22023'; END IF;
    IF EXISTS(
        SELECT FROM webos_field_service.charge_withdrawal w WHERE (w.subject,w.item)=(NEW.subject,NEW.id)
        AND NOT EXISTS(SELECT FROM webos_field_service.draft_charges(candidate) c
                       WHERE (c.branch,c.job,c.charge,c.digest)=(w.branch,w.job,w.charge,w.decision_digest))
    ) THEN RAISE EXCEPTION 'An accepted withdrawal and its evidence must remain in the job history' USING ERRCODE='WF409'; END IF;
    FOR signed IN
        SELECT c.* FROM webos_field_service.draft_charges(candidate) c WHERE c.detail?'withdrawal'
        AND NOT EXISTS(SELECT FROM webos_field_service.charge_withdrawal w
            WHERE (w.subject,w.item,w.branch,w.job,w.charge)=(NEW.subject,NEW.id,c.branch,c.job,c.charge))
    LOOP
        IF NEW.actor IS DISTINCT FROM NEW.subject THEN
            RAISE EXCEPTION 'The project owner records charge withdrawals' USING ERRCODE='42501';
        END IF;
        SELECT EXISTS(SELECT FROM webos_files.revision r WHERE (r.subject,r.id,r.ordinal,r.codec)=
            (NEW.subject,NEW.id,NEW.ordinal-1,'field-service/1-json-1')) INTO has_prior;
        IF has_prior THEN
            prior:=webos_field_service.read_fields(NEW.subject,NEW.id,NEW.ordinal-1);
            IF NOT EXISTS(SELECT FROM webos_field_service.draft_charges(prior) c
                WHERE (c.branch,c.job,c.charge,c.currency,c.detail)=
                    (signed.branch,signed.job,signed.charge,signed.currency,signed.detail-'withdrawal')) THEN
                RAISE EXCEPTION 'Save the dispute before withdrawing the charge' USING ERRCODE='WF409';
            END IF;
        END IF;
        INSERT INTO webos_field_service.charge_withdrawal VALUES(NEW.subject,NEW.id,signed.branch,signed.job,signed.charge,
            NEW.ordinal,signed.digest,CASE WHEN has_prior THEN 'recorded' ELSE 'imported' END);
    END LOOP;
    RETURN NEW;
END
$$;
CREATE TRIGGER z_field_service_charge_withdrawal AFTER INSERT ON webos_files.revision
    FOR EACH ROW EXECUTE FUNCTION webos_field_service.record_charge_withdrawal();
REVOKE ALL ON FUNCTION webos_field_service.draft_charges(jsonb),webos_field_service.record_charge_withdrawal() FROM PUBLIC;
COMMIT;
