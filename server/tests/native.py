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


def replay(database, starter, reference):
    if not database.startswith('webos_qa_field_service'):
        raise ValueError('Use an isolated Field Service database')
    checks=[]
    with psycopg.connect(dbname=database) as db:
        sql=db.execute
        sql("SET LOCAL statement_timeout='65s'")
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
            sql('INSERT INTO webos_teams.enrolled VALUES(%s)',(subject,))
            for app in previews:
                sql('INSERT INTO webos_files.app_preview VALUES(%s,%s)',(app,subject))
            return subject,sid,x,y,*epochs

        @contextmanager
        def session(identity):
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_files')
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                for key,value in zip(('subject','session','key_x','key_y','tree_epoch','admission_epoch'),identity,strict=True):
                    sql('SELECT set_config(%s,%s,true)',('webos_files.'+key,value))
                if sql('SELECT webos_files.open_home()').fetchone()==('pending',):
                    sql("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                sql('RESET ROLE')

        def ref(row):
            return f'{row[0]}.{row[1]}'

        def save(path,document,prior=None):
            body=json.dumps(document,ensure_ascii=False).encode()
            return sql('SELECT * FROM webos_files.accept_transfer(%s,%s,%s,%s,%s)',
                       ([path],prior[2] if prior else None,body,sha256(body).hexdigest(),ref(prior) if prior else None)).fetchone()

        def opened(path,row):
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
            reject('An ordinary account cannot import a project for the restricted app',
                   '42501',lambda:save('Unenrolled.fieldservice',starter))
        with session(outsider):
            reject('Knowing a file ID and revision does not grant access','WF409',lambda:opened(path,accepted))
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
        db.rollback()
    return {'count':len(checks),'checks':checks}
