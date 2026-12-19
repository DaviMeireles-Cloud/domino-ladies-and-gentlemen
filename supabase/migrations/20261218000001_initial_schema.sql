-- Dominó - Ladies and Gentlemen — esquema inicial
-- Princípios (backend/SECURITY.md):
--   * O aparelho nunca grava estado de partida nem salas diretamente: só funções do servidor.
--   * O estado completo da partida (com as mãos) fica em tabela sem acesso para o cliente.
--   * Cada jogador lê só a própria mão (match_hands) e o estado público (match_public).
--   * Teto de 6 mesas ativas aplicado em transação com trava (create_room).

-- ---------------------------------------------------------------------------
-- Configurações do produto
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.app_settings (key, value) values
  ('max_active_tables', '6'),
  ('waiting_room_timeout_minutes', '30'),
  ('idle_match_timeout_minutes', '10');

-- ---------------------------------------------------------------------------
-- Papéis e funções auxiliares
-- ---------------------------------------------------------------------------
-- O papel vem de app_metadata, que só o servidor (chave de serviço) altera.
create or replace function public.jwt_role() returns text
language sql stable as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', 'player');
$$;

-- Administrador com verificação em duas etapas concluída nesta sessão (AAL2).
create or replace function public.is_admin() returns boolean
language sql stable as $$
  select public.jwt_role() = 'admin' and coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2';
$$;

create or replace function public.setting_int(p_key text) returns integer
language sql stable as $$
  select (value #>> '{}')::integer from public.app_settings where key = p_key;
$$;

-- ---------------------------------------------------------------------------
-- Perfis
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 2 and 24),
  avatar_url text,
  status text not null default 'active' check (status in ('active', 'suspended')),
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

alter table public.profiles enable row level security;

create policy "perfis visíveis para jogadores logados"
  on public.profiles for select to authenticated using (true);

create policy "jogador edita o próprio perfil"
  on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

revoke update on public.profiles from authenticated;
grant update (display_name, avatar_url) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Convites (só o administrador)
-- ---------------------------------------------------------------------------
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null check (position('@' in email) > 1),
  invited_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  revoked_at timestamptz
);

create unique index invitations_one_open_per_email
  on public.invitations (lower(email)) where accepted_at is null and revoked_at is null;

alter table public.invitations enable row level security;

create policy "administrador vê convites"
  on public.invitations for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Salas (mesas)
-- ---------------------------------------------------------------------------
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  host_id uuid not null references auth.users (id),
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'finished', 'closed')),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  last_activity_at timestamptz not null default now(),
  closed_reason text
);

create index rooms_active on public.rooms (status) where status in ('waiting', 'playing');

create table public.room_players (
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seat smallint not null check (seat between 0 and 3),
  team smallint generated always as (seat % 2) stored,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, seat)
);

alter table public.rooms enable row level security;
alter table public.room_players enable row level security;

create or replace function public.is_room_member(p_room uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.room_players where room_id = p_room and user_id = auth.uid());
$$;

create policy "membros e administrador veem a sala"
  on public.rooms for select to authenticated
  using (public.is_room_member(id) or public.is_admin());

create policy "membros e administrador veem os jogadores da sala"
  on public.room_players for select to authenticated
  using (public.is_room_member(room_id) or public.is_admin());

-- Sem políticas de insert/update/delete: só as funções abaixo alteram salas.

-- ---------------------------------------------------------------------------
-- Partidas
-- ---------------------------------------------------------------------------
-- Estado completo (inclui as mãos e a semente): nenhum acesso para o cliente.
create table public.matches (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  status text not null default 'playing' check (status in ('playing', 'finished', 'aborted')),
  seed bigint not null,
  state jsonb not null,
  version integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  winner_team smallint check (winner_team in (0, 1)),
  final_scores integer[]
);

alter table public.matches enable row level security;
revoke all on public.matches from anon, authenticated;

-- Estado público (sem mãos), atualizado pelo árbitro a cada jogada e assinado via Realtime.
create table public.match_public (
  match_id uuid primary key references public.matches (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  view jsonb not null,
  version integer not null,
  updated_at timestamptz not null default now()
);

alter table public.match_public enable row level security;

create policy "membros veem o estado público da partida"
  on public.match_public for select to authenticated
  using (public.is_room_member(room_id) or public.is_admin());

-- Visão de cada jogador (sua mão e suas alternativas de contagem): só o dono lê.
create table public.match_hands (
  match_id uuid not null references public.matches (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  view jsonb not null,
  version integer not null,
  updated_at timestamptz not null default now(),
  primary key (match_id, user_id)
);

alter table public.match_hands enable row level security;

create policy "cada jogador vê só a própria mão"
  on public.match_hands for select to authenticated
  using (user_id = auth.uid());

-- Auditoria de partida: cada comando aceito e os eventos gerados (reconstrói a partida).
create table public.game_events (
  id bigint generated always as identity primary key,
  match_id uuid not null references public.matches (id) on delete cascade,
  seq integer not null,
  actor_id uuid references auth.users (id) on delete set null,
  command_id uuid not null,
  command jsonb not null,
  events jsonb not null,
  created_at timestamptz not null default now(),
  unique (match_id, seq),
  unique (match_id, command_id) -- proteção contra repetição do mesmo comando
);

alter table public.game_events enable row level security;

create policy "administrador audita eventos"
  on public.game_events for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Auditoria administrativa e de acesso
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users (id) on delete set null,
  action text not null,
  target_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

alter table public.audit_log enable row level security;

create policy "administrador lê auditoria"
  on public.audit_log for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Funções de sala (únicas portas de escrita)
-- ---------------------------------------------------------------------------
create or replace function public.require_active_player() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if not exists (select 1 from public.profiles where id = v_uid and status = 'active') then
    raise exception 'ACCOUNT_NOT_ACTIVE';
  end if;
  return v_uid;
end;
$$;

create or replace function public.new_room_code() returns text
language plpgsql volatile as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- sem 0/O e 1/I
  v_code text;
begin
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.rooms where code = v_code);
  end loop;
  return v_code;
end;
$$;

-- Cria uma mesa. Teto de mesas ativas aplicado com trava: pedidos simultâneos entram em fila.
create or replace function public.create_room() returns public.rooms
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.require_active_player();
  v_max integer := coalesce(public.setting_int('max_active_tables'), 6);
  v_active integer;
  v_room public.rooms;
begin
  perform pg_advisory_xact_lock(hashtext('domino:active_tables'));

  if exists (
    select 1 from public.room_players rp join public.rooms r on r.id = rp.room_id
    where rp.user_id = v_uid and r.status in ('waiting', 'playing')
  ) then
    raise exception 'ALREADY_IN_ACTIVE_ROOM';
  end if;

  select count(*) into v_active from public.rooms where status in ('waiting', 'playing');
  if v_active >= v_max then
    raise exception 'TABLES_FULL' using detail = format('Todas as %s mesas estão ocupadas', v_max);
  end if;

  insert into public.rooms (code, host_id) values (public.new_room_code(), v_uid) returning * into v_room;
  insert into public.room_players (room_id, user_id, seat) values (v_room.id, v_uid, 0);
  insert into public.audit_log (actor_id, action, target_id) values (v_uid, 'room.create', v_room.id);
  return v_room;
end;
$$;

-- Entra numa mesa pelo código do convite; recebe o primeiro lugar livre.
create or replace function public.join_room(p_code text) returns public.room_players
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.require_active_player();
  v_room public.rooms;
  v_seat smallint;
  v_row public.room_players;
begin
  select * into v_room from public.rooms where code = upper(trim(p_code)) for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if v_room.status <> 'waiting' then raise exception 'ROOM_NOT_WAITING'; end if;

  select * into v_row from public.room_players where room_id = v_room.id and user_id = v_uid;
  if found then return v_row; end if;

  if exists (
    select 1 from public.room_players rp join public.rooms r on r.id = rp.room_id
    where rp.user_id = v_uid and r.status in ('waiting', 'playing')
  ) then
    raise exception 'ALREADY_IN_ACTIVE_ROOM';
  end if;

  select s into v_seat from generate_series(0, 3) as s
  where s not in (select seat from public.room_players where room_id = v_room.id)
  order by s limit 1;
  if v_seat is null then raise exception 'ROOM_FULL'; end if;

  insert into public.room_players (room_id, user_id, seat) values (v_room.id, v_uid, v_seat) returning * into v_row;
  update public.rooms set last_activity_at = now() where id = v_room.id;
  return v_row;
end;
$$;

-- Sai da mesa enquanto ela está em espera. A mesa vazia é encerrada e libera a vaga.
create or replace function public.leave_room(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  delete from public.room_players rp using public.rooms r
  where rp.room_id = p_room and rp.user_id = v_uid and r.id = rp.room_id and r.status = 'waiting';
  update public.rooms set status = 'closed', ended_at = now(), closed_reason = 'vazia'
  where id = p_room and status = 'waiting'
    and not exists (select 1 from public.room_players where room_id = p_room);
end;
$$;

-- Encerra mesas paradas para nenhuma vaga ficar presa (chamada por agendamento).
create or replace function public.close_stale_rooms() returns integer
language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  with closed as (
    update public.rooms set status = 'closed', ended_at = now(),
      closed_reason = case when status = 'waiting' then 'espera expirada' else 'partida abandonada' end
    where (status = 'waiting' and created_at < now() - make_interval(mins => public.setting_int('waiting_room_timeout_minutes')))
       or (status = 'playing' and last_activity_at < now() - make_interval(mins => public.setting_int('idle_match_timeout_minutes')))
    returning id
  )
  select count(*) into v_count from closed;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Funções do administrador (exigem papel admin + AAL2)
-- ---------------------------------------------------------------------------
create or replace function public.admin_close_room(p_room uuid, p_reason text default 'encerrada pelo administrador')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  update public.rooms set status = 'closed', ended_at = now(), closed_reason = p_reason
  where id = p_room and status in ('waiting', 'playing');
  insert into public.audit_log (actor_id, action, target_id, details)
  values (auth.uid(), 'room.close', p_room, jsonb_build_object('reason', p_reason));
end;
$$;

-- Suspender/reativar no banco. O bloqueio de login e a derrubada de sessões são feitos
-- pela Edge Function admin-users (Auth Admin API) logo em seguida.
create or replace function public.admin_set_player_status(p_user uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('active', 'suspended') then raise exception 'BAD_STATUS'; end if;
  if p_user = auth.uid() then raise exception 'CANNOT_CHANGE_SELF'; end if;
  update public.profiles set status = p_status where id = p_user;
  insert into public.audit_log (actor_id, action, target_id, details)
  values (auth.uid(), 'player.status', p_user, jsonb_build_object('status', p_status));
end;
$$;

-- Quantas mesas estão ativas (para o lobby mostrar "4 de 6").
create or replace function public.active_tables() returns table (active integer, max integer)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from public.rooms where status in ('waiting', 'playing')),
         coalesce(public.setting_int('max_active_tables'), 6);
$$;

-- Permissões: o cliente só executa as funções públicas; o resto fica para o servidor.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.create_room(), public.join_room(text), public.leave_room(uuid),
  public.active_tables(), public.admin_close_room(uuid, text), public.admin_set_player_status(uuid, text),
  public.is_admin(), public.jwt_role(), public.is_room_member(uuid), public.setting_int(text),
  public.require_active_player(), public.new_room_code()
  to authenticated;
