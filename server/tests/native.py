"""Field Service replay through the non-owner WebOS Files database role."""
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import base64
import json
import secrets
import time
from uuid import uuid4

import psycopg


def replay(database, starter, reference, *, catalog=False, registered=False, retirement=False, migrations=()):
    release_restore = registered and database == 'webos_qa_lantern_financing_verified01'
    if retirement:
        expected,count = ('webos_qa_retired_hiring_package01',228) if migrations else ('webos_qa_retired_field_service_package01',230)
        if not registered or database!=expected:
            raise ValueError('Use the isolated Field Service retirement restore')
    elif not (database.startswith('webos_qa_field_service') or release_restore):
        raise ValueError('Use an isolated Field Service database')
    checks=[]
    subject=None
    with psycopg.connect(dbname=database) as db:
        sql=db.execute
        sql("SET LOCAL statement_timeout='65s'")
        if retirement:
            assert sql('SELECT count(*) FROM webos_release.migration').fetchone()==(count,)
            if migrations:
                sql('SET LOCAL ROLE webos_live_migrator')
                for migration in migrations:
                    sql(migration)
                sql('RESET ROLE')
        epochs=sql('SELECT t.epoch::text,a.epoch::text FROM webos_files.tree_authority t '
                   'CROSS JOIN webos_files.admission_authority a').fetchone()

        def check(label,result):
            assert result,label
            checks.append(label)

        def account(*previews):
            subject,sid='user:'+str(uuid4()),str(uuid4())
            x,y=(secrets.token_urlsafe(32) for _ in range(2))
            sql('INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES(%s,%s,%s,1)',
                (subject,'qafield'+uuid4().hex[:12],'unusable'))
            sql('INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,%s,%s,%s)',
                (secrets.token_urlsafe(32),sid,subject,int(time.time())+1600,x,y))
            if not registered:
                sql('INSERT INTO webos_teams.enrolled VALUES(%s)',(subject,))
                for app in previews:
                    sql('INSERT INTO webos_files.app_preview VALUES(%s,%s)',(app,subject))
            return subject,sid,x,y,*epochs

        @contextmanager
        def session(identity, ready=True):
            nonlocal subject
            subject=identity[0]
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_files')
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                for key,value in zip(('subject','session','key_x','key_y','tree_epoch','admission_epoch'),identity,strict=True):
                    sql('SELECT set_config(%s,%s,true)',('webos_files.'+key,value))
                if ready and sql('SELECT webos_files.open_home()').fetchone()==('pending',):
                    sql("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                sql('RESET ROLE')

        def ref(row):
            return f'{row[0]}.{row[1]}'

        ids={}
        written={}

        def item(path):
            return ids.setdefault(path, uuid4())

        def catalog_row(row):
            project, _, accepted, digest, size = row[:5]
            return project, int(accepted.rsplit('.',1)[1]), digest, size

        def save(path,document,prior=None):
            body=json.dumps(document,ensure_ascii=False).encode()
            if catalog:
                row=catalog_row(sql('SELECT * FROM webos_field_service.save_project(%s,%s,%s,%s)',
                    (item(path),path,ref(prior) if prior else None,body)).fetchone())
                written.setdefault(subject,set()).add(row[0])
                return row
            return sql('SELECT * FROM webos_files.accept_transfer(%s,%s,%s,%s,%s)',
                       ([path],prior[2] if prior else None,body,sha256(body).hexdigest(),ref(prior) if prior else None)).fetchone()

        def opened(path,row):
            if catalog:
                binary,=sql('SELECT body FROM webos_field_service.open_project(%s,%s)',(item(path),ref(row))).fetchone()
            else:
                binary,=sql('SELECT webos_files.open_generated(%s,%s,%s)',([path],row[0],row[1])).fetchone()
            assert row[2]==sha256(binary).hexdigest() and row[3]==len(binary)
            return json.loads(binary)

        def reject(label,code,operation):
            try:
                with db.transaction():
                    operation()
            except psycopg.Error as error:
                assert error.sqlstate==code,(label,error.sqlstate,str(error))
            else:
                raise AssertionError(label)
            checks.append(label)

        manager=account('field-service')
        ordinary=account()
        outsider=account('field-service')
        path='TREE-004.fieldservice'
        first_attachment,=starter['files']
        if registered and not retirement:
            with session(ordinary):
                reject('The catalog stays restricted during preview','42501',
                       lambda:sql('SELECT * FROM webos_field_service.list_projects(NULL)'))
            sql("INSERT INTO webos_files.released_app VALUES ('field-service')")
            sql('INSERT INTO webos_teams.registered_access VALUES (true)')
        with session(manager):
            first=save(path,starter)
            check('The ZIP starter reconstructs exactly',opened(path,first)==starter)
            accepted=save(path,reference,first)
            check('The accepted invoice, client, visits and receipts reconstruct exactly',opened(path,accepted)==reference)
            check('Generated revisions advance once on a successful change',accepted[1]==first[1]+1 and accepted[2]!=first[2])
            reject('Stale writer cannot replace the latest report','WF409',lambda:save(path,starter,first))
            bad=deepcopy(reference)
            bad['backup']['collections']['jobs'][0]['visits'][0]['date']='2026-11-31'
            reject('Invalid service date is refused','22023',lambda:save(path,bad,accepted))
            bad=deepcopy(reference)
            bad['backup']['collections']['payments'][0]['invoiceId']='unrelated-invoice'
            reject('A payment cannot point to an unrelated invoice','22023',lambda:save(path,bad,accepted))
            bad=deepcopy(reference)
            bad['backup']['collections']['payments'][0]['amount']+=0.5
            reject('A half-cent payment is refused','22023',lambda:save(path,bad,accepted))
            bad=deepcopy(reference)
            bad['app']='invoicing'
            reject('A different app cannot use the Field Service extension','22023',lambda:save(path,bad,accepted))
            bad=deepcopy(reference)
            replaced=base64.b64encode(b'x'*len(base64.b64decode(bad['files'][first_attachment]))).decode()
            bad['files'][first_attachment]=replaced
            reject('Replacing an original requires a different attachment path','WF409',lambda:save(path,bad,accepted))
            bad['files'][first_attachment]='#not base64'
            reject('A malformed attachment cannot partially save','22023',lambda:save(path,bad,accepted))
            check('Rejected writes leave the accepted document intact',opened(path,accepted)==reference)
            copy='Exported TREE-004.fieldservice'
            copied=save(copy,opened(path,accepted))
            check('Generated bytes reimport as a distinct project in Files',copied[0]!=accepted[0] and opened(copy,copied)==reference)
            regions=deepcopy(starter)
            regions['branch']={'id':'london','name':'London fixture','zone':'Europe/London'}
            regions['backup']['settings']['currency']='GBP'
            tokyo={k:deepcopy(regions[k]) for k in ('backup','files')}
            tokyo['backup']['settings']['currency']='JPY'
            tokyo['backup']['collections']['payments'][0]['amount']=98700
            tokyo['files'][first_attachment]=replaced
            regions['branches']=[{'branch':{'id':'tokyo','name':'Tokyo fixture','zone':'Asia/Tokyo'},'document':tokyo}]
            regional='Regional jobs.fieldservice'
            current=save(regional,regions)
            check('London and Tokyo retain separate currencies, local facts and original paths',opened(regional,current)==regions)
            tokyo['backup']['collections']['payments'][0]['amount']=98701
            reject('A fractional yen is refused','22023',lambda:save(regional,regions,current))
            reject('The Files runtime role cannot read raw Field Service facts','42501',lambda:sql('SELECT * FROM webos_field_service.field_fact'))

        with session(ordinary):
            if registered:
                accepted_copy=save('Ordinary work visit.fieldservice',starter)
                check('An ordinary account can reopen its own visit project',
                      opened('Ordinary work visit.fieldservice',accepted_copy)==starter)
            else:
                reject('An ordinary account cannot import a project for the restricted app',
                       '42501',lambda:save('Unenrolled.fieldservice',starter))
        with session(outsider):
            reject('Knowing a project ID and revision does not grant access','WF404' if catalog else 'WF409',lambda:opened(path,accepted))
        with session(manager):
            check('A fresh transaction rebuilds the accepted report under its owner',opened(path,accepted)==reference)

        encoded=reference['files'][first_attachment]
        check('SQL points to the unaltered original attachment bytes',sql(
            'SELECT c.bytes FROM webos_field_service.attachment a JOIN webos_files.content c ON c.digest=a.digest '
            'WHERE (a.subject,a.item,a.branch,a.path)=(%s,%s,%s,%s)',
            (manager[0],accepted[0],'@primary',first_attachment)).fetchone()==(base64.b64decode(encoded),))
        durations=sql("SELECT since,until,civil_day::text FROM webos_field_service.field_fact WHERE (subject,item,path)=(%s,%s,"
            "ARRAY['k:backup','k:collections','k:jobs','i:tree004','k:visits','i:visit1','k:date']) ORDER BY since",
            (manager[0],accepted[0])).fetchall()
        check('SQL retains the original and rescheduled dates with the same visit ID',
              durations==[(first[1],accepted[1],'2026-11-05'),(accepted[1],None,'2026-11-10')])
        check('Generated administrative revisions store zero serialized project blobs',sql(
            "SELECT count(*) FROM webos_files.revision r JOIN webos_files.content c USING(digest) "
            "WHERE r.subject=%s AND r.codec='field-service/1-json-1'",(manager[0],)).fetchone()==(0,))
        team=uuid4()
        other_team=uuid4()
        worker=account('field-service')
        robot=account()
        if registered:
            sql('INSERT INTO webos_files.command_only_account VALUES(%s)',(robot[0],))
        route_path='Rain reschedule.fieldservice'

        def options(row):
            if catalog:
                return sql('SELECT webos_field_service.catalog_visit_options(%s,%s,%s)',
                           (team,item(route_path),ref(row))).fetchone()[0]
            return sql('SELECT webos_field_service.visit_options(%s,%s,%s)',(team,[route_path],ref(row))).fetchone()[0]

        def assigned():
            return sql('SELECT webos_field_service.my_visits()').fetchone()[0]

        def assign(row,visit,identity):
            if catalog:
                return sql("SELECT webos_field_service.catalog_assign_visit(%s,%s,%s,'@primary','tree004',%s,%s,60)",
                           (team,item(route_path),ref(row),visit,identity[0])).fetchone()[0]
            return sql("SELECT webos_field_service.assign_visit(%s,%s,%s,'@primary','tree004',%s,%s,60)",
                       (team,[route_path],ref(row),visit,identity[0])).fetchone()[0]

        def complete(assignment,request,base,signed_team=team):
            return sql('SELECT webos_field_service.complete_visit(%s,%s,%s,%s)',
                       (signed_team,assignment,request,ref(base))).fetchone()[0]

        with session(manager):
            sql('SELECT webos_teams.create_business(%s,%s)',(team,'Branch and Bough fixture'))
            sql('SELECT webos_teams.create_business(%s,%s)',(other_team,'Unrelated service business'))
            route=save(route_path,starter)
            reject('A non-member cannot be assigned a service visit','42501',lambda:assign(route,'visit1',worker))
            for member in (worker,robot):
                sql('SELECT webos_teams.set_worker(%s,%s,true)',(team,member[0]))
            former=assign(route,'visit1',worker)
            reject('An active visit cannot be silently reassigned','WF409',lambda:assign(route,'visit1',robot))
            check('The manager sees an active assignment on the calibrated project edition',
                  len(options(route)['assignments'])==1 and options(route)['assignments'][0]['id']==str(former))
        with session(worker):
            view,=assigned()
            check('The worker sees only assigned service details',view['assignment']==str(former)
                  and view['date']=='2026-11-05' and set(view)=={'business','businessName','assignment','title',
                  'date','start','end','notes','revision','acceptedRevision'})
            reject('A visit grant cannot open the owner’s project','WF404' if catalog else 'WF409',lambda:opened(route_path,route))
            reject('A worker cannot assign a coworker','42501',lambda:assign(route,'visit0',robot))
            reject('An assignment from another business is refused','42501',lambda:complete(former,uuid4(),route,other_team))

        with session(manager):
            changed=deepcopy(starter)
            visits=changed['backup']['collections']['jobs'][0]['visits']
            visits[0]['date']='2026-11-04'
            visits[1]['date']='2026-11-10'
            moved=save(route_path,changed,route)
            check('Both weather changes keep the original visit IDs',[(v['id'],v['date']) for v in
                  opened(route_path,moved)['backup']['collections']['jobs'][0]['visits']]==[('visit0','2026-11-04'),('visit1','2026-11-10')])
            check('Rescheduling retires the prior assignment',bool(options(moved)['assignments'][0]['revoked']))
            human=assign(moved,'visit0',worker)
            machine=assign(moved,'visit1',robot)
            changed['backup']['collections']['jobs'][0]['instructions']='Preserve this manager revision'
            fresh=save(route_path,changed,moved)
        with session(worker):
            view,=assigned()
            check('Worker can reopen the new scope without seeing the robot’s visit',view['assignment']==str(human)
                  and view['date']=='2026-11-04' and view['revision']==ref(fresh))
            reject('A retired assignment cannot submit completion','42501',lambda:complete(former,uuid4(),fresh))
            reject('An otherwise valid assignment refuses an old Files edition','WF409',lambda:complete(human,uuid4(),moved))
            reject('Worker cannot use the robot’s assignment','42501',lambda:complete(machine,uuid4(),fresh))
            human_key=uuid4()
            human_result=complete(human,human_key,fresh)
            check('Same request returns the same immutable signed visit receipt',complete(human,human_key,fresh)==human_result)
            reject('A different request cannot repeat the completion','WF409',lambda:complete(human,uuid4(),fresh))
            check('A worker can reopen their accepted completion',assigned()[0]['acceptedRevision']==human_result['acceptedRevision'])
        with session(robot):
            reject('A command-only service identity cannot list Field Service project data','42501',assigned)
            reject('A service identity has no managerial permissions','42501',lambda:options(fresh))

        def latest(path):
            if catalog:
                return catalog_row(sql('SELECT * FROM webos_field_service.open_project(%s,NULL)',(item(path),)).fetchone())
            return sql('SELECT id,ordinal,digest,size FROM webos_files.file_info(%s)',([path],)).fetchone()

        sql("UPDATE webos_field_service.visit_assignment SET assigned_at=clock_timestamp()-interval '2 minutes',"
            " expires_at=clock_timestamp()-interval '1 minute' WHERE id=%s",(machine,))
        with session(manager):
            human_done=latest(route_path)
            check('The new manager instruction survived worker completion',opened(route_path,human_done)
                  ['backup']['collections']['jobs'][0]['instructions']=='Preserve this manager revision')
        with session(robot):
            reject('An expired service assignment cannot complete','42501',lambda:complete(machine,uuid4(),human_done))
        with session(manager):
            timed=assign(human_done,'visit1',robot)
            if catalog:
                reject('A stale catalog revision cannot revoke a current assignment','WF409',lambda:sql(
                       'SELECT webos_field_service.catalog_revoke_visit(%s,%s,%s,%s)',
                       (team,item(route_path),ref(fresh),timed)))
                sql('SELECT webos_field_service.catalog_revoke_visit(%s,%s,%s,%s)',(team,item(route_path),ref(human_done),timed))
                check('Explicit revocation retires only the selected assignment',
                      next(row['revoked'] for row in options(human_done)['assignments'] if row['id']==str(timed)))
                timed=assign(human_done,'visit1',robot)
            sql('SELECT webos_teams.set_worker(%s,%s,false)',(team,robot[0]))
            sql('SELECT webos_teams.set_worker(%s,%s,true)',(team,robot[0]))
        with session(robot):
            reject('Rejoining does not restore a removed service assignment','42501',lambda:complete(timed,uuid4(),human_done))
        with session(manager):
            renewed=assign(human_done,'visit1',robot)
        with session(robot):
            robot_key=uuid4()
            robot_result=complete(renewed,robot_key,human_done)
            check('A narrowly assigned service identity can complete and retry its own visit',
                  complete(renewed,robot_key,human_done)==robot_result)

        with session(manager):
            all_done=latest(route_path)
            ready=opened(route_path,all_done)
            job=ready['backup']['collections']['jobs'][0]
            check('The manager opened both exact signed completions and the original attachment',
                  all(v['completedAt'] for v in job['visits']) and ready['files']==starter['files']
                  and ready['backup']['collections']['payments']==starter['backup']['collections']['payments'])
            bad=deepcopy(ready)
            bad['backup']['collections']['jobs'][0]['visits'][0]['completedAt']=None
            reject('The owner cannot clear an accepted signed completion','WF409',lambda:save(route_path,bad,all_done))
            bad=deepcopy(ready)
            bad['backup']['collections']['jobs'][0]['visits'][0]['date']='2026-11-05'
            reject('The owner cannot rewrite a signed visit date','WF409',lambda:save(route_path,bad,all_done))
            ready['backup']['collections']['jobs'][0]['instructions']='Post-completion manager note'
            note=save(route_path,ready,all_done)
            check('The owner can still save unrelated project edits',opened(route_path,note)==ready)
            imported=save('Copied finished job.fieldservice',ready)
            check('Copying a project preserves editable facts with a distinct Files identity',opened('Copied finished job.fieldservice',imported)==ready
                  and imported[0]!=all_done[0])
        with session(manager):
            evidence=next(a for a in reference['backup']['collections']['jobs'][0]['attachments']
                          if a['path'].endswith('disputed draft.txt'))
            ready['files'][evidence['path']]=reference['files'][evidence['path']]
            charge={'id':'extra75','title':'Disputed delay charge','amount':7500,
                    'reason':'Rain delay was not billable','evidence':evidence['path']}
            job=ready['backup']['collections']['jobs'][0]
            job['attachments'].append(evidence)
            job['extraCharges']=[charge]
            staged=deepcopy(ready)
            staged['backup']['collections']['jobs'][0]['extraCharges'][0]['withdrawal']='Withdraw the unapproved extra'
            reject('An unsaved dispute cannot claim an accepted withdrawal','WF409',lambda:save(route_path,staged,note))
            recorded=save(route_path,ready,note)
            check('Recording the dispute preserves the source attachment and its exact amount',
                  opened(route_path,recorded)['backup']['collections']['jobs'][0]['extraCharges']==[charge])
            bad=deepcopy(staged)
            bad['backup']['collections']['jobs'][0]['extraCharges'][0]['amount']=9000
            reject('Withdrawing a different charge is refused','WF409',lambda:save(route_path,bad,recorded))
            settled=save(route_path,staged,recorded)
            issued=deepcopy(staged)
            lists=issued['backup']['collections']
            reference_records=reference['backup']['collections']
            lists['invoices']=deepcopy(reference_records['invoices'])
            lists['payments']=deepcopy(reference_records['payments'])
            first_payment=lists['payments'][0]
            second_payment=dict(first_payment,id='closing350',amount=35000,reference='FINAL-004')
            lists['payments'].append(second_payment)
            close=save(route_path,issued,settled)
            check('The issued invoice reopens with a $100 deposit and $350 closing payment',
                  opened(route_path,close)==issued and sum(p['amount'] for p in lists['payments'])==45000
                  and {p['invoiceId'] for p in lists['payments']}=={lists['invoices'][0]['id']})
            check('The withdrawn $75 remains outside the issued invoice',
                  sum(i['qty']*i['unitPrice'] for i in lists['invoices'][0]['items'])==45000)
            bad=deepcopy(issued)
            bad['backup']['collections']['jobs'][0]['extraCharges'][0]['withdrawal']='Rewritten after approval'
            reject('Reason for an accepted withdrawal is immutable','WF409',lambda:save(route_path,bad,close))
            bad=deepcopy(issued)
            bad['backup']['collections']['jobs'][0]['extraCharges'][0]['evidence']='missing-draft.txt'
            reject('A withdrawn charge must retain its actual attached evidence','22023',lambda:save(route_path,bad,close))
            copied=save('Withdrawal copy.fieldservice',issued)
            check('Reimporting the finished file preserves the withdrawal and both receipts',
                   opened('Withdrawal copy.fieldservice',copied)==issued)
        check('The owner accepted one withdrawal and reimport has a separate receiving revision',sql(
            "SELECT w.item,w.source,r.actor FROM webos_field_service.charge_withdrawal w "
            "JOIN webos_files.revision r ON (r.subject,r.id,r.ordinal)=(w.subject,w.item,w.edition) "
            "WHERE w.subject=%s ORDER BY r.accepted_at",(manager[0],)).fetchall()
            ==[(recorded[0],'recorded',manager[0]),(copied[0],'imported',manager[0])])
        with session(robot):
            check('Reopening and later owner edits leave the original command receipt exact',
                  complete(renewed,robot_key,human_done)==robot_result)
        check('PostgreSQL independently ties each receipt to the original signing account and exact Files digest',sql(
            'SELECT r.actor,r.digest FROM webos_field_service.visit_receipt v '
            'JOIN webos_exchange.file_revision f ON f.revision=v.accepted '
            'JOIN webos_files.revision r ON (r.subject,r.id,r.ordinal)=(f.owner_subject,f.item,f.ordinal) '
            'WHERE f.owner_subject=%s ORDER BY f.ordinal',(manager[0],)).fetchall()
            ==[(worker[0],human_result['digest']),(robot[0],robot_result['digest'])])
        check('Role-scoped changes and copies produce no stored serialized project',sql(
            "SELECT count(*) FROM webos_files.revision WHERE subject=%s AND codec='field-service/1-json-1' AND opaque_digest IS NOT NULL",
            (manager[0],)).fetchone()==(0,))
        if catalog:
            check('The catalog and its assigned visits have no My files location',
                  sql('SELECT count(*) FROM webos_files.location WHERE id=ANY(%s)',(list(ids.values()),)).fetchone()==(0,))
            with session(manager):
                rows=sql('SELECT id FROM webos_field_service.list_projects(NULL)').fetchall()
                check('The manager catalog lists exactly its own saved project IDs',{row[0] for row in rows}==written[manager[0]])
        if retirement:
            def one(query,*args):
                return sql(query,args).fetchone()[0]

            def purge():
                with db.transaction():
                    sql('SET LOCAL ROLE webos_live_renewal')
                    assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                    stats=one('SELECT webos_credit.purge_retired_files(%s)',manager[0])
                    sql('RESET ROLE')
                    return stats

            def revisions(row):
                return [r[0] for r in sql('SELECT ordinal FROM webos_files.revision '
                    'WHERE (subject,id)=(%s,%s) ORDER BY ordinal',(manager[0],row[0]))]

            with session(manager):
                draft_data=('Private job fixture '+uuid4().hex).encode()
                draft_path='files/jobs/private-service-note.txt'
                draft_attachment=dict(evidence,id='private-service-note',path=draft_path,name='Private service note.txt',size=len(draft_data))
                draft=deepcopy(issued)
                draft['files'][draft_path]=base64.b64encode(draft_data).decode()
                draft_job=draft['backup']['collections']['jobs'][0]
                draft_job['instructions']='Private late note'
                draft_job['attachments'].append(draft_attachment)
                late=save(route_path,draft,close)
                reject('Files cannot call the retirement phase or its shared temporal helper','42501',lambda:one(
                    "SELECT webos_files.prune_temporal_periods('webos_field_service.field_fact',%s,%s,'{}')",manager[0],late[0]))
                assert late[1]==close[1]+1
                route_path='Unfinished visit only.fieldservice'
                unfinished=save(route_path,starter)
                no_receipt=assign(unfinished,'visit0',worker)
            route_path='Rain reschedule.fieldservice'
            reject('Renewal cannot purge an active field-service owner','42501',purge)
            one('SELECT webos_exchange.reference(%s,%s,%s)',manager[0],*close[:2])
            one('SELECT webos_credit.finish_signup(%s)',manager[0])
            charge_id=str(uuid4())
            one("SELECT webos_ledger.reserve_charge(%s,%s,9801,'Synthetic prior charge')",charge_id,manager[0])
            one("SELECT webos_ledger.finish_charge(%s,%s,'posted')",charge_id,manager[0])
            due=one('UPDATE webos_credit.account_lifetime SET paid_through='
                    'floor(extract(epoch FROM clock_timestamp()))-60 WHERE subject=%s RETURNING paid_through',manager[0])
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_renewal')
                assert one('SELECT webos_credit.process_due(%s,%s)',manager[0],due)=='retiring'
                assert one('SELECT webos_credit.process_due(%s,%s)',manager[0],due)=='skipped'
                sql('RESET ROLE')
            check('Visit-command grants do not capture the entire service book at retirement',not one(
                'SELECT EXISTS(SELECT FROM webos_teams.retired_project_entry WHERE subject=%s)',manager[0]))
            swept=purge()
            assert (swept['removed'],swept['preserved'],swept['deferred'])==(6,1,0),swept
            sql('SET CONSTRAINTS ALL IMMEDIATE')
            kept=(fresh,human_done,all_done,recorded,settled,close)
            check('Only signed visit bases and acceptances, recorded withdrawal history and the addressed edition survive',
                  revisions(late)==[row[1] for row in kept])
            for row in kept:
                binary=one('SELECT webos_files.revision_bytes(%s,%s,%s)',manager[0],*row[:2])
                assert (sha256(binary).hexdigest(),len(binary))==row[2:4],row
            checks.append('Pruned temporal spans reproduce every retained accepted edition byte for byte')
            check('Unused private bytes are removed and the original withdrawal evidence remains',not one(
                'SELECT EXISTS(SELECT FROM webos_files.content WHERE digest=%s)',sha256(draft_data).hexdigest())
                and one('SELECT bytes FROM webos_files.content WHERE digest=%s',
                        sha256(base64.b64decode(reference['files'][evidence['path']])).hexdigest())
                    ==base64.b64decode(reference['files'][evidence['path']]))
            check('The unfinished visit loses its unsent book, assignment and target',not revisions(unfinished)
                  and not one('SELECT EXISTS(SELECT FROM webos_field_service.visit_assignment WHERE id=%s)',no_receipt)
                  and not one('SELECT EXISTS(SELECT FROM webos_field_service.visit_target WHERE (owner_subject,item)=(%s,%s))',
                              manager[0],unfinished[0]))
            check('The private imported withdrawal copy is removed while the owner’s recorded decision remains',not revisions(copied)
                  and sql('SELECT item,edition,source FROM webos_field_service.charge_withdrawal WHERE subject=%s',
                          (manager[0],)).fetchall()==[(settled[0],settled[1],'recorded')])
            check('Cleanup can retry with no additional deletions',purge()==dict(
                removed=0,directories=0,content=0,preserved=swept['preserved'],deferred=0))
            with session(worker):
                view,=assigned()
                check('The worker can reopen only their signed visit with the exact accepted service day',
                      view['assignment']==str(human) and view['revision']==view['acceptedRevision']==human_result['acceptedRevision']
                      and view['date']=='2026-11-04')
                reject('The visit assignment still cannot open the service book','WF404' if catalog else 'WF409',lambda:opened(route_path,human_done))
                reject('An unfinished visit cannot be completed after owner retirement','42501',lambda:complete(no_receipt,uuid4(),unfinished))
                reject('The active Files role cannot inspect raw retired receipts','42501',lambda:sql('TABLE webos_field_service.retired_visit_receipt'))
            with session(robot):
                check('A command-only robot can retry its exact accepted receipt after retirement',complete(renewed,robot_key,human_done)==robot_result)
                reject('The robot cannot change the request ID on a signed retired visit','WF409',
                       lambda:complete(renewed,uuid4(),human_done))
                reject('The robot cannot change the base edition on a signed retired visit','WF409',lambda:complete(renewed,robot_key,fresh))
                reject('The robot cannot browse the retired visit projection','42501',assigned)
            with session(outsider):
                check('The unrelated account sees no retired visit',assigned()==[])
                reject('Knowing the signed identities cannot claim someone else’s receipt','42501',lambda:complete(renewed,robot_key,human_done))
            with session(manager,ready=False):
                reject('The owner’s retired session cannot reopen the private home','42501',lambda:one('SELECT webos_files.open_home()'))
            sql('DELETE FROM webos_teams.member WHERE (business,subject)=(%s,%s)',(team,robot[0]))
            sql("UPDATE webos_field_service.visit_assignment SET assigned_at=clock_timestamp()-interval '2 minutes',"
                " expires_at=clock_timestamp()-interval '1 minute' WHERE id=%s",(human,))
            with session(robot):
                reject('Grant revocation denies even a previously accepted receipt retry','42501',lambda:complete(renewed,robot_key,human_done))
            with session(worker):
                check('The signed visit stops listing when the worker grant expires',assigned()==[])
            check('Both signed visits survive current grant expiration and revocation',one(
                'SELECT count(*) FROM webos_field_service.visit_receipt WHERE assignment IN (%s,%s)',human,renewed)==2)
        db.rollback()
    return {'catalog':catalog,'count':len(checks),'checks':checks}
