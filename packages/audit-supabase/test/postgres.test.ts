import { readFileSync } from 'node:fs'

import type { AuditEvent } from '@doscientos/audit-core'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it } from 'vitest'

import { createAuditReader, AuditPermissionError } from '../src'
import { createAuditWriter } from '../src/server'

const alice = '11111111-1111-4111-8111-111111111111'
const bob = '22222222-2222-4222-8222-222222222222'
const manager = '33333333-3333-4333-8333-333333333333'
const outsider = '44444444-4444-4444-8444-444444444444'
const event: AuditEvent = {
  schemaVersion: 1,
  scope: 'a',
  actor: { kind: 'user', id: alice },
  action: 'email.sent',
  entity: { type: 'lead', id: 'lead1' },
  source: 'api',
  outcome: 'success',
  metadata: { template: 'offer' },
  idempotencyKey: 'send-1',
}
const db = new PGlite()
const append = (e: unknown) =>
  db.query<{ id: string }>('select public.doscientos_audit_append($1::jsonb) as id', [e])
const impersonate = async (role: 'authenticated' | 'service_role' | 'anon', uid = '') => {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [uid])
  await db.exec('set role ' + role)
}
const reset = () => db.exec("reset role; select set_config('request.jwt.claim.sub','',false)")
const rpc = async (name: string, args: Record<string, unknown>) => {
  try {
    if (name === 'doscientos_audit_append')
      return { data: (await append(args.p_event)).rows[0]?.id, error: null }
    if (name === 'doscientos_audit_access') {
      const result = await db.query<{ access: string }>(
        'select public.doscientos_audit_access($1) as access',
        [args.p_scope],
      )
      return { data: result.rows[0]?.access, error: null }
    }
    if (name !== 'doscientos_audit_list') throw Error('Unexpected RPC')
    const keys = Object.keys(args)
    const result = await db.query<{ event: unknown }>(
      'select public.doscientos_audit_list(' +
        keys.map((k, i) => k + ' => $' + (i + 1)).join(',') +
        ') as event',
      Object.values(args),
    )
    return { data: result.rows.map((r) => r.event), error: null }
  } catch (error) {
    return { data: null, error }
  }
}
const reader = createAuditReader(rpc)
const apiEvents = async () => {
  await impersonate('service_role')
  await append(event)
  await append({ ...event, actor: { kind: 'user', id: bob }, idempotencyKey: 'bob' })
  await append({ ...event, actor: { kind: 'user', id: manager }, idempotencyKey: 'manager' })
  await append({
    ...event,
    actor: { kind: 'ai', id: 'lia' },
    onBehalfOf: alice,
    idempotencyKey: 'delegated',
    source: 'ai',
    location: 'office',
    requestId: 'req-1',
  })
  await append({
    ...event,
    actor: { kind: 'automation', id: 'cron' },
    idempotencyKey: 'cron',
    source: 'job',
  })
  await append({
    ...event,
    scope: 'b',
    actor: { kind: 'user', id: outsider },
    idempotencyKey: 'other-scope',
  })
  await append({
    ...event,
    entity: { type: 'lead', id: 'restricted' },
    idempotencyKey: 'restricted',
  })
}
beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; grant usage on schema auth to public;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
  `)
  await db.exec(readFileSync(new URL('../sql/001_audit.sql', import.meta.url), 'utf8'))
  await db.exec(`
    insert into audit_private.definitions(entity_type,action,change_fields,metadata_fields,change_only_fields,decimal_fields) values
      ('lead','email.sent','{}','{template}','{}','{}'),
      ('lead','created','{price}','{}','{notes}','{price}'),
      ('lead','updated','{price}','{}','{notes}','{price}'),
      ('lead','deleted','{price}','{}','{notes}','{price}');
    create table public.leads(id text primary key, tenant_id text not null, price numeric, secret text, updated_at integer default 0, notes text);
    grant select,insert,update,delete on public.leads to authenticated;
    create trigger audit_leads after insert or update or delete on public.leads
      for each row execute function audit_private.capture_row('lead','tenant_id','id');
    create table public.memberships(scope text, user_id uuid, active boolean, access text, primary key(scope,user_id));
  `)
}, 30000)
beforeEach(async () => {
  await reset()
  await db.exec(`
    truncate audit_private.events, public.leads, public.memberships;
    insert into public.memberships values ('a','${alice}',true,'own'),('a','${bob}',true,'own'),
      ('a','${manager}',true,'team'),('b','${outsider}',true,'team');
    create or replace function audit_private.access_level(p_scope text) returns text
      language sql stable security definer set search_path = '' as $$
      select coalesce((select m.access from public.memberships m where m.scope=p_scope and m.user_id=auth.uid() and m.active), 'none')
    $$;
    create or replace function audit_private.can_read_event(p_scope text,p_entity_type text,p_entity_id text,p_actor_id text,p_action text,p_actor_kind text,p_person_id text,p_location text,p_source text,p_view text)
      returns boolean language sql stable security definer set search_path = '' as $$
      select p_entity_id <> 'restricted'
    $$;
  `)
})
afterEach(reset)
afterAll(async () => {
  await db.close()
})
describe('PostgreSQL audit', () => {
  it('denies access by default (even if per-event rule permits)', async () => {
    await db.exec(
      "create or replace function audit_private.access_level(p_scope text) returns text language sql stable security definer set search_path = '' as $$ select 'none'::text $$",
    )
    await impersonate('service_role')
    expect((await append(event)).rows[0]?.id).toBeTruthy()
    await impersonate('authenticated', alice)
    expect(await reader.getAccess('a')).toBe('none')
    await expect(reader.list({ scope: 'a' })).rejects.toBeInstanceOf(AuditPermissionError)
  })
  it('denies all reads when event policy denies, including manager and own', async () => {
    await apiEvents()
    await reset()
    await db.exec(
      "create or replace function audit_private.can_read_event(p_scope text,p_entity_type text,p_entity_id text,p_actor_id text,p_action text,p_actor_kind text,p_person_id text,p_location text,p_source text,p_view text) returns boolean language sql stable security definer set search_path = '' as $$ select false $$",
    )
    await impersonate('authenticated', manager)
    expect((await reader.list({ scope: 'a', view: 'team' })).events).toEqual([])
    await impersonate('authenticated', alice)
    expect((await reader.list({ scope: 'a' })).events).toEqual([])
  })
  it('blocks anonymous and direct writes/read/tampering for ordinary users', async () => {
    await impersonate('anon')
    await expect(reader.getAccess('a')).rejects.toBeInstanceOf(AuditPermissionError)
    await expect(reader.list({ scope: 'a' })).rejects.toThrow()
    await impersonate('authenticated', alice)
    await expect(append(event)).rejects.toThrow()
    await expect(db.exec('delete from audit_private.events')).rejects.toThrow()
    await expect(db.exec('select * from audit_private.events')).rejects.toThrow()
    await impersonate('service_role')
    await expect(db.exec("update audit_private.events set scope='b'")).rejects.toThrow()
    await expect(reader.list({ scope: 'a' })).rejects.toThrow()
  })
  it('own history includes verified delegated events; excludes colleagues, jobs, restricted and other tenants', async () => {
    await apiEvents()
    await impersonate('authenticated', alice)
    expect(await reader.getAccess('a')).toBe('own')
    const own = (await reader.list({ scope: 'a' })).events
    expect(own).toHaveLength(2)
    expect(own.map((e) => e.actor.kind).sort()).toEqual(['ai', 'user'])
    expect(own.every((e) => !('idempotencyKey' in e))).toBe(true)
    expect(
      (await reader.list({ scope: 'a', source: 'ai', location: 'office', requestId: 'req-1' }))
        .events,
    ).toHaveLength(1)
    await expect(reader.list({ scope: 'a', personId: bob })).rejects.toBeInstanceOf(
      AuditPermissionError,
    )
    await expect(reader.list({ scope: 'a', view: 'team' })).rejects.toBeInstanceOf(
      AuditPermissionError,
    )
    expect(await reader.getAccess('b')).toBe('none')
    await expect(reader.list({ scope: 'b' })).rejects.toBeInstanceOf(AuditPermissionError)
  })
  it('manager can switch own/team and filter people, record, source; no cross-tenant access', async () => {
    await apiEvents()
    await impersonate('authenticated', manager)
    expect(await reader.getAccess('a')).toBe('team')
    expect((await reader.list({ scope: 'a' })).events).toHaveLength(1)
    const team = (await reader.list({ scope: 'a', view: 'team' })).events
    expect(team).toHaveLength(5)
    expect((await reader.list({ scope: 'a', view: 'team', personId: alice })).events).toHaveLength(
      2,
    )
    expect((await reader.list({ scope: 'a', view: 'team', personId: bob })).events).toHaveLength(1)
    expect((await reader.list({ scope: 'a', view: 'team', actorId: 'cron' })).events).toHaveLength(
      1,
    )
    expect(
      (await reader.list({ scope: 'a', view: 'team', entityType: 'lead', entityId: 'restricted' }))
        .events,
    ).toEqual([])
    await expect(reader.list({ scope: 'b', view: 'team' })).rejects.toBeInstanceOf(
      AuditPermissionError,
    )
  })
  it('demotion and membership revocation take effect even with the previous cursor', async () => {
    await apiEvents()
    await impersonate('authenticated', manager)
    const first = await reader.list({ scope: 'a', view: 'team', limit: 1 })
    await reset()
    await db.query("update public.memberships set access='own' where user_id=$1", [manager])
    await impersonate('authenticated', manager)
    expect(await reader.getAccess('a')).toBe('own')
    await expect(
      reader.list({ scope: 'a', view: 'team', cursor: first.nextCursor! }),
    ).rejects.toBeInstanceOf(AuditPermissionError)
    await reset()
    await db.query('update public.memberships set active=false where user_id=$1', [manager])
    await impersonate('authenticated', manager)
    expect(await reader.getAccess('a')).toBe('none')
    await expect(reader.list({ scope: 'a' })).rejects.toBeInstanceOf(AuditPermissionError)
  })
  it('paginates without duplicates even with identical timestamps and applies date filters', async () => {
    await apiEvents()
    await reset()
    await db.exec("update audit_private.events set occurred_at='2025-01-01T10:00:00.123456Z'")
    await impersonate('authenticated', manager)
    const results: string[] = []
    let page = await reader.list({ scope: 'a', view: 'team', limit: 2 })
    for (;;) {
      results.push(...page.events.map((e) => e.id))
      if (!page.nextCursor) break
      page = await reader.list({ scope: 'a', view: 'team', limit: 2, cursor: page.nextCursor })
    }
    expect(results).toHaveLength(5)
    expect(new Set(results).size).toBe(5)
    expect(
      (await reader.list({ scope: 'a', view: 'team', from: '2025-01-01T10:00:00.123456Z' })).events,
    ).toHaveLength(5)
    expect(
      (await reader.list({ scope: 'a', view: 'team', until: '2025-01-01T10:00:00.123456Z' }))
        .events,
    ).toHaveLength(0)
  })
  it('captures real mutations, exact decimals and private note markers, skipping no-ops; rolls back atomically', async () => {
    await impersonate('authenticated', alice)
    await db.exec(
      "insert into public.leads values ('lead1','a',100.00000000000000001,'hidden',0,'initial'); update public.leads set price=125.00000000000000002,notes=repeat('private',1000) where id='lead1'; update public.leads set secret='other',updated_at=1 where id='lead1'",
    )
    await db.exec("begin; update public.leads set price=999 where id='lead1'; rollback")
    await expect(
      db.exec("update public.leads set tenant_id='b' where id='lead1'"),
    ).rejects.toThrow()
    const rows = (await reader.list({ scope: 'a' })).events
    expect(rows).toHaveLength(2)
    expect(rows[0]?.changes).toEqual({
      price: { before: '100.00000000000000001', after: '125.00000000000000002' },
      notes: { changed: true },
    })
    expect(rows[0]?.actor).toEqual({ kind: 'user', id: alice })
    expect(JSON.stringify(rows)).not.toMatch(/hidden|private|initial/)
    await db.exec("delete from public.leads where id='lead1'")
    expect((await reader.list({ scope: 'a' })).events[0]?.changes).toEqual({
      price: { before: '125.00000000000000002' },
      notes: { changed: true },
    })
  })
  it('rejects unregistered fields, value leaks on markers, numeric decimals and mismatched idempotency', async () => {
    await impersonate('service_role')
    const writer = createAuditWriter(rpc, [
      { action: 'email.sent', entityType: 'lead', metadataFields: ['template'] },
    ])
    const first = await writer.append(event)
    expect(await writer.append(event)).toBe(first)
    await expect(append({ ...event, metadata: { template: 'other' } })).rejects.toThrow(
      /idempotency/i,
    )
    await expect(
      append({ ...event, idempotencyKey: 'send-2', metadata: { password: 'x' } }),
    ).rejects.toThrow()
    await expect(append({ ...event, action: 'not.registered' })).rejects.toThrow()
    await expect(
      append({ ...event, idempotencyKey: 'send-2', metadata: { template: { nested: 1 } } }),
    ).rejects.toThrow()
    const update = { ...event, action: 'updated', metadata: undefined, idempotencyKey: 'updated' }
    await expect(
      append({ ...update, changes: { notes: { after: 'confidential' } } }),
    ).rejects.toThrow()
    await expect(append({ ...update, changes: { price: { after: 100 } } })).rejects.toThrow()
    await expect(append({ ...update, changes: { price: { changed: true } } })).rejects.toThrow()
    expect(
      (
        await append({
          ...update,
          changes: { notes: { changed: true }, price: { before: null, after: '100.01' } },
        })
      ).rows[0]?.id,
    ).toBeTruthy()
  })
  it('rejects invalid catalog before any business mutation', async () => {
    await expect(
      db.exec(
        "insert into audit_private.definitions(entity_type,action,change_fields) values ('lead','bad','{password}')",
      ),
    ).rejects.toThrow()
    await expect(
      db.exec(
        "insert into audit_private.definitions(entity_type,action,change_fields) values ('lead','bad','{price,price}')",
      ),
    ).rejects.toThrow()
    await expect(
      db.exec(
        "insert into audit_private.definitions(entity_type,action,change_fields,change_only_fields) values ('lead','bad','{price}','{price}')",
      ),
    ).rejects.toThrow()
  })
  it('reads a sparse personal history in a 12,000-event scope with an indexed person lookup', async () => {
    await db.exec(`
      insert into audit_private.events(scope,actor_kind,actor_id,entity_type,entity_id,action,outcome,source,payload)
      select 'a','user',case when n%400=0 then '${alice}' else '${bob}' end,'lead',n::text,'email.sent','success','api',
        jsonb_build_object('schemaVersion',1,'scope','a','actor',jsonb_build_object('kind','user','id',case when n%400=0 then '${alice}' else '${bob}' end),
          'action','email.sent','entity',jsonb_build_object('type','lead','id',n::text),'source','api','outcome','success')
      from generate_series(1,12000) n;
      analyze audit_private.events;
    `)
    const plan = await db.query<{ 'QUERY PLAN': string }>(
      "explain select id from audit_private.events where scope='a' and person_id=$1 order by occurred_at desc,id desc limit 21",
      [alice],
    )
    expect(plan.rows.map((r) => r['QUERY PLAN']).join(' ')).toContain('audit_events_person_time')
    await impersonate('authenticated', alice)
    const first = await reader.list({ scope: 'a', limit: 20 })
    expect(first.events).toHaveLength(20)
    const second = await reader.list({ scope: 'a', limit: 20, cursor: first.nextCursor! })
    expect(second.events).toHaveLength(10)
    expect(second.nextCursor).toBeNull()
  })
  it('does not invent a human actor for maintenance writes', async () => {
    await db.exec("insert into public.leads(id,tenant_id,price) values ('lead1','a',12)")
    await impersonate('authenticated', manager)
    expect((await reader.list({ scope: 'a' })).events).toHaveLength(0)
    expect((await reader.list({ scope: 'a', view: 'team' })).events[0]?.actor).toEqual({
      kind: 'unknown',
    })
  })
})
