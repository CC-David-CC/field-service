BEGIN;

-- Eligibility of an owner is independent of the worker’s visit grant.

CREATE OR REPLACE FUNCTION webos_field_service.my_visits() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who text:=webos_teams.actor('read');
BEGIN
    IF NOT webos_files.preview_available('field-service') THEN RAISE EXCEPTION 'Field Service preview unavailable' USING ERRCODE='42501'; END IF;
    RETURN coalesce((
        SELECT jsonb_agg(jsonb_build_object('business',b.id,'businessName',b.name,'assignment',a.id,'title',v.title,
            'date',v.scheduled,'start',v.started,'end',v.ended,'notes',v.notes,'revision',e.id::text||'.'||e.ordinal::text,
            'acceptedRevision',CASE WHEN f.ordinal IS NOT NULL THEN e.id::text||'.'||f.ordinal::text END)
            ORDER BY v.scheduled,v.started,a.id)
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
    ),'[]');
END
$$;

CREATE OR REPLACE FUNCTION webos_field_service.complete_visit(team uuid,assignment_id uuid,request uuid,expected text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE who text; a webos_field_service.visit_assignment; target webos_field_service.visit_target; project webos_teams.project;
    entry webos_field_service.active_project; spec webos_files.project_codec; prior webos_field_service.visit_receipt;
    picked record; doc jsonb; payload bytea; stamp timestamptz; edition bigint; accepted_digest text;
BEGIN
    PERFORM pg_advisory_xact_lock(4831,0);
    who:=webos_teams.actor('replace');
    SELECT * INTO a FROM webos_field_service.visit_assignment v WHERE (v.business,v.id,v.worker)=(team,assignment_id,who);
    IF NOT FOUND OR a.revoked_at IS NOT NULL OR a.expires_at<=clock_timestamp() THEN
        RAISE EXCEPTION 'Visit assignment unavailable' USING ERRCODE='42501';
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
