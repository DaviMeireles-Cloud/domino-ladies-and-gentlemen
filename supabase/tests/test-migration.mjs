// Valida a migração num PostgreSQL embutido (PGlite), com um esquema "auth" mínimo
// que imita o do Supabase (auth.users, auth.uid(), auth.jwt()).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const migDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const migration = process.argv[2]
  ? readFileSync(process.argv[2], 'utf8')
  : readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(migDir, f), 'utf8')).join('\n');
const db = new PGlite();
let failures = 0;
const ok = (name) => console.log(`  ok   ${name}`);
const fail = (name, e) => { failures++; console.log(`  FAIL ${name}: ${e}`); };

async function expectError(name, fn, code) {
  try { await fn(); fail(name, 'esperava erro ' + code); }
  catch (e) { (String(e.message).includes(code)) ? ok(name) : fail(name, e.message); }
}

await db.exec(`
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant execute on all functions in schema auth to authenticated, anon;
`);
// Como no Supabase: tabelas novas do esquema public já nascem com acesso para anon/authenticated.
await db.exec(`grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;`);
await db.exec(migration);
ok('migração aplicada');

const users = [];
for (let i = 1; i <= 12; i++) {
  const id = `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
  users.push(id);
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `u${i}@exemplo.com`]);
  await db.query(`insert into public.profiles (id, display_name) values ($1, $2)`, [id, `Jogador ${i}`]);
}

async function as(uid, sql, params = [], extra = {}) {
  const claims = JSON.stringify({ sub: uid, role: 'authenticated', ...extra });
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
    await tx.exec('set local role authenticated');
    return tx.query(sql, params);
  });
}

// 1) Teto de 6 mesas
const codes = [];
for (let i = 0; i < 6; i++) {
  const r = await as(users[i], 'select * from public.create_room()');
  codes.push(r.rows[0].code);
}
ok('6 mesas criadas');
await expectError('7ª mesa recusada', () => as(users[6], 'select * from public.create_room()'), 'TABLES_FULL');
const at = await as(users[0], 'select * from public.active_tables()');
(at.rows[0].active === 6 && at.rows[0].max === 6) ? ok('lobby mostra 6 de 6') : fail('active_tables', JSON.stringify(at.rows));

// 2) Um jogador só pode estar numa mesa ativa
await expectError('dono não cria segunda mesa', () => as(users[0], 'select * from public.create_room()'), 'ALREADY_IN_ACTIVE_ROOM');

// 3) Entrar por código e limite de 4 por mesa
for (const u of [users[6], users[7], users[8]]) await as(u, 'select * from public.join_room($1)', [codes[0]]);
const seats = await db.query(`select seat from public.room_players rp join public.rooms r on r.id = rp.room_id where r.code = $1 order by seat`, [codes[0]]);
JSON.stringify(seats.rows.map((r) => r.seat)) === '[0,1,2,3]' ? ok('4 lugares ocupados em ordem') : fail('lugares', JSON.stringify(seats.rows));
await expectError('5º jogador recusado', () => as(users[9], 'select * from public.join_room($1)', [codes[0]]), 'ROOM_FULL');
await expectError('código inexistente', () => as(users[9], 'select * from public.join_room($1)', ['ZZZZZZ']), 'ROOM_NOT_FOUND');

// 4) RLS: o cliente não lê o estado completo nem a mão dos outros; não insere salas
await expectError('cliente não lê matches', () => as(users[0], 'select * from public.matches'), 'permission denied');
await expectError('cliente não cria sala direto', () => as(users[9], `insert into public.rooms (code, host_id) values ('ABCDEF', $1)`, [users[9]]), 'row-level security');
const roomId = (await db.query(`select id from public.rooms where code = $1`, [codes[0]])).rows[0].id;
await db.query(`insert into public.matches (id, room_id, seed, state) values ('10000000-0000-0000-0000-000000000001', $1, 1, '{}')`, [roomId]);
for (const u of [users[0], users[6]]) {
  await db.query(`insert into public.match_hands (match_id, user_id, view, version) values ('10000000-0000-0000-0000-000000000001', $1, $2, 1)`, [u, JSON.stringify({ myTiles: ['6-6'] })]);
}
const mine = await as(users[0], 'select user_id from public.match_hands');
(mine.rows.length === 1 && mine.rows[0].user_id === users[0]) ? ok('jogador vê só a própria mão') : fail('mão', JSON.stringify(mine.rows));
const outsider = await as(users[11], 'select * from public.rooms');
outsider.rows.length === 0 ? ok('quem não está na mesa não vê a sala') : fail('sala visível', outsider.rows.length);

// 5) Jogador não altera o próprio status
await expectError('jogador não se reativa/eleva', () => as(users[0], `update public.profiles set status = 'active' where id = $1`, [users[0]]), 'permission denied');

// 6) Administrador: exige AAL2
const admin = users[11];
await expectError('admin sem 2FA não encerra mesa', () => as(admin, 'select public.admin_close_room($1)', [roomId], { app_metadata: { role: 'admin' }, aal: 'aal1' }), 'FORBIDDEN');
await expectError('jogador comum não encerra mesa', () => as(users[1], 'select public.admin_close_room($1)', [roomId], { aal: 'aal2' }), 'FORBIDDEN');
await as(admin, 'select public.admin_close_room($1)', [roomId], { app_metadata: { role: 'admin' }, aal: 'aal2' });
ok('admin com 2FA encerra mesa');
await as(users[9], 'select * from public.create_room()');
ok('vaga liberada: nova mesa criada');
const audit = await db.query(`select action from public.audit_log where action = 'room.close'`);
audit.rows.length === 1 ? ok('encerramento registrado na auditoria') : fail('auditoria', audit.rows.length);

// 7) Suspenso não cria mesa
await as(admin, 'select public.admin_set_player_status($1, $2)', [users[10], 'suspended'], { app_metadata: { role: 'admin' }, aal: 'aal2' });
await expectError('suspenso não joga', () => as(users[10], 'select * from public.create_room()'), 'ACCOUNT_NOT_ACTIVE');

// 8) Mesas paradas liberam vaga
await db.exec(`update public.rooms set created_at = now() - interval '31 minutes' where status = 'waiting'`);
const closed = await db.query('select public.close_stale_rooms() as n');
closed.rows[0].n >= 5 ? ok(`mesas em espera expiradas encerradas (${closed.rows[0].n})`) : fail('stale', closed.rows[0].n);

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);
