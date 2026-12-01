"""Signed Field Service commands use existing WebOS businesses and project grants."""

import re
from uuid import UUID

from webos_storage.policy import Denied, exact, parts
from webos_storage.team_projects import dispatch_project


MANAGER_FILE = ('business', 'path', 'revision')
VISIT_FIELDS = {
    'visit-list': (),
    'visit-options': MANAGER_FILE,
    'visit-assign': (*MANAGER_FILE, 'branch', 'job', 'visit', 'worker', 'minutes'),
    'visit-revoke': (*MANAGER_FILE, 'assignment'),
    'visit-complete': ('business', 'assignment', 'requestId', 'revision'),
}
TEAM_COMMANDS = ('team-list', 'team-create', 'team-member')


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


def dispatch(store, principal, request):
    app = request.get('resource')
    operation = request.get('operation')
    if app == 'field-service-completion':
        if operation != 'visit-complete':
            raise Denied('This command records one assigned visit')
    elif app != 'field-service' or not isinstance(operation,str):
        raise Denied('Expected a Field Service command')
    if operation in TEAM_COMMANDS:
        return dispatch_project(store, principal, request, app='field-service')
    if operation not in VISIT_FIELDS:
        raise Denied('Unknown Field Service command')
    exact(request, ['resource','operation',*VISIT_FIELDS[operation]])
    with store.tree(principal) as db:
        if operation == 'visit-list':
            return {'visits': db.execute('SELECT webos_field_service.my_visits()').fetchone()[0]}
        team = identifier(request['business'])
        accepted = revision(request['revision'])
        if operation == 'visit-complete':
            return db.execute('SELECT webos_field_service.complete_visit(%s,%s,%s,%s)',
                (team,identifier(request['assignment']),identifier(request['requestId']),accepted)).fetchone()[0]
        binding = (team,list(parts(request['path'])),accepted)
        if operation == 'visit-options':
            return db.execute('SELECT webos_field_service.visit_options(%s,%s,%s)',binding).fetchone()[0]
        if operation == 'visit-revoke':
            db.execute('SELECT webos_field_service.revoke_visit(%s,%s,%s,%s)',(*binding,identifier(request['assignment'])))
            return {'revoked': True}
        branch = request['branch'] if request['branch'] == '@primary' else visit_key(request['branch'])
        worker = request['worker']
        if not isinstance(worker,str) or not worker.startswith('user:'):
            raise Denied('Expected a worker account ID')
        identifier(worker[5:])
        minutes = request['minutes']
        if type(minutes) is not int or not 1 <= minutes <= 1440:
            raise Denied('Expect one to 1440 minutes of access')
        assignment, = db.execute('SELECT webos_field_service.assign_visit(%s,%s,%s,%s,%s,%s,%s,%s)',
            (*binding,branch,visit_key(request['job']),visit_key(request['visit']),worker,minutes)).fetchone()
        return {'assignment': str(assignment)}
