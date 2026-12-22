// لوحة الإدارة — بلاغات الطلبة: كل البلاغات عن نفس الغلطة في كارت واحد، والتصليح من نفس المكان.
// البلاغ بيوصل من موقع الطلبة عن طريق sql/reports.sql. كل النصوص جاية من بره، فلازم تتعرض بـ esc دايمًا.
// قفل البلاغ ما بيغيّرش نسخة البيانات (settings.updated_at)، فالطلبة ما بيعيدوش تحميل الجدول على الفاضي.
const REPORT_COLUMNS = "id,created_at,section_id,class_number,target,kind,day,start_time,exam_date,subject,instructor,room,to_day,to_start,to_date,to_text,note";
const REPORT_LIMIT = 500;
const REPORT_TITLE = { room: "القاعة غلط", time: "الميعاد غلط", instructor: "الدكتور غلط", cancelled: "المحاضرة اتلغت", moved: "المحاضرة اتأجلت", other: "ملاحظة" };
const REPORT_TONE = { missing: "danger", cancelled: "danger", moved: "warn" };
ICONS.reports = '<path d="M5 21V4"/><path d="M5 4.5c4-2 8 2 14 0v9c-6 2-10-2-14 0"/>';
ICONS.refresh = '<path d="M20 11a8 8 0 0 0-14.3-4L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4l1.7-1.5"/><path d="M20 20v-4.5h-4.5"/>';

// ---------- التحميل ----------
function reportsNotReady(error) {
  return /PGRST202|PGRST205|42P01|42883|schema cache|does not exist/i.test(`${error?.code || ""} ${error?.message || ""}`);
}
async function loadReports() {
  const result = await client.from("reports").select(REPORT_COLUMNS).eq("status", "new").order("created_at", { ascending: false }).limit(REPORT_LIMIT);
  // reportsSetup = ملف sql/reports.sql لسه ما اتشغّلش
  state.reportsSetup = !!result.error && reportsNotReady(result.error);
  if (state.reportsSetup) state.reports = [];
  if (result.error) return false;
  state.reports = result.data || [];
  state.reportsAt = Date.now();
  return true;
}
// طلب واحد صغير لما صفحة البلاغات تتفتح أو زر التحديث يتداس. مفيش سؤال متكرر في الخلفية
async function refreshReports(force = false) {
  if (!force && Date.now() - state.reportsAt < 60000) return;
  const mark = () => `${state.reportsSetup}|${state.reports.map((row) => row.id).join()}`;
  const before = mark();
  const ok = await loadReports();
  if (force) {
    state.note = ok ? "البلاغات اتحدّثت." : state.reportsSetup ? "ملف reports.sql لسه ما اتشغّلش." : "التحديث ما تمش. اتأكد من النت.";
    state.bad = !ok;
  }
  // لو في تعديل مفتوح ما نعيدش الرسم عشان الكلام المكتوب ما يضيعش
  if (state.panel === "reports" && !state.edit && (force || before !== mark())) return draw();
  state.reportGroups = reportGroups();
  nav();
}

// ---------- تجميع البلاغات ----------
function reportKey(value) {
  return norm(latin(value)).replace(/[^\p{L}\p{N}]+/gu, "") || String(value || "").trim();
}
function classKey(value) {
  return latin(value).trim();
}
function countWord(count, one, two, few, many) {
  if (count === 1) return one;
  if (count === 2) return two;
  return `${count} ${count <= 10 ? few : many}`;
}
// المحاضرة المقصودة: نفس الميعاد ونفس المادة، ولو اتنقلت بنلاقيها بالمادة، ولو المادة اسمها اتغيّر بنلاقيها بالميعاد
function findReportedLecture(report, lectures) {
  const subject = reportKey(report.subject);
  const same = lectures.filter((row) => reportKey(row.subject) === subject);
  const slot = lectures.filter((row) => row.day === report.day && row.start_time === report.start_time);
  return slot.find((row) => same.includes(row)) || (same.length === 1 ? same[0] : null) || slot[0] || null;
}
function reportedExams(report) {
  const subject = reportKey(report.subject);
  return state.exams.filter((row) => (!row.section_id || row.section_id === report.section_id)
    && (!classKey(row.class_number) || classKey(row.class_number) === classKey(report.class_number))
    && [row.title, row.subject].some((name) => name && reportKey(name) === subject));
}
function findReportedExam(report) {
  const same = reportedExams(report);
  const day = same.filter((row) => (row.exam_date || "") === report.exam_date);
  return day.find((row) => (row.start_time || "") === report.start_time) || day[0] || (same.length === 1 ? same[0] : null);
}
function reportDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return "";
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));
}
// الميعاد اللي الطلبة شايفينه دلوقتي (المتأجلة بميعادها الجديد)
function shownSlot(row) {
  const moved = row.status === "moved" && row.moved_day && row.moved_start;
  return { day: moved ? row.moved_day : row.day, start: moved ? row.moved_start : row.start_time };
}
function reportGroups() {
  const byClass = new Map();
  state.lectures.forEach((row) => {
    if (!byClass.has(row.class_id)) byClass.set(row.class_id, []);
    byClass.get(row.class_id).push(row);
  });
  const classes = new Map(state.classes.map((row) => [`${row.section_id}|${classKey(row.class_number)}`, row]));
  const groups = new Map();
  state.reports.filter((row) => owns(row.section_id)).forEach((report) => {
    const exam = report.target === "exam";
    const missing = report.kind === "missing";
    const place = `${report.section_id}|${classKey(report.class_number)}`;
    const klass = classes.get(place) || null;
    const lectures = klass ? byClass.get(klass.id) || [] : [];
    const item = missing ? null : exam ? findReportedExam(report) : findReportedLecture(report, lectures);
    // نفس المحاضرة ونفس نوع الغلطة = كارت واحد. المحاضرة الناقصة بفصلها وميعادها، والامتحان الناقص بشعبته ومادته وتاريخه
    const what = item ? [item.id]
      : !missing ? [place, report.day, report.start_time, report.exam_date, reportKey(report.subject)]
        : exam ? [report.section_id, report.to_date, reportKey(report.subject)]
          : [place, report.to_day, report.to_start, report.to_day && report.to_start ? "" : reportKey(report.subject)];
    const key = [report.target, report.kind, ...what].join("|");
    if (!groups.has(key)) groups.set(key, { target: report.target, kind: report.kind, section_id: report.section_id, class_number: report.class_number, item, klass, lectures, reports: [], places: new Set() });
    const group = groups.get(key);
    group.reports.push(report);
    group.places.add(place);
  });
  const list = [...groups.values()];
  list.forEach((group) => {
    group.fixes = reportFixes(group);
    group.taken = group.kind === "missing" && group.target === "lecture" ? takenSlot(group) : null;
    group.settled = reportSettled(group);
  });
  return list.sort((a, b) => b.reports.length - a.reports.length || String(b.reports[0].created_at).localeCompare(String(a.reports[0].created_at)));
}
// الصح من وجهة نظر الطلبة. لو كتبوا إجابات مختلفة بتترتّب بالأكتر
function reportFixes(group) {
  const fixes = new Map();
  group.reports.forEach((report) => {
    let label = "";
    if (group.kind === "room" || group.kind === "instructor") label = latin(report.to_text).trim();
    else if (group.kind === "time" || group.kind === "moved") label = [reportDate(report.to_date), report.to_day, report.to_start].filter(Boolean).join(" · ");
    else if (group.kind === "missing") label = report.subject;
    if (!label) return;
    const key = reportKey(label);
    const found = fixes.get(key);
    if (!found) fixes.set(key, { label, count: 1, report });
    else {
      found.count += 1;
      // المحاضرة الناقصة: طالب كتب القاعة وطالب كتب الدكتور، فبنجمّع الاتنين
      if (group.kind === "missing") found.report = { ...found.report, room: found.report.room || report.room, instructor: found.report.instructor || report.instructor, to_start: found.report.to_start || report.to_start };
    }
  });
  return [...fixes.values()].sort((a, b) => b.count - a.count);
}
function takenSlot(group) {
  const { to_day: day, to_start: start } = group.reports[0];
  if (!day || !start) return null;
  return group.lectures.find((row) => { const shown = shownSlot(row); return shown.day === day && shown.start === start; }) || null;
}
// هل الحاجة دي اتعدّلت بعد ما الطالب بعت البلاغ؟ (تنبيه بس، والقرار للأدمن)
function reportSettled(group) {
  const { kind, item, fixes, reports } = group;
  if (kind === "missing") {
    if (group.target === "exam") return reportedExams(reports[0]).length > 0;
    return !!group.taken && fixes.some((fix) => reportKey(fix.label) === reportKey(group.taken.subject));
  }
  if (!item) return false;
  const differs = (seen, now, max) => reportKey(seen) !== reportKey(clip(now, max));
  const matches = (now) => fixes.length > 0 && reportKey(fixes[0].label) === reportKey(now);
  if (kind === "room") return matches(item.room) || reports.every((row) => differs(row.room, item.room, 40));
  if (kind === "instructor") return matches(item.instructor) || reports.every((row) => differs(row.instructor, item.instructor, 80));
  if (kind === "cancelled") return item.status === "cancelled";
  if (group.target === "exam") {
    const moved = (row) => row.exam_date !== (item.exam_date || "") || row.start_time !== String(item.start_time || "");
    return reports.every((row) => moved(row) || (kind === "other" && differs(row.room, item.room, 40)));
  }
  const shown = shownSlot(item);
  if (kind === "moved") return item.status === "moved" && (!fixes.length || matches(`${shown.day} ${shown.start}`));
  const away = (row) => row.day !== item.day || row.start_time !== item.start_time;
  if (kind === "time") return matches(`${shown.day} ${shown.start}`) || reports.every(away);
  return reports.every((row) => away(row) || differs(row.subject, item.subject, 120) || differs(row.instructor, item.instructor, 80) || differs(row.room, item.room, 40));
}

// ---------- العرض ----------
function reportTitle(group) {
  if (group.kind === "missing") return group.target === "exam" ? "امتحان ناقص" : "محاضرة ناقصة";
  return REPORT_TITLE[group.kind] || "بلاغ";
}
function reportSubject(group) {
  return group.item ? group.item.title || group.item.subject : group.fixes[0]?.label && group.kind === "missing" ? group.fixes[0].label : group.reports[0].subject;
}
function reportAgo(iso) {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (!Number.isFinite(minutes)) return "";
  const words = new Intl.RelativeTimeFormat("ar-EG-u-nu-latn", { numeric: "auto" });
  if (minutes > -1) return "دلوقتي";
  if (minutes > -60) return words.format(minutes, "minute");
  if (minutes > -1440) return words.format(Math.round(minutes / 60), "hour");
  return words.format(Math.round(minutes / 1440), "day");
}
function reportPlace(group) {
  const sections = new Map();
  group.places.forEach((place) => {
    const [section, number] = place.split("|");
    sections.set(section, [...(sections.get(section) || []), number]);
  });
  const where = [...sections].map(([section, numbers]) => `${sectionTitle(section)} · فصل ${numbers.sort((a, b) => Number(a) - Number(b)).join("، ")}`).join(" — ");
  const report = group.reports[0];
  let when = "";
  if (group.kind === "missing") when = [reportDate(report.to_date), report.to_day, report.to_start].filter(Boolean).join(" ");
  else if (group.target === "exam") when = [reportDate(group.item ? group.item.exam_date : report.exam_date), group.item ? group.item.start_time : report.start_time].filter(Boolean).join(" ");
  else {
    const shown = group.item ? shownSlot(group.item) : { day: report.day, start: report.start_time };
    when = [shown.day, shown.start].filter(Boolean).join(" ");
  }
  return [where, when].filter(Boolean).join(" · ");
}
function lectureState(row) {
  if (row.status === "cancelled") return "مكتوب إنها اتلغت";
  if (row.status === "moved") return `مكتوب إنها اتأجلت لـ ${row.moved_day || ""} ${row.moved_start || ""}`.trim();
  return "شغّالة عادي";
}
function reportNow(group) {
  const { item, kind, taken } = group;
  if (kind === "missing") return taken ? `الميعاد ده فيه «${taken.subject}»` : "";
  if (!item) return "";
  if (kind === "room") return item.room || "مفيش قاعة مكتوبة";
  if (kind === "instructor") return item.instructor || "مفيش دكتور مكتوب";
  if (group.target === "exam") return [reportDate(item.exam_date) || "من غير تاريخ", item.start_time, kind === "other" ? item.room : ""].filter(Boolean).join(" · ");
  if (kind === "cancelled" || kind === "moved") return lectureState(item);
  if (kind === "time") { const shown = shownSlot(item); return `${shown.day} · ${shown.start}${item.status === "moved" ? " (متأجلة)" : ""}`; }
  return [item.instructor, item.room, item.status === "active" || !item.status ? "" : lectureState(item)].filter(Boolean).join(" · ");
}
// امتحان مش مربوط بفصل واحد: التعديل عليه بيظهر لناس أكتر من اللي بلّغوا
function examScope(item) {
  if (!item || classKey(item.class_number)) return "";
  return item.section_id ? "الامتحان ده للشعبة كلها، والتعديل هيظهر لكل فصولها." : "الامتحان ده لكل الشعب، والتعديل هيظهر للكل.";
}
// ليه مفيش زر تصليح في الكارت ده (فاضي = الزر موجود)
function reportBlocked(group) {
  const exam = group.target === "exam";
  if (!exam && !group.klass) return "الفصل ده مش موجود في اللوحة دلوقتي.";
  // الفصل محاضراته لسه من الجدول الأصلي: إضافة محاضرة واحدة هنا كانت هتخفي باقي جدوله عن الطلبة
  if (!exam && !group.lectures.length && !state.settings.ignore_bundle) return "محاضرات الفصل ده لسه مش في اللوحة، والطلبة شايفين الجدول الأصلي. ارفع جدول الفصل الأول.";
  if (group.kind !== "missing" && !group.item) return exam ? "الامتحان ده مش موجود في اللوحة دلوقتي." : "المحاضرة دي مش موجودة في اللوحة دلوقتي.";
  if (group.item && exam && !owns(group.item.section_id)) return "الامتحان ده لكل الشعب، وتعديله عند الأدمن.";
  return "";
}
function reportCard(group, index) {
  const { kind, fixes, reports, settled } = group;
  const missing = kind === "missing";
  const count = reports.length;
  const who = kind === "other" ? countWord(count, "بلاغ واحد", "بلاغين", "بلاغات", "بلاغ") : countWord(count, "طالب واحد", "طالبين", "طلاب", "طالب");
  const blocked = reportBlocked(group);
  const canFix = isStaff() && !blocked;
  const now = reportNow(group);
  const choices = fixes.length > 1;
  const detail = (fix) => (missing ? [latin(fix.report.room), fix.report.instructor].filter(Boolean).join(" · ") : "");
  let fix = "";
  if (choices) {
    fix = `<span class="rep-choices">${fixes.slice(0, 6).map((item, at) => (canFix
      ? `<button type="button" class="ghost sm" data-report-fix="${index}" data-fix="${at}"><bdi>${esc(item.label)}</bdi><i>${item.count}</i></button>`
      : `<span class="badge"><bdi>${esc(item.label)}</bdi> ×${item.count}</span>`)).join("")}</span>`;
  } else if (fixes.length) fix = `<b><bdi>${esc([fixes[0].label, detail(fixes[0])].filter(Boolean).join(" · "))}</bdi></b>`;
  else if (kind === "cancelled") fix = "<b>اتلغت</b>";
  else if (kind !== "other") fix = `<span class="muted">${kind === "moved" ? "اتأجلت، والميعاد الجديد مش مكتوب" : "مش مكتوب في البلاغ"}</span>`;
  const notes = [...new Set(reports.map((row) => row.note).filter(Boolean))];
  const noteList = (list) => `<ul class="rep-notes">${list.map((note) => `<li dir="auto">${esc(note)}</li>`).join("")}</ul>`;
  const label = missing ? (group.target === "exam" ? "ضيف الامتحان" : "ضيف المحاضرة") : "صلّحها";
  const fixButton = canFix ? `<button type="button" class="${settled ? "ghost" : "btn"}" data-report-fix="${index}">${label}</button>` : "";
  const doneButton = `<button type="button" class="${settled ? "btn" : "ghost"}" data-report-close="${index}" data-status="done" title="لو صلّحتها من مكان تاني">اتصلّحت</button>`;
  return `<article class="rep-card" data-report-card>
      <div class="rep-top"><span class="badge ${REPORT_TONE[kind] || "primary"}">${reportTitle(group)}</span><span class="badge">${who}</span>${settled ? `<span class="badge ok">اتعدّلت بعد البلاغ</span>` : ""}<time class="muted small" datetime="${esc(reports[0].created_at)}">${esc(reportAgo(reports[0].created_at))}</time></div>
      <h2><bdi>${esc(reportSubject(group))}</bdi></h2>
      <p class="muted small rep-place">${esc(reportPlace(group))}</p>
      ${now || fix ? `<dl class="rep-facts">${now ? `<div><dt>${missing ? "تنبيه" : "المكتوب دلوقتي"}</dt><dd><bdi>${esc(now)}</bdi></dd></div>` : ""}${fix ? `<div><dt>${choices ? "الطلبة كتبوا أكتر من إجابة" : missing ? "الناقص" : "الصح عند الطلبة"}</dt><dd>${fix}</dd></div>` : ""}</dl>` : ""}
      ${notes.length ? noteList(notes.slice(0, 3)) : ""}
      ${notes.length > 3 ? `<details class="rep-more"><summary>باقي الملاحظات (${notes.length - 3})</summary>${noteList(notes.slice(3))}</details>` : ""}
      ${blocked ? `<p class="muted small">${blocked}</p>` : ""}
      ${isStaff() ? `<div class="row">${settled ? doneButton + fixButton : fixButton + doneButton}<button type="button" class="ghost danger" data-report-close="${index}" data-status="ignored" title="لو البلاغ مش صح">تجاهل</button></div>` : ""}
    </article>`;
}
function reportsSetupHtml() {
  if (!canSettings()) return UI.empty({ art: "inbox", title: "البلاغات لسه ما اشتغلتش", text: "محتاجة تفعيل من السوبر أدمن. لحد وقتها بلاغات الطلبة بتروح على واتساب." });
  const step = (n, title, text) => `<li><span>${n}</span><div><b>${title}</b><p class="muted">${text}</p></div></li>`;
  return `<section class="panel">
      <h2 class="panel-title">خطوة واحدة والبلاغات تشتغل</h2>
      <ol class="upload-steps">
        ${step(1, "افتح Supabase", "من القائمة اختار SQL Editor، وبعدها New query.")}
        ${step(2, "الصق ملف reports.sql كله", "الملف موجود مع ملفات الموقع في فولدر لوحده. مش بيغيّر أي جدول من الموجودين.")}
        ${step(3, "اضغط Run", "لازم تطلع لك كلمة «تمام: البلاغات اشتغلت».")}
      </ol>
      <p class="muted small">لحد ما يتشغّل، بلاغات الطلبة بتروح على واتساب زي الأول.</p>
      <div class="row"><button type="button" class="btn" data-report-refresh>شغّلته، حدّث الصفحة</button></div>
    </section>`;
}
function reportsPanel() {
  const groups = state.reportGroups || [];
  const editing = state.edit?.reports ? (state.edit.kind === "exams" ? examForm(state.edit.row, "احفظ واقفل البلاغ") : lectureForm(state.edit.row, "احفظ واقفل البلاغ")) : "";
  const refresh = state.reportsSetup ? "" : `<button type="button" class="ghost" data-report-refresh>${icon("refresh", 16)}تحديث</button>`;
  const filter = groups.length > 6 ? `<label class="finder-box rep-filter">${icon("search", 16)}<input type="search" data-report-filter placeholder="فلترة بالمادة أو الفصل أو الشعبة" autocomplete="off" aria-label="فلترة البلاغات" /></label>` : "";
  const list = groups.length
    ? `${filter}<div class="rep-list">${groups.map(reportCard).join("")}</div><p class="table-none muted" data-report-none hidden>مفيش بلاغ مطابق للفلتر.</p>${state.reports.length >= REPORT_LIMIT ? `<p class="muted small">ظاهر أحدث ${REPORT_LIMIT} بلاغ. اقفل منهم والباقي هيظهر.</p>` : ""}`
    : UI.empty({ art: "inbox", title: "مفيش بلاغات مفتوحة", text: "أول ما طالب يبلّغ عن غلطة في جدوله هتظهر هنا جاهزة للتصليح." });
  return `<div class="page-head">
      <div><p class="kicker">البلاغات</p><h1>بلاغات الطلبة</h1>
        <p class="lead">الأكتر تكرارًا فوق.${isStaff() && groups.length ? " «صلّحها» بتفتح المحاضرة والصح مكتوب فيها، وبعد الحفظ البلاغ بيتقفل لوحده." : " الغلطات اللي الطلبة بيبلّغوا عنها من الموقع بتوصل هنا."}</p></div>
      ${refresh}
    </div>${state.reportsSetup ? reportsSetupHtml() : list}${editing}`;
}
SCREENS.reports = reportsPanel;

// شريط الصفحة الرئيسية
function reportsBanner() {
  const banner = (title, text, button, tone) => `<div class="push-banner"><div><b>${title}</b><span class="muted">${text}</span></div><div class="row"><button type="button" class="${tone}" data-go-panel="reports">${button}</button></div></div>`;
  if (state.reportsSetup) return canSettings() ? banner("بلاغات الطلبة محتاجة خطوة واحدة", "شغّل ملف reports.sql مرة واحدة من Supabase عشان البلاغات توصل هنا بدل واتساب.", "الخطوات", "ghost") : "";
  const groups = state.reportGroups || [];
  if (!groups.length) return "";
  const top = groups[0];
  return banner(`الطلبة بلّغوا عن ${countWord(groups.length, "غلطة واحدة", "غلطتين", "غلطات", "غلطة")}`, `${groups.length > 1 ? "أول واحدة: " : ""}${reportTitle(top)} في «${esc(reportSubject(top))}».`, isStaff() ? "راجعها وصلّحها" : "شوفها", "btn");
}

// ---------- التصليح ----------
// البيانات الحالية + الصح اللي الطالب كتبه. الأدمن بيراجع ويحفظ بنفسه، مفيش حاجة بتتغيّر لوحدها
function reportFixRow(group, fix, item) {
  const from = fix?.report || group.reports[0];
  const { kind } = group;
  if (group.target === "exam") {
    if (kind === "missing") return { title: from.subject, subject: from.subject, section_id: group.section_id, class_number: group.places.size > 1 ? "" : group.class_number, exam_date: from.to_date, start_time: from.to_start, room: latin(from.room) };
    if (kind === "room") return { ...item, room: latin(from.to_text) || item.room };
    if (kind === "time") {
      const start = from.to_start || item.start_time;
      return { ...item, exam_date: from.to_date || item.exam_date, start_time: start, end_time: start === item.start_time ? item.end_time : "" };
    }
    return { ...item };
  }
  if (kind === "missing") return { class_id: group.klass.id, day: from.to_day, start_time: from.to_start, subject: from.subject, instructor: from.instructor, room: latin(from.room) };
  if (kind === "room") return { ...item, room: latin(from.to_text) || item.room };
  if (kind === "instructor") return { ...item, instructor: from.to_text || item.instructor };
  if (kind === "cancelled") return { ...item, status: "cancelled" };
  if (kind === "moved" || (kind === "time" && item.status === "moved")) {
    return { ...item, status: "moved", moved_day: from.to_day || item.moved_day || "", moved_start: from.to_start || item.moved_start || "", askMoved: true };
  }
  if (kind === "time") return { ...item, day: from.to_day || item.day, start_time: from.to_start || item.start_time };
  return { ...item };
}
function reportHints(group, fix, item, row) {
  const hints = [];
  const exam = group.target === "exam";
  const { kind } = group;
  const from = fix?.report;
  if ((kind === "room" || kind === "instructor") && !fix) hints.push(`البلاغ مفيهوش ${kind === "room" ? "القاعة" : "الاسم"} الصح. ${kind === "room" ? "اكتبها" : "اكتبه"} قبل ما تحفظ.`);
  if ((kind === "time" || kind === "moved") && !(exam ? from?.to_date || from?.to_start : from?.to_day && from?.to_start)) hints.push(kind === "moved" ? "الميعاد الجديد مش مكتوب كامل في البلاغ. اختاره قبل ما تحفظ." : "الميعاد الصح مش مكتوب كامل في البلاغ. راجعه قبل ما تحفظ.");
  if (kind === "time" && !exam && item?.status === "moved") hints.push("المحاضرة متأجلة، فالتعديل على «الميعاد الجديد».");
  if (kind === "time" && exam && item?.end_time && !row.end_time) hints.push("ميعاد البداية اتغيّر، فاكتب ميعاد النهاية من جديد.");
  if (kind === "missing" && group.taken) hints.push(`الميعاد ده فيه «${group.taken.subject}» دلوقتي.`);
  if (kind === "missing" && exam) hints.push(group.places.size > 1 ? "البلاغ جه من أكتر من فصل، فرقم الفصل فاضي عشان الامتحان يظهر للشعبة كلها." : "لو الامتحان لكل الشعبة، امسح رقم الفصل.");
  if (exam && item) hints.push(examScope(item));
  return hints.filter(Boolean);
}
async function openReportFix(group, fixIndex) {
  const exam = group.target === "exam";
  const kind = exam ? "exams" : "lectures";
  const missing = group.kind === "missing";
  let item = group.item;
  if (item) {
    // آخر نسخة من الصف: لو حد تاني عدّله من حساب تاني، ما نرجّعش بياناته القديمة
    const fresh = await client.from(kind).select("*").eq("id", item.id).maybeSingle();
    if (!fresh.error && !fresh.data) {
      state[kind] = state[kind].filter((row) => row.id !== item.id);
      state.note = exam ? "الامتحان ده اتحذف من اللوحة." : "المحاضرة دي اتحذفت من اللوحة.";
      state.bad = true;
      return draw();
    }
    if (fresh.data) {
      item = fresh.data;
      state[kind] = state[kind].map((row) => (row.id === item.id ? item : row));
    }
  }
  const fix = group.fixes[fixIndex] || group.fixes[0];
  const row = reportFixRow(group, fix, item);
  const fields = exam ? ["exam_date", "start_time", "room"] : ["day", "start_time", "instructor", "room", "status", "moved_day", "moved_start"];
  state.edit = {
    kind,
    row,
    reports: group.reports.map((report) => report.id),
    title: missing ? (exam ? "إضافة امتحان ناقص" : "إضافة محاضرة ناقصة") : `تصليح: ${reportTitle(group)}`,
    hints: reportHints(group, fix, item, row),
    notes: [...new Set(group.reports.map((report) => report.note).filter(Boolean))].slice(0, 5),
    changed: item ? fields.filter((name) => String(row[name] ?? "") !== String(item[name] ?? "")) : [],
    // الخانة اللي عليها البلاغ: النموذج بيفتح عندها
    focus: missing ? "" : { room: "room", instructor: "instructor", cancelled: "status", moved: "moved_day", time: exam ? "exam_date" : item.status === "moved" ? "moved_day" : "day" }[group.kind] || "",
  };
  draw();
}
// البلاغات المربوطة بالتعديل المفتوح. بتتقري قبل الحفظ، وبتتقفل بعد ما الحفظ ينجح
function linkedReports(kind) {
  return state.edit?.kind === kind ? state.edit.reports || [] : [];
}
async function closeLinkedReports(ids) {
  if (!ids.length) return "";
  const out = await client.rpc("close_reports", { p_ids: ids, p_status: "done" });
  return out.error ? " لكن البلاغ لسه مفتوح، اقفله من زر «اتصلّحت»." : " والبلاغ اتقفل.";
}
function reportFail(error) {
  if (reportsNotReady(error)) state.reportsSetup = true;
  state.note = state.reportsSetup ? "شغّل ملف reports.sql مرة واحدة من Supabase، وبعدين حدّث الصفحة." : "العملية ما تمتش. اتأكد من النت وجرّب تاني.";
  state.bad = true;
  draw();
}
async function closeReportGroup(group, status) {
  const ids = group.reports.map((report) => report.id);
  const text = `${reportTitle(group)} · ${reportSubject(group)}`;
  const out = await client.rpc("close_reports", { p_ids: ids, p_status: status });
  if (out.error) return reportFail(out.error);
  if (!out.data) {
    // صفر = حد تاني قفله قبلك، أو الحساب ده مالوش صلاحية على الشعبة
    await loadReports();
    state.bad = state.reports.some((report) => ids.includes(report.id));
    state.note = state.bad ? "البلاغ ما اتقفلش. الحساب ده مالوش صلاحية على الشعبة دي." : "البلاغ ده اتقفل قبل كده.";
    return draw();
  }
  state.reports = state.reports.filter((report) => !ids.includes(report.id));
  draw();
  const toast = UI.toast(status === "done" ? "البلاغ اتقفل." : "اتجاهلنا البلاغ.", "success", { id: "report-undo", duration: 10000 });
  toast?.querySelector(".toast-msg")?.insertAdjacentHTML("afterend", `<button type="button" class="ghost sm" data-report-undo>تراجع</button>`);
  state.reportsUndo = ids;
  await log(status === "done" ? "قفل" : "تجاهل", "بلاغ", clip(text, 160));
}
async function undoReports() {
  const ids = state.reportsUndo || [];
  state.reportsUndo = null;
  if (!ids.length) return;
  const out = await client.rpc("close_reports", { p_ids: ids, p_status: "new" });
  if (out.error) return reportFail(out.error);
  await loadReports();
  UI.toast(out.data ? "البلاغ رجع للقائمة." : "البلاغ ده اتبعت تاني بعد القفل، وموجود في القائمة.", "info", { id: "report-undo" });
  if (!state.edit) draw();
}
// الترم اتأرشف وجدوله اتشال: بلاغاته مالهاش لازمة
async function ignoreAllReports() {
  for (let round = 0; round < 10; round += 1) {
    const page = await client.from("reports").select("id").eq("status", "new").limit(REPORT_LIMIT);
    if (page.error || !page.data?.length) return;
    const out = await client.rpc("close_reports", { p_ids: page.data.map((row) => row.id), p_status: "ignored" });
    if (out.error || !out.data) return;
  }
}

// ---------- الأحداث ----------
document.getElementById("nav").addEventListener("click", (event) => {
  if (event.target.closest('[data-panel="reports"]')) void refreshReports();
});
document.addEventListener("click", async (event) => {
  const button = event.target.closest?.("[data-report-fix], [data-report-close], [data-report-undo], [data-report-refresh], [data-go-panel]");
  if (!button || button.disabled) return;
  if (button.dataset.goPanel) {
    state.panel = button.dataset.goPanel;
    state.edit = null;
    draw();
    window.scrollTo({ top: 0 });
    if (state.panel === "reports") void refreshReports();
    return;
  }
  button.disabled = true;
  try {
    if ("reportUndo" in button.dataset) await undoReports();
    else if ("reportRefresh" in button.dataset) await refreshReports(true);
    else {
      const group = state.reportGroups?.[Number(button.dataset.reportFix ?? button.dataset.reportClose)];
      if (!group || !isStaff()) return;
      if (button.dataset.status) await closeReportGroup(group, button.dataset.status);
      else await openReportFix(group, Number(button.dataset.fix || 0));
    }
  } finally {
    button.disabled = false;
  }
});
document.getElementById("screen").addEventListener("input", (event) => {
  const input = event.target.closest("[data-report-filter]");
  if (!input) return;
  const needle = norm(latin(input.value));
  let shown = 0;
  document.querySelectorAll("[data-report-card]").forEach((card) => {
    card.hidden = !!needle && !norm(latin(card.textContent)).includes(needle);
    if (!card.hidden) shown += 1;
  });
  document.querySelector("[data-report-none]").hidden = shown > 0;
});
