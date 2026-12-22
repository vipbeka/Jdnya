// المزامنة مع Supabase: الإعدادات العامة، والجداول المنشورة (فصلك بس، والباقي عند الحاجة).
async function publicRows(config, path) {
  const rows = [];
  for (let from = 0; from < 8000; from += 1000) {
    const response = await fetch(`${config.url}/rest/v1/${path}`, {
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${config.key}`,
        Range: `${from}-${from + 999}`,
      },
      cache: "no-store",
    });
    if (response.headers.get("x-jadwali-cache") === "hit") DATA_STALE = true;
    if (response.status === 416) break;
    if (!response.ok) throw new Error("تعذر تحديث البيانات");
    const data = await response.json();
    if (!Array.isArray(data) || !data.length) break;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
// ---------- المحاضرات: فصلك بس ----------
// بدل ما ننزّل محاضرات كل الفصول (حوالي 700 كيلو) مع كل تحديث، بننزّل محاضرات فصلك بس (كام كيلو).
// أي فصل تاني بيتحمّل لما تفتحه، والبحث بالمادة أو الدكتور أو القاعة بس هو اللي بيحتاج كل الجداول.
// الجدول المدمج زي ما هو في الملفات. كل تحديث بيتبني فوقه، عشان فصل اتحذف من اللوحة ما يفضلش ظاهر من نسخة قديمة
const BUNDLE_SECTIONS = SECTIONS;
const BUNDLE_CLASSES = CLASSES;
const LECTURE_COLS = "class_id,day,start_time,end_time,subject,instructor,room,status,note,moved_day,moved_start";
let CURRENT_REV = "";
function slotFromLecture(lecture) {
  const status = lecture.status || "active";
  const moved = status === "moved" && lecture.moved_day && lecture.moved_start;
  const start = moved ? lecture.moved_start : lecture.start_time;
  const end = moved ? (TIMES.find((row) => row[0] === lecture.moved_start)?.[1] || lecture.end_time) : lecture.end_time;
  return {
    day: moved ? lecture.moved_day : lecture.day,
    start,
    end,
    subject: lecture.subject,
    instructor: lecture.instructor || "",
    room: lecture.room || "",
    status,
    note: lecture.note || "",
    was: moved ? `${lecture.day} ${lecture.start_time}` : "",
  };
}
function applyLectures(schedule, rows) {
  const slots = rows.map(slotFromLecture);
  // نفس قاعدة الأول: لو الجدول المدمج شغال والقاعدة مفيهاش محاضرات للفصل ده، بنسيب محاضرات الجدول المدمج
  if (IGNORE_BUNDLE || slots.length) schedule.slots = slots;
  schedule.loaded = true;
}
// الفصل المحفوظ على الجهاز، والفصل اللي في لينك المشاركة لو الصفحة اتفتحت منه
function wantedKeys() {
  const keys = [];
  try {
    const saved = JSON.parse(localStorage.getItem("jadwali-my-class") || "null");
    if (saved?.sectionId) keys.push([saved.sectionId, saved.classNumber]);
  } catch { /* التخزين مقفول */ }
  const link = location.hash.replace(/^#\/?/, "").match(/^c\/([^/]+)\/([^/]+)/);
  if (link) {
    try { keys.push([decodeURIComponent(link[1]), decodeURIComponent(link[2])]); } catch { /* لينك بايظ */ }
  }
  return keys;
}
function wantedSchedules() {
  return wantedKeys().map(([sectionId, number]) => getClass(sectionId, number)).filter(Boolean);
}
// عدد المحاضرات كلها للصفحة الرئيسية: طلب HEAD بيرجع الرقم بس من غير بيانات
async function lectureTotal(config) {
  try {
    const response = await fetch(`${config.url}/rest/v1/lectures?select=class_id`, {
      method: "HEAD",
      headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, Prefer: "count=exact" },
      cache: "no-store",
    });
    const total = Number((response.headers.get("content-range") || "").split("/")[1]);
    return response.ok && Number.isFinite(total) ? total : 0;
  } catch {
    return 0;
  }
}
async function loadPublishedTimetable(config, ignoreBundle) {
  const [sectionRows, classRows] = await Promise.all([
    publicRows(config, "sections?select=*&order=sort.asc"),
    publicRows(config, "classes?select=*"),
  ]);
  if (!ignoreBundle && !sectionRows.length && !classRows.length) return;
  const wanted = wantedKeys()
    .map(([sectionId, number]) => classRows.find((row) => row.section_id === sectionId && digits(row.class_number) === digits(number)))
    .filter(Boolean);
  const ids = [...new Set(wanted.map((row) => row.id))];
  const [lectureRows, total] = await Promise.all([
    ids.length ? publicRows(config, `lectures?select=${LECTURE_COLS}&class_id=in.(${ids.join(",")})`) : Promise.resolve([]),
    lectureTotal(config),
  ]);
  const sections = ignoreBundle ? [] : BUNDLE_SECTIONS.map((item) => ({ ...item }));
  sectionRows.forEach((item) => {
    const next = {
      id: item.id,
      title: item.title,
      major: item.major,
      language: item.language,
      year: String(item.year),
      yearLabel: item.year_label,
    };
    const index = sections.findIndex((section) => section.id === next.id);
    if (index >= 0) sections[index] = { ...sections[index], ...next };
    else sections.push(next);
  });
  const classes = ignoreBundle ? [] : BUNDLE_CLASSES.map((item) => ({ ...item, slots: [...(item.slots || [])] }));
  classRows.forEach((item) => {
    const classNumber = String(item.class_number);
    let schedule = classes.find((row) => row.sectionId === item.section_id && String(row.classNumber) === classNumber);
    if (!schedule) {
      schedule = { sectionId: item.section_id, classNumber, group: "", slots: [], revisedAt: "" };
      classes.push(schedule);
    }
    schedule.id = item.id;
    schedule.loaded = false;
    if (item.group_name) schedule.group = item.group_name;
    if (item.revised_at) schedule.revisedAt = item.revised_at;
    if (ids.includes(item.id)) applyLectures(schedule, lectureRows.filter((lecture) => lecture.class_id === item.id));
  });
  // فصول الجدول المدمج اللي ملهاش صف في القاعدة: مفيش حاجة تتحمّل لها
  classes.forEach((schedule) => {
    if (!schedule.id) schedule.loaded = true;
  });
  SECTIONS = sections;
  CLASSES = classes;
  if (total) LECTURE_TOTAL = total;
}
// ---------- تحميل فصل (أو كل الفصول) لما نحتاجه ----------
const classLoads = new Map();
let allLoad = null;
function classReady(schedule) {
  return !schedule || !schedule.id || schedule.loaded === true;
}
function allLecturesReady() {
  return CLASSES.every(classReady);
}
function saveLoadedData() {
  if (CURRENT_REV && !DATA_STALE) writeDataCache(CURRENT_REV);
}
function ensureClassLoaded(schedule) {
  if (classReady(schedule)) return Promise.resolve(true);
  const config = window.JADWALI_SUPABASE;
  if (!config?.url || !config?.key) return Promise.resolve(false);
  const id = schedule.id;
  if (!classLoads.has(id)) {
    const job = publicRows(config, `lectures?select=${LECTURE_COLS}&class_id=eq.${encodeURIComponent(id)}`)
      .then((rows) => {
        // لو البيانات اتحدّثت وإحنا بنحمّل، بنحط المحاضرات في النسخة الحالية من الفصل
        const live = CLASSES.find((item) => item.id === id);
        if (live && !classReady(live)) applyLectures(live, rows);
        if (live !== schedule && !classReady(schedule)) applyLectures(schedule, rows);
        saveLoadedData();
        return true;
      })
      .catch(() => false)
      .finally(() => classLoads.delete(id));
    classLoads.set(id, job);
  }
  return classLoads.get(id);
}
function ensureAllLoaded() {
  if (allLecturesReady()) return Promise.resolve(true);
  const config = window.JADWALI_SUPABASE;
  if (!config?.url || !config?.key) return Promise.resolve(false);
  if (!allLoad) {
    allLoad = publicRows(config, `lectures?select=${LECTURE_COLS}`)
      .then((rows) => {
        const byClass = new Map();
        rows.forEach((row) => {
          if (!byClass.has(row.class_id)) byClass.set(row.class_id, []);
          byClass.get(row.class_id).push(row);
        });
        CLASSES.forEach((schedule) => {
          if (!classReady(schedule)) applyLectures(schedule, byClass.get(schedule.id) || []);
        });
        saveLoadedData();
        return true;
      })
      .catch(() => false)
      .finally(() => { allLoad = null; });
  }
  return allLoad;
}
// الإعلانات: المثبّت الأول. لو القاعدة لسه من غير أعمدة التثبيت والانتهاء بنجيب الأعمدة القديمة.
// (زمان كان فيه طلبين زيادة كل مرة لو مفيش إعلانات خالص، اتشالوا)
const NEWS_COLS = "id,created_at,title,body,image_url,link_label,link_url,audience,section_id,class_number";
async function newsRows(config) {
  try {
    return await publicRows(config, `announcements?select=${NEWS_COLS},pinned,expires_at&published=eq.true&order=pinned.desc,created_at.desc&limit=30`);
  } catch {
    return publicRows(config, `announcements?select=${NEWS_COLS}&published=eq.true&order=created_at.desc&limit=30`);
  }
}
async function loadPublicExtras(config) {
  const previousNews = ANNOUNCEMENTS;
  const previousExams = EXAMS;
  const previousGroups = GROUPS;
  const previousHolidays = EXTRA_HOLIDAYS;
  try {
    ANNOUNCEMENTS = await newsRows(config);
    EXAMS = await publicRows(config, "exams?select=title,subject,exam_date,start_time,end_time,room,notes,section_id,class_number&order=exam_date");
    GROUPS = await publicRows(config, "class_groups?select=section_id,class_number,label,url");
    const holidays = await publicRows(config, "holidays?select=holiday_date,name&order=holiday_date");
    EXTRA_HOLIDAYS = holidays.map((item) => ({ date: item.holiday_date, name: item.name })).filter((item) => item.date && item.name);
    return true;
  } catch {
    ANNOUNCEMENTS = previousNews;
    EXAMS = previousExams;
    GROUPS = previousGroups;
    EXTRA_HOLIDAYS = previousHolidays;
    return false;
  }
}

function drawSyncNote() {
  const node = document.getElementById("sync-note");
  if (!node) return;
  if (DATA_STALE || !navigator.onLine) {
    const when = LAST_SYNC ? new Date(LAST_SYNC).toLocaleString("ar-EG", { timeZone: "Africa/Cairo", weekday: "long", hour: "numeric", minute: "2-digit" }) : "";
    const why = navigator.onLine ? "مقدرناش نجيب آخر التعديلات دلوقتي." : "مفيش اتصال دلوقتي.";
    // من غير نسخة محفوظة على الجهاز، اللي ظاهر هو الجدول اللي جه مع الموقع
    node.textContent = !DATA_READY ? `${why} ممكن يكون في حاجة اتغيّرت في الجدول.` : when ? `${why} بتشوف آخر نسخة اتحدّثت ${when}.` : `${why} بتشوف آخر نسخة محفوظة.`;
    node.hidden = false;
  } else {
    node.hidden = true;
  }
}
// ---------- كاش البيانات حسب نسخة الإعدادات ----------
// كل تعديل من لوحة الإدارة بيغيّر settings.updated_at. لو النسخة ما اتغيرتش، الجداول نفسها ما اتغيرتش،
// فبنقراها من الجهاز بدل ما ننزّلها كلها تاني (ده أكبر استهلاك لباقة Supabase).
const DATA_REV_KEY = "jadwali-data-rev";
const DATA_CACHE_KEY = "jadwali-data-cache";
const SETTINGS_KEY = "jadwali-settings";
// الصفحة معاها بيانات من القاعدة (جديدة أو محفوظة)، مش الجدول المدمج
let DATA_READY = false;
const DATA_CACHE_FORMAT = 2;
// بصمة الجدول المدمج في js/data.js: لو اتنشرت نسخة جديدة منه، الكاش القديم ميتستخدمش
const BUNDLE_SIG = (() => {
  const list = Array.isArray(window.JADWALI_CLASSES) ? window.JADWALI_CLASSES : [];
  return `${list.length}.${list.reduce((total, item) => total + (item.slots?.length || 0), 0)}`;
})();
function dataRevision(row) {
  if (!row?.updated_at) return "";
  // data_rev بيتغيّر تلقائيًا مع أي تعديل في المحاضرات/الفصول/الامتحانات/الإعلانات (تريجر في القاعدة)
  return `${row.updated_at}|${row.data_rev || ""}|${row.ignore_bundle ? 1 : 0}|${BUNDLE_SIG}|${DATA_CACHE_FORMAT}`;
}
function readDataCache(revision) {
  if (!revision) return null;
  try {
    if (localStorage.getItem(DATA_REV_KEY) !== revision) return null;
    const data = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || "null");
    const keys = ["sections", "classes", "announcements", "exams", "groups", "holidays"];
    if (!data || !keys.every((key) => Array.isArray(data[key]))) return null;
    return data;
  } catch {
    return null;
  }
}
function writeDataCache(revision) {
  if (!revision) return;
  const data = { sections: SECTIONS, classes: CLASSES, announcements: ANNOUNCEMENTS, exams: EXAMS, groups: GROUPS, holidays: EXTRA_HOLIDAYS, lectureTotal: LECTURE_TOTAL };
  try {
    localStorage.setItem(DATA_CACHE_KEY, JSON.stringify(data));
    localStorage.setItem(DATA_REV_KEY, revision);
  } catch {
    // غالبًا المساحة خلصت: بنشيل الكاش ونكمّل من غيره
    try {
      localStorage.removeItem(DATA_CACHE_KEY);
      localStorage.removeItem(DATA_REV_KEY);
    } catch { /* التخزين مقفول */ }
  }
}
function hydrateDataCache(data) {
  SECTIONS = data.sections;
  CLASSES = data.classes;
  ANNOUNCEMENTS = data.announcements;
  EXAMS = data.exams;
  GROUPS = data.groups;
  EXTRA_HOLIDAYS = data.holidays;
  if (data.lectureTotal) LECTURE_TOTAL = data.lectureTotal;
}

// آخر إعدادات اتحمّلت مع آخر بيانات محفوظة، عشان الاتنين يرجعوا مع بعض
function saveSettings(row) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(row)); } catch { /* التخزين مقفول أو مليان */ }
}
// القاعدة ما ردّتش (مفيش نت، أو الخدمة واقفة، أو الباقة خلصت): آخر جدول محفوظ على الجهاز أصح من الجدول المدمج القديم
function useSavedData() {
  if (DATA_READY) return;
  try {
    const row = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    const saved = row ? readDataCache(dataRevision(row)) : null;
    if (!saved) return;
    applySettings(row);
    hydrateDataCache(saved);
    CURRENT_REV = dataRevision(row);
    DATA_READY = true;
  } catch { /* التخزين مقفول */ }
}
function applySettings(row) {
  if (row.updated_at) SITE_REV = `${row.updated_at}|${row.data_rev || ""}`;
  if (row.academic_year) {
    YEAR = row.academic_year;
    const yearNode = document.getElementById("academic-year");
    if (yearNode) yearNode.textContent = row.academic_year;
  }
  if (row.term) {
    TERM = row.term;
    const termNode = document.getElementById("site-term");
    if (termNode) termNode.textContent = row.term;
  }
  if (row.last_review) {
    LAST_REVIEW = row.last_review;
    const review = document.getElementById("last-review");
    if (review) review.textContent = row.last_review;
  }
  if (row.about_lead) ABOUT.lead = row.about_lead;
  if (row.about_why) ABOUT.why = row.about_why;
  ASSISTANT_KB = parseKb(row.assistant_kb || "");
  if (row.programmer_name) ABOUT.name = row.programmer_name;
  if (row.whatsapp) WHATSAPP = row.whatsapp;
  if (row.portfolio) PORTFOLIO = row.portfolio;
  if (row.lead_minutes) DEFAULT_LEAD = Number(row.lead_minutes) || DEFAULT_LEAD;
  EXAM_MODE = !!row.exam_mode;
  IGNORE_BUNDLE = !!row.ignore_bundle;
}
async function loadPublicSettings(options = {}) {
  const config = window.JADWALI_SUPABASE;
  if (!config) return;
  DATA_STALE = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const ask = (select) => fetch(`${config.url}/rest/v1/settings?id=eq.public&select=${select}`, {
      headers: { apikey: config.key, Authorization: `Bearer ${config.key}` },
      cache: "no-store",
      signal: controller.signal,
    });
    let response = await ask("*,data_rev");
    // لو دالة data_rev لسه مش موجودة في القاعدة نكمّل بالطريقة القديمة
    if (!response.ok && response.status >= 400 && response.status < 500) response = await ask("*");
    if (!response.ok) throw new Error("القاعدة ما ردّتش");
    LAST_CHECK = Date.now();
    if (response.headers.get("x-jadwali-cache") === "hit") DATA_STALE = true;
    const row = (await response.json())[0];
    if (!row) return;
    applySettings(row);
    const revision = dataRevision(row);
    const cached = options.fresh ? null : readDataCache(revision);
    if (cached) {
      hydrateDataCache(cached);
      CURRENT_REV = revision;
    } else {
      await loadPublishedTimetable(config, !!row.ignore_bundle);
      const extrasOk = await loadPublicExtras(config);
      // نسخة جاية من كاش الـ service worker وقت قطع النت ما بتتكتبش كنسخة جديدة
      CURRENT_REV = extrasOk && !DATA_STALE ? revision : "";
      if (CURRENT_REV) writeDataCache(revision);
    }
    DATA_READY = true;
    if (CURRENT_REV && !DATA_STALE) saveSettings(row);
    // فصلك (أو الفصل اللي في اللينك) لازم يبقى متحمّل قبل أول رسم
    await Promise.all(wantedSchedules().map(ensureClassLoaded));
    if (!DATA_STALE) {
      LAST_SYNC = Date.now();
      try { localStorage.setItem("jadwali-last-sync", String(LAST_SYNC)); } catch { /* التخزين مليان */ }
    }
  } catch {
    // لو الصفحة معاها بيانات بتفضل زي ما هي، ولو لسه فاتحة بنرجع لآخر نسخة محفوظة
    useSavedData();
    DATA_STALE = true;
  } finally {
    clearTimeout(timer);
    drawSyncNote();
  }
}

function liveStamp() {
  return JSON.stringify([YEAR, TERM, EXAM_MODE, LAST_REVIEW, DEFAULT_LEAD, ABOUT, WHATSAPP, PORTFOLIO, SECTIONS, CLASSES, ANNOUNCEMENTS, EXAMS, GROUPS, EXTRA_HOLIDAYS]);
}
// آخر مرة سألنا القاعدة عن رقم النسخة. وإحنا فاتحين الموقع بنسأل تاني بعد 24 ساعة بس
// (فتح الموقع من جديد بيسأل دايمًا، والسؤال نفسه صغير جدًا؛ التنزيل الكبير بيحصل بس لو البيانات اتغيّرت)
let LAST_CHECK = 0;
const CHECK_EVERY = 24 * 60 * 60 * 1000;
function checkIfDue() {
  if (Date.now() - LAST_CHECK >= CHECK_EVERY) refreshQuiet(false);
}
let refreshing = false;
let refreshQueued = false;
async function peekRevision() {
  const config = window.JADWALI_SUPABASE;
  if (!config?.url || !config?.key) return "";
  const response = await fetch(`${config.url}/rest/v1/settings?id=eq.public&select=updated_at,data_rev`, {
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}` },
    cache: "no-store",
  });
  if (!response.ok) return "";
  LAST_CHECK = Date.now();
  const row = (await response.json())[0];
  return row?.updated_at ? `${row.updated_at}|${row.data_rev || ""}` : "";
}
async function refreshQuiet(force) {
  if (!navigator.onLine || document.visibilityState === "hidden") return;
  if (refreshing) {
    refreshQueued = true;
    return;
  }
  refreshing = true;
  try {
    if (!force) {
      const revision = await peekRevision();
      // لو اللي ظاهر نسخة محفوظة والقاعدة رجعت ترد، بنكمّل عشان التنبيه يختفي
      if (!revision || (revision === SITE_REV && !DATA_STALE)) return;
    }
    const before = liveStamp();
    await loadPublicSettings({ fresh: !!force });
    const busy = document.activeElement && document.activeElement.closest("input, textarea, select");
    if (!busy && liveStamp() !== before) render(true);
  } catch {
    /* النسخة الظاهرة تفضل لحد ما الشبكة ترجع */
  } finally {
    refreshing = false;
    if (refreshQueued) {
      refreshQueued = false;
      refreshQuiet(true);
    }
  }
}
async function trackVisit() {
  const config = window.JADWALI_SUPABASE;
  if (!config?.url || !config?.key) return;
  const key = `jadwali-visit-${cairoKey(new Date())}`;
  if (localStorage.getItem(key) === "1") return;
  localStorage.setItem(key, "1");
  try {
    const response = await fetch(`${config.url}/rest/v1/rpc/track_visit`, {
      method: "POST",
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!response.ok) localStorage.removeItem(key);
  } catch {
    localStorage.removeItem(key);
  }
}
