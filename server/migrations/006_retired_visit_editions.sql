BEGIN;

CREATE VIEW webos_field_service.receipt_editions AS
    SELECT f.owner_subject AS subject,f.item,f.ordinal
    FROM webos_field_service.visit_receipt r JOIN webos_exchange.file_revision f ON f.revision=r.accepted
    UNION
    SELECT f.owner_subject,f.item,f.ordinal-1
    FROM webos_field_service.visit_receipt r JOIN webos_exchange.file_revision f ON f.revision=r.accepted
    UNION
    SELECT subject,item,edition FROM webos_field_service.charge_withdrawal WHERE source='recorded'
    UNION
    SELECT subject,item,edition-1 FROM webos_field_service.charge_withdrawal WHERE source='recorded';
REVOKE ALL ON webos_field_service.receipt_editions FROM PUBLIC;

CREATE FUNCTION webos_field_service.purge_unreferenced_editions(who text,file_id uuid,protected bigint[])
RETURNS TABLE(ordinals bigint[],attachments text[],pending boolean)
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
DECLARE kept bigint[];
BEGIN
    -- An imported withdrawal follows its portable history into a retained
    -- edition, but a private unreferenced copy has no separate receipt.
    SELECT ARRAY(
        SELECT unnest(protected)
        UNION
        SELECT w.edition FROM webos_field_service.charge_withdrawal w
        WHERE (w.subject,w.item)=(who,file_id)
          AND w.edition<=(SELECT max(k.ordinal) FROM unnest(protected) AS k(ordinal))
    ) INTO kept;

    DELETE FROM webos_field_service.visit_assignment a USING webos_field_service.visit_target t
    WHERE a.target=t.id AND (t.owner_subject,t.item)=(who,file_id)
      AND NOT EXISTS(SELECT FROM webos_field_service.visit_receipt r WHERE r.assignment=a.id);
    DELETE FROM webos_field_service.visit_target t WHERE (t.owner_subject,t.item)=(who,file_id)
      AND NOT EXISTS(SELECT FROM webos_field_service.visit_assignment a WHERE a.target=t.id);

    SELECT array_agg(r.ordinal ORDER BY r.ordinal) INTO ordinals FROM webos_files.revision r
    WHERE (r.subject,r.id)=(who,file_id) AND NOT r.ordinal=ANY(kept);
    pending:=false;
    IF ordinals IS NULL THEN RETURN NEXT; RETURN; END IF;
    DELETE FROM webos_field_service.charge_withdrawal w
    WHERE (w.subject,w.item)=(who,file_id) AND w.edition=ANY(ordinals) AND w.source='imported';

    PERFORM webos_files.prune_temporal_periods('webos_field_service.field_fact',who,file_id,kept);
    PERFORM webos_files.prune_temporal_periods('webos_field_service.attachment_period',who,file_id,kept);
    WITH unused AS (
        DELETE FROM webos_field_service.attachment a WHERE (a.subject,a.item)=(who,file_id)
          AND NOT EXISTS(SELECT FROM webos_field_service.attachment_period p
                         WHERE (p.subject,p.item,p.branch,p.path)=(a.subject,a.item,a.branch,a.path))
        RETURNING a.digest
    )
    SELECT array_agg(DISTINCT digest) INTO attachments FROM unused;
    RETURN NEXT;
END;
$$;

CREATE FUNCTION webos_field_service.purge_private_project(who text,file_id uuid) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT FROM webos_field_service.receipt_editions d WHERE (d.subject,d.item)=(who,file_id)) THEN
        RAISE EXCEPTION 'Signed Field Service receipts must be retained' USING ERRCODE='23503';
    END IF;
    RETURN (SELECT r.attachments FROM webos_field_service.purge_unreferenced_editions(who,file_id,'{}') r);
END;
$$;

REVOKE ALL ON FUNCTION webos_field_service.purge_private_project(text,uuid),
    webos_field_service.purge_unreferenced_editions(text,uuid,bigint[]) FROM PUBLIC;
INSERT INTO webos_files.private_project_cleanup(app,function_schema,function_name,edition_function,receipt_editions,capture_full_project)
VALUES('field-service','webos_field_service','purge_private_project','purge_unreferenced_editions','webos_field_service.receipt_editions',false);

-- The existing, unexpired command grant covers the exact visit receipt.
-- It can never become a grant to browse a retired owner's service book.
CREATE VIEW webos_field_service.retired_visit_receipt AS
SELECT a.id AS assignment,a.business,a.project,a.worker,t.owner_subject,t.item,t.branch,t.job,t.visit,
       r.request_id,f.ordinal,e.digest,e.accepted_at
FROM webos_field_service.visit_receipt r
JOIN webos_field_service.visit_assignment a ON (a.target,a.id)=(r.target,r.assignment)
JOIN webos_field_service.visit_target t ON t.id=r.target
JOIN webos_teams.project p ON (p.business,p.project,p.owner_subject,p.item,p.kind)
    =(a.business,a.project,t.owner_subject,t.item,'field-service')
JOIN webos_teams.project_grant g ON (g.business,g.project,g.subject,g.command)
    =(a.business,a.project,a.worker,'field-service.complete-visit')
JOIN webos_teams.member m ON (m.business,m.subject)=(g.business,g.subject)
JOIN webos_ledger.retired expired ON expired.subject=t.owner_subject
JOIN webos_exchange.file_revision f ON (f.revision,f.owner_subject,f.item)=(r.accepted,t.owner_subject,t.item)
JOIN webos_files.revision e ON (e.subject,e.id,e.ordinal,e.actor)=(t.owner_subject,t.item,f.ordinal,a.worker)
WHERE a.revoked_at IS NULL AND a.expires_at>clock_timestamp();
REVOKE ALL ON webos_field_service.retired_visit_receipt FROM PUBLIC;

CREATE OR REPLACE FUNCTION webos_field_service.my_visits() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who text:=webos_teams.actor('read');
BEGIN
    IF NOT webos_files.preview_available('field-service') THEN RAISE EXCEPTION 'Field Service preview unavailable' USING ERRCODE='42501'; END IF;
    RETURN coalesce((
        WITH visible AS (
        SELECT b.id AS business,b.name AS business_name,a.id AS assignment,v.title,v.scheduled,v.started,v.ended,v.notes,
            e.id::text||'.'||e.ordinal::text AS revision,
            CASE WHEN f.ordinal IS NOT NULL THEN e.id::text||'.'||f.ordinal::text END AS accepted
        FROM webos_field_service.visit_assignment a JOIN webos_field_service.visit_target t ON t.id=a.target
        JOIN webos_teams.project p ON (p.business,p.project,p.owner_subject,p.item)=(a.business,a.project,t.owner_subject,t.item)
        JOIN webos_teams.business b ON b.id=a.business
        JOIN webos_teams.project_grant g ON (g.business,g.project,g.subject,g.command)=(a.business,a.project,who,'field-service.complete-visit')
        JOIN webos_teams.member m ON (m.business,m.subject,m.role)=(p.business,p.owner_subject,'manager')
        JOIN webos_identity.account u ON u.subject=p.owner_subject AND NOT u.disabled
        JOIN webos_files.home h ON h.subject=p.owner_subject AND h.enabled AND h.state='ready'
        JOIN webos_files.home_permission hp ON (hp.subject,hp.operation,hp.allowed)=(h.subject,'read',true)
        JOIN webos_field_service.active_project e ON (e.subject,e.id)=(t.owner_subject,t.item)
        CROSS JOIN LATERAL webos_field_service.saved_visits(webos_field_service.read_fields(e.subject,e.id,e.ordinal)) v
        LEFT JOIN webos_field_service.visit_receipt r ON (r.target,r.assignment)=(t.id,a.id)
        LEFT JOIN webos_exchange.file_revision f ON f.revision=r.accepted
        WHERE a.worker=who AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()
          AND webos_teams.available_to(p.owner_subject) AND webos_files.app_available_to('field-service',p.owner_subject)
          AND (v.branch,v.job,v.visit)=(t.branch,t.job,t.visit)
          AND (f.ordinal IS NOT NULL OR v.ready AND v.schedule_digest=a.schedule_digest)
        UNION ALL
        SELECT b.id,b.name,r.assignment,v.title,v.scheduled,v.started,v.ended,v.notes,
            r.item::text||'.'||r.ordinal::text,r.item::text||'.'||r.ordinal::text
        FROM webos_field_service.retired_visit_receipt r JOIN webos_teams.business b ON b.id=r.business
        CROSS JOIN LATERAL webos_field_service.saved_visits(webos_field_service.read_fields(r.owner_subject,r.item,r.ordinal)) v
        WHERE r.worker=who AND (v.branch,v.job,v.visit)=(r.branch,r.job,r.visit)
        )
        SELECT jsonb_agg(jsonb_build_object('business',v.business,'businessName',v.business_name,'assignment',v.assignment,
            'title',v.title,'date',v.scheduled,'start',v.started,'end',v.ended,'notes',v.notes,
            'revision',v.revision,'acceptedRevision',v.accepted) ORDER BY v.scheduled,v.started,v.assignment)
        FROM visible v
    ),'[]');
END
$$;

CREATE OR REPLACE FUNCTION webos_field_service.complete_visit(team uuid,assignment_id uuid,request uuid,expected text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE who text; a webos_field_service.visit_assignment; target webos_field_service.visit_target; project webos_teams.project;
    entry webos_field_service.active_project; spec webos_files.project_codec; prior webos_field_service.visit_receipt;
    picked record; doc jsonb; payload bytea; stamp timestamptz; edition bigint; accepted_digest text;
    retained webos_field_service.retired_visit_receipt;
BEGIN
    PERFORM pg_advisory_xact_lock(4831,0);
    who:=webos_teams.actor('replace');
    SELECT * INTO a FROM webos_field_service.visit_assignment v WHERE (v.business,v.id,v.worker)=(team,assignment_id,who);
    IF NOT FOUND OR a.revoked_at IS NOT NULL OR a.expires_at<=clock_timestamp() THEN
        RAISE EXCEPTION 'Visit assignment unavailable' USING ERRCODE='42501';
    END IF;
    -- The original request may have lost its response before retirement.
    -- Return its immutable receipt without entering the active write path.
    SELECT r.* INTO retained FROM webos_field_service.retired_visit_receipt r
    JOIN webos_teams.project_grant g ON (g.business,g.project,g.subject,g.command)=
        (r.business,r.project,who,'field-service.complete-visit')
    WHERE (r.business,r.assignment,r.worker)=(team,assignment_id,who)
    FOR SHARE OF g;
    IF FOUND THEN
        IF (retained.request_id,retained.item::text||'.'||(retained.ordinal-1)::text) IS DISTINCT FROM (request,expected) THEN
            RAISE EXCEPTION 'This visit has already been completed' USING ERRCODE='WF409';
        END IF;
        RETURN jsonb_build_object('assignment',assignment_id,'requestId',request,
            'acceptedRevision',retained.item::text||'.'||retained.ordinal::text,
            'digest',retained.digest,'recordedAt',retained.accepted_at);
    END IF;
    project:=webos_teams.assigned_project(team,a.project,'field-service','field-service.complete-visit','replace');
    SELECT * INTO STRICT target FROM webos_field_service.visit_target t WHERE t.id=a.target;
    IF (target.owner_subject,target.item) IS DISTINCT FROM (project.owner_subject,project.item)
        OR NOT webos_files.app_available_to('field-service',project.owner_subject) THEN
        RAISE EXCEPTION 'Visit assignment unavailable' USING ERRCODE='42501';
    END IF;
    SELECT * INTO entry FROM webos_field_service.active_project e WHERE (e.subject,e.id)=(target.owner_subject,target.item);
    IF NOT FOUND THEN RAISE EXCEPTION 'Visit assignment unavailable' USING ERRCODE='42501'; END IF;
    IF request IS NULL OR expected IS NULL THEN RAISE EXCEPTION 'An exact revision and request ID are required' USING ERRCODE='22023'; END IF;
    SELECT * INTO prior FROM webos_field_service.visit_receipt r WHERE r.target=target.id;
    IF FOUND THEN
        SELECT f.ordinal INTO STRICT edition FROM webos_exchange.file_revision f
        WHERE (f.revision,f.owner_subject,f.item)=(prior.accepted,target.owner_subject,target.item);
        IF (prior.assignment,prior.request_id,entry.id::text||'.'||(edition-1)::text) IS DISTINCT FROM
                 (assignment_id,request,expected) THEN RAISE EXCEPTION 'This visit has already been completed' USING ERRCODE='WF409'; END IF;
        SELECT e.accepted_at,e.digest INTO STRICT stamp,accepted_digest FROM webos_files.revision e
        WHERE (e.subject,e.id,e.ordinal)=(target.owner_subject,target.item,edition);
    ELSE
        -- The command grant can complete this one visit without a launcher
        -- grant or general read access to the owner's file.
        IF expected IS DISTINCT FROM entry.id::text||'.'||entry.ordinal::text THEN
            RAISE EXCEPTION 'Project has a newer accepted revision' USING ERRCODE='WF409';
        END IF;
        IF NOT EXISTS(SELECT FROM webos_field_service.native_editions d
                WHERE (d.owner_subject,d.item,d.ordinal)=(entry.subject,entry.id,entry.ordinal)) THEN
            RAISE EXCEPTION 'Expected a saved Field Service edition' USING ERRCODE='WF409';
        END IF;
        SELECT * INTO STRICT spec FROM webos_files.project_codec WHERE codec='field-service/1-json-1';
        doc:=convert_from(webos_files.revision_bytes(entry.subject,entry.id,entry.ordinal),'UTF8')::jsonb;
        SELECT v.* INTO picked FROM webos_field_service.saved_visits(doc) v
          WHERE (v.branch,v.job,v.visit)=(target.branch,target.job,target.visit) AND v.ready AND v.schedule_digest=a.schedule_digest;
        IF NOT FOUND THEN RAISE EXCEPTION 'Visit has changed or is already complete' USING ERRCODE='WF409'; END IF;
        stamp:=clock_timestamp();
        edition:=entry.ordinal+1;
        doc:=jsonb_set(doc,picked.doc_path||ARRAY['completedAt'],to_jsonb(webos_field_service.completion_stamp(stamp)),true);
        payload:=webos_files.write_generated(spec,entry.subject,entry.id,edition,doc);
        IF entry.catalog AND octet_length(payload)>134217728 THEN
            RAISE EXCEPTION 'The accepted project exceeds 128 MiB' USING ERRCODE='22023';
        END IF;
        PERFORM webos_files.check_quota(entry.subject,octet_length(payload)-entry.size,0);
        accepted_digest:=encode(sha256(payload),'hex');
        INSERT INTO webos_files.revision(subject,id,ordinal,digest,actor,accepted_at,codec,export_size)
            VALUES(entry.subject,entry.id,edition,accepted_digest,who,stamp,spec.codec,octet_length(payload));
        INSERT INTO webos_field_service.visit_receipt VALUES(target.id,assignment_id,request,
            webos_exchange.reference(entry.subject,entry.id,edition));
    END IF;
    RETURN jsonb_build_object('assignment',assignment_id,'requestId',request,'acceptedRevision',entry.id::text||'.'||edition::text,
        'digest',accepted_digest,'recordedAt',stamp);
END
$$;

COMMIT;
