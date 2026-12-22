-- الإعلانات: تثبيت الإعلان المهم، وتاريخ انتهاء يخفيه لوحده.
-- آمن على النسخة القديمة من الموقع: عمودين جداد بقيم افتراضية، والنسخة القديمة بتتجاهلهم.
alter table public.announcements add column if not exists pinned boolean not null default false;
alter table public.announcements add column if not exists expires_at timestamptz;

comment on column public.announcements.pinned is 'إعلان مثبّت: بيفضل ظاهر فوق في يوم الطالب لحد ما يتشال التثبيت أو ميعاده يخلص';
comment on column public.announcements.expires_at is 'بعد الوقت ده الإعلان مش بيوصل للطلبة خالص. فاضي = مالوش ميعاد';

-- الإعلان اللي ميعاده خلص ما بيتبعتش للطلبة (أقل استهلاك، وحتى النسخ القديمة من الموقع ما تعرضهوش).
-- الإدارة لسه شايفاه في اللوحة عشان تعدّله أو تمسحه.
drop policy if exists "read announcements" on public.announcements;
create policy "read announcements" on public.announcements
  for select to anon, authenticated
  using ((published and (expires_at is null or expires_at > now())) or public.is_super());
