-- رقم نسخة للبيانات العامة: بيتغيّر تلقائيًا مع أي تعديل في الجداول اللي الموقع بيعرضها.
-- الموقع بيقراه مع صف الإعدادات (طلب واحد صغير)، ولو ما اتغيّرش بيستخدم النسخة المحفوظة على الجهاز
-- من غير ما ينزّل المحاضرات تاني. (مش بنعدّل settings.updated_at عشان guard_settings بيمنع غير الأدمن)
create table if not exists public.data_revision (
  id text primary key,
  rev timestamptz not null default now()
);
insert into public.data_revision (id, rev) values ('public', now()) on conflict (id) do nothing;
alter table public.data_revision enable row level security;
revoke all on public.data_revision from anon, authenticated;

create or replace function public.bump_data_revision()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.data_revision set rev = clock_timestamp() where id = 'public';
  return null;
end;
$$;
revoke all on function public.bump_data_revision() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['sections','classes','lectures','exams','announcements','holidays','class_groups'] loop
    execute format('drop trigger if exists bump_data_revision on public.%I', t);
    execute format('create trigger bump_data_revision after insert or update or delete or truncate on public.%I for each statement execute function public.bump_data_revision()', t);
  end loop;
end;
$$;

-- عمود محسوب: settings?select=*,data_rev
create or replace function public.data_rev(public.settings)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select rev from public.data_revision where id = 'public';
$$;
grant execute on function public.data_rev(public.settings) to anon, authenticated;
