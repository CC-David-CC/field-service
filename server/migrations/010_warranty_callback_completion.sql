BEGIN;

CREATE OR REPLACE FUNCTION webos_field_service.can_link_equipment(candidate uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
    IF to_regclass('webos_property.vacant_check') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_property.vacant_check v WHERE v.visit=candidate) THEN RETURN false; END IF;
    END IF;
    IF to_regclass('webos_turnover.report') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_turnover.report r WHERE r.assignment=candidate)
            OR EXISTS(SELECT FROM webos_turnover.revisit v WHERE v.visit=candidate AND v.cancelled_at IS NULL) THEN
            RETURN false;
        END IF;
    END IF;
    IF to_regclass('webos_turnover.restoration_visit') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_turnover.restoration_visit v WHERE v.assignment=candidate) THEN RETURN false; END IF;
    END IF;
    IF to_regclass('webos_assets.warranty_callback') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_assets.warranty_callback c WHERE c.id=candidate) THEN RETURN false; END IF;
    END IF;
    RETURN true;
END $$;

CREATE OR REPLACE FUNCTION webos_field_service.complete_standalone_visit(team uuid,assignment_id uuid,request uuid,expected text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who text;
BEGIN
    PERFORM pg_advisory_xact_lock(4831,0);
    who:=webos_teams.actor('replace');
    IF to_regclass('webos_property.vacant_check') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_property.vacant_check c WHERE (c.visit,c.business,c.worker)=(assignment_id,team,who)) THEN
            RAISE EXCEPTION 'Finish this visit in Vacant property checks' USING ERRCODE='WF409'; END IF;
    END IF;
    IF to_regclass('webos_turnover.restoration_visit') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_turnover.restoration_visit v JOIN webos_turnover.restoration_loss l ON l.id=v.loss
            WHERE (v.assignment,l.business,v.worker)=(assignment_id,team,who)) THEN
            RAISE EXCEPTION 'Finish this visit in Restoration' USING ERRCODE='WF409'; END IF;
    END IF;
    IF to_regclass('webos_assets.service_visit') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_assets.service_visit v JOIN webos_assets.service_plan p ON p.id=v.plan
            WHERE (v.assignment,p.business,v.worker)=(assignment_id,team,who)) THEN
            RAISE EXCEPTION 'Finish this visit in Equipment service' USING ERRCODE='WF409'; END IF;
    END IF;
    IF to_regclass('webos_assets.warranty_callback') IS NOT NULL THEN
        IF EXISTS(SELECT FROM webos_assets.warranty_callback c JOIN webos_assets.warranty_installation i ON i.id=c.installation
            WHERE (c.id,i.business,c.worker)=(assignment_id,team,who)) THEN
            RAISE EXCEPTION 'Finish this visit in Warranty callbacks' USING ERRCODE='WF409'; END IF;
    END IF;
    RETURN webos_field_service.complete_visit(team,assignment_id,request,expected);
END $$;

COMMIT;
