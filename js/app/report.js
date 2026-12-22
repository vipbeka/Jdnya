// بلاغ الغلط من جوه الموقع: الطالب بيختار المحاضرة (أو الامتحان) والغلطة، والبلاغ بيوصل لوحة الإدارة جاهز للتصليح.
// الإرسال عن طريق دالة submit_report (sql/reports.sql). لو لسه ما اتشغّلتش أو النت واقع، واتساب بيفضل موجود بنفس التفاصيل.
const REPORT_DEVICE_KEY = "jadwali-report-device";
const REPORT_SENT_KEY = "jadwali-reports";
const REPORT_SENT_DAYS = 7;
const REPORT_KINDS = {
  room: ["القاعة", "pin"],
  time: ["الميعاد", "clock"],
  instructor: ["الدكتور", "user"],
  cancelled: ["اتلغت", "close"],
  moved: ["اتأجلت", "swap"],
  other: ["حاجة تانية", "info"],
};
const REPORT_REASONS = {
  not_ready: "الإرسال من جوه الموقع لسه بيتجهّز. ابعتها على واتساب، والرسالة جاهزة بكل التفاصيل.",
  offline: "مفيش نت دلوقتي. كلامك محفوظ هنا، ابعته تاني أول ما النت يرجع.",
  limit: "بعتّ بلاغات كتير النهاردة. لو في حاجة مستعجلة ابعتها على واتساب.",
  busy: "في بلاغات كتير مفتوحة والإدارة بتراجعها. لو مستعجل ابعتها على واتساب.",
  unknown_class: "فصلك لسه مش متسجّل عند الإدارة. ابعتها على واتساب.",
  bad_input: "في حاجة ناقصة في البلاغ. راجعه وابعته تاني.",
  failed: "الإرسال ما نجحش. جرّب تاني، أو ابعتها على واتساب.",
};
const rep = { open: false, target: "lecture", day: "", item: null, kind: "", fields: {}, sending: false, error: "", whatsapp: false, done: null, last: null };
let reportDeviceMemory = "";

// رقم عشوائي للجهاز، بس عشان نفس البلاغ ما يتكررش. مفيش اسم ولا موبايل
function reportDevice() {
  try {
    let id = localStorage.getItem(REPORT_DEVICE_KEY);
    if (!id) {
      id = reportRandom();
      localStorage.setItem(REPORT_DEVICE_KEY, id);
    }
    return id;
  } catch {
    reportDeviceMemory = reportDeviceMemory || reportRandom();
    return reportDeviceMemory;
  }
}
function reportRandom() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function reportItemKey(saved, target, item) {
  return [saved.schedule.sectionId, saved.schedule.classNumber, target, item.day || item.date, item.start, item.subject].join("|");
}
function sentReports() {
  try {
    const list = JSON.parse(localStorage.getItem(REPORT_SENT_KEY) || "[]");
    const since = Date.now() - REPORT_SENT_DAYS * 864e5;
    return Array.isArray(list) ? list.filter((row) => row && row.t > since) : [];
  } catch {
    return [];
  }
}
function rememberReport(key) {
  const list = [...sentReports().filter((row) => row.k !== key), { k: key, t: Date.now() }].slice(-30);
  try { localStorage.setItem(REPORT_SENT_KEY, JSON.stringify(list)); } catch { /* التخزين مقفول */ }
}

// ---------- المحاضرة أو الامتحان اللي الطالب بيختاره ----------
// المحاضرة المتأجلة معروضة في ميعادها الجديد، لكن الإدارة بتلاقيها بميعادها الأصلي
function reportLecture(slot) {
  const was = String(slot.was || "");
  const cut = was.lastIndexOf(" ");
  return {
    day: cut > 0 ? was.slice(0, cut) : slot.day,
    start: cut > 0 ? was.slice(cut + 1) : slot.start,
    date: "",
    shownDay: slot.day,
    shownStart: slot.start,
    shownEnd: slot.end,
    subject: slot.subject,
    instructor: slot.instructor || "",
    room: slot.room || "",
    status: slot.status || "active",
  };
}
function reportExam(exam) {
  return {
    day: "",
    start: exam.start_time || "",
    date: exam.exam_date || "",
    subject: exam.title || exam.subject || "",
    instructor: "",
    room: exam.room || "",
    status: "active",
  };
}
function reportItems(saved) {
  if (rep.target === "exam") {
    return myExams(saved).slice().sort((a, b) => String(a.exam_date || "9").localeCompare(String(b.exam_date || "9"))).map(reportExam);
  }
  return slotsOn(saved.schedule, rep.day).map(reportLecture);
}
function reportExamDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return "";
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));
}
function reportWhen(item) {
  if (rep.target === "exam") return [reportExamDate(item.date), item.start].filter(Boolean).join(" · ");
  return [item.shownDay || item.day, item.shownStart ? clock(item.shownStart) : ""].filter(Boolean).join(" · ");
}
function reportKindsFor(item) {
  if (rep.target === "exam") return ["time", "room", "other"];
  return Object.keys(REPORT_KINDS).filter((kind) => kind !== "cancelled" || item?.status !== "cancelled");
}

// ---------- الفتح والقفل ----------
function openReport({ target = "", day = "" } = {}) {
  const saved = current();
  if (!saved) return;
  const exams = myExams(saved).length > 0 || EXAM_MODE;
  const today = jsDay(new Date());
  Object.assign(rep, {
    open: true,
    target: exams && (target === "exam" || EXAM_MODE) ? "exam" : "lecture",
    day: DAYS.includes(day) ? day : today || DAYS[0],
    item: null,
    kind: "",
    fields: {},
    sending: false,
    error: "",
    whatsapp: false,
    done: null,
    last: document.activeElement,
  });
  document.getElementById("report-modal")?.remove();
  const wrap = document.createElement("div");
  wrap.className = "modal report-modal";
  wrap.id = "report-modal";
  wrap.innerHTML = `<section class="report-card" role="dialog" aria-modal="true" aria-labelledby="report-title" tabindex="-1">
    <header class="report-head"><div><h2 id="report-title">بلّغ عن غلطة</h2><p class="muted small">${classLine(saved)}</p></div><button type="button" class="icon-btn" data-rep-close aria-label="إغلاق">${I("close", 18, 2)}</button></header>
    <div class="report-body" id="report-body"></div>
    <footer class="report-foot" id="report-foot"></footer>
  </section>`;
  document.body.appendChild(wrap);
  document.body.classList.add("report-open");
  document.addEventListener("keydown", reportKeys, true);
  wrap.addEventListener("click", reportClick);
  wrap.addEventListener("input", reportInput);
  wrap.addEventListener("submit", (event) => { event.preventDefault(); void sendReport(); });
  drawReport();
  wrap.querySelector(".report-card").focus({ preventScroll: true });
  // لو الإدارة صلّحتها خلاص، الطالب يشوف آخر نسخة قبل ما يبلّغ (سؤال صغير عن رقم النسخة بس)
  const revision = SITE_REV;
  void refreshQuiet(false).then(() => { if (SITE_REV !== revision && rep.open && !rep.item && !rep.kind && !rep.done) drawReport(); });
}
function closeReport() {
  if (!rep.open) return;
  rep.open = false;
  document.removeEventListener("keydown", reportKeys, true);
  document.getElementById("report-modal")?.remove();
  document.body.classList.remove("report-open");
  const last = rep.last;
  if (last && last.isConnected && last.offsetParent !== null) last.focus({ preventScroll: true });
  else document.getElementById("view")?.focus({ preventScroll: true });
}
function reportKeys(event) {
  if (event.key === "Escape") {
    event.stopPropagation();
    closeReport();
    return;
  }
  // اختصارات البحث ما تفتحش من ورا الشاشة
  if (event.key === "/" || (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey))) event.stopPropagation();
  if (event.key !== "Tab") return;
  const nodes = [...document.querySelectorAll("#report-modal button:not(:disabled), #report-modal a[href], #report-modal input, #report-modal select, #report-modal textarea")].filter((node) => node.offsetParent !== null);
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const inside = nodes.includes(document.activeElement);
  if (event.shiftKey && (!inside || document.activeElement === first)) { event.preventDefault(); last.focus(); }
  if (!event.shiftKey && (!inside || document.activeElement === last)) { event.preventDefault(); first.focus(); }
}

// ---------- الرسم ----------
function drawReport(focus = "") {
  const body = document.getElementById("report-body");
  const foot = document.getElementById("report-foot");
  const saved = current();
  if (!body || !foot) return;
  if (!saved) return closeReport();
  const picking = !rep.item && rep.kind !== "missing";
  body.innerHTML = rep.done ? reportDoneHtml() : picking ? reportPickHtml(saved) : reportFormHtml(saved);
  foot.innerHTML = rep.done ? reportDoneFoot() : reportFootHtml(saved);
  foot.hidden = !foot.innerHTML;
  if (picking) body.scrollTop = 0;
  if (focus) document.querySelector(focus)?.focus({ preventScroll: true });
}
function reportPickHtml(saved) {
  const exams = myExams(saved).length > 0 || EXAM_MODE;
  const exam = rep.target === "exam";
  const tabs = exams ? `<div class="segmented report-tabs" role="group" aria-label="الغلطة في إيه">${[["lecture", "محاضرة"], ["exam", "امتحان"]].map(([id, label]) => `<button type="button" class="${rep.target === id ? "on" : ""}" data-rep-target="${id}" aria-pressed="${rep.target === id}">${label}</button>`).join("")}</div>` : "";
  const missing = `<button type="button" class="report-item report-missing" data-rep-missing><span class="report-ico">${I("calendar", 18)}</span><span class="report-text"><b>${exam ? "امتحان ناقص من الجدول" : "محاضرة ناقصة من الجدول"}</b><small>${exam ? "اكتب المادة والتاريخ وإحنا نضيفه" : "اكتب المادة والميعاد وإحنا نضيفها"}</small></span></button>`;
  if (!exam && !classReady(saved.schedule)) {
    void ensureClassLoaded(saved.schedule).then((ok) => {
      if (!rep.open || rep.item || rep.kind) return;
      if (ok) drawReport();
      else document.getElementById("report-list")?.replaceChildren(Object.assign(document.createElement("p"), { className: "muted small", textContent: "مقدرناش نجيب محاضرات الفصل. اتأكد من النت وافتح الشاشة تاني." }));
    });
  }
  const sent = new Set(sentReports().map((row) => row.k));
  const list = !exam && !classReady(saved.schedule)
    ? `<span class="sk card-sk" style="height:64px"></span><span class="sk card-sk" style="height:64px"></span>`
    : reportItems(saved).map((item, index) => {
      const place = exam ? [reportExamDate(item.date), item.start] : [readable(item.instructor)];
      return `<button type="button" class="report-item" data-rep-item="${index}" style="--c:${colorOf(item.subject)}">
        ${exam ? `<span class="report-ico">${I("exam", 18)}</span>` : `<span class="report-time" dir="ltr">${esc(clock(item.shownStart))}</span>`}
        <span class="report-text"><b>${esc(readable(item.subject))}</b><small>${[...place.filter(Boolean).map(esc), item.room ? `<span dir="ltr">${esc(item.room)}</span>` : ""].filter(Boolean).join(" · ")}</small></span>
        ${sent.has(reportItemKey(saved, rep.target, item)) ? `<span class="badge ok">بلّغت عنها</span>` : item.status === "cancelled" ? `<span class="badge danger">اتلغت</span>` : item.status === "moved" ? `<span class="badge warn">اتأجلت</span>` : ""}
        <span class="report-go">${I("chevron", 16, 2)}</span>
      </button>`;
    }).join("") || `<p class="muted small report-none">${exam ? "مفيش امتحانات منشورة لفصلك." : `مفيش محاضرات مكتوبة يوم ${esc(rep.day)}.`}</p>`;
  return `${tabs}
    <h3 class="report-step">${exam ? "أنهي امتحان فيه الغلطة؟" : "أنهي محاضرة فيها الغلطة؟"}</h3>
    ${exam ? "" : `<div class="chips report-days" role="group" aria-label="اليوم">${DAYS.map((day) => `<button type="button" class="chip${rep.day === day ? " on" : ""}" data-rep-day="${day}" aria-pressed="${rep.day === day}">${day}</button>`).join("")}</div>`}
    <div class="report-list" id="report-list">${list}</div>
    ${missing}`;
}
function reportInputHtml(name, label, { value = "", placeholder = "", max = 80, type = "text", hint = "", extra = "" } = {}) {
  return `<label class="field"><span>${label}</span><input class="input" name="${name}" type="${type}" value="${esc(rep.fields[name] ?? value)}" placeholder="${esc(placeholder)}" ${type === "text" ? `maxlength="${max}"` : ""} autocomplete="off" ${extra} />${hint ? `<small>${hint}</small>` : ""}</label>`;
}
function reportSelectHtml(name, label, list, empty) {
  const value = rep.fields[name] ?? "";
  return `<label class="field"><span>${label}</span><select class="input" name="${name}"><option value="">${empty}</option>${list.map(([id, text]) => `<option value="${esc(id)}"${value === id ? " selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
}
function reportWhenFields(required) {
  if (rep.target === "exam") {
    return `<div class="report-two">${reportInputHtml("to_date", `التاريخ الصح${required ? "" : " (لو عارفه)"}`, { type: "date" })}${reportInputHtml("to_time", "الساعة (لو عارفها)", { type: "time" })}</div>`;
  }
  return `<div class="report-two">${reportSelectHtml("to_day", required ? "اليوم" : "اليوم الصح", DAYS.map((day) => [day, day]), required ? "اختار اليوم" : "مش متأكد")}${reportSelectHtml("to_start", required ? "الميعاد" : "الميعاد الصح", TIMES.map(([start, end]) => [start, `${clock(start)} – ${clock(end)}`]), required ? "اختار الميعاد" : "مش متأكد")}</div>`;
}
function reportDetailsHtml(saved) {
  const item = rep.item;
  const now = (value) => (value ? `المكتوب في الجدول دلوقتي: <b dir="auto">${esc(value)}</b>.` : "مفيش حاجة مكتوبة في الجدول دلوقتي.");
  const note = (label, placeholder) => `<label class="field"><span>${label}</span><textarea class="input" name="note" rows="2" maxlength="300" placeholder="${esc(placeholder)}">${esc(rep.fields.note || "")}</textarea></label>`;
  const extra = note("ملاحظة (اختياري)", "أي حاجة تساعدنا نتأكد");
  if (rep.kind === "missing") {
    const subjects = [...new Set(saved.schedule.slots.map((slot) => readable(slot.subject)))].filter(Boolean);
    return `${reportInputHtml("subject", "المادة", { max: 120, extra: 'list="report-subjects"' })}<datalist id="report-subjects">${subjects.map((subject) => `<option value="${esc(subject)}"></option>`).join("")}</datalist>
      ${reportWhenFields(true)}
      <div class="report-two">${reportInputHtml("room", "القاعة (لو عارفها)", { max: 40 })}${rep.target === "exam" ? "" : reportInputHtml("instructor", "الدكتور (لو عارفه)")}</div>
      ${extra}`;
  }
  if (rep.kind === "room") return `${reportInputHtml("to_text", "القاعة الصح إيه؟", { max: 40, placeholder: "مثال: B204", hint: `${now(item.room)} لو مش عارف الصح سيبها فاضية.` })}${extra}`;
  if (rep.kind === "instructor") return `${reportInputHtml("to_text", "اسم الدكتور الصح إيه؟", { hint: `${now(readable(item.instructor))} لو مش عارف الصح سيبها فاضية.` })}${extra}`;
  if (rep.kind === "time") return `${reportWhenFields(false)}<p class="muted small">${now(reportWhen(item))}</p>${extra}`;
  if (rep.kind === "moved") return `<p class="muted small">اختار الميعاد الجديد لو اتحدّد، أو سيبه «مش متأكد».</p>${reportWhenFields(false)}${extra}`;
  if (rep.kind === "cancelled") return note("ملاحظة (اختياري)", "مثال: الدكتور اعتذر الأسبوع ده بس");
  return note("اكتب الغلطة", item.status === "cancelled" ? "مثال: المحاضرة شغّالة عادي ومش ملغية" : "مثال: اسم المادة مكتوب غلط");
}
function reportFormHtml(saved) {
  const missing = rep.kind === "missing";
  const item = rep.item;
  const exam = rep.target === "exam";
  const summary = missing
    ? `<div class="report-picked"><span class="report-ico">${I("calendar", 18)}</span><span class="report-text"><b>${exam ? "امتحان ناقص من الجدول" : "محاضرة ناقصة من الجدول"}</b></span><button type="button" class="ghost sm" data-rep-back>رجوع</button></div>`
    : `<div class="report-picked" style="--c:${colorOf(item.subject)}"><span class="report-text"><b>${esc(readable(item.subject))}</b><small>${esc(reportWhen(item))}${item.room ? ` · <span dir="ltr">${esc(item.room)}</span>` : ""}</small></span><button type="button" class="ghost sm" data-rep-back>تغيير</button></div>`;
  const kinds = missing ? "" : `<h3 class="report-step" id="report-kinds" tabindex="-1">إيه الغلط ${exam ? "فيه" : "فيها"}؟</h3>
    <div class="report-kinds" role="group" aria-labelledby="report-kinds">${reportKindsFor(item).map((kind) => `<button type="button" class="${rep.kind === kind ? "on" : ""}" data-rep-kind="${kind}" aria-pressed="${rep.kind === kind}">${I(REPORT_KINDS[kind][1], 18)}<span>${REPORT_KINDS[kind][0]}</span></button>`).join("")}</div>`;
  return `${summary}${kinds}${rep.kind ? `<form class="report-form" id="report-form" novalidate>${reportDetailsHtml(saved)}</form>` : ""}`;
}
function reportFootHtml(saved) {
  if (!rep.kind) return "";
  const link = rep.whatsapp ? reportWhatsapp(saved) : "";
  return `<p class="hint bad" id="report-error" role="alert"${rep.error ? "" : " hidden"}>${esc(rep.error)}</p>
    <div class="row">
      <button type="submit" form="report-form" class="${link ? "ghost" : "btn"}" id="report-send"${rep.sending ? " disabled" : ""}>${rep.sending ? "جارٍ الإرسال…" : link ? "جرّب تاني" : "ابعت البلاغ"}</button>
      ${link ? `<a class="btn" id="report-whatsapp" href="${esc(link)}" target="_blank" rel="noopener noreferrer">ابعت على واتساب</a>` : ""}
    </div>
    ${link ? "" : `<p class="muted small report-privacy">بيوصل للإدارة من غير اسمك أو رقمك.</p>`}`;
}
function reportDoneHtml() {
  const same = Number(rep.done.same) || 0;
  const others = same === 1 ? "واحد من زمايلك بلّغ عن نفس الغلطة كمان." : same === 2 ? "اتنين من زمايلك بلّغوا عن نفس الغلطة كمان." : same > 2 ? `${same} من زمايلك بلّغوا عن نفس الغلطة كمان.` : "";
  return `<div class="report-done" role="status"><span class="report-check">${I("check", 30, 2.4)}</span><h3>وصل البلاغ، شكرًا ليك</h3><p>الإدارة هتراجعه، ولما يتصلّح هتلاقيه متعدّل في جدولك.</p>${others ? `<p class="badge primary">${others}</p>` : ""}</div>`;
}
function reportDoneFoot() {
  return `<div class="row"><button type="button" class="btn" data-rep-close>تمام</button><button type="button" class="ghost" data-rep-again>بلّغ عن غلطة تانية</button></div>`;
}

// ---------- الضغطات والكتابة ----------
function reportClick(event) {
  if (event.target.id === "report-modal" || event.target.closest("[data-rep-close]")) return closeReport();
  const target = event.target.closest("[data-rep-target], [data-rep-day], [data-rep-item], [data-rep-missing], [data-rep-kind], [data-rep-back], [data-rep-again], #report-whatsapp");
  if (!target || rep.sending) return;
  if (target.id === "report-whatsapp") {
    // لو كتب حاجة بعد ما الزر ظهر، الرسالة تطلع بآخر كلام
    const saved = current();
    if (saved) target.href = reportWhatsapp(saved);
    trackEvent("report");
    return;
  }
  rep.error = "";
  rep.whatsapp = false;
  if (target.dataset.repTarget) {
    rep.target = target.dataset.repTarget;
    return drawReport(`[data-rep-target="${rep.target}"]`);
  }
  if (target.dataset.repDay) {
    rep.day = target.dataset.repDay;
    const strip = document.querySelector(".report-days")?.scrollLeft || 0;
    drawReport(`[data-rep-day="${rep.day}"]`);
    const next = document.querySelector(".report-days");
    if (next) next.scrollLeft = strip;
    return;
  }
  if ("repItem" in target.dataset) {
    const saved = current();
    rep.item = saved ? reportItems(saved)[Number(target.dataset.repItem)] || null : null;
    rep.kind = "";
    rep.fields = {};
    return drawReport("#report-kinds");
  }
  if ("repMissing" in target.dataset) {
    rep.kind = "missing";
    rep.fields = rep.target === "lecture" ? { to_day: rep.day } : {};
    return drawReport("[data-rep-back]");
  }
  if (target.dataset.repKind) {
    const changed = rep.kind !== target.dataset.repKind;
    rep.kind = target.dataset.repKind;
    // الملاحظة بتفضل، لكن القيمة المكتوبة لغلطة تانية ما تنفعش هنا
    if (changed) rep.fields = { note: rep.fields.note || "" };
    drawReport(`[data-rep-kind="${rep.kind}"]`);
    document.getElementById("report-form")?.scrollIntoView({ block: "nearest" });
    return;
  }
  if ("repBack" in target.dataset || "repAgain" in target.dataset) {
    Object.assign(rep, { item: null, kind: "", fields: {}, done: null });
    drawReport();
    document.querySelector("#report-modal .report-card")?.focus({ preventScroll: true });
  }
}
function reportInput(event) {
  if (!event.target.name) return;
  rep.fields[event.target.name] = event.target.value;
  if (rep.error && !rep.whatsapp) {
    rep.error = "";
    const box = document.getElementById("report-error");
    if (box) box.hidden = true;
  }
}

// ---------- الإرسال ----------
function reportField(name) {
  return String(rep.fields[name] || "").replace(/\s+/g, " ").trim();
}
// الموقع بيكتب الساعة 12 ساعة من غير ص/م (01:30)، وخانة الوقت بترجّعها 24 ساعة (13:30)
function reportTime(value) {
  const match = String(value || "").match(/^(\d{1,2}):(\d{2})/);
  if (!match) return "";
  const hour = Number(match[1]);
  return `${String(hour > 12 ? hour - 12 : hour).padStart(2, "0")}:${match[2]}`;
}
function reportPayload(saved) {
  const item = rep.item || {};
  const missing = rep.kind === "missing";
  const when = ["time", "moved", "missing"].includes(rep.kind);
  const toDay = when && rep.target === "lecture" ? reportField("to_day") : "";
  const toStart = when ? (rep.target === "exam" ? reportTime(reportField("to_time")) : reportField("to_start")) : "";
  return {
    device: reportDevice(),
    section: saved.schedule.sectionId,
    class: String(saved.schedule.classNumber),
    target: rep.target,
    kind: rep.kind,
    day: item.day || "",
    start: item.start || "",
    date: item.date || "",
    subject: missing ? reportField("subject") : item.subject || "",
    instructor: missing ? reportField("instructor") : item.instructor || "",
    room: missing ? reportField("room") : item.room || "",
    to_day: toDay,
    to_start: toStart,
    to_date: when && rep.target === "exam" ? reportField("to_date") : "",
    to_text: ["room", "instructor"].includes(rep.kind) ? reportField("to_text") : "",
    note: reportField("note"),
  };
}
// بيرجّع [رسالة الخطأ، اسم الخانة] أو null لو البلاغ جاهز
function reportProblem(data) {
  const item = rep.item || {};
  if (rep.kind === "missing") {
    if (!data.subject) return ["اكتب اسم المادة.", "subject"];
    if (rep.target === "exam" && !data.to_date) return ["اختار تاريخ الامتحان.", "to_date"];
    if (rep.target === "lecture" && !data.to_day) return ["اختار اليوم.", "to_day"];
    if (rep.target === "lecture" && !data.to_start) return ["اختار الميعاد.", "to_start"];
  }
  if (rep.kind === "other" && data.note.length < 3) return ["اكتب الغلطة في سطر عشان نعرف نصلّحها.", "note"];
  if (rep.kind === "room" && data.to_text && fold(data.to_text).replace(/\s/g, "") === fold(item.room).replace(/\s/g, "")) return ["دي نفس القاعة المكتوبة في الجدول. اكتب الصح أو سيبها فاضية.", "to_text"];
  if (rep.kind === "instructor" && data.to_text && [item.instructor, readable(item.instructor)].some((name) => fold(name) === fold(data.to_text))) return ["ده نفس الاسم المكتوب في الجدول. اكتب الصح أو سيبها فاضية.", "to_text"];
  if (rep.kind === "time" && rep.target === "lecture" && data.to_day === item.shownDay && data.to_start === item.shownStart) return ["ده نفس الميعاد المكتوب في الجدول.", "to_start"];
  if (rep.kind === "time" && rep.target === "exam" && data.to_date && data.to_date === item.date && (!data.to_start || data.to_start === item.start)) return ["ده نفس الميعاد المكتوب في الجدول.", "to_date"];
  return null;
}
async function postReport(data) {
  const config = window.JADWALI_SUPABASE;
  if (!config?.url || !config?.key) return { ok: false, reason: "not_ready" };
  if (!navigator.onLine) return { ok: false, reason: "offline" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${config.url}/rest/v1/rpc/submit_report`, {
      method: "POST",
      headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p: data }),
      signal: controller.signal,
    });
    // 404 معناها إن ملف sql/reports.sql لسه ما اتشغّلش
    if (response.status === 404) return { ok: false, reason: "not_ready" };
    const out = await response.json().catch(() => null);
    return response.ok && out && typeof out === "object" ? out : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: navigator.onLine ? "failed" : "offline" };
  } finally {
    clearTimeout(timer);
  }
}
async function sendReport() {
  const saved = current();
  if (!saved || !rep.open || !rep.kind || rep.sending) return;
  const data = reportPayload(saved);
  const problem = reportProblem(data);
  if (problem) {
    rep.error = problem[0];
    rep.whatsapp = false;
    document.getElementById("report-foot").innerHTML = reportFootHtml(saved);
    document.querySelector(`#report-form [name="${problem[1]}"]`)?.focus();
    return;
  }
  rep.sending = true;
  rep.error = "";
  rep.whatsapp = false;
  document.getElementById("report-foot").innerHTML = reportFootHtml(saved);
  const out = await postReport(data);
  rep.sending = false;
  if (out.ok) {
    trackEvent("report");
    if (rep.item) rememberReport(reportItemKey(saved, rep.target, rep.item));
  }
  if (!rep.open) {
    // قفل الشاشة والإرسال شغّال: نقوله النتيجة برسالة صغيرة
    if (out.ok) UI.toast("وصل البلاغ، شكرًا ليك.", "success", { id: "report" });
    else UI.toast("البلاغ ما اتبعتش. افتحه وابعته تاني.", "error", { id: "report" });
    return;
  }
  if (out.ok) {
    rep.done = out;
    drawReport("#report-foot [data-rep-close]");
    return;
  }
  rep.error = REPORT_REASONS[out.reason] || REPORT_REASONS.failed;
  rep.whatsapp = !["offline", "bad_input"].includes(out.reason);
  // الخانات بتفضل زي ما هي، بنرسم الجزء اللي تحت بس
  document.getElementById("report-foot").innerHTML = reportFootHtml(saved);
}

// ---------- واتساب: نفس التفاصيل في رسالة جاهزة ----------
function reportMessage(saved) {
  const data = reportPayload(saved);
  const item = rep.item;
  const exam = rep.target === "exam";
  const suggestion = [
    data.to_text,
    data.to_date ? reportExamDate(data.to_date) : "",
    data.to_day,
    data.to_start ? (exam ? data.to_start : clock(data.to_start)) : "",
  ].filter(Boolean).join(" · ");
  const lines = ["في غلطة في جدول جدولي", `${saved.section.yearLabel} · ${saved.section.title} · فصل ${saved.schedule.classNumber}`];
  if (rep.kind === "missing") {
    lines.push(`${exam ? "امتحان ناقص" : "محاضرة ناقصة"}: ${data.subject}`, suggestion ? `الميعاد: ${suggestion}` : "", data.room ? `القاعة: ${data.room}` : "", data.instructor ? `الدكتور: ${data.instructor}` : "");
  } else {
    lines.push(`${exam ? "الامتحان" : "المحاضرة"}: ${[readable(item.subject), reportWhen(item), item.room].filter(Boolean).join(" · ")}`, `الغلطة: ${REPORT_KINDS[rep.kind][0]}`, suggestion ? `الصح: ${suggestion}` : "");
  }
  if (data.note) lines.push(`ملاحظة: ${data.note}`);
  return lines.filter(Boolean).join("\n");
}
function reportWhatsapp(saved) {
  const link = safeHttpUrl(WHATSAPP);
  return link ? `${link}${link.includes("?") ? "&" : "?"}text=${encodeURIComponent(reportMessage(saved))}` : "";
}
