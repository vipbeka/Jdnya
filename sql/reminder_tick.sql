-- جدولي: حساب التنبيهات جوه قاعدة البيانات بدل ما الدالة تنزّل الجداول كل دقيقة.
-- pg_cron بينادي jadwali_reminder_tick كل دقيقة. لو مفيش تنبيه مستحق مفيش أي طلب بيطلع بره القاعدة،
-- ولو فيه، بيتبعت لـ swift-action (mode: deliver) المستحقين بس.

-- امتحانات «جدول الأكاديمية» اللي الطالب ربطها: التاريخ والوقت والمادة والقاعة والكرسي بس (من غير كود الطالب)
alter table public.push_subscriptions add column if not exists academy_exams jsonb;

-- «08:30» → دقايق من بداية اليوم. الجدول متخزن 12 ساعة من غير ص/م: من 1 لـ 7 يبقى بعد الظهر.
create or replace function public.jadwali_slot_minutes(t text)
returns integer language sql immutable as $$
  select case when t ~ '^\s*\d{1,2}:\d{2}' then
    (case when split_part(trim(t), ':', 1)::int <= 7 then split_part(trim(t), ':', 1)::int + 12 else split_part(trim(t), ':', 1)::int end) * 60
    + left(split_part(trim(t), ':', 2), 2)::int
  end
$$;

-- دقايق → «8:30 ص»
create or replace function public.jadwali_clock_minutes(m integer)
returns text language sql immutable as $$
  select case when m is null then '' else
    ((case when (m / 60) % 24 > 12 then (m / 60) % 24 - 12 when (m / 60) % 24 = 0 then 12 else (m / 60) % 24 end)::text
     || ':' || lpad((m % 60)::text, 2, '0') || ' ' || case when (m / 60) % 24 >= 12 then 'م' else 'ص' end)
  end
$$;

-- تاريخ آمن: أي قيمة مش تاريخ حقيقي (زي 30 فبراير) بترجع null بدل ما توقّف التذكير كله
create or replace function public.jadwali_date(t text)
returns date language plpgsql immutable as $$
begin
  if coalesce(t, '') !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return t::date;
exception when others then
  return null;
end;
$$;

create or replace function public.jadwali_clip(t text, n integer)
returns text language sql immutable as $$
  select left(regexp_replace(trim(coalesce(t, '')), '\s+', ' ', 'g'), n)
$$;

-- المشتركين في تذكير المحاضرات، ومعاهم الفصل بتاعهم
create or replace function public.jadwali_tick_subs()
returns table (id uuid, section_id text, class_number text, lead integer, class_id uuid)
language sql stable security definer set search_path = public as $$
  select s.id, s.section_id, s.class_number, s.lead,
    (select c.id from classes c where c.section_id = s.section_id and c.class_number = s.class_number limit 1)
  from push_subscriptions s
  where s.remind and s.section_id is not null and s.class_number <> ''
$$;

-- محاضرات يوم معيّن (بعد التأجيل والإلغاء) للفصول اللي عليها مشتركين بس
create or replace function public.jadwali_tick_slots(p_day text)
returns table (class_id uuid, start text, m integer, subject text, room text)
language sql stable security definer set search_path = public as $$
  select l.class_id, x.start, jadwali_slot_minutes(x.start), l.subject, coalesce(l.room, '')
  from lectures l
  cross join lateral (
    select case when l.status = 'moved' and coalesce(l.moved_day, '') <> '' and coalesce(l.moved_start, '') <> '' then l.moved_start else l.start_time end as start,
           case when l.status = 'moved' and coalesce(l.moved_day, '') <> '' and coalesce(l.moved_start, '') <> '' then l.moved_day else l.day end as day
  ) x
  where l.status is distinct from 'cancelled'
    and x.day = p_day
    and l.class_id in (select t.class_id from jadwali_tick_subs() t where t.class_id is not null)
$$;

revoke all on function public.jadwali_tick_subs() from public, anon, authenticated;
revoke all on function public.jadwali_tick_slots(text) from public, anon, authenticated;

create or replace function public.jadwali_reminder_tick(p_secret text, p_now timestamptz default now(), p_dry boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  local_ts timestamp := p_now at time zone 'Africa/Cairo';
  today date := (p_now at time zone 'Africa/Cairo')::date;
  mins integer := extract(hour from (p_now at time zone 'Africa/Cairo'))::int * 60 + extract(minute from (p_now at time zone 'Africa/Cairo'))::int;
  wd text := (array['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'])[extract(dow from (p_now at time zone 'Africa/Cairo'))::int + 1];
  items jsonb := '[]'::jsonb;
  lectures_day boolean;
  exam_on boolean := coalesce((select exam_mode from settings where id = 'public'), false);
  r record;
  ids jsonb;
  k text;
  fresh boolean;
begin
  -- نبض: لوحة الإدارة بتعرض آخر مرة اشتغل فيها التذكير
  if not p_dry then
    insert into push_sent (key, created_at) values ('heartbeat', now())
      on conflict (key) do update set created_at = excluded.created_at;
    if mins % 60 = 5 then
      delete from push_sent where created_at < now() - interval '3 days' and key <> 'heartbeat';
    end if;
  end if;

  -- وضع الامتحانات: مفيش تذكير محاضرات ولا تذكير الصبح، الامتحانات بس
  lectures_day := not exam_on and wd <> 'الجمعة'
    and today not in (date '2027-01-07', date '2027-01-25')
    and not exists (select 1 from holidays where holiday_date = today);

  if lectures_day then
    -- تذكير الصبح: قبل أول محاضرة بساعة
    for r in
      select class_id, min(m) as first_m, count(*) as n
      from jadwali_tick_slots(wd) where m is not null group by class_id
      having mins >= min(m) - 60 and mins < min(m) - 57
    loop
      k := 'morn:' || r.class_id || ':' || today;
      if p_dry then fresh := not exists (select 1 from push_sent where key = k);
      else insert into push_sent (key) values (k) on conflict do nothing; fresh := found; end if;
      if fresh then
        select jsonb_agg(t.id) into ids from jadwali_tick_subs() t where t.class_id = r.class_id;
        items := items || jsonb_build_object(
          'ids', ids, 'title', 'جدولي',
          'body', 'نهاردك ' || case when r.n = 1 then 'محاضرة واحدة' when r.n = 2 then 'محاضرتين' else r.n || ' محاضرات' end || '. الأولى ' || jadwali_clock_minutes(r.first_m),
          'tag', 'morn-' || today, 'url', './#/day', 'ttl', 300, 'urgency', 'high');
      end if;
    end loop;

    -- قبل كل محاضرة بالمدة اللي الطالب اختارها
    for r in
      select distinct sl.class_id, sl.start, sl.m, sl.subject, sl.room, su.lead
      from jadwali_tick_slots(wd) sl join jadwali_tick_subs() su on su.class_id = sl.class_id
      where sl.m is not null and mins >= sl.m - su.lead and mins < sl.m - su.lead + 3
    loop
      k := 'lec:' || r.class_id || ':' || today || ':' || r.start || ':' || r.lead;
      if p_dry then fresh := not exists (select 1 from push_sent where key = k);
      else insert into push_sent (key) values (k) on conflict do nothing; fresh := found; end if;
      if fresh then
        select jsonb_agg(t.id) into ids from jadwali_tick_subs() t where t.class_id = r.class_id and t.lead = r.lead;
        items := items || jsonb_build_object(
          'ids', ids, 'title', 'جدولي',
          'body', 'بعد ' || r.lead || ' دقايق' || chr(10) || jadwali_clip(r.subject, 60) || chr(10) || jadwali_clock_minutes(r.m) || case when r.room <> '' then ' · ' || r.room else '' end,
          'tag', 'lec-' || r.class_id || '-' || r.start, 'url', './#/day', 'ttl', 300, 'urgency', 'high');
      end if;
    end loop;

  end if;

  -- الامتحانات الرسمية (جدول exams): كل يوم، حتى في وضع الامتحانات
  if true then
    for r in
      select distinct e.id, coalesce(nullif(e.title, ''), e.subject) as name, jadwali_slot_minutes(e.start_time) as m, su.lead
      from exams e
      join jadwali_tick_subs() su on (coalesce(e.section_id, '') = '' or su.section_id = e.section_id)
                                 and (coalesce(e.class_number, '') = '' or su.class_number = e.class_number)
      where e.exam_date = today and coalesce(e.start_time, '') <> ''
        and mins >= jadwali_slot_minutes(e.start_time) - su.lead and mins < jadwali_slot_minutes(e.start_time) - su.lead + 3
    loop
      k := 'exam:' || r.id || ':' || r.lead;
      if p_dry then fresh := not exists (select 1 from push_sent where key = k);
      else insert into push_sent (key) values (k) on conflict do nothing; fresh := found; end if;
      if fresh then
        select jsonb_agg(su.id) into ids from jadwali_tick_subs() su join exams e on e.id = r.id
          where su.lead = r.lead
            and (coalesce(e.section_id, '') = '' or su.section_id = e.section_id)
            and (coalesce(e.class_number, '') = '' or su.class_number = e.class_number);
        items := items || jsonb_build_object(
          'ids', ids, 'title', 'جدولي · امتحان',
          'body', 'بعد ' || r.lead || ' دقايق' || chr(10) || jadwali_clip(r.name, 60) || chr(10) || jadwali_clock_minutes(r.m),
          'tag', 'exam-' || r.id, 'url', './#/exams', 'ttl', 300, 'urgency', 'high');
      end if;
    end loop;
  end if;

  -- امتحانات جدول الأكاديمية (كل يوم، حتى الجمعة والإجازات): ليلة الامتحان الساعة 8 مساءً، وقبله بساعة
  for r in
    select s.id as sub_id, jadwali_date(x->>'d') as d, nullif(x->>'m', '')::int as m,
      jadwali_clip(x->>'n', 60) as name, jadwali_clip(x->>'h', 20) as hall, jadwali_clip(x->>'k', 10) as seat, jadwali_clip(x->>'c', 6) as cmt
    from push_subscriptions s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.academy_exams) = 'array' then s.academy_exams else '[]'::jsonb end) x
    where s.remind and jadwali_date(x->>'d') is not null
  loop
    -- ليلة الامتحان
    if r.d = today + 1 and mins >= 20 * 60 and mins < 20 * 60 + 3 then
      k := 'acad-eve:' || r.sub_id || ':' || r.d || ':' || coalesce(r.m, -1);
      if p_dry then fresh := not exists (select 1 from push_sent where key = k);
      else insert into push_sent (key) values (k) on conflict do nothing; fresh := found; end if;
      if fresh then
        items := items || jsonb_build_object(
          'ids', jsonb_build_array(r.sub_id), 'title', 'جدولي · امتحان بكرة',
          'body', r.name || chr(10)
            || case when r.m is not null then 'الساعة ' || jadwali_clock_minutes(r.m) else 'بكرة' end
            || case when r.hall <> '' then ' · قاعة ' || r.hall else '' end
            || case when r.seat <> '' then ' · كرسي ' || r.seat else '' end
            || case when r.cmt <> '' then ' · لجنة ' || r.cmt else '' end,
          'tag', 'acad-eve-' || r.d, 'url', './#/exams', 'ttl', 3600, 'urgency', 'normal');
      end if;
    end if;
    -- قبل الامتحان بساعة
    if r.d = today and r.m is not null and mins >= r.m - 60 and mins < r.m - 57 then
      k := 'acad:' || r.sub_id || ':' || r.d || ':' || r.m;
      if p_dry then fresh := not exists (select 1 from push_sent where key = k);
      else insert into push_sent (key) values (k) on conflict do nothing; fresh := found; end if;
      if fresh then
        items := items || jsonb_build_object(
          'ids', jsonb_build_array(r.sub_id), 'title', 'جدولي · امتحان بعد ساعة',
          'body', r.name || chr(10) || jadwali_clock_minutes(r.m)
            || case when r.hall <> '' then ' · قاعة ' || r.hall else '' end
            || case when r.seat <> '' then ' · كرسي ' || r.seat else '' end,
          'tag', 'acad-' || r.d || '-' || r.m, 'url', './#/exams', 'ttl', 1800, 'urgency', 'high');
      end if;
    end if;
  end loop;

  if jsonb_array_length(items) > 0 and not p_dry then
    perform net.http_post(
      url := 'https://kabbfwyiofeueizkbfnq.supabase.co/functions/v1/swift-action',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', p_secret),
      body := jsonb_build_object('mode', 'deliver', 'items', items),
      timeout_milliseconds := 30000);
  end if;
  return jsonb_build_object('at', to_char(local_ts, 'YYYY-MM-DD HH24:MI'), 'weekday', wd, 'items', jsonb_array_length(items), 'list', case when p_dry then items else null end);
end;
$$;

revoke all on function public.jadwali_reminder_tick(text, timestamptz, boolean) from public, anon, authenticated;

-- الطالب بيبعت امتحانات الأكاديمية لاشتراك الإشعار بتاعه (نفس طريقة register_push: الـ endpoint هو المفتاح)
create or replace function public.set_push_academy(p_endpoint text, p_exams jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  clean jsonb;
begin
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 2000 then raise exception 'bad endpoint'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'd', x->>'d',
      'm', case when (x->>'m') ~ '^\d{1,4}$' and (x->>'m')::int between 0 and 1439 then (x->>'m')::int end,
      'n', jadwali_clip(x->>'n', 80),
      'h', jadwali_clip(x->>'h', 20),
      'k', jadwali_clip(x->>'k', 10),
      'c', jadwali_clip(x->>'c', 6))), '[]'::jsonb)
    into clean
    from (select x from jsonb_array_elements(case when jsonb_typeof(p_exams) = 'array' then p_exams else '[]'::jsonb end) x limit 40) list
    where jadwali_date(x->>'d') is not null;
  update push_subscriptions
    set academy_exams = case when jsonb_array_length(clean) > 0 then clean end, last_seen = now()
    where endpoint = p_endpoint;
end;
$$;

grant execute on function public.set_push_academy(text, jsonb) to anon, authenticated;
