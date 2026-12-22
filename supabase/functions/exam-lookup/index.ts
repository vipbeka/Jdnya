// جدولي — جدول امتحانات الأكاديمية بكود الطالب.
// بتبعت الكود لموقع جداول الأكاديمية من السيرفر (عشان CORS)، وبتحوّل صفحة الـ HTML لصفوف منظمة.
// مفيش أي كتابة في قاعدة البيانات، والكود نفسه عمره ما بيتسجل في الـ logs ولا بيرجع في الرد.

const SOURCE = "https://tables.fahadalsheref.com/student";
const TIMEOUT_MS = 15000; // لكل طلب
const BUDGET_MS = 33000; // للبحث كله (التطبيق بيستنى 40 ثانية)
const ALLOWED = new Set([
  "https://jadwali-eg.web.app",
  "https://jadwali-eg.firebaseapp.com",
  "http://127.0.0.1:8080",
  "http://localhost:8080",
]);

type Exam = { date: string; day: string; subject: string; subjectCode: string; hall: string; seat: string; period: string; committee: string };
type Field = keyof Exam;

function cors(origin: string) {
  return {
    "Access-Control-Allow-Origin": ALLOWED.has(origin) ? origin : "https://jadwali-eg.web.app",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}
function reply(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers });
}

// ---------- قراءة الـ HTML ----------
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}
function cellText(html: string) {
  return decode(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[​-‏‪-‮⁦-⁩]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
// كل جدول = صفوف، وكل صف = خانات نصية. الخانة اللي عليها colspan بتتكرر عشان الأعمدة تفضل مترصّة.
function tablesOf(html: string) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ");
  const tables: string[][][] = [];
  for (const table of clean.match(/<table\b[\s\S]*?<\/table>/gi) || []) {
    const rows: string[][] = [];
    for (const row of table.match(/<tr\b[\s\S]*?<\/tr>/gi) || []) {
      const cells: string[] = [];
      for (const cell of row.matchAll(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/t[hd]>/gi)) {
        const span = Math.min(12, Math.max(1, Number((cell[2].match(/colspan\s*=\s*["']?(\d+)/i) || [])[1]) || 1));
        const text = cellText(cell[3]);
        for (let i = 0; i < span; i += 1) cells.push(text);
      }
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

// ---------- ربط العناوين بالحقول ----------
function norm(text: string) {
  return text
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[:：*#()\-_/\\.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
// الترتيب مهم: «كود المادة» لازم يتفحص قبل «المادة»، و«رقم اللجنة» قبل أي حاجة فيها «رقم».
const HEADERS: Array<[Field, RegExp]> = [
  ["subjectCode", /(كود|رمز|رقم) (الماده|المقرر)|course code|subject code|^code$|^الكود$/],
  ["committee", /لجنه|committee/],
  ["seat", /جلوس|كرسي|مقعد|seat/],
  ["date", /تاريخ|date/],
  ["day", /^(ال)?يوم( الامتحان)?$|^day$|اليوم$/],
  ["subject", /ماده|مقرر|subject|course/],
  ["hall", /قاعه|مدرج|المكان|مكان الامتحان|hall|room|location|venue/],
  ["period", /فتره|الوقت|الموعد|الميعاد|التوقيت|period|time|shift/],
];
function headerField(text: string): Field | "" {
  const key = norm(text);
  if (!key || key.length > 40) return "";
  for (const [field, pattern] of HEADERS) if (pattern.test(key)) return field;
  return "";
}
function headerRow(rows: string[][]) {
  for (let index = 0; index < Math.min(rows.length, 6); index += 1) {
    const fields = rows[index].map(headerField);
    const distinct = new Set(fields.filter(Boolean));
    // جدول امتحانات = فيه مادة، وفيه تاريخ أو يوم، وتلات أعمدة معروفة على الأقل
    if (distinct.size >= 3 && distinct.has("subject") && (distinct.has("date") || distinct.has("day"))) return { index, fields };
  }
  return null;
}
const DAY_WORDS = /^(السبت|الاحد|الأحد|الاثنين|الإثنين|الثلاثاء|الاربعاء|الأربعاء|الخميس|الجمعه|الجمعة|saturday|sunday|monday|tuesday|wednesday|thursday|friday)$/i;

function emptyExam(): Exam {
  return { date: "", day: "", subject: "", subjectCode: "", hall: "", seat: "", period: "", committee: "" };
}
// صف مكتمل = فيه مادة، وتاريخ (فيه أرقام) أو يوم معروف. أي حاجة تانية بتتساب بدل ما نخترع.
function finish(exam: Exam): Exam | null {
  if (exam.date && !/\d/.test(exam.date)) exam.date = "";
  if (exam.day && !DAY_WORDS.test(norm(exam.day)) && !DAY_WORDS.test(exam.day)) exam.day = "";
  if (!exam.subject || (!exam.date && !exam.day)) return null;
  return exam;
}
// (أ) جدول عادي: صف عناوين وتحته صف لكل امتحان
function fromHorizontal(rows: string[][]) {
  const header = headerRow(rows);
  if (!header) return null;
  const exams: Exam[] = [];
  for (const row of rows.slice(header.index + 1)) {
    if (row.map(headerField).filter(Boolean).length >= 3) continue; // عنوان متكرر
    // صف ملاحظة واخد عرض الجدول كله (colspan) أو صف فاضي تقريبًا: مش صف امتحان
    if (new Set(row.filter(Boolean)).size < 3) continue;
    const exam = emptyExam();
    header.fields.forEach((field, column) => {
      const value = (row[column] || "").slice(0, 120);
      if (field && value && !exam[field]) exam[field] = value;
    });
    const done = finish(exam);
    if (done) exams.push(done);
  }
  return exams;
}
// (ب) جدول بالطول: أول خانة في كل صف عنوان والباقي قيم (عمود لكل امتحان)
function fromVertical(rows: string[][]) {
  const labelled = rows.map((row) => ({ field: headerField(row[0] || ""), values: row.slice(1) })).filter((item) => item.field);
  const fields = new Set(labelled.map((item) => item.field));
  if (labelled.length < 3 || !fields.has("subject") || !(fields.has("date") || fields.has("day"))) return null;
  const width = Math.max(...labelled.map((item) => item.values.length));
  const exams: Exam[] = [];
  for (let column = 0; column < width; column += 1) {
    const exam = emptyExam();
    labelled.forEach(({ field, values }) => {
      const value = (values[column] || "").slice(0, 120);
      if (field && value && !exam[field as Field]) exam[field as Field] = value;
    });
    const done = finish(exam);
    if (done) exams.push(done);
  }
  return exams;
}
// (ج) من غير جداول (كروت أو قوائم): سطور «العنوان: القيمة» أو العنوان في سطر والقيمة في اللي بعده
function textLines(html: string) {
  return decode(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?(div|p|li|ul|ol|tr|table|tbody|thead|section|article|h[1-6]|dt|dd|dl|td|th|label|form|header|main|span|strong|b|small|em|i|a|button|time|aside)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[​-‏‪-‮⁦-⁩]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}
function fromText(html: string) {
  const lines = textLines(html);
  const exams: Exam[] = [];
  let current = emptyExam();
  let seen = 0;
  const flush = () => {
    const done = finish(current);
    if (done) exams.push(done);
    current = emptyExam();
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const pair = line.match(/^([^:：]{2,30})[:：]\s*(.+)$/);
    let field = pair ? headerField(pair[1]) : "";
    let value = pair ? pair[2] : "";
    if (!field && line.length <= 30) {
      field = headerField(line);
      const next = lines[index + 1] || "";
      // السطر اللي بعده قيمة لو مش عنوان، أو لو فيه أرقام (زي «مدرج 3»)
      if (field && next && (!headerField(next) || /\d/.test(next))) { value = next; index += 1; } else field = "";
    }
    if (!field || !value) continue;
    seen += 1;
    // بداية امتحان جديد لما الحقل يتكرر
    if (current[field as Field]) flush();
    current[field as Field] = value.slice(0, 120);
  }
  flush();
  return seen >= 3 ? exams : null;
}
// (د) كروت موقع جداول الأكاديمية: كل امتحان كارت فيه اليوم والتاريخ، والمادة وكودها، والفترة،
// و«القاعة» و«رقم الكرسي» و«لجنة». مفيش عناوين للمادة والتاريخ، فبنمسك كل كارت من سطر التاريخ.
const DATE_LINE = /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$|^\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2}$/;
const EN_DAYS: Record<string, string> = { saturday: "السبت", sunday: "الأحد", monday: "الإثنين", tuesday: "الثلاثاء", wednesday: "الأربعاء", thursday: "الخميس", friday: "الجمعة" };
function dayName(line: string) {
  const text = line.trim();
  if (EN_DAYS[text.toLowerCase()]) return EN_DAYS[text.toLowerCase()];
  return DAY_WORDS.test(norm(text)) || DAY_WORDS.test(text) ? text : "";
}
const TIME_RANGE = /\d{1,2}:\d{2}\s*[–—-]\s*\d{1,2}:\d{2}/;
function fromCards(html: string) {
  const lines = textLines(html);
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (!DATE_LINE.test(line)) return;
    // اليوم بييجي قبل التاريخ أو بعده على طول
    starts.push(index > 0 && dayName(lines[index - 1]) ? index - 1 : index);
  });
  const exams: Exam[] = [];
  starts.forEach((start, n) => {
    const end = n + 1 < starts.length ? starts[n + 1] : Math.min(lines.length, start + 25);
    const block = lines.slice(start, end);
    const exam = emptyExam();
    const used = new Set<number>();
    const isLabel = (line: string) => /^(القاع[ةه]|رقم الكرسي|الكرسي|رقم الجلوس|hall|seat( no\.?)?|room)$/i.test(line.trim());
    block.forEach((line, i) => {
      if (!exam.date && DATE_LINE.test(line)) { exam.date = line; used.add(i); return; }
      if (!exam.day && dayName(line)) { exam.day = dayName(line); used.add(i); return; }
      const next = block[i + 1] || "";
      if (/^(القاع[ةه]|hall|room)$/i.test(line) && next && !isLabel(next)) { exam.hall = next; used.add(i).add(i + 1); return; }
      if (/^(رقم الكرسي|الكرسي|رقم الجلوس|seat( no\.?)?)$/i.test(line) && next && !isLabel(next)) { exam.seat = next; used.add(i).add(i + 1); return; }
      const committee = line.match(/^(?:لجن[ةه]|committee)\s*[:：]?\s*(\d+)$/i);
      if (committee) { exam.committee = committee[1]; used.add(i); return; }
      if (/^(لجن[ةه]|committee)$/i.test(line) && /^\d+$/.test(next)) { exam.committee = next; used.add(i).add(i + 1); return; }
      if (/فتر[ةه]|period/i.test(line) || (TIME_RANGE.test(line) && line.length < 30)) {
        if (!exam.period) exam.period = TIME_RANGE.test(line) || !TIME_RANGE.test(next) ? line : `${line} ${next}`;
        used.add(i);
        if (!TIME_RANGE.test(line) && TIME_RANGE.test(next)) used.add(i + 1);
      }
    });
    // المادة = أول سطر مش مستخدم فيه حروف وطوله معقول، والكود = سطر قصير بعدها فيه أرقام وشرطة (زي 21-د201)
    block.forEach((line, i) => {
      if (used.has(i)) return;
      if (!exam.subject && /[؀-ۿA-Za-z]{2}/.test(line) && line.length >= 3 && line.length <= 120 && !isLabel(line) && !/^\d+$/.test(line)) {
        exam.subject = line;
        used.add(i);
        const code = block[i + 1] || "";
        if (!used.has(i + 1) && code.length <= 20 && /\d/.test(code) && /[-_]/.test(code)) { exam.subjectCode = code; used.add(i + 1); }
      }
    });
    const done = finish(exam);
    if (done) exams.push(done);
  });
  return exams.length ? exams : null;
}
function examsFrom(html: string) {
  let found = false;
  const exams: Exam[] = [];
  for (const rows of tablesOf(html)) {
    const list = fromHorizontal(rows) ?? fromVertical(rows);
    if (!list) continue;
    found = true;
    exams.push(...list);
  }
  if (!found) {
    const list = fromCards(html);
    if (list) {
      found = true;
      exams.push(...list);
    }
  }
  if (!found) {
    const list = fromText(html);
    if (list && list.length) {
      found = true;
      exams.push(...list);
    }
  }
  return { found, exams: exams.slice(0, 60) };
}

// وصف لشكل الصفحة لما ما نلاقيش الجدول: عناوين وأسماء حقول وعدد العناصر بس، من غير أي بيانات طالب.
function pageShape(page: { status: number; url: string; html: string }) {
  const html = page.html;
  const count = (tag: string) => (html.match(new RegExp(`<${tag}\\b`, "gi")) || []).length;
  const unique = (list: string[], max: number) => [...new Set(list.map((item) => item.slice(0, 40)).filter(Boolean))].slice(0, max);
  const headers = unique([...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((match) => cellText(match[1])), 30);
  const forms = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].slice(0, 4).map((match) => ({
    method: (match[1].match(/method=["']?(\w+)/i) || [])[1] || "",
    action: ((match[1].match(/action=["']([^"']*)/i) || [])[1] || "").replace(/^https?:\/\/[^/]+/i, "").slice(0, 80),
    fields: unique([...match[2].matchAll(/<(?:input|select|textarea)\b[^>]*name=["']([^"']+)/gi)].map((field) => field[1]), 12),
  }));
  const classes = unique(html.match(/class=["']([^"']+)/gi)?.flatMap((item) => item.replace(/^class=["']/i, "").split(/\s+/)) || [], 40);
  const labels = unique(textLines(html).filter((line) => line.length <= 30 && headerField(line.split(/[:：]/)[0])).map((line) => line.split(/[:：]/)[0].trim()), 20);
  let path = "";
  try { path = new URL(page.url).pathname; } catch { path = ""; }
  return {
    status: page.status,
    path,
    bytes: html.length,
    title: cellText((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").slice(0, 60),
    tags: { table: count("table"), tr: count("tr"), th: count("th"), td: count("td"), form: count("form"), input: count("input"), dl: count("dl"), li: count("li"), div: count("div") },
    headers,
    labels,
    forms,
    classes,
    notFoundText: /لا يوجد|غير موجود|غير مسجل|not found|no student|لم يتم/i.test(html),
    jsApp: /wire:|livewire|data-page=|__NEXT_DATA__|axios|fetch\(|\$\.ajax|\$\.post/i.test(html),
  };
}

// ---------- الاتصال بالمصدر ----------
function decodeBody(buffer: ArrayBuffer, type: string) {
  const charset = (type.match(/charset=([\w-]+)/i) || [])[1] || "utf-8";
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}
type Page = { status: number; url: string; html: string };
// الكوكيز بتتشال من رد لرد (جلسة الموقع)، والتحويلات بنمشيها بإيدينا عشان الكوكيز ما تضيعش في السكة
class Jar {
  private items = new Map<string, string>();
  take(headers: Headers) {
    for (const line of headers.getSetCookie?.() || []) {
      const pair = line.split(";")[0];
      const at = pair.indexOf("=");
      if (at > 0) this.items.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
  header() {
    return [...this.items].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}
async function fetchPage(url: string, init: { method: string; body?: string; headers?: Record<string, string> }, jar: Jar, deadline: number): Promise<Page> {
  const left = Math.min(TIMEOUT_MS, deadline - Date.now());
  if (left < 1500) throw new DOMException("budget", "AbortError");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), left);
  try {
    let target = url;
    let method = init.method;
    let body = init.body;
    for (let hop = 0; hop < 6; hop += 1) {
      const cookie = jar.header();
      const response = await fetch(target, {
        method,
        body: method === "POST" ? body : undefined,
        headers: { ...BASE_HEADERS, ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded", Origin: new URL(SOURCE).origin, Referer: SOURCE } : {}), ...(init.headers || {}), ...(cookie ? { Cookie: cookie } : {}) },
        redirect: "manual",
        signal: controller.signal,
      });
      jar.take(response.headers);
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        target = new URL(location, target).href;
        if (response.status !== 307 && response.status !== 308) { method = "GET"; body = undefined; }
        continue;
      }
      const html = decodeBody(await response.arrayBuffer(), response.headers.get("content-type") || "");
      return { status: response.status, url: target, html };
    }
    throw new Error("too many redirects");
  } finally {
    clearTimeout(timer);
  }
}
const BASE_HEADERS: Record<string, string> = {
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "ar,en;q=0.8",
  "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
};
// بيقرا نموذج البحث من صفحة الموقع: رابط الإرسال، الحقول المخفية (زي _token)، واسم خانة الكود
function readForm(page: Page) {
  const forms = [...page.html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];
  for (const form of forms) {
    const inputs = [...form[2].matchAll(/<input\b([^>]*)>/gi)].map((input) => {
      const attr = (name: string) => (input[1].match(new RegExp(`${name}\\s*=\\s*["']([^"']*)`, "i")) || [])[1] ?? "";
      return { name: attr("name"), type: attr("type").toLowerCase() || "text", value: attr("value") };
    }).filter((input) => input.name);
    const visible = inputs.filter((input) => ["text", "number", "tel", "search", ""].includes(input.type));
    if (!visible.length) continue;
    const codeField = visible.find((input) => input.name === "no") || visible.find((input) => /no|code|id|num|seat|student|كود/i.test(input.name)) || visible[0];
    const action = (form[1].match(/action\s*=\s*["']([^"']*)/i) || [])[1] || "";
    const method = ((form[1].match(/method\s*=\s*["']?(\w+)/i) || [])[1] || "GET").toUpperCase();
    return {
      url: new URL(action || page.url, page.url).href,
      method: method === "POST" ? "POST" : "GET",
      hidden: inputs.filter((input) => input.type === "hidden"),
      codeField: codeField.name,
    };
  }
  return null;
}
async function lookupOnce(code: string, deadline: number) {
  // 1) الطريقة الموثّقة: POST بحقل no
  const jar = new Jar();
  const first = await fetchPage(SOURCE, { method: "POST", body: new URLSearchParams({ no: code }).toString() }, jar, deadline);
  const parsed = examsFrom(first.html);
  if (parsed.found || first.status >= 500) return { page: first, parsed, tried: [shapeLite(first)] };
  // 2) لو ما لقيناش الجدول: نفتح صفحة النموذج زي المتصفح وناخد منها الرابط والحقول المخفية والكوكيز ونبعت تاني
  const formPage = await fetchPage(SOURCE, { method: "GET" }, jar, deadline);
  const form = readForm(formPage);
  if (!form) return { page: first, parsed, tried: [shapeLite(first), shapeLite(formPage)] };
  const params = new URLSearchParams();
  form.hidden.forEach((input) => params.set(input.name, input.value));
  params.set(form.codeField, code);
  const second = form.method === "POST"
    ? await fetchPage(form.url, { method: "POST", body: params.toString(), headers: { Referer: formPage.url } }, jar, deadline)
    : await fetchPage(`${form.url}${form.url.includes("?") ? "&" : "?"}${params}`, { method: "GET", headers: { Referer: formPage.url } }, jar, deadline);
  return { page: second, parsed: examsFrom(second.html), tried: [shapeLite(first), shapeLite(second)] };
}
function shapeLite(page: Page) {
  let path = "";
  try { path = new URL(page.url).pathname; } catch { path = ""; }
  return `${page.status} ${path} ${page.html.length}b`;
}
// محاولة واحدة زيادة بس، ولو المشكلة من الشبكة أو السيرفر (مش من الكود)
async function lookup(code: string) {
  let last: unknown = null;
  const deadline = Date.now() + BUDGET_MS;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await lookupOnce(code, deadline);
      if (result.page.status >= 500 && attempt === 0) { last = new Error(`status ${result.page.status}`); continue; }
      return { result, timedOut: false };
    } catch (error) {
      last = error;
    }
  }
  const timedOut = last instanceof DOMException && last.name === "AbortError";
  return { result: null, timedOut };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || "";
  const headers = cors(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply({ ok: false, reason: "method" }, 405, headers);
  if (origin && !ALLOWED.has(origin)) return reply({ ok: false, reason: "forbidden" }, 403, headers);

  let body: { code?: unknown } = {};
  try { body = await req.json(); } catch { body = {}; }
  const code = String(body.code ?? "").trim();
  if (!/^\d{6,12}$/.test(code)) return reply({ ok: false, reason: "bad_code" }, 400, headers);

  const { result, timedOut } = await lookup(code);
  if (!result) {
    // السبب بس، من غير الكود
    console.error("exam-lookup upstream", timedOut ? "timeout" : "network");
    return reply({ ok: false, reason: timedOut ? "timeout" : "upstream" }, timedOut ? 504 : 502, headers);
  }
  if (result.page.status >= 500) {
    console.error("exam-lookup upstream status", result.page.status);
    return reply({ ok: false, reason: "upstream" }, 502, headers);
  }
  const { found, exams } = result.parsed;
  if (!found) {
    // شكل الصفحة (من غير بيانات الطالب ولا الكود) عشان نعرف ليه ما اتقرتش
    const shape = { ...pageShape(result.page), tried: result.tried };
    console.log("exam-lookup not_found", JSON.stringify(shape));
    return reply({ ok: false, reason: "not_found", debug: shape }, 200, headers);
  }
  return reply({ ok: true, exams, fetchedAt: new Date().toISOString() }, 200, headers);
});
