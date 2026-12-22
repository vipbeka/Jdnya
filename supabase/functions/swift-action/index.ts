// جدولي: إرسال الإشعارات (Web Push) من الخادم.
// الأوضاع (mode):
//   deliver     : بتناديها قاعدة البيانات (jadwali_reminder_tick) لما يكون فيه تذكير مستحق بس، ومعاها المستلمين والنص جاهزين.
//                 (سر x-cron-secret). ده اللي بيوفّر الاستهلاك: الحساب كله جوه القاعدة.
//   reminders   : الطريقة القديمة (كانت بتتنادى كل دقيقة وتنزّل الجداول). سايبينها احتياطي.
//   flush_queue : حساب أدمن. يبعت تعديلات الجدول المتراكمة لكل فصل ويفضّي الطابور.
//   announcement: حساب سوبر أدمن. يبعت إعلان موجود كإشعار.
//   custom      : حساب أدمن/محرر/مسؤول شعبة. رسالة حرة لكل الطلبة أو شعبة أو فصل.
//   status      : فحص الإعداد.
import { createClient } from "npm:@supabase/supabase-js@2.49.8";
import webpush from "npm:web-push@3.6.7";

const env = (key: string) => Deno.env.get(key) ?? "";
const SUPABASE_URL = env("SUPABASE_URL");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const VAPID_PUBLIC = env("VAPID_PUBLIC_KEY");
const VAPID_PRIVATE = env("VAPID_PRIVATE_KEY");
const VAPID_SUBJECT = env("VAPID_SUBJECT") || "https://jadwali-eg.web.app";
const CRON_SECRET = env("CRON_SECRET");

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

// إجازات رسمية ثابتة (نفس القائمة اللي في الموقع). الباقي من جدول holidays.
const STATIC_HOLIDAYS = new Set(["2027-01-07", "2027-01-25"]);

type Sub = { id: string; endpoint: string; p256dh: string; auth: string; section_id: string | null; class_number: string; lead: number; remind: boolean };
type Staff = { id: string; email: string; role: string; section_id: string | null };

let vapidReady = false;
function ensureVapid() {
  if (vapidReady) return;
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
  vapidReady = true;
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const clip = (value: unknown, max: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// ---------- الوقت (توقيت القاهرة) ----------
const DAY_NAMES: Record<string, string> = { Sun: "الأحد", Mon: "الإثنين", Tue: "الثلاثاء", Wed: "الأربعاء", Thu: "الخميس", Fri: "الجمعة", Sat: "السبت" };
function cairoNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return {
    weekday: DAY_NAMES[get("weekday")] || "",
    key: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
  };
}
// الأوقات متخزنة 12 ساعة من غير ص/م: 08:30 .. 12:15 .. 01:30 .. 05:15
function slotMinutes(hhmm: string) {
  const [h, m] = String(hhmm).split(":");
  const hour = Number(h);
  return (hour <= 7 ? hour + 12 : hour) * 60 + Number(m || 0);
}
function clock(hhmm: string) {
  const [h, m] = String(hhmm).split(":");
  let hour = Number(h);
  if (hour <= 7) hour += 12;
  const pm = hour >= 12;
  const shown = hour > 12 ? hour - 12 : hour;
  return `${shown}:${String(m || "00").padStart(2, "0")} ${pm ? "م" : "ص"}`;
}

// ---------- قراءة بيانات ----------
async function allRows<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, cap = 20000): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
function subsFor(filter: { section?: string | null; cls?: string | null }) {
  return allRows<Sub>((from, to) => {
    let query = admin.from("push_subscriptions").select("id,endpoint,p256dh,auth,section_id,class_number,lead,remind").order("id").range(from, to);
    if (filter.section) query = query.eq("section_id", filter.section);
    if (filter.cls) query = query.eq("class_number", filter.cls);
    return query;
  });
}

// ---------- الإرسال ----------
async function sendTo(subs: Sub[], payload: { title: string; body: string; tag: string; url: string }, ttl: number, urgency: "high" | "normal") {
  ensureVapid();
  const text = JSON.stringify(payload);
  const queue = [...subs];
  const dead: string[] = [];
  let sent = 0;
  let failed = 0;
  const worker = async () => {
    while (queue.length) {
      const sub = queue.shift()!;
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, text, { TTL: ttl, urgency });
        sent += 1;
      } catch (error) {
        const code = (error as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) dead.push(sub.id);
        else failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(10, queue.length) }, worker));
  for (let i = 0; i < dead.length; i += 200) await admin.from("push_subscriptions").delete().in("id", dead.slice(i, i + 200));
  return { sent, failed, removed: dead.length };
}
async function writeLog(kind: string, title: string, body: string, target: string, result: { sent: number; failed: number }, actor = "") {
  await admin.from("push_log").insert({ kind, title: clip(title, 120), body: clip(body, 300), target: clip(target, 120), sent: result.sent, failed: result.failed, actor_email: actor });
}
async function firstTime(key: string) {
  const { data, error } = await admin.from("push_sent").upsert({ key }, { onConflict: "key", ignoreDuplicates: true }).select("key");
  if (error) { console.error("dedupe", error); return false; }
  return !!data && data.length > 0;
}

// ---------- التسليم (التذكيرات المحسوبة في قاعدة البيانات) ----------
type DeliverItem = { ids: string[]; title: string; body: string; tag: string; url: string; ttl: number; urgency: string };
async function deliver(raw: unknown) {
  const items = (Array.isArray(raw) ? raw : []).slice(0, 500).map((item) => {
    const i = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    return {
      ids: (Array.isArray(i.ids) ? i.ids : []).map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 2000),
      title: clip(i.title, 80) || "جدولي",
      body: String(i.body ?? "").slice(0, 300),
      tag: clip(i.tag, 120) || "jadwali",
      url: String(i.url ?? "./").startsWith("./") ? String(i.url) : "./",
      ttl: Math.min(86400, Math.max(60, Number(i.ttl) || 300)),
      urgency: i.urgency === "normal" ? "normal" : "high",
    } as DeliverItem;
  }).filter((item) => item.ids.length && item.body);
  const wanted = [...new Set(items.flatMap((item) => item.ids))];
  // بننزّل اشتراكات المستلمين بس (مش كل المشتركين)
  const byId = new Map<string, Sub>();
  for (let i = 0; i < wanted.length; i += 200) {
    const { data, error } = await admin.from("push_subscriptions").select("id,endpoint,p256dh,auth,section_id,class_number,lead,remind").in("id", wanted.slice(i, i + 200));
    if (error) throw error;
    for (const row of (data || []) as Sub[]) byId.set(row.id, row);
  }
  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (const item of items) {
    const subs = item.ids.map((id) => byId.get(id)).filter(Boolean) as Sub[];
    if (!subs.length) continue;
    const result = await sendTo(subs, { title: item.title, body: item.body, tag: item.tag, url: item.url }, item.ttl, item.urgency as "high" | "normal");
    sent += result.sent;
    failed += result.failed;
    removed += result.removed;
  }
  return { ok: true, items: items.length, sent, failed, removed };
}

// ---------- التذكيرات (الطريقة القديمة) ----------
async function runReminders() {
  const now = cairoNow();
  await admin.from("push_sent").upsert({ key: "heartbeat", created_at: new Date().toISOString() }, { onConflict: "key" });
  if (!now.weekday || now.weekday === "الجمعة") return { ok: true, skipped: "friday" };
  if (STATIC_HOLIDAYS.has(now.key)) return { ok: true, skipped: "holiday" };
  const holiday = await admin.from("holidays").select("holiday_date").eq("holiday_date", now.key).maybeSingle();
  if (holiday.data) return { ok: true, skipped: "holiday" };

  if (now.minutes % 60 === 5) {
    const cutoff = new Date(Date.now() - 3 * 86400000).toISOString();
    await admin.from("push_sent").delete().lt("created_at", cutoff).neq("key", "heartbeat");
  }

  const subs = (await subsFor({})).filter((item) => item.remind && item.section_id && item.class_number);
  if (!subs.length) return { ok: true, subscribers: 0 };

  const byClass = new Map<string, Sub[]>();
  for (const sub of subs) {
    const key = `${sub.section_id}|${sub.class_number}`;
    byClass.set(key, [...(byClass.get(key) || []), sub]);
  }

  const classes = await allRows<{ id: string; section_id: string; class_number: string }>((from, to) => admin.from("classes").select("id,section_id,class_number").order("id").range(from, to));
  const classIdByKey = new Map(classes.map((row) => [`${row.section_id}|${row.class_number}`, row.id]));

  type Row = { id: string; class_id: string; day: string; start_time: string; subject: string; room: string; status: string; moved_day: string; moved_start: string };
  const cols = "id,class_id,day,start_time,subject,room,status,moved_day,moved_start";
  const [plain, moved] = await Promise.all([
    allRows<Row>((from, to) => admin.from("lectures").select(cols).eq("day", now.weekday).order("id").range(from, to)),
    allRows<Row>((from, to) => admin.from("lectures").select(cols).eq("moved_day", now.weekday).order("id").range(from, to)),
  ]);
  const seen = new Set<string>();
  const slotsByClassId = new Map<string, { start: string; subject: string; room: string }[]>();
  for (const row of [...plain, ...moved]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.status === "cancelled") continue;
    const isMoved = row.status === "moved" && row.moved_day && row.moved_start;
    const day = isMoved ? row.moved_day : row.day;
    if (day !== now.weekday) continue;
    const start = isMoved ? row.moved_start : row.start_time;
    slotsByClassId.set(row.class_id, [...(slotsByClassId.get(row.class_id) || []), { start, subject: row.subject, room: row.room || "" }]);
  }

  let delivered = 0;
  let messages = 0;
  const send = async (recipients: Sub[], payload: { title: string; body: string; tag: string; url: string }) => {
    if (!recipients.length) return;
    const result = await sendTo(recipients, payload, 300, "high");
    delivered += result.sent;
    messages += 1;
  };

  for (const [key, classSubs] of byClass) {
    const classId = classIdByKey.get(key);
    const slots = (classId ? slotsByClassId.get(classId) : null)?.sort((a, b) => slotMinutes(a.start) - slotMinutes(b.start));
    if (!classId || !slots?.length) continue;

    const first = slotMinutes(slots[0].start);
    if (now.minutes >= first - 60 && now.minutes < first - 57 && await firstTime(`morn:${classId}:${now.key}`)) {
      const count = slots.length === 1 ? "محاضرة واحدة" : slots.length === 2 ? "محاضرتين" : `${slots.length} محاضرات`;
      await send(classSubs, { title: "جدولي", body: `نهاردك ${count}. الأولى ${clock(slots[0].start)}`, tag: `morn-${now.key}`, url: "./#/day" });
    }

    const leads = [...new Set(classSubs.map((item) => item.lead))];
    for (const slot of slots) {
      const start = slotMinutes(slot.start);
      for (const lead of leads) {
        if (!(now.minutes >= start - lead && now.minutes < start - lead + 3)) continue;
        if (!(await firstTime(`lec:${classId}:${now.key}:${slot.start}:${lead}`))) continue;
        await send(classSubs.filter((item) => item.lead === lead), {
          title: "جدولي",
          body: `بعد ${lead} دقايق\n${clip(slot.subject, 60)}\n${clock(slot.start)}${slot.room ? ` · ${slot.room}` : ""}`,
          tag: `lec-${classId}-${slot.start}`,
          url: "./#/day",
        });
      }
    }
  }

  // امتحانات النهاردة
  const exams = await admin.from("exams").select("id,title,subject,start_time,section_id,class_number").eq("exam_date", now.key);
  for (const exam of exams.data || []) {
    if (!exam.start_time) continue;
    const start = slotMinutes(exam.start_time);
    const targets = subs.filter((item) => (!exam.section_id || item.section_id === exam.section_id) && (!exam.class_number || item.class_number === String(exam.class_number)));
    for (const lead of [...new Set(targets.map((item) => item.lead))]) {
      if (!(now.minutes >= start - lead && now.minutes < start - lead + 3)) continue;
      if (!(await firstTime(`exam:${exam.id}:${lead}`))) continue;
      await send(targets.filter((item) => item.lead === lead), {
        title: "جدولي · امتحان",
        body: `بعد ${lead} دقايق\n${clip(exam.title || exam.subject, 60)}\n${clock(exam.start_time)}`,
        tag: `exam-${exam.id}`,
        url: "./#/exams",
      });
    }
  }
  return { ok: true, subscribers: subs.length, messages, delivered };
}

// ---------- تعديلات الجدول ----------
type QueueRow = { id: string; section_id: string; class_number: string; kind: string; subject: string; detail: string };
function movedText(detail: string) {
  const [day, time] = String(detail).split(" ");
  return time ? `${day} ${clock(time)}` : detail;
}
function phrase(row: QueueRow) {
  const subject = clip(row.subject, 40);
  switch (row.kind) {
    case "cancelled": return `اتلغت محاضرة ${subject}`;
    case "moved": return `اتأجلت ${subject} لـ ${movedText(row.detail)}`;
    case "room": return `${subject} اتنقلت لقاعة ${row.detail || "جديدة"}`;
    case "added": return `اتضافت محاضرة ${subject}`;
    case "removed": return `اتشالت محاضرة ${subject}`;
    case "restored": return `رجعت محاضرة ${subject}`;
    default: return `اتعدلت محاضرة ${subject}`;
  }
}
function changeBody(rows: QueueRow[]) {
  if (rows.length <= 3) {
    const text = rows.map(phrase).join("\n");
    if (text.length <= 180) return text;
  }
  return `في ${rows.length} تعديلات على جدول فصلك. افتح جدولي وراجعها.`;
}
async function flushQueue(staff: Staff) {
  if (staff.role === "section_manager" && !staff.section_id) return { ok: true, sent: 0, classes: 0 };
  const rows = await allRows<QueueRow>((from, to) => {
    let query = admin.from("push_queue").select("id,section_id,class_number,kind,subject,detail").order("created_at").range(from, to);
    if (staff.role === "section_manager") query = query.eq("section_id", staff.section_id as string);
    return query;
  }, 5000);
  if (!rows.length) return { ok: true, sent: 0, failed: 0, classes: 0 };

  const groups = new Map<string, QueueRow[]>();
  for (const row of rows) {
    const key = `${row.section_id}|${row.class_number}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  let sent = 0;
  let failed = 0;
  for (const [key, list] of groups) {
    const [section, cls] = key.split("|");
    const subs = await subsFor({ section, cls });
    if (!subs.length) continue;
    const result = await sendTo(subs, { title: "تعديل في جدولك", body: changeBody(list), tag: `chg-${section}-${cls}`, url: "./#/day" }, 21600, "high");
    sent += result.sent;
    failed += result.failed;
  }
  const ids = rows.map((row) => row.id);
  for (let i = 0; i < ids.length; i += 200) await admin.from("push_queue").delete().in("id", ids.slice(i, i + 200));
  await writeLog("change", "تعديل في جدولك", `${rows.length} تعديل على ${groups.size} فصل`, `${groups.size} فصل`, { sent, failed }, staff.email);
  return { ok: true, sent, failed, classes: groups.size, changes: rows.length };
}

// ---------- الإعلانات والرسائل الحرة ----------
async function sendAnnouncement(staff: Staff, id: string) {
  if (staff.role !== "super_admin") return { status: 403, body: { ok: false, error: "forbidden" } };
  const { data: item } = await admin.from("announcements").select("*").eq("id", id).maybeSingle();
  if (!item || item.published === false) return { status: 404, body: { ok: false, error: "not_found" } };
  const subs = item.audience === "class"
    ? await subsFor({ section: item.section_id, cls: String(item.class_number || "") })
    : item.audience === "section" ? await subsFor({ section: item.section_id }) : await subsFor({});
  const result = await sendTo(subs, { title: clip(item.title, 80), body: clip(item.body, 160), tag: `ann-${item.id}`, url: "./" }, 86400, "normal");
  await writeLog("announcement", item.title, item.body, item.audience === "all" ? "كل الطلبة" : `${item.section_id || ""} ${item.class_number || ""}`, result, staff.email);
  return { status: 200, body: { ok: true, ...result, recipients: subs.length } };
}
async function sendCustom(staff: Staff, input: Record<string, unknown>) {
  const title = clip(input.title, 80);
  const text = clip(input.body, 180);
  if (!title || !text) return { status: 400, body: { ok: false, error: "empty" } };
  let audience = ["all", "section", "class"].includes(String(input.audience)) ? String(input.audience) : "all";
  let section = clip(input.section_id, 40) || null;
  const cls = clip(input.class_number, 12);
  if (staff.role === "section_manager") {
    if (!staff.section_id) return { status: 403, body: { ok: false, error: "forbidden" } };
    if (audience === "all") audience = "section";
    section = staff.section_id;
  }
  if (audience === "all" && !["super_admin", "admin"].includes(staff.role)) return { status: 403, body: { ok: false, error: "forbidden" } };
  if (audience !== "all" && !section) return { status: 400, body: { ok: false, error: "section_required" } };
  if (audience === "class" && !cls) return { status: 400, body: { ok: false, error: "class_required" } };
  const subs = audience === "class" ? await subsFor({ section, cls }) : audience === "section" ? await subsFor({ section }) : await subsFor({});
  const result = await sendTo(subs, { title, body: text, tag: `msg-${Date.now()}`, url: "./" }, 86400, "normal");
  await writeLog("custom", title, text, audience === "all" ? "كل الطلبة" : `${section || ""} ${audience === "class" ? cls : ""}`, result, staff.email);
  return { status: 200, body: { ok: true, ...result, recipients: subs.length } };
}

// ---------- الصلاحية ----------
async function staffFrom(req: Request): Promise<Staff | null> {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  if (!data?.user) return null;
  const { data: profile } = await admin.from("profiles").select("role,section_id,active,email").eq("id", data.user.id).maybeSingle();
  if (!profile || profile.active === false || profile.role === "viewer") return null;
  return { id: data.user.id, email: profile.email || data.user.email || "", role: profile.role, section_id: profile.section_id || null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) return json({ ok: false, error: "missing_vapid" }, 500);
  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const mode = String(input?.mode || "");
  try {
    if (mode === "deliver" || mode === "reminders") {
      if (!CRON_SECRET || !safeEqual(req.headers.get("x-cron-secret") || "", CRON_SECRET)) return json({ ok: false, error: "forbidden" }, 403);
      return json(mode === "deliver" ? await deliver(input.items) : await runReminders());
    }
    const staff = await staffFrom(req);
    if (!staff) return json({ ok: false, error: "unauthorized" }, 401);
    if (mode === "status") {
      const { count } = await admin.from("push_subscriptions").select("id", { count: "exact", head: true });
      const beat = await admin.from("push_sent").select("created_at").eq("key", "heartbeat").maybeSingle();
      return json({ ok: true, subscribers: count ?? 0, cron_secret: !!CRON_SECRET, heartbeat: beat.data?.created_at || null });
    }
    if (mode === "flush_queue") return json(await flushQueue(staff));
    if (mode === "announcement") {
      const out = await sendAnnouncement(staff, String(input.id || ""));
      return json(out.body, out.status);
    }
    if (mode === "custom") {
      const out = await sendCustom(staff, input);
      return json(out.body, out.status);
    }
    return json({ ok: false, error: "unknown_mode" }, 400);
  } catch (error) {
    console.error(mode, error);
    return json({ ok: false, error: String((error as Error)?.message || error) }, 500);
  }
});
