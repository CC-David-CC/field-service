"""Signed Field Service commands use existing WebOS businesses and project grants."""

import base64
from decimal import Decimal
import math
import re
from uuid import UUID

from aiohttp import web
from psycopg import Error
from psycopg.types.json import Jsonb

from webos_storage.policy import Denied, exact, integer, parts
from webos_storage.team_projects import dispatch_project


MAX_PROJECT_BYTES = 128 * 1024 * 1024
PROJECT_FIELDS = {
    'project-list': ('after',),
    'project-open': ('project', 'expectedRevision'),
    'project-save': ('project', 'title', 'expectedRevision', 'data'),
}

MANAGER_FILE = ('business', 'path', 'revision')
VISIT_FIELDS = {
    'visit-list': (),
    'visit-options': MANAGER_FILE,
    'visit-assign': (*MANAGER_FILE, 'branch', 'job', 'visit', 'worker', 'minutes'),
    'visit-revoke': (*MANAGER_FILE, 'assignment'),
    'visit-complete': ('business', 'assignment', 'requestId', 'revision'),
}
TEAM_COMMANDS = ('team-list', 'team-create', 'team-member')
CREDENTIAL_COMMANDS = ('credential-options','credential-assess','credential-require')
VISIT_KEY_FIELDS = ('branch','job','visit')
FIRST_CLIENT_FIELDS = {
    'first-client-work-list': (),
    'first-client-work-options': ('source','start','business','scope','project','revision'),
    'first-client-work-submit': ('target','business','scope','project','revision','pipeline','deal','customer'),
    'first-client-work-offer': ('target','start','project','revision','contract','document','proof','terms'),
    'first-client-work-pdf': ('start','agreement'),
    'first-client-work-reply': ('start','agreement','target','proof','accepted'),
    'first-client-work-roster': ('start','fieldProject','fieldRevision'),
    'first-client-work-dispatch': ('start','target','agreement','propertyProject','propertyRevision','book','property',
                                   'fieldProject','fieldRevision','branch','board','version','shift','instructions'),
}
FIRST_CLIENT_WRITES = {'first-client-work-submit','first-client-work-offer','first-client-work-reply','first-client-work-dispatch'}
WORK_QUOTE_SOURCE = ('business','fieldProject','fieldRevision','propertyProject','propertyRevision')
WORK_QUOTE_FIELDS = {
    'work-quote-list': (),
    'work-quote-details': ('quote',),
    'work-quote-options': WORK_QUOTE_SOURCE,
    'work-quote-start': ('target',*WORK_QUOTE_SOURCE,'assignment','book','property','payer'),
    'work-quote-contract-options': ('quote','project','revision'),
    'work-quote-offer': ('target','quote','project','revision','contract','document','proof'),
    'work-quote-extra': ('target','quote','title','scope','amount'),
    'work-quote-pdf': ('offer',),
    'work-quote-decide': ('offer','target','proof','accepted'),
    'work-quote-draft': ('quote','project','revision'),
}
WORK_QUOTE_WRITES = {'work-quote-start','work-quote-offer','work-quote-extra','work-quote-decide','work-quote-draft'}
VENDOR_BILL_SOURCE = ('project', 'revision')
VENDOR_BILL_FIELDS = {
    'vendor-bill-list': (),
    'vendor-bill-details': ('bill',),
    'vendor-bill-options': WORK_QUOTE_SOURCE,
    'vendor-bill-start': ('bill', *WORK_QUOTE_SOURCE, 'book', 'property', 'assignments', 'payer'),
    'vendor-bill-contracts': ('bill', *VENDOR_BILL_SOURCE),
    'vendor-bill-offer': ('bill', 'business', *VENDOR_BILL_SOURCE, 'contract', 'document', 'proof'),
    'vendor-bill-pdf': ('bill',),
    'vendor-bill-accept': ('bill', 'proof'),
    'vendor-bill-draft': ('bill', *VENDOR_BILL_SOURCE, 'prices'),
    'vendor-bill-decide': ('bill', 'assignment', 'accepted', 'reason'),
    'vendor-bill-account-options': ('bill', *VENDOR_BILL_SOURCE),
    'vendor-bill-bind': ('bill', *VENDOR_BILL_SOURCE, 'book', 'mapping'),
    'vendor-bill-post': ('bill', 'reference'),
    'vendor-bill-receive': ('bill',),
}
VENDOR_BILL_READS = ('vendor-bill-list', 'vendor-bill-details', 'vendor-bill-options', 'vendor-bill-contracts',
                     'vendor-bill-pdf', 'vendor-bill-account-options')


VAN_STOCK_SOURCE = ('business', 'fieldProject', 'fieldRevision', 'stockProject', 'stockRevision')
VAN_STOCK_FIELDS = {
    'van-stock-list': (),
    'van-stock-details': ('kit',),
    'van-stock-options': VAN_STOCK_SOURCE,
    'van-stock-plan': ('kit', *VAN_STOCK_SOURCE, 'assignment', 'keeper', 'warehouse', 'van', 'lines'),
    'van-stock-issue': ('kit',),
    'van-stock-install': ('kit', 'amounts'),
    'van-stock-return': ('kit',),
    'van-stock-cancel': ('kit',),
    'van-stock-invoice': ('kit', 'project', 'revision'),
}
VAN_STOCK_WRITES = VAN_STOCK_FIELDS.keys() - {'van-stock-list', 'van-stock-details', 'van-stock-options'}


def identifier(value):
    if isinstance(value, str):
        try:
            if str(UUID(value)) == value:
                return value
        except ValueError:
            pass
    raise Denied('Expected an immutable identifier')


def revision(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-f0-9-]{36}\.[1-9][0-9]{0,18}', value):
        raise Denied('Expected an accepted project revision')
    identifier(value.split('.')[0])
    return value


def visit_key(value):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value):
        raise Denied('Expected an assigned visit identifier')
    return value


def project_revision(project, value):
    if not isinstance(value, str) or not value.startswith(project + '.'):
        raise Denied('Expected the selected project revision')
    return revision(value)


def receipt(row):
    item, title, revision, digest, size = row[:5]
    return {'id':str(item), 'title':title, 'acceptedRevision':revision, 'sha256':digest, 'bytes':size}


def project_request(store, principal, request):
    operation = request['operation']
    exact(request, ('resource', 'operation', *PROJECT_FIELDS[operation]))
    if operation == 'project-list':
        after = request['after']
        with store.tree(principal) as db:
            rows = db.execute('SELECT * FROM webos_field_service.list_projects(%s)',
                              (None if after is None else identifier(after),)).fetchall()
        return {'projects':[receipt(row) for row in rows[:64]], 'next':str(rows[63][0]) if len(rows)>64 else None}
    project = identifier(request['project'])
    expected = request['expectedRevision']
    if expected is not None:
        project_revision(project, expected)
    if operation == 'project-open':
        with store.tree(principal) as db:
            row = db.execute('SELECT * FROM webos_field_service.open_project(%s,%s)', (project,expected)).fetchone()
        return {**receipt(row), 'data':base64.b64encode(row[5]).decode('ascii')}

    title, encoded = request['title'], request['data']
    if not isinstance(title,str) or title != title.strip() or not 1 <= len(title) <= 120:
        raise Denied('Expected a Field Service project name')
    if not isinstance(encoded,str) or not 0 < len(encoded) <= 4*((MAX_PROJECT_BYTES+2)//3):
        raise Denied('Expected a bounded Field Service project')
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise Denied('Invalid Field Service project encoding') from None
    with store.mutation(principal) as db:
        row = db.execute('SELECT * FROM webos_field_service.save_project(%s,%s,%s,%s)',(project,title,expected,data)).fetchone()
    return receipt(row)


def credential_request(store, principal, request):
    operation = request['operation']
    catalog = 'project' in request
    target_field = 'project' if catalog else 'path'
    fields = ('resource','operation','business',target_field,'revision')
    if operation != 'credential-options':
        fields += VISIT_KEY_FIELDS
    if operation == 'credential-require':
        fields += ('target','scope','kind')
    exact(request,fields)
    team = identifier(request['business'])
    edition = revision(request['revision'])
    if catalog:
        item = identifier(request['project'])
        project_revision(item,edition)
        args = (team,None,item,edition)
    else:
        args = (team,list(parts(request['path'])),None,edition)
    if operation != 'credential-options':
        args += tuple('@primary' if field == 'branch' and request[field] == '@primary'
                      else visit_key(request[field]) for field in VISIT_KEY_FIELDS)
    transaction = store.tree
    if operation == 'credential-require':
        kind = request['kind']
        if not isinstance(kind,str) or not re.fullmatch(r'[a-z0-9][a-z0-9 -]{0,79}',kind.strip().lower()):
            raise Denied('Enter a credential type')
        args += (identifier(request['target']),identifier(request['scope']),kind.strip().lower())
        transaction = store.mutation
    statement = 'SELECT webos_field_service.' + operation.replace('-','_') + '(' + ','.join('%s' for _ in args) + ')'
    with transaction(principal) as db:
        return db.execute(statement,args).fetchone()[0]


def first_client_value(request, field):
    value = request[field]
    if field in ('start','business','scope') and value is None and request['operation'] == 'first-client-work-options':
        return None
    if field in ('target','start','business','scope','project','agreement','fieldProject','propertyProject','board'):
        return UUID(identifier(value))
    if field in ('revision','fieldRevision','propertyRevision'):
        companion = {'revision':'project','fieldRevision':'fieldProject','propertyRevision':'propertyProject'}[field]
        return project_revision(identifier(request[companion]),value)
    if field == 'source' and value in ('crm','contracts','property-management'):
        return value
    if field == 'customer' and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field == 'version' and isinstance(value,str) and re.fullmatch(r'[1-9][0-9]{0,17}',value):
        return int(value)
    if field == 'accepted' and type(value) is bool:
        return value
    if field == 'proof' and isinstance(value,str) and re.fullmatch(r'[a-f0-9]{64}',value):
        return value
    if field in ('contract','document','shift'):
        return visit_key(value)
    if field in ('branch','pipeline') and value == '@primary':
        return value
    if field == 'branch':
        return visit_key(value)
    if field in ('pipeline','deal','book','property') and isinstance(value,str) and '\x00' not in value and 1 <= len(value.encode()) <= 240:
        return value
    if field in ('terms','instructions') and isinstance(value,str) and '\x00' not in value and 1 <= len(value.strip()) <= 1800:
        return value.strip()
    raise Denied('Review the client handoff form')


def first_client_request(store, principal, request):
    operation = request['operation']
    fields = FIRST_CLIENT_FIELDS[operation]
    exact(request,('resource','operation',*fields))
    args = tuple(first_client_value(request,field) for field in fields)
    statement = 'SELECT webos_field_service.'+operation.replace('-','_')+'('+','.join('%s' for _ in args)+')'
    transaction = store.mutation if operation in FIRST_CLIENT_WRITES else store.tree
    with transaction(principal) as db:
        return db.execute(statement,args).fetchone()[0]


def work_quote_value(request, field):
    value = request[field]
    if field in ('quote','offer','assignment'):
        return UUID(identifier(value))
    if field in ('title','scope') and isinstance(value,str) and 1<=len(value.strip())<=(120 if field=='title' else 500):
        if not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]',value):
            return value.strip()
    if field == 'amount' and isinstance(value,str) and re.fullmatch(r'[0-9]{1,12}([.][0-9]{1,2})?',value):
        amount = Decimal(value)
        if amount>0:
            return amount
    if field == 'payer' and isinstance(value,str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('target','business','fieldProject','propertyProject','project','fieldRevision','propertyRevision',
                 'revision','book','property','contract','document','proof','accepted'):
        return first_client_value(request,field)
    raise Denied('Review the exact work quote and amount')


def work_quote_request(store, principal, request):
    operation = request['operation']
    fields = WORK_QUOTE_FIELDS[operation]
    exact(request,('resource','operation',*fields))
    args = tuple(work_quote_value(request,field) for field in fields)
    statement = 'SELECT webos_field_service.'+operation.replace('-','_')+'('+','.join('%s' for _ in args)+')'
    transaction = store.mutation if operation in WORK_QUOTE_WRITES else store.tree
    with transaction(principal) as db:
        return db.execute(statement,args).fetchone()[0]


def vendor_bill_value(request, field):
    value = request[field]
    if field in ('bill', 'assignment'):
        return UUID(identifier(value))
    if field == 'assignments':
        if not isinstance(value, list) or not 1 <= len(value) <= 100:
            raise Denied('Choose from one to 100 assigned visits')
        return [UUID(identifier(assignment)) for assignment in value]
    if field == 'prices':
        if not isinstance(value, dict) or not 1 <= len(value) <= 100:
            raise Denied('Enter the original charges for these visits')
        return Jsonb({identifier(assignment): integer(amount, 1, 90_071_992_547_409)
                      for assignment, amount in value.items()})
    if field == 'mapping':
        if not isinstance(value, dict):
            raise Denied('Choose the vendor bill accounts')
        exact(value, ('expense', 'payable', 'wallet', 'fee'))
        return Jsonb({key: first_client_value({'book': account}, 'book') for key, account in value.items()})
    if field == 'reference':
        if value is None or isinstance(value, str) and re.fullmatch(r'transfer:[a-f0-9]{64}', value):
            return value
        raise Denied('Enter the signed Ledger transfer reference')
    if field == 'reason':
        return work_quote_value({'scope': value}, 'scope')
    return work_quote_value(request, field)


def vendor_bill_request(store, principal, request):
    if principal.kind != 'registered':
        raise Denied('Sign in for vendor bill review')
    operation = request['operation']
    fields = VENDOR_BILL_FIELDS[operation]
    exact(request, ('resource', 'operation', *fields))
    args = tuple(vendor_bill_value(request, field) for field in fields)
    command = operation.replace('-', '_')
    placeholders = ','.join('%s' for _ in args)
    transaction = store.tree if operation in VENDOR_BILL_READS else store.mutation
    with transaction(principal) as db:
        try:
            result, = db.execute(f'SELECT webos_field_service.{command}({placeholders})', args).fetchone()
        except Error as error:
            if error.sqlstate == '42501':
                raise web.HTTPForbidden(text='This vendor bill action is unavailable to your account') from error
            if error.sqlstate == 'WF409':
                raise web.HTTPConflict(text=error.diag.message_primary) from error
            raise
    if operation in ('vendor-bill-post', 'vendor-bill-draft', 'vendor-bill-receive') and store.on_project_activity:
        store.on_project_activity(principal)
    return result


def van_stock_quantity(value, minimum):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise Denied('Enter a quantity with up to three decimal places')
    if not minimum <= value <= 9007199254740 or not math.isfinite(value) or value != round(value, 3):
        raise Denied('Enter a quantity with up to three decimal places')
    return value


def van_stock_value(request, field):
    value = request[field]
    if field in ('kit', 'business', 'fieldProject', 'stockProject', 'project', 'assignment'):
        return UUID(identifier(value))
    if field in ('fieldRevision', 'stockRevision', 'revision'):
        source = {'fieldRevision':'fieldProject','stockRevision':'stockProject','revision':'project'}[field]
        if revision(value).split('.')[0] == identifier(request[source]):
            return value
    if field == 'keeper' and isinstance(value, str) and value.startswith('user:'):
        identifier(value[5:])
        return value
    if field in ('warehouse', 'van'):
        return visit_key(value)
    if field == 'amounts' and isinstance(value, list) and 1 <= len(value) <= 100:
        return Jsonb([van_stock_quantity(amount, 0) for amount in value])
    if field == 'lines' and isinstance(value, list) and 1 <= len(value) <= 100:
        result = []
        for line in value:
            if not isinstance(line, dict):
                raise Denied('Choose a saved job line, stock item and quantity')
            exact(line, ('product', 'jobLine', 'quantity'))
            result.append({'product':visit_key(line['product']), 'jobLine':visit_key(line['jobLine']),
                           'quantity':van_stock_quantity(line['quantity'], .001)})
        if len({row['product'] for row in result}) != len(result) or len({row['jobLine'] for row in result}) != len(result):
            raise Denied('Select each stock item and job line once')
        return Jsonb(result)
    raise Denied('Review the parts handoff')


def van_stock_request(store, principal, request):
    if principal.kind != 'registered':
        raise Denied('Sign in for van stock')
    operation = request['operation']
    fields = VAN_STOCK_FIELDS[operation]
    exact(request, ('resource','operation',*fields))
    args = tuple(van_stock_value(request, field) for field in fields)
    command = 'SELECT webos_field_service.' + operation.replace('-', '_') + '(' + ','.join('%s' for _ in args) + ')'
    transaction = store.mutation if operation in VAN_STOCK_WRITES else store.tree
    with transaction(principal) as db:
        result = db.execute(command,args).fetchone()[0]
    if operation in ('van-stock-issue','van-stock-install','van-stock-return','van-stock-invoice') and store.on_project_activity:
        store.on_project_activity(principal)
    return result


def dispatch(store, principal, request):
    app = request.get('resource')
    operation = request.get('operation')
    if app == 'field-service-completion':
        if operation != 'visit-complete':
            raise Denied('This command records one assigned visit')
    elif app != 'field-service' or not isinstance(operation,str):
        raise Denied('Expected a Field Service command')
    if app == 'field-service' and operation in PROJECT_FIELDS:
        if principal.kind != 'registered':
            raise Denied('Sign in for Field Service projects')
        return project_request(store, principal, request)
    if operation in TEAM_COMMANDS:
        return dispatch_project(store, principal, request, app='field-service')
    if operation in CREDENTIAL_COMMANDS:
        return credential_request(store,principal,request)
    if operation in FIRST_CLIENT_FIELDS:
        return first_client_request(store,principal,request)
    if operation in WORK_QUOTE_FIELDS:
        return work_quote_request(store,principal,request)
    if operation in VENDOR_BILL_FIELDS:
        return vendor_bill_request(store,principal,request)
    if operation in VAN_STOCK_FIELDS:
        return van_stock_request(store,principal,request)
    if operation not in VISIT_FIELDS:
        raise Denied('Unknown Field Service command')
    catalog = 'project' in request
    fields = tuple('project' if catalog and field == 'path' else field for field in VISIT_FIELDS[operation])
    exact(request, ['resource','operation',*fields])
    with store.tree(principal) as db:
        if operation == 'visit-list':
            return {'visits': db.execute('SELECT webos_field_service.first_client_work_visits()').fetchone()[0]}
        team = identifier(request['business'])
        accepted = revision(request['revision'])
        if operation == 'visit-complete':
            return db.execute('SELECT webos_field_service.complete_standalone_visit(%s,%s,%s,%s)',
                (team,identifier(request['assignment']),identifier(request['requestId']),accepted)).fetchone()[0]
        target = identifier(request['project']) if catalog else list(parts(request['path']))
        if catalog:
            project_revision(target, accepted)
        binding = (team, target, accepted)
        if operation == 'visit-options':
            query = ('SELECT webos_field_service.catalog_visit_options(%s,%s,%s)' if catalog else
                     'SELECT webos_field_service.visit_options(%s,%s,%s)')
            return db.execute(query, binding).fetchone()[0]
        if operation == 'visit-revoke':
            query = ('SELECT webos_field_service.catalog_revoke_visit(%s,%s,%s,%s)' if catalog else
                     'SELECT webos_field_service.revoke_visit(%s,%s,%s,%s)')
            db.execute(query, (*binding, identifier(request['assignment'])))
            return {'revoked': True}
        branch = request['branch'] if request['branch'] == '@primary' else visit_key(request['branch'])
        worker = request['worker']
        if not isinstance(worker,str) or not worker.startswith('user:'):
            raise Denied('Expected a worker account ID')
        identifier(worker[5:])
        minutes = request['minutes']
        if type(minutes) is not int or not 1 <= minutes <= 1440:
            raise Denied('Expect one to 1440 minutes of access')
        query = ('SELECT webos_field_service.catalog_assign_visit(%s,%s,%s,%s,%s,%s,%s,%s)' if catalog else
                 'SELECT webos_field_service.assign_visit(%s,%s,%s,%s,%s,%s,%s,%s)')
        try:
            assignment, = db.execute(query,
                (*binding,branch,visit_key(request['job']),visit_key(request['visit']),worker,minutes)).fetchone()
        except Error as error:
            if error.sqlstate == 'WC422':
                raise web.HTTPUnprocessableEntity(text=error.diag.message_primary) from error
            raise
        return {'assignment': str(assignment)}
