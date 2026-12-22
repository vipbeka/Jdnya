-- جدولي: بلاغات الغلط من جوه الموقع.
-- شغّل الملف ده مرة واحدة: Supabase > SQL Editor > New query > الصق الملف كله > Run.
-- آمن لو اتشغّل أكتر من مرة، ومش بيغيّر أي جدول من الموجودين.
-- لحد ما يتشغّل، زر البلاغ في الموقع بيبعت على واتساب زي الأول.

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'new',
  section_id text not null,
  class_number text not null,
  target text not null default 'lecture',
  kind text not null,
  -- المحاضرة (أو الامتحان) زي ما الطالب كان شايفها وقت البلاغ
  day text not null default '',
  start_time text not null default '',
  exam_date text not null default '',
  subject text not null default '',
  instructor text not null default '',
  room text not null default '',
  -- الصح من وجهة نظر الطالب
  to_day text not null default '',
  to_start text not null default '',
  to_date text not null default '',
  to_text text not null default '',
  note text not null default '',
  -- مفتاح الحاجة المبلّغ عنها، عشان نفس الجهاز ما يكررش نفس البلاغ
  item_key text not null default '',
  -- رقم عشوائي للجهاز. مفيش اسم ولا موبايل ولا كود طالب
  device text not null,
  constraint reports_status_ok check (status in ('new', 'done', 'ignored')),
  constraint reports_target_ok check (target in ('lecture', 'exam')),
  constraint reports_kind_ok check (kind in ('room', 'time', 'instructor', 'cancelled', 'moved', 'missing', 'other'))
);

create unique index if not exists reports_open_once
  on public.reports (device, section_id, class_number, target, kind, item_key) where status = 'new';
create index if not exists reports_open_class on public.reports (section_id, class_number) where status = 'new';
create index if not exists reports_device_day on public.reports (device, created_at);

-- ---------- الصلاحيات ----------
-- الطلبة مالهمش أي وصول مباشر للجدول: بيبعتوا من submit_report بس.
alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;
grant select on public.reports to authenticated;

-- مين من اللوحة يشوف بلاغات الشعبة دي، ومين يقدر يقفلها. مسؤول الشعبة بيشوف شعبته بس
create or replace function public.can_see_reports(p_section text, p_edit boolean default false)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id::text = (select auth.uid())::text
      and coalesce(p.active, true)
      and (
        p.role::text in ('super_admin', 'admin', 'editor')
        or (p.role::text = 'viewer' and not p_edit)
        or (p.role::text = 'section_manager' and p.section_id::text = p_section)
      )
  );
$$;
revoke all on function public.can_see_reports(text, boolean) from public, anon, authenticated;
grant execute on function public.can_see_reports(text, boolean) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports' and policyname = 'staff read reports') then
    create policy "staff read reports" on public.reports
      for select to authenticated
      using (public.can_see_reports(section_id));
  end if;
end;
$$;

-- ---------- إرسال البلاغ من موقع الطلبة ----------
-- تنضيف النص: من غير سطور أو رموز مخفية، وبطول محدود
create or replace function public.report_text(p_value text, p_max integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(
    regexp_replace(coalesce(p_value, ''), '[\u200B\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g'),
    '[[:cntrl:][:space:]]+', ' ', 'g')), p_max);
$$;
revoke all on function public.report_text(text, integer) from public, anon, authenticated;

create or replace function public.submit_report(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  week constant text[] := array['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'];
  r public.reports;
  others integer;
begin
  if p is null or jsonb_typeof(p) <> 'object' or length(p::text) > 6000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  r.device := public.report_text(p->>'device', 60);
  r.section_id := public.report_text(p->>'section', 60);
  r.class_number := public.report_text(p->>'class', 20);
  r.target := case when p->>'target' = 'exam' then 'exam' else 'lecture' end;
  r.kind := public.report_text(p->>'kind', 20);
  r.subject := public.report_text(p->>'subject', 120);
  r.instructor := public.report_text(p->>'instructor', 80);
  r.room := public.report_text(p->>'room', 40);
  r.day := public.report_text(p->>'day', 10);
  r.start_time := public.report_text(p->>'start', 20);
  r.exam_date := public.report_text(p->>'date', 10);
  r.to_day := public.report_text(p->>'to_day', 10);
  r.to_start := public.report_text(p->>'to_start', 20);
  r.to_date := public.report_text(p->>'to_date', 10);
  r.to_text := public.report_text(p->>'to_text', 80);
  r.note := public.report_text(p->>'note', 300);

  -- أي يوم أو ميعاد أو تاريخ مش مظبوط بنشيله، والبلاغ نفسه يكمّل
  if not (r.day = any (week)) then r.day := ''; end if;
  if not (r.to_day = any (week)) then r.to_day := ''; end if;
  if r.exam_date !~ '^\d{4}-\d{2}-\d{2}$' then r.exam_date := ''; end if;
  if r.to_date !~ '^\d{4}-\d{2}-\d{2}$' then r.to_date := ''; end if;
  if r.to_start !~ '^\d{1,2}:\d{2}$' then r.to_start := ''; end if;

  if length(r.device) < 8 or r.subject = ''
    or not (r.kind = any (case when r.target = 'exam'
      then array['room', 'time', 'missing', 'other']
      else array['room', 'time', 'instructor', 'cancelled', 'moved', 'missing', 'other'] end))
    or (r.kind = 'other' and r.note = '')
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  -- الفصل لازم يكون موجود فعلًا
  if not exists (
    select 1 from public.classes c
    where c.section_id::text = r.section_id and c.class_number::text = r.class_number
  ) then
    return jsonb_build_object('ok', false, 'reason', 'unknown_class');
  end if;

  r.item_key := case
    when r.kind = 'missing' then concat_ws('|', r.to_day, r.to_start, r.to_date, r.subject)
    when r.kind = 'other' then concat_ws('|', r.day, r.start_time, r.exam_date, r.subject, left(r.note, 60))
    else concat_ws('|', r.day, r.start_time, r.exam_date, r.subject) end;

  -- كام جهاز تاني بلّغ عن نفس الحاجة ولسه مفتوحة
  select count(*) into others
  from public.reports o
  where o.status = 'new' and o.section_id = r.section_id and o.class_number = r.class_number
    and o.target = r.target and o.kind = r.kind and o.item_key = r.item_key and o.device <> r.device;

  -- الحدود بتتطبق على البلاغ الجديد بس. تعديل بلاغ مفتوح من نفس الجهاز مسموح دايمًا
  if not exists (
    select 1 from public.reports o
    where o.status = 'new' and o.device = r.device and o.section_id = r.section_id and o.class_number = r.class_number
      and o.target = r.target and o.kind = r.kind and o.item_key = r.item_key
  ) then
    -- 40 طالب بلّغوا عن نفس الغلطة: الإدارة عرفت خلاص، مش محتاجين صفوف زيادة
    if others >= 40 then
      return jsonb_build_object('ok', true, 'same', others);
    end if;
    if (select count(*) from public.reports o where o.device = r.device and o.created_at > now() - interval '1 day') >= 12 then
      return jsonb_build_object('ok', false, 'reason', 'limit');
    end if;
    if (select count(*) from public.reports o where o.status = 'new' and o.section_id = r.section_id and o.class_number = r.class_number) >= 200
      or (select count(*) from public.reports o where o.status = 'new') >= 3000
    then
      return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
  end if;

  insert into public.reports as t (section_id, class_number, target, kind, day, start_time, exam_date, subject, instructor, room,
    to_day, to_start, to_date, to_text, note, item_key, device)
  values (r.section_id, r.class_number, r.target, r.kind, r.day, r.start_time, r.exam_date, r.subject, r.instructor, r.room,
    r.to_day, r.to_start, r.to_date, r.to_text, r.note, r.item_key, r.device)
  on conflict (device, section_id, class_number, target, kind, item_key) where status = 'new'
  do update set instructor = excluded.instructor, room = excluded.room, to_day = excluded.to_day, to_start = excluded.to_start,
    to_date = excluded.to_date, to_text = excluded.to_text,
    note = case when excluded.note <> '' then excluded.note else t.note end,
    updated_at = now();

  -- تنضيف من وقت للتاني: المقفول من أكتر من شهرين، والمفتوح من أكتر من 6 شهور (ترم قديم)
  if random() < 0.1 then
    delete from public.reports
    where (status <> 'new' and updated_at < now() - interval '60 days') or updated_at < now() - interval '180 days';
  end if;

  return jsonb_build_object('ok', true, 'same', others);
end;
$$;
revoke all on function public.submit_report(jsonb) from public, anon, authenticated;
grant execute on function public.submit_report(jsonb) to anon, authenticated;

-- ---------- قفل البلاغ من لوحة الإدارة ----------
-- done = اتصلّحت، ignored = تجاهل، new = تراجع عن القفل. بترجّع عدد البلاغات اللي اتغيّرت
create or replace function public.close_reports(p_ids uuid[], p_status text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if coalesce(p_status, '') not in ('new', 'done', 'ignored') then
    raise exception 'bad status';
  end if;
  update public.reports
  set status = p_status, updated_at = now()
  where id = any (p_ids) and status <> p_status and public.can_see_reports(section_id, true);
  get diagnostics changed = row_count;
  return changed;
exception when unique_violation then
  -- الطالب بعت نفس البلاغ تاني بعد القفل: المفتوح الجديد كفاية
  return 0;
end;
$$;
revoke all on function public.close_reports(uuid[], text) from public, anon, authenticated;
grant execute on function public.close_reports(uuid[], text) to authenticated;

comment on table public.reports is 'بلاغات الطلبة عن غلط في الجدول أو الامتحانات. بتتبعت من submit_report وبتتقفل من لوحة الإدارة';

notify pgrst, 'reload schema';
select 'تمام: البلاغات اشتغلت' as "النتيجة";
