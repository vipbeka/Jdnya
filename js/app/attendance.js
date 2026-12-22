// عداد الغياب: الطالب بيسجّل حضر ولا غاب في كل محاضرة، وجدولي بيحسب فاضله كام غياب في كل مادة قبل الحرمان.
// كل التسجيل على الجهاز بس (localStorage)، ومفيش ولا طلب للسيرفر.
const ATT_KEY = "jadwali-attendance";
const ATT_DEFAULTS = { weeks: 14, limit: 25 };
const ATT_LIMITS = [10, 15, 20, 25, 30, 35, 40, 50];
const ATT_DAYS_BACK = 14;
const attUi = { day: "", settings: false };
let attMemory = null;

function attWeeks(value) {
  const weeks = Math.round(Number(value));
  return Number.isFinite(weeks) && weeks > 0 ? Math.min(weeks, 30) : ATT_DEFAULTS.weeks;
}
function attLimit(value) {
  const limit = Number(value);
  return ATT_LIMITS.includes(limit) ? limit : ATT_DEFAULTS.limit;
}
function attRead() {
  try {
    const data = JSON.parse(localStorage.getItem(ATT_KEY) || "null");
    if (data && typeof data === "object" && data.marks && typeof data.marks === "object") {
      return { weeks: attWeeks(data.weeks), limit: attLimit(data.limit), marks: data.marks };
    }
  } catch {
    /* التخزين مقفول أو القيمة بايظة */
  }
  // لو التخزين مقفول (تصفح خاص) بنفضل فاكرين التسجيل طول الجلسة
  return attMemory || { ...ATT_DEFAULTS, marks: {} };
}
function attWrite(data) {
  attMemory = data;
  try { localStorage.setItem(ATT_KEY, JSON.stringify(data)); } catch { /* التخزين مقفول */ }
}
function attClassKey(schedule) {
  return `${schedule.sectionId}|${schedule.classNumber}`;
}
function attMarks(data, schedule) {
  const marks = data.marks[attClassKey(schedule)];
  return marks && typeof marks === "object" ? marks : {};
}
function attKey(date, start, subject) {
  return `${date}|${start}|${subject}`;
}
// نفس الضغطة على الاختيار المتعلّم بتشيله
function attSet(schedule, date, start, subject, value) {
  const data = attRead();
  const cls = attClassKey(schedule);
  const marks = { ...attMarks(data, schedule) };
  const key = attKey(date, start, subject);
  if (marks[key] === value) delete marks[key];
  else marks[key] = value;
  data.marks = { ...data.marks, [cls]: marks };
  attWrite(data);
  return marks[key] || "";
}

// ---------- الحساب ----------
// المسموح = محاضرات المادة في الأسبوع × أسابيع الترم × النسبة
function attStats(schedule, data = attRead()) {
  const marks = attMarks(data, schedule);
  const rows = new Map();
  const row = (subject) => {
    if (!rows.has(subject)) rows.set(subject, { subject, weekly: 0, present: 0, absent: 0 });
    return rows.get(subject);
  };
  schedule.slots.forEach((slot) => { row(slot.subject).weekly += 1; });
  Object.entries(marks).forEach(([key, value]) => {
    const subject = key.split("|").slice(2).join("|");
    if (!subject) return;
    if (value === "a") row(subject).absent += 1;
    else if (value === "p") row(subject).present += 1;
  });
  const order = { danger: 0, warn: 1, ok: 2, "": 3 };
  return [...rows.values()]
    .filter((item) => item.weekly || item.absent || item.present)
    .map((item) => {
      const allowed = item.weekly ? Math.floor((item.weekly * data.weeks * data.limit) / 100) : null;
      const left = allowed === null ? null : allowed - item.absent;
      const tone = left === null ? "" : left <= 0 ? "danger" : left <= 2 ? "warn" : "ok";
      return { ...item, allowed, left, tone };
    })
    .sort((a, b) => order[a.tone] - order[b.tone] || (a.left ?? 99) - (b.left ?? 99) || a.subject.localeCompare(b.subject, "ar"));
}
// «غياب واحد»، «غيابين»، «5 غيابات»، «12 غياب»
function attCount(n) {
  if (n === 1) return "غياب واحد";
  if (n === 2) return "غيابين";
  return n >= 3 && n <= 10 ? `${n} غيابات` : `${n} غياب`;
}
function attStatus(item) {
  if (item.left === null) return "مش في جدولك دلوقتي";
  if (item.left < 0) {
    const over = item.left * -1;
    return over === 1 ? "عدّيت الحد بغياب" : over === 2 ? "عدّيت الحد بغيابين" : `عدّيت الحد بـ ${attCount(over)}`;
  }
  if (item.left === 0) return "وصلت للحد";
  return `فاضلك ${attCount(item.left)}`;
}
function attWarning(item) {
  const name = readable(item.subject);
  if (item.left < 0) return `عدّيت حد الغياب في ${name}. كلّم شؤون الطلبة تعرف موقفك.`;
  if (item.left === 0) return `وصلت لحد الغياب في ${name}. أي غياب تاني ممكن يحرمك من الامتحان.`;
  return `خلي بالك: ${attStatus(item)} في ${name}.`;
}

// ---------- الأيام ----------
function attDays(now = new Date()) {
  const days = [];
  for (let back = 0; back < ATT_DAYS_BACK; back += 1) {
    const date = shiftCairo(now, -back, 12 * 60);
    const day = jsDay(date);
    if (!day || holidayOn(date)) continue;
    days.push({ key: cairoKey(date), day, date, back });
  }
  return days;
}
function attDayLabel(item) {
  if (item.back === 0) return "النهاردة";
  if (item.back === 1) return "امبارح";
  return `${item.day} ${cairoFields(item.date).day}`;
}
// محاضرات اليوم اللي تتسجّل: النهاردة اللي بدأت بس، واللي اتلغت النهاردة مش بتتحسب
function attSlots(schedule, item, now = new Date()) {
  const slots = slotsOn(schedule, item.day);
  if (item.back !== 0) return slots.map((slot) => ({ slot, open: true }));
  const minute = cairoMinutes(now);
  return slots.filter((slot) => slot.status !== "cancelled").map((slot) => ({ slot, open: slotMinutes(slot.start) <= minute }));
}
function attRow(dateKey, slot, marks, open) {
  const value = marks[attKey(dateKey, slot.start, slot.subject)] || "";
  const attrs = `data-att-date="${esc(dateKey)}" data-att-start="${esc(slot.start)}" data-att-sub="${esc(slot.subject)}"${open ? "" : ' disabled title="المحاضرة لسه ما بدأتش"'}`;
  return `<li class="att-row${value ? ` is-${value}` : ""}" style="--c:${colorOf(slot.subject)}">
    <div class="att-info"><b>${esc(readable(slot.subject))}</b><small>${range(slot.start, slot.end)}${slot.room ? ` · <span dir="ltr">${esc(slot.room)}</span>` : ""}</small></div>
    <div class="att-btns" role="group" aria-label="${esc(readable(slot.subject))}">
      <button type="button" class="att-btn p${value === "p" ? " on" : ""}" data-att="p" aria-pressed="${value === "p"}" ${attrs}>${I("check", 16, 2.2)}<span>حضرت</span></button>
      <button type="button" class="att-btn a${value === "a" ? " on" : ""}" data-att="a" aria-pressed="${value === "a"}" ${attrs}>${I("flag", 16, 2)}<span>غبت</span></button>
    </div>
  </li>`;
}

// ---------- كارت «حضورك النهاردة» في صفحة يومك ----------
function attTodayCard(saved, now) {
  const today = attDays(now)[0];
  const data = attRead();
  const stats = attStats(saved.schedule, data);
  const risky = stats.find((item) => item.tone === "danger" || (item.tone === "warn" && item.absent > 0));
  const list = today && today.back === 0 ? attSlots(saved.schedule, today, now).filter((item) => item.open) : [];
  if (!list.length && !risky) return "";
  const marks = attMarks(data, saved.schedule);
  return `<article class="card side-card att-card">
    <div class="between"><h3>حضورك النهاردة</h3><button type="button" class="ghost sm" data-go="attendance">${I("attend", 16)}<span>الغياب</span></button></div>
    ${list.length ? `<ul class="att-list compact">${list.map((item) => attRow(today.key, item.slot, marks, true)).join("")}</ul>` : ""}
    ${risky ? `<p class="hint ${risky.tone === "danger" ? "bad" : "warn"}">${esc(attWarning(risky))}</p>` : ""}
  </article>`;
}

// ---------- صفحة الغياب ----------
function attSubjectCard(item) {
  const pct = item.allowed ? Math.min(100, Math.round((item.absent / item.allowed) * 100)) : item.absent ? 100 : 0;
  return `<article class="card att-sub ${item.tone}" style="--c:${colorOf(item.subject)}">
    <div class="between"><h3>${esc(readable(item.subject))}</h3><span class="badge ${item.tone || ""}">${esc(attStatus(item))}</span></div>
    <p class="att-count"><b class="num">${item.absent}</b><span>${item.allowed === null ? "غياب" : `غياب من <b class="num">${item.allowed}</b> مسموح`}</span></p>
    <div class="att-bar" role="img" aria-label="${item.absent} غياب${item.allowed === null ? "" : ` من ${item.allowed}`}"><span style="width:${pct}%"></span></div>
    <p class="muted small">${item.present} حضور${item.weekly ? ` · ${item.weekly === 1 ? "محاضرة" : item.weekly === 2 ? "محاضرتين" : `${item.weekly} محاضرات`} في الأسبوع` : ""}</p>
  </article>`;
}
function attendanceView(saved) {
  const now = new Date();
  const data = attRead();
  const marks = attMarks(data, saved.schedule);
  const days = attDays(now).filter((item) => attSlots(saved.schedule, item, now).length);
  if (!days.some((item) => item.key === attUi.day)) attUi.day = days[0]?.key || "";
  const picked = days.find((item) => item.key === attUi.day);
  const rows = picked ? attSlots(saved.schedule, picked, now) : [];
  const pending = (item) => attSlots(saved.schedule, item, now).filter(({ slot, open }) => open && !marks[attKey(item.key, slot.start, slot.subject)]).length;
  const stats = attStats(saved.schedule, data);
  const absent = stats.reduce((sum, item) => sum + item.absent, 0);
  const present = stats.reduce((sum, item) => sum + item.present, 0);
  const risky = stats.filter((item) => item.tone === "danger" && item.absent > 0);
  return `<div class="page att-page">
    ${pageHead({
      kicker: classLine(saved),
      title: "الغياب",
      sub: "سجّل حضرت ولا غبت في كل محاضرة، وجدولي يقولك فاضلك كام غياب في كل مادة قبل الحرمان. التسجيل على جهازك بس.",
    })}
    <div id="att-alerts" class="stack">${risky.map((item) => `<p class="hint bad" role="alert">${esc(attWarning(item))}</p>`).join("")}</div>
    <section class="card att-mark" aria-labelledby="att-mark-title">
      <div class="between"><h2 id="att-mark-title">سجّل محاضرات يوم</h2><span class="badge">${absent} غياب · ${present} حضور</span></div>
      ${days.length ? `<div class="chips" role="group" aria-label="اختار اليوم">${days.map((item) => {
        const left = pending(item);
        return `<button type="button" class="chip${item.key === attUi.day ? " on" : ""}" data-att-day="${esc(item.key)}" aria-pressed="${item.key === attUi.day}">${esc(attDayLabel(item))}${left ? `<i class="att-dot" aria-label="${left} مش متسجلة"></i>` : ""}</button>`;
      }).join("")}</div>` : ""}
      ${rows.length ? `<ul class="att-list">${rows.map(({ slot, open }) => attRow(picked.key, slot, marks, open)).join("")}</ul>` : `<p class="muted">مفيش محاضرات في آخر أسبوعين تتسجّل.</p>`}
    </section>
    <section id="att-subjects" aria-labelledby="att-subjects-title" class="stack">
      <div class="between sec-head"><h2 id="att-subjects-title">المواد</h2><span class="muted small">الحد: ${data.limit}% من ${data.weeks} أسبوع</span></div>
      ${stats.length ? `<div class="card-grid att-grid">${stats.map(attSubjectCard).join("")}</div>` : `<p class="muted">جدول الفصل لسه فاضي.</p>`}
    </section>
    <details class="card att-settings"${attUi.settings ? " open" : ""}>
      <summary>إعدادات الحساب</summary>
      <p class="muted small">عدد الغيابات المسموحة في كل مادة = محاضراتها في الأسبوع × أسابيع الترم × النسبة. النسبة بتختلف من كلية لكلية، فاتأكد منها من شؤون الطلبة.</p>
      <div class="row">
        <label class="field"><span class="kicker">أسابيع الترم</span><input class="input" id="att-weeks" type="number" inputmode="numeric" min="1" max="30" value="${data.weeks}" /></label>
        <label class="field"><span class="kicker">نسبة الحرمان</span><select class="input" id="att-limit">${ATT_LIMITS.map((limit) => `<option value="${limit}"${limit === data.limit ? " selected" : ""}>${limit}%</option>`).join("")}</select></label>
      </div>
      <button type="button" class="ghost sm danger" id="att-reset">امسح سجل الغياب</button>
    </details>
  </div>`;
}

// ---------- الضغطات ----------
// الرسم بيبدّل الزرار بزرار جديد، فبنرجّع التركيز لنفس مكانه عشان اللي بيستخدم الكيبورد ما يتوهش
function attRedraw(had, selector) {
  render(true);
  if (had) document.querySelector(selector)?.focus({ preventScroll: true });
}
// تغيير الإعدادات بيحدّث كروت المواد والتحذيرات بس، والإعدادات تفضل مفتوحة زي ما هي
function attRefresh() {
  const saved = current();
  const page = document.querySelector(".att-page");
  if (!saved || !page) return;
  const fresh = document.createElement("div");
  fresh.innerHTML = attendanceView(saved);
  ["#att-alerts", "#att-subjects"].forEach((selector) => {
    const next = fresh.querySelector(selector);
    if (next) page.querySelector(selector)?.replaceWith(next);
  });
}
document.body.addEventListener("click", async (event) => {
  const mark = event.target.closest("[data-att]");
  if (mark) {
    const saved = current();
    if (!saved || mark.disabled) return;
    const { attDate, attStart, attSub } = mark.dataset;
    const value = attSet(saved.schedule, attDate, attStart, attSub, mark.dataset.att);
    attRedraw(document.activeElement === mark, `[data-att="${mark.dataset.att}"][data-att-date="${CSS.escape(attDate)}"][data-att-start="${CSS.escape(attStart)}"][data-att-sub="${CSS.escape(attSub)}"]`);
    if (value === "a") {
      const item = attStats(saved.schedule).find((row) => row.subject === attSub);
      if (item && item.left !== null && item.left <= 2) UI.toast(attWarning(item), item.left <= 0 ? "error" : "warn", { id: "att", duration: 5000 });
    }
    return;
  }
  const chip = event.target.closest("[data-att-day]");
  if (chip) {
    attUi.day = chip.dataset.attDay;
    attRedraw(document.activeElement === chip, `[data-att-day="${CSS.escape(attUi.day)}"]`);
    return;
  }
  if (event.target.closest("#att-reset")) {
    const saved = current();
    if (!saved) return;
    const sure = await UI.confirm({
      title: "تمسح سجل الغياب؟",
      text: `كل الحضور والغياب اللي سجّلته لفصل ${saved.schedule.classNumber} على الجهاز ده هيتمسح.`,
      confirmLabel: "نعم، امسح",
      danger: true,
    });
    if (!sure) return;
    const data = attRead();
    const marks = { ...data.marks };
    delete marks[attClassKey(saved.schedule)];
    attWrite({ ...data, marks });
    render(true);
    UI.toast("سجل الغياب اتمسح", "info");
  }
});
document.body.addEventListener("change", (event) => {
  if (event.target.id !== "att-weeks" && event.target.id !== "att-limit") return;
  const data = attRead();
  if (event.target.id === "att-weeks") {
    data.weeks = attWeeks(event.target.value);
    event.target.value = data.weeks;
  } else {
    data.limit = attLimit(event.target.value);
  }
  attWrite(data);
  attRefresh();
});
// «toggle» مش بيطلع لفوق، فبنسمعه في مرحلة الالتقاط
document.addEventListener("toggle", (event) => {
  if (event.target.classList?.contains("att-settings")) attUi.settings = event.target.open;
}, true);
