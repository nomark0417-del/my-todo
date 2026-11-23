const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

const KST_OFFSET_MS = 9 * 3600 * 1000;
const KST_DOW_LABELS = ["일", "월", "화", "수", "목", "금", "토"];

const WORKERS_AI_PRIMARY_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const WORKERS_AI_FALLBACK_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const GEMINI_DEFAULT_MODEL = "gemini-3.8-flash";

const QUERY_STOP_WORDS = new Set([
  "오늘", "내일", "모레", "글피", "어제", "이번", "이번주", "다음", "다음주", "지난", "저번",
  "이번달", "다음달", "요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일",
  "일정", "할일", "스케줄", "투두", "메모", "일기", "약속", "업무", "원씽", "목록", "리스트",
  "요약", "브리핑", "정리", "알려줘", "보여줘", "확인", "찾아줘", "검색", "조회", "추천", "분석",
  "뭐야", "뭐지", "있어", "있나", "없어", "남았어", "몇개", "몇건", "몇시", "언제", "어때",
  "시간", "비는", "빈시간", "바쁜", "한가한", "달성률", "완료율", "진행률", "현황", "통계",
  "전부", "모두", "전체", "최근", "요즘", "제일", "가장", "관련", "대해", "해서", "해줘", "주세요"
]);

const TELEGRAM_HELP_TEXT = [
  "📌 MY-TO DO 텔레그램 비서 사용법",
  "",
  "1️⃣ 일정·할 일 빠르게 등록",
  "• 그냥 보내기: 오늘 할 일로 추가 (시간이 있으면 일정으로 등록)",
  "• 날짜 지정: 내일, 모레, 글피, 금요일, 다음주 월요일, 11월 25일, 11/25",
  "• 시간 지정: 오후 3시, 14:30",
  "• 강제 등록: /add <내용> (할 일), /event <내용> (일정)",
  "  예) 내일 오후 3시 치과 예약 / 금요일 보고서 제출",
  "",
  "2️⃣ 자연어 질문 · AI 일정 브리핑",
  "• 편하게 물어보면 앱 DB를 읽어 AI가 요약·답변합니다.",
  "  예) 오늘 일정 요약해줘 / 이번 주 뭐 있어?",
  "  예) 금요일 오후에 비는 시간 있어? / 치과 언제였지?",
  "  예) 이번 달 달성률 어때? / 밀린 할 일 보여줘",
  "• /today : 오늘 할 일·일정 빠른 목록",
  "• /week : 이번 주 요일별 요약",
  "• /month : 이번 달 일정·달성률 요약",
  "• /summary : 오늘+이번 주 종합 브리핑",
  "• /ask <질문> 또는 ?<질문> : 무조건 질문 모드로 AI 답변"
].join("\n");

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS_HEADERS }
  });
}

function randomSecret() {
  const buf = new Uint8Array(18);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function kstDateOffset(days = 0) {
  const now = new Date(Date.now() + KST_OFFSET_MS + days * 86400000);
  const dow = now.getUTCDay();
  return {
    iso: now.toISOString().slice(0, 10),
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    day: now.getUTCDate(),
    dow,
    dowLabel: KST_DOW_LABELS[dow]
  };
}

function todayKstIso() {
  return kstDateOffset(0).iso;
}

function kstNowInfo() {
  const now = new Date(Date.now() + KST_OFFSET_MS);
  const iso = now.toISOString().slice(0, 10);
  const dow = now.getUTCDay();
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  return {
    iso,
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    day: now.getUTCDate(),
    dow,
    dowLabel: KST_DOW_LABELS[dow],
    timeStr: `${hh}:${mm}`,
    monthPrefix: iso.slice(0, 7)
  };
}

function isoWeekdayLabel(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return "";
  return KST_DOW_LABELS[dt.getUTCDay()] || "";
}

function formatDateWithDow(iso) {
  const dow = isoWeekdayLabel(iso);
  return dow ? `${iso}(${dow})` : iso;
}

function getWeekBoundsKst(weekOffset = 0) {
  const todayInfo = kstDateOffset(0);
  const diffToMon = (todayInfo.dow + 6) % 7;
  const monOffset = -diffToMon + weekOffset * 7;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const info = kstDateOffset(monOffset + i);
    days.push({ iso: info.iso, dowLabel: info.dowLabel });
  }
  return {
    start: days[0].iso,
    end: days[6].iso,
    days
  };
}

function getMonthBoundsKst(year, month) {
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`
  };
}

function resolveTaskKind(t) {
  if (!t || typeof t !== "object") return "todo";
  if (t.kind === "event" || t.isEvent || t.listId === "list_gcal" || String(t.id || "").startsWith("gcal_")) {
    return "event";
  }
  if (t.kind === "note") return "note";
  return "todo";
}

function normalizeTaskRange(t) {
  if (!t || typeof t !== "object") return { start: "", end: "" };
  const s = typeof t.startDate === "string" ? t.startDate.trim() : "";
  const e = typeof t.dueDate === "string" ? t.dueDate.trim() : "";
  if (s && e) {
    return s <= e ? { start: s, end: e } : { start: e, end: s };
  }
  const single = e || s;
  return single ? { start: single, end: single } : { start: "", end: "" };
}

function taskCoversDate(t, iso) {
  const range = normalizeTaskRange(t);
  if (!range.start) return false;
  return iso >= range.start && iso <= range.end;
}

function taskOverlapsRange(t, startIso, endIso) {
  const range = normalizeTaskRange(t);
  if (!range.start) return false;
  return range.end >= startIso && range.start <= endIso;
}

function splitTelegramText(text, maxLen = 4000, maxChunks = 3) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  if (raw.length <= maxLen) return [raw];

  const chunks = [];
  let rest = raw;
  while (rest.length > 0 && chunks.length < maxChunks) {
    if (rest.length <= maxLen) {
      chunks.push(rest);
      rest = "";
      break;
    }

    if (chunks.length === maxChunks - 1) {
      const suffix = "\n... (내용이 길어 일부 생략됨)";
      const cutLimit = Math.max(100, maxLen - suffix.length);
      let cut = rest.lastIndexOf("\n", cutLimit);
      if (cut < Math.floor(cutLimit * 0.5)) cut = cutLimit;
      chunks.push(rest.slice(0, cut).trimEnd() + suffix);
      rest = "";
      break;
    }

    let cut = rest.lastIndexOf("\n", maxLen);
    if (cut < Math.floor(maxLen * 0.5)) {
      cut = rest.lastIndexOf(" ", maxLen);
    }
    if (cut < Math.floor(maxLen * 0.5)) {
      cut = maxLen;
    }
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return chunks;
}

function parseTelegramTaskInput(rawText) {
  let text = String(rawText || "").trim();
  let forceEvent = false;
  if (/^\/event\s+/i.test(text)) {
    forceEvent = true;
    text = text.replace(/^\/event\s+/i, "").trim();
  } else if (/^\/add\s+/i.test(text)) {
    text = text.replace(/^\/add\s+/i, "").trim();
  }

  const todayInfo = kstDateOffset(0);
  let targetDate = todayInfo.iso;
  let isToday = true;
  let dueTime = "";

  // 1. Explicit YYYY-MM-DD, MM/DD, M월 D일
  let m;
  if ((m = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) {
    targetDate = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    isToday = targetDate === todayInfo.iso;
    text = text.replace(m[0], " ");
  } else if ((m = text.match(/(?:^|\s)(\d{1,2})월\s*(\d{1,2})일(?:\s|$)/))) {
    const mo = parseInt(m[1], 10);
    const da = parseInt(m[2], 10);
    let yr = todayInfo.year;
    const cand = `${yr}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
    if (cand < todayInfo.iso) yr += 1;
    targetDate = `${yr}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
    isToday = targetDate === todayInfo.iso;
    text = text.replace(m[0], " ");
  } else if ((m = text.match(/(?:^|\s)(\d{1,2})[\/.](\d{1,2})(?:\s|$)/))) {
    const mo = parseInt(m[1], 10);
    const da = parseInt(m[2], 10);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      let yr = todayInfo.year;
      const cand = `${yr}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
      if (cand < todayInfo.iso) yr += 1;
      targetDate = `${yr}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}`;
      isToday = targetDate === todayInfo.iso;
      text = text.replace(m[0], " ");
    }
  } else if ((m = text.match(/(?:^|\s)(오늘|내일|모레|글피)(?:\s|$)/))) {
    const offsetMap = { "오늘": 0, "내일": 1, "모레": 2, "글피": 3 };
    const off = offsetMap[m[1]] || 0;
    targetDate = kstDateOffset(off).iso;
    isToday = off === 0;
    text = text.replace(m[0], " ");
  } else if ((m = text.match(/(?:^|\s)(?:(이번\s*주|다음\s*주)\s*)?(일|월|화|수|목|금|토)요일(?:\s|$)/))) {
    const dowMap = { "일": 0, "월": 1, "화": 2, "수": 3, "목": 4, "금": 5, "토": 6 };
    const targetDow = dowMap[m[2]];
    let diff = (targetDow - todayInfo.dow + 7) % 7;
    if (m[1] && m[1].replace(/\s+/g, "") === "다음주") {
      diff = (targetDow - todayInfo.dow + 7) % 7;
      if (diff === 0) diff = 7;
      else if (todayInfo.dow <= targetDow) diff += 7;
    } else if (diff === 0) {
      diff = 7;
    }
    targetDate = kstDateOffset(diff).iso;
    isToday = diff === 0;
    text = text.replace(m[0], " ");
  }

  // 2. Time parsing (14:30, 오후 3시 20분, 오전 9시, 15시)
  if ((m = text.match(/(?:^|\s)(\d{1,2}):(\d{2})(?:\s|$)/))) {
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      dueTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      text = text.replace(m[0], " ");
    }
  } else if ((m = text.match(/(?:^|\s)(오전|오후)?\s*(\d{1,2})시(?:\s*(\d{1,2})분)?(?:\s|$)/))) {
    let hh = parseInt(m[2], 10);
    const mm = m[3] ? parseInt(m[3], 10) : 0;
    if (m[1] === "오후" && hh < 12) hh += 12;
    if (m[1] === "오전" && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      dueTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      text = text.replace(m[0], " ");
    }
  }

  const title = text.replace(/\s+/g, " ").trim().slice(0, 120) || String(rawText || "").trim().slice(0, 120);
  const kind = (forceEvent || Boolean(dueTime)) ? "event" : "todo";
  return { title, kind, targetDate, isToday, dueTime };
}

function isLikelyQuery(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return false;

  if (/^[?？]/.test(text) || /[?？]\s*$/.test(text)) return true;

  if (/(요약|브리핑|정리|알려|보여|확인|찾아|검색|조회|체크|추천|분석|비교|설명|말해|읽어)\s*(해\s*)?(줘|줘요|주세요|줄래|줄래요|주실래요|볼까|봐\s*줘|봐주세요)/.test(text)) {
    return true;
  }

  if (/(일정|할\s*일|스케줄|투두|메모|일기|원씽|약속|업무)\s*(요약|브리핑|목록|리스트|현황|통계|달성률|완료율|진행률|조회|확인|검색)/.test(text)) {
    return true;
  }

  if (/(뭐야|뭐예요|뭔가요|뭐\s*있어|뭐\s*있나|뭐\s*있지|뭐\s*남았|뭐\s*해야(?:\s*(?:해|돼|할까|하나))?|몇\s*개(?:야|지)?|몇\s*건(?:이야|이지)?|몇\s*시(?:야|지|에\s*있어)?|언제(?:야|지|였지|였어|였나|였나요|인가|인가요|인지)|어때|어때요|어떠|있어|있나|있나요|있을까|있을까요|있지|있었나|있었어|없어|없나|남았어|남았나|남았지|끝났어|끝났나|얼마나|비어\s*있|비는\s*시간|빈\s*시간|가능해|가능할까|괜찮을까|할까|할까요|일까|일까요|인가|인가요|인지|궁금해|궁금해요|궁금합니다)\s*[.!?~요]*$/.test(text)) {
    return true;
  }

  if (/(바쁜\s*날|한가한\s*날|빈\s*시간|비는\s*시간|달성률|완료율|진행률|브리핑)/.test(text)) {
    return true;
  }

  return false;
}

function classifyTelegramIntent(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return { type: "register" };

  const cmdMatch = text.match(/^\/([^\s@]+)(?:@[^\s]+)?(?:\s+([\s\S]+))?$/);
  if (cmdMatch) {
    const cmd = cmdMatch[1].toLowerCase();
    const trailing = (cmdMatch[2] || "").trim();

    if (cmd === "start" || cmd === "help") return { type: "help" };
    if (cmd === "today") return { type: "today" };
    if (cmd === "add" || cmd === "event") return { type: "register" };
    if (cmd === "week") {
      return { type: "ask", question: trailing || "이번 주 일정과 할 일을 요일별로 깔끔하게 요약해줘." };
    }
    if (cmd === "month") {
      return { type: "ask", question: trailing || "이번 달 주요 일정과 할 일 현황, 달성률을 요약해줘." };
    }
    if (cmd === "summary" || cmd === "요약") {
      return { type: "ask", question: trailing || "오늘과 이번 주 핵심 일정, 밀린 할 일, 원씽을 한눈에 브리핑해줘." };
    }
    if (cmd === "ask" || cmd === "ai" || cmd === "q" || cmd === "검색") {
      return trailing ? { type: "ask", question: trailing } : { type: "ask_empty" };
    }
  }

  if (/^[?？]/.test(text)) {
    const stripped = text.replace(/^[?？\s]+/, "").trim();
    return stripped ? { type: "ask", question: stripped } : { type: "ask_empty" };
  }

  if (isLikelyQuery(text)) {
    return { type: "ask", question: text };
  }

  return { type: "register" };
}

function extractQueryKeywords(question) {
  const tokens = String(question || "")
    .toLowerCase()
    .replace(/[^\w가-힣\s-]/g, " ")
    .split(/\s+/)
    .map((tok) => tok.trim())
    .filter(Boolean);

  const keywords = new Set();
  for (const tok of tokens) {
    const stripped = tok.length >= 3
      ? tok.replace(/(?:에서|으로|부터|까지|한테|에게|이랑|이나|은|는|이|가|을|를|의|에|와|과|로|도|만|랑)$/, "")
      : tok;
    for (const cand of [tok, stripped]) {
      if (cand.length >= 2 && !QUERY_STOP_WORDS.has(cand)) {
        keywords.add(cand);
      }
    }
  }
  return Array.from(keywords);
}

function taskMatchesKeywords(t, keywords) {
  if (!keywords.length) return false;
  const tagText = Array.isArray(t.tags) ? t.tags.join(" ") : "";
  const subText = Array.isArray(t.subtasks) ? t.subtasks.map((s) => s?.title || "").join(" ") : "";
  const haystack = `${t.title || ""} ${t.note || ""} ${tagText} ${subText}`.toLowerCase();
  return keywords.some((kw) => haystack.includes(kw));
}

function sanitizePlainSnippet(raw, maxLen) {
  const cleaned = String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function formatTaskLine(t, listNameMap, oneThingTaskMap) {
  const kind = resolveTaskKind(t);
  const kindLabel = kind === "event" ? "일정" : (kind === "note" ? "메모" : "할일");
  const statusLabel = kind === "note" ? "기록" : (t.done ? "완료" : "진행중");
  const range = normalizeTaskRange(t);

  let datePart = "(날짜미지정)";
  if (range.start) {
    datePart = range.start === range.end
      ? formatDateWithDow(range.start)
      : `${formatDateWithDow(range.start)}~${formatDateWithDow(range.end)}`;
  }

  let timePart = "";
  if (t.dueTime && t.endTime) timePart = ` ${t.dueTime}~${t.endTime}`;
  else if (t.dueTime) timePart = ` ${t.dueTime}`;
  else if (kind === "event" && range.start) timePart = " (종일)";

  const flags = [];
  if (t.myDay) flags.push("오늘");
  if (t.starred) flags.push("★중요");
  if (t.ddayPin) flags.push("D-Day");
  if (t.repeat && t.repeat !== "none") flags.push(`반복:${t.repeat}`);
  const otLabels = oneThingTaskMap.get(t.id);
  if (otLabels && otLabels.length) flags.push(`원씽:${otLabels.join("/")}`);
  const listName = listNameMap.get(t.listId);
  if (listName) flags.push(`목록:${listName}`);
  if (Array.isArray(t.tags) && t.tags.length) {
    flags.push(t.tags.slice(0, 4).map((tag) => `#${String(tag).replace(/^#/, "")}`).join(" "));
  }
  if (Array.isArray(t.subtasks) && t.subtasks.length) {
    const doneSub = t.subtasks.filter((s) => s && s.done).length;
    flags.push(`하위:${doneSub}/${t.subtasks.length}`);
  }

  const noteSnippet = sanitizePlainSnippet(t.note, kind === "note" ? 140 : 120);
  const flagStr = flags.length ? ` [${flags.join(" | ")}]` : "";
  const noteStr = noteSnippet ? ` | 메모: ${noteSnippet}` : "";
  return `- [${kindLabel}|${statusLabel}] ${datePart}${timePart} | ${String(t.title || "제목 없음").trim()}${flagStr}${noteStr}`;
}

function computeScopeStats(tasks, predicate) {
  let pending = 0;
  let done = 0;
  for (const t of tasks) {
    if (!predicate(t)) continue;
    if (t.done) done += 1;
    else pending += 1;
  }
  const total = pending + done;
  const rate = total > 0 ? Math.round((done / total) * 100) : 0;
  return { pending, done, total, rate };
}

function buildAiScheduleContext(state, question) {
  const nowInfo = kstNowInfo();
  const today = nowInfo.iso;
  const tomorrow = kstDateOffset(1).iso;
  const dayAfter = kstDateOffset(2).iso;
  const threeDays = kstDateOffset(3).iso;
  const thisWeek = getWeekBoundsKst(0);
  const nextWeek = getWeekBoundsKst(1);
  const monthBounds = getMonthBoundsKst(nowInfo.year, nowInfo.month);
  const horizonEnd = kstDateOffset(35).iso;
  const recentDoneStart = kstDateOffset(-30).iso;

  const listNameMap = new Map();
  for (const l of (state?.lists || [])) {
    if (l && l.id) listNameMap.set(l.id, String(l.name || "").trim());
  }

  const oneThingTaskMap = new Map();
  const oneThingSummary = [];
  const horizonLabels = [
    ["day", "오늘의 원씽"],
    ["week", "이주의 원씽"],
    ["month", "이달의 원씽"]
  ];
  const oneThings = state?.oneThings && typeof state.oneThings === "object" ? state.oneThings : {};
  for (const [hz, label] of horizonLabels) {
    const ot = oneThings[hz];
    if (!ot || !ot.title) continue;
    oneThingSummary.push(`${label}: ${ot.title} (${ot.done ? "완료" : "진행중"})`);
    if (ot.taskId) {
      const arr = oneThingTaskMap.get(ot.taskId) || [];
      arr.push(label);
      oneThingTaskMap.set(ot.taskId, arr);
    }
  }

  const allTasks = Array.isArray(state?.tasks) ? state.tasks : [];
  const activeItems = allTasks.filter((t) => resolveTaskKind(t) !== "note");
  const noteItems = allTasks.filter((t) => resolveTaskKind(t) === "note");

  const todayStats = computeScopeStats(activeItems, (t) => Boolean(t.myDay) || taskCoversDate(t, today));
  const weekStats = computeScopeStats(activeItems, (t) => {
    const r = normalizeTaskRange(t);
    return taskOverlapsRange(t, thisWeek.start, thisWeek.end) || (!r.start && Boolean(t.myDay));
  });
  const monthStats = computeScopeStats(activeItems, (t) => {
    const r = normalizeTaskRange(t);
    return taskOverlapsRange(t, monthBounds.start, monthBounds.end) || (!r.start && Boolean(t.myDay));
  });

  const overdueTodos = activeItems.filter((t) => {
    if (t.done || resolveTaskKind(t) !== "todo") return false;
    const r = normalizeTaskRange(t);
    return Boolean(r.end) && r.end < today;
  });
  const starredPendingCount = activeItems.filter((t) => !t.done && t.starred).length;
  const ddayPinned = activeItems
    .filter((t) => !t.done && t.ddayPin)
    .slice(0, 10)
    .map((t) => {
      const r = normalizeTaskRange(t);
      return `${t.title}(${r.end || r.start || "날짜없음"})`;
    });

  const headerLines = [
    `[기준 시각 (KST)] ${nowInfo.iso}(${nowInfo.dowLabel}) ${nowInfo.timeStr}`,
    `[날짜 앵커] 오늘=${formatDateWithDow(today)}, 내일=${formatDateWithDow(tomorrow)}, 모레=${formatDateWithDow(dayAfter)}, 글피=${formatDateWithDow(threeDays)}, 이번달=${nowInfo.monthPrefix}`,
    `[이번 주] ${thisWeek.days.map((d) => `${d.iso}(${d.dowLabel})`).join(", ")}`,
    `[다음 주] ${nextWeek.days.map((d) => `${d.iso}(${d.dowLabel})`).join(", ")}`,
    `[요약 통계] 오늘: 남은 ${todayStats.pending}건 / 완료 ${todayStats.done}건 (달성률 ${todayStats.rate}%) | 이번주: 남은 ${weekStats.pending}건 / 완료 ${weekStats.done}건 (달성률 ${weekStats.rate}%) | 이번달: 남은 ${monthStats.pending}건 / 완료 ${monthStats.done}건 (달성률 ${monthStats.rate}%)`,
    `[추가 지표] 기한 지난 미완료 할 일: ${overdueTodos.length}건 | 중요(★) 미완료: ${starredPendingCount}건`
  ];
  if (ddayPinned.length) headerLines.push(`[D-Day 고정] ${ddayPinned.join(", ")}`);
  if (oneThingSummary.length) headerLines.push(`[단 하나(원씽)] ${oneThingSummary.join(" | ")}`);

  const keywords = extractQueryKeywords(question);

  // Rank pending tasks so query matches, overdue, and upcoming items always fit inside token budget
  const pendingItems = activeItems.filter((t) => !t.done);
  const scoredPending = pendingItems.map((t, idx) => {
    const r = normalizeTaskRange(t);
    const kwMatch = taskMatchesKeywords(t, keywords);
    const inHorizon = r.start && r.end >= recentDoneStart && r.start <= horizonEnd;
    const inMonth = taskOverlapsRange(t, monthBounds.start, monthBounds.end);
    const isOverdue = Boolean(r.end) && r.end < today;
    const isSpecial = Boolean(t.myDay || t.starred || t.ddayPin || oneThingTaskMap.has(t.id) || (t.repeat && t.repeat !== "none"));
    let tier = 5;
    if (kwMatch) tier = 1;
    else if (isOverdue || inHorizon) tier = 2;
    else if (inMonth || isSpecial) tier = 3;
    else if (r.start) tier = 4;
    return { t, idx, tier, sortDate: r.start || "9999-99-99", sortTime: t.dueTime || "99:99" };
  });
  scoredPending.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.sortDate !== b.sortDate) return a.sortDate < b.sortDate ? -1 : 1;
    if (a.sortTime !== b.sortTime) return a.sortTime < b.sortTime ? -1 : 1;
    return a.idx - b.idx;
  });

  const doneItems = activeItems
    .filter((t) => {
      if (!t.done) return false;
      if (taskMatchesKeywords(t, keywords)) return true;
      const r = normalizeTaskRange(t);
      const completedIso = t.completedAt ? new Date(Number(t.completedAt) + KST_OFFSET_MS).toISOString().slice(0, 10) : "";
      const refDate = completedIso || r.end || r.start;
      return Boolean(refDate) && refDate >= recentDoneStart && refDate <= horizonEnd;
    })
    .slice(0, 40);

  const selectedNotes = [
    ...noteItems.filter((t) => taskMatchesKeywords(t, keywords)),
    ...noteItems.filter((t) => !taskMatchesKeywords(t, keywords))
  ].slice(0, 15);

  const MAX_CONTEXT_CHARS = 15000;
  const sections = [headerLines.join("\n")];
  let totalChars = sections[0].length;

  const appendSection = (heading, items, limit) => {
    if (!items.length || totalChars >= MAX_CONTEXT_CHARS) return;
    const lines = [`\n${heading}`];
    for (const item of items.slice(0, limit)) {
      const line = formatTaskLine(item, listNameMap, oneThingTaskMap);
      if (totalChars + line.length + 1 > MAX_CONTEXT_CHARS) break;
      lines.push(line);
      totalChars += line.length + 1;
    }
    if (lines.length > 1) sections.push(lines.join("\n"));
  };

  appendSection("[진행중 할 일·일정 목록]", scoredPending.map((x) => x.t), 160);
  appendSection("[최근 완료된 항목]", doneItems, 40);
  appendSection("[메모·일기 목록]", selectedNotes, 15);

  return sections.join("\n");
}

const SCHEDULE_ASSISTANT_SYSTEM_PROMPT = [
  "당신은 'MY-TO DO' 앱의 친절하고 정확한 한국어 개인 일정·할 일 비서입니다.",
  "규칙:",
  "1. 반드시 제공된 기준 시각(KST)과 데이터에만 근거하여 사실대로 답변하세요. 데이터에 없는 일정, 시간, 메모를 절대 지어내지 마세요.",
  "2. 텔레그램 일반 텍스트로만 작성하세요. **굵게**, ## 제목, <b>HTML</b> 같은 마크다운/HTML 문법을 절대 쓰지 말고, 이모지와 글머리 기호(•)로 가독성을 높이세요.",
  "3. 날짜를 언급할 때는 가급적 MM/DD(요일) 형식을 쓰고, 시간이 등록된 일정은 시간(HH:MM)을 함께 표시하세요.",
  "4. '비는 시간', '가능한 시간', '제일 바쁜 날' 등을 물을 때는 시간 지정 일정뿐 아니라 종일 일정 및 여러 날 걸친 기간 일정도 모두 확인해 판단하세요.",
  "5. 별도 상세 요청이 없다면 핵심 위주로 간결하게(약 1500자 이내) 정리하세요."
].join("\n");

function extractGeminiInteractionText(data) {
  if (!data || typeof data !== "object") return "";
  if (Array.isArray(data.steps)) {
    const parts = [];
    for (const step of data.steps) {
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const item of step.content) {
        if (item?.type === "text" && typeof item.text === "string" && item.text.trim()) {
          parts.push(item.text.trim());
        }
      }
    }
    if (parts.length) return parts.join("\n").trim();
  }
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }
  return "";
}

async function askWithGemini(env, systemPrompt, userPrompt) {
  const apiKey = String(env?.GEMINI_API_KEY || "").trim();
  if (!apiKey) return "";

  const model = String(env?.GEMINI_MODEL || GEMINI_DEFAULT_MODEL).trim();
  const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      model,
      system_instruction: systemPrompt,
      input: userPrompt,
      store: false
    }),
    signal: AbortSignal.timeout(20000)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Gemini API 오류 (${resp.status})`);
  }
  const text = extractGeminiInteractionText(data);
  if (!text) {
    throw new Error("Gemini API 빈 응답");
  }
  return text;
}

function extractWorkersAiText(res) {
  if (!res) return "";
  if (typeof res === "string") return res.trim();
  if (typeof res.response === "string" && res.response.trim()) return res.response.trim();
  if (typeof res.result?.response === "string" && res.result.response.trim()) return res.result.response.trim();

  const choiceContent = res?.choices?.[0]?.message?.content;
  if (typeof choiceContent === "string" && choiceContent.trim()) return choiceContent.trim();
  if (Array.isArray(choiceContent)) {
    const joined = choiceContent
      .map((part) => (typeof part === "string" ? part : (part?.text || "")))
      .join("")
      .trim();
    if (joined) return joined;
  }
  return "";
}

async function askWithWorkersAi(env, systemPrompt, userPrompt) {
  if (!env?.AI || typeof env.AI.run !== "function") return "";

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt }
  ];

  try {
    const primaryRes = await env.AI.run(WORKERS_AI_PRIMARY_MODEL, {
      messages,
      max_tokens: 900,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false }
    });
    const text = extractWorkersAiText(primaryRes);
    if (text) return text;
  } catch {}

  const fallbackRes = await env.AI.run(WORKERS_AI_FALLBACK_MODEL, {
    messages,
    max_tokens: 900,
    temperature: 0.2
  });
  return extractWorkersAiText(fallbackRes);
}

function formatFallbackTaskLine(t, index) {
  const kind = resolveTaskKind(t);
  const icon = kind === "event" ? "📅" : (kind === "note" ? "📝" : "☑️");
  const range = normalizeTaskRange(t);
  const datePart = range.start ? `${range.start.slice(5)}(${isoWeekdayLabel(range.start)})` : "";
  const timePart = t.dueTime ? ` ${t.dueTime}` : "";
  const meta = [datePart + timePart].filter(Boolean).join("");
  const star = t.starred ? " ★" : "";
  const doneMark = t.done ? " [완료]" : "";
  return `${index + 1}. ${icon} ${t.title}${star}${doneMark}${meta ? ` (${meta})` : ""}`;
}

function buildRuleBasedFallbackReply(state, question) {
  const q = String(question || "").trim();
  const today = todayKstIso();
  const tomorrow = kstDateOffset(1).iso;
  const dayAfter = kstDateOffset(2).iso;
  const thisWeek = getWeekBoundsKst(0);
  const nextWeek = getWeekBoundsKst(1);
  const nowInfo = kstNowInfo();
  const monthBounds = getMonthBoundsKst(nowInfo.year, nowInfo.month);
  const activeItems = (Array.isArray(state?.tasks) ? state.tasks : []).filter((t) => resolveTaskKind(t) !== "note");
  const pendingItems = activeItems.filter((t) => !t.done);

  let header = "";
  let matched = [];

  if (/밀린|지난|지연|미완료/.test(q)) {
    header = `⏰ 기한이 지난 미완료 항목 (${today} 기준)`;
    matched = pendingItems.filter((t) => {
      const r = normalizeTaskRange(t);
      return Boolean(r.end) && r.end < today;
    });
  } else if (/중요|별표/.test(q)) {
    header = "⭐ 중요(별표) 남은 할 일·일정";
    matched = pendingItems.filter((t) => t.starred);
  } else if (/다음\s*주/.test(q)) {
    header = `📆 다음 주 일정·할 일 (${nextWeek.start.slice(5)} ~ ${nextWeek.end.slice(5)})`;
    matched = pendingItems.filter((t) => taskOverlapsRange(t, nextWeek.start, nextWeek.end));
  } else if (/이번\s*주|주간/.test(q)) {
    header = `📆 이번 주 일정·할 일 (${thisWeek.start.slice(5)} ~ ${thisWeek.end.slice(5)})`;
    matched = pendingItems.filter((t) => {
      const r = normalizeTaskRange(t);
      return taskOverlapsRange(t, thisWeek.start, thisWeek.end) || (!r.start && Boolean(t.myDay));
    });
  } else if (/이번\s*달|월간|달성률|완료율|진행률/.test(q)) {
    const scope = /오늘/.test(q)
      ? computeScopeStats(activeItems, (t) => Boolean(t.myDay) || taskCoversDate(t, today))
      : (/이번\s*주/.test(q)
        ? computeScopeStats(activeItems, (t) => taskOverlapsRange(t, thisWeek.start, thisWeek.end))
        : computeScopeStats(activeItems, (t) => taskOverlapsRange(t, monthBounds.start, monthBounds.end)));
    header = `📊 일정·할 일 현황 (${nowInfo.monthPrefix})\n• 남은 항목: ${scope.pending}건 / 완료: ${scope.done}건 (달성률 ${scope.rate}%)`;
    matched = pendingItems.filter((t) => taskOverlapsRange(t, monthBounds.start, monthBounds.end));
  } else if (/내일/.test(q)) {
    header = `🗓️ 내일(${formatDateWithDow(tomorrow)}) 일정·할 일`;
    matched = pendingItems.filter((t) => taskCoversDate(t, tomorrow));
  } else if (/모레/.test(q)) {
    header = `🗓️ 모레(${formatDateWithDow(dayAfter)}) 일정·할 일`;
    matched = pendingItems.filter((t) => taskCoversDate(t, dayAfter));
  } else if (/오늘/.test(q)) {
    header = `☀️ 오늘(${formatDateWithDow(today)}) 일정·할 일`;
    matched = pendingItems.filter((t) => Boolean(t.myDay) || taskCoversDate(t, today));
  } else {
    const keywords = extractQueryKeywords(q);
    if (keywords.length) {
      header = `🔍 "${keywords.join(", ")}" 관련 일정·할 일`;
      matched = (state?.tasks || []).filter((t) => taskMatchesKeywords(t, keywords));
    } else {
      header = `☀️ 오늘(${formatDateWithDow(today)}) 일정·할 일`;
      matched = pendingItems.filter((t) => Boolean(t.myDay) || taskCoversDate(t, today));
    }
  }

  let body;
  if (!matched.length) {
    body = `${header}\n\n해당하는 항목이 없습니다.`;
  } else {
    const lines = matched.slice(0, 15).map((t, i) => formatFallbackTaskLine(t, i));
    const more = matched.length > 15 ? `\n... 외 ${matched.length - 15}건` : "";
    body = `${header} (총 ${matched.length}건)\n\n${lines.join("\n")}${more}`;
  }
  return `${body}\n\n(기본 요약 모드로 응답했습니다)`;
}

async function askScheduleAssistant(env, state, question) {
  const scheduleContext = buildAiScheduleContext(state, question);
  const userPrompt = `${scheduleContext}\n\n[사용자 질문]\n${question}`;

  if (String(env?.GEMINI_API_KEY || "").trim()) {
    try {
      const geminiReply = await askWithGemini(env, SCHEDULE_ASSISTANT_SYSTEM_PROMPT, userPrompt);
      if (geminiReply) return geminiReply;
    } catch {}
  }

  if (env?.AI && typeof env.AI.run === "function") {
    try {
      const aiReply = await askWithWorkersAi(env, SCHEDULE_ASSISTANT_SYSTEM_PROMPT, userPrompt);
      if (aiReply) return aiReply;
    } catch {}
  }

  return buildRuleBasedFallbackReply(state, question);
}

function getAiProviderName(env) {
  if (String(env?.GEMINI_API_KEY || "").trim()) return "gemini";
  if (env?.AI && typeof env.AI.run === "function") return "workers_ai";
  return "fallback";
}

async function ensureTelegramSchema(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS todo_sync (pin TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS todo_telegram (chat_id TEXT PRIMARY KEY, bot_token TEXT NOT NULL, sync_pin TEXT NOT NULL, webhook_secret TEXT NOT NULL, updated_at INTEGER NOT NULL)")
  ]);
}

async function sendTelegramTyping(botToken, chatId) {
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendChatAction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
      signal: AbortSignal.timeout(4000)
    });
  } catch {}
}

async function sendTelegramMessage(botToken, chatId, text) {
  const chunks = splitTelegramText(text, 4000, 3);
  if (!chunks.length) return null;

  let lastData = null;
  for (const chunk of chunks) {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: chunk, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      throw new Error(data.description || `Telegram API 오류 (${resp.status})`);
    }
    lastData = data;
  }
  return lastData;
}

async function handleWebhook(context, secret) {
  const db = context.env?.DB;
  if (!db) return jsonRes({ ok: true });
  await ensureTelegramSchema(db);

  const row = await db.prepare("SELECT chat_id, bot_token, sync_pin FROM todo_telegram WHERE webhook_secret = ?").bind(secret).first();
  if (!row) return jsonRes({ ok: true });

  let update;
  try {
    update = await context.request.json();
  } catch {
    return jsonRes({ ok: true });
  }

  const msg = update?.message;
  if (!msg || !msg.text) return jsonRes({ ok: true });
  if (String(msg.chat?.id || "") !== String(row.chat_id)) return jsonRes({ ok: true });

  const rawText = String(msg.text || "").trim();
  if (!rawText) return jsonRes({ ok: true });

  const intent = classifyTelegramIntent(rawText);

  if (intent.type === "help") {
    await sendTelegramMessage(row.bot_token, row.chat_id, TELEGRAM_HELP_TEXT).catch(() => {});
    return jsonRes({ ok: true });
  }

  if (intent.type === "ask_empty") {
    await sendTelegramMessage(
      row.bot_token,
      row.chat_id,
      "💬 질문을 함께 입력해 주세요.\n예) /ask 이번 주 금요일 오후에 비는 시간 있어?\n예) ?오늘 일정 요약해줘"
    ).catch(() => {});
    return jsonRes({ ok: true });
  }

  const syncRow = await db.prepare("SELECT state_json FROM todo_sync WHERE pin = ?").bind(row.sync_pin).first();
  let state = { ver: 5, folders: [], lists: [{ id: "list_default", name: "기본 목록", color: "#4f46e5", folderId: "", order: 1 }], tasks: [] };
  if (syncRow?.state_json) {
    try {
      const parsed = JSON.parse(syncRow.state_json);
      if (parsed && Array.isArray(parsed.tasks)) state = parsed;
    } catch {}
  }

  const today = todayKstIso();
  if (intent.type === "today") {
    const items = (state.tasks || []).filter((t) => {
      if (t.done || resolveTaskKind(t) === "note") return false;
      if (t.myDay) return true;
      return taskCoversDate(t, today);
    });
    if (!items.length) {
      await sendTelegramMessage(row.bot_token, row.chat_id, `☀️ 오늘(${today}) 등록된 할 일·일정이 없습니다.`).catch(() => {});
    } else {
      const lines = items.slice(0, 20).map((t, i) => {
        const prefix = resolveTaskKind(t) === "event" ? "📅" : "☑️";
        const time = t.dueTime ? ` (${t.dueTime})` : "";
        return `${i + 1}. ${prefix} ${t.title}${time}`;
      });
      await sendTelegramMessage(row.bot_token, row.chat_id, `☀️ 오늘(${today}) 할 일·일정 (${items.length}건)\n\n${lines.join("\n")}`).catch(() => {});
    }
    return jsonRes({ ok: true });
  }

  if (intent.type === "ask") {
    await sendTelegramTyping(row.bot_token, row.chat_id);
    const reply = await askScheduleAssistant(context.env, state, intent.question);
    await sendTelegramMessage(row.bot_token, row.chat_id, reply).catch(() => {});
    return jsonRes({ ok: true });
  }

  const parsedInput = parseTelegramTaskInput(rawText);
  if (!parsedInput.title) return jsonRes({ ok: true });

  const now = Date.now();
  const writingFolderIds = new Set(["fld_gaeddong"]);
  (state.folders || []).forEach((f) => {
    if (f && (f.kind === "writing" || f.id === "fld_gaeddong")) writingFolderIds.add(f.id);
  });
  state.lists = Array.isArray(state.lists) ? state.lists : [];
  let scheduleList = state.lists.find(
    (l) => l && l.id !== "list_gaeddong_diary" && !writingFolderIds.has(l.folderId) &&
      (l.id === "list_schedule" || String(l.name || "").replace(/^[^\w가-힣]+/, "").trim() === "일정")
  );
  if (!scheduleList) {
    scheduleList = { id: "list_schedule", name: "📅 일정", color: "#0d9488", folderId: "", order: state.lists.length + 1 };
    state.lists.push(scheduleList);
  }
  const defaultListId = scheduleList.id;
  state.tasks = Array.isArray(state.tasks) ? state.tasks : [];
  state.tasks.unshift({
    id: `tg_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: parsedInput.kind,
    title: parsedInput.title,
    listId: defaultListId,
    myDay: parsedInput.isToday,
    starred: false,
    ddayPin: false,
    sticker: parsedInput.kind === "event" ? "📅" : "💬",
    done: false,
    startDate: parsedInput.kind === "event" ? parsedInput.targetDate : "",
    dueDate: parsedInput.targetDate,
    dueTime: parsedInput.dueTime,
    endTime: "",
    repeat: "none",
    note: "텔레그램 봇에서 추가됨",
    order: -now,
    subtasks: [],
    attachments: [],
    tags: ["텔레그램"],
    createdAt: now,
    updatedAt: now
  });

  await db.prepare(
    "INSERT INTO todo_sync (pin, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(pin) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at"
  ).bind(row.sync_pin, JSON.stringify(state), now).run();

  const kindLabel = parsedInput.kind === "event" ? "📅 일정" : "☑️ 할 일";
  const whenLabel = parsedInput.dueTime ? `${parsedInput.targetDate} ${parsedInput.dueTime}` : parsedInput.targetDate;
  await sendTelegramMessage(row.bot_token, row.chat_id, `✅ ${kindLabel} 등록 (${whenLabel}):\n"${parsedInput.title}"`).catch(() => {});
  return jsonRes({ ok: true });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const url = new URL(context.request.url);
  const webhookSecret = url.searchParams.get("secret");
  if (webhookSecret) {
    return handleWebhook(context, webhookSecret);
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonRes({ error: "잘못된 요청 형식입니다." }, 400);
  }

  const action = String(body?.action || "");
  const botToken = String(body?.botToken || "").trim();
  const chatId = String(body?.chatId || "").trim();

  if (!botToken || !chatId) {
    return jsonRes({ error: "Bot Token과 Chat ID를 모두 입력해 주세요." }, 400);
  }

  try {
    if (action === "test") {
      await sendTelegramMessage(botToken, chatId, "✅ MY-TO DO 텔레그램 봇 연결 테스트에 성공했습니다!");
      return jsonRes({ ok: true });
    }

    if (action === "send_summary") {
      const text = String(body?.text || "").trim();
      if (!text) return jsonRes({ error: "전송할 내용이 없습니다." }, 400);
      await sendTelegramMessage(botToken, chatId, text);
      return jsonRes({ ok: true });
    }

    if (action === "setup_webhook") {
      const db = context.env?.DB;
      if (!db) return jsonRes({ error: "D1 데이터베이스(DB)가 연결되어 있지 않습니다." }, 500);
      let syncPin = String(body?.syncPin || "").trim();
      const authHeader = context.request.headers.get("Authorization") || "";
      if (!syncPin && authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        if (token.length >= 16) {
          const sess = await db.prepare("SELECT username, expires_at FROM todo_sessions WHERE token = ?").bind(token).first();
          if (sess && Number(sess.expires_at) >= Date.now()) {
            syncPin = "user:" + sess.username;
          }
        }
      }
      if (!syncPin) return jsonRes({ error: "양방향 웹훅을 쓰려면 먼저 [동기화 · 내 DB]에서 로그인하거나 동기화 PIN을 연결해 주세요." }, 400);

      await ensureTelegramSchema(db);
      const secret = randomSecret();
      const webhookUrl = `${url.origin}/api/telegram?secret=${encodeURIComponent(secret)}`;

      const tgResp = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: webhookUrl, allowed_updates: ["message"] }),
        signal: AbortSignal.timeout(10000)
      });
      const tgData = await tgResp.json().catch(() => ({}));
      if (!tgResp.ok || !tgData.ok) {
        return jsonRes({ error: tgData.description || "Telegram setWebhook 실패" }, 502);
      }

      await db.prepare(
        "INSERT INTO todo_telegram (chat_id, bot_token, sync_pin, webhook_secret, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET bot_token = excluded.bot_token, sync_pin = excluded.sync_pin, webhook_secret = excluded.webhook_secret, updated_at = excluded.updated_at"
      ).bind(chatId, botToken, syncPin, secret, Date.now()).run();

      await sendTelegramMessage(
        botToken,
        chatId,
        "🔗 MY-TO DO 양방향 웹훅이 연결되었습니다!\n• 메시지를 보내면 할 일/일정으로 자동 등록됩니다.\n• \"오늘 일정 요약해줘\", \"이번 주 뭐 있어?\", \"/week\", \"/ask <질문>\"으로 AI 일정 브리핑도 받아볼 수 있습니다. (/help 안내)"
      ).catch(() => {});
      return jsonRes({ ok: true });
    }

    if (action === "disconnect_webhook") {
      const db = context.env?.DB;
      if (db) {
        await ensureTelegramSchema(db);
        await db.prepare("DELETE FROM todo_telegram WHERE chat_id = ?").bind(chatId).run();
      }
      await fetch(`https://api.telegram.org/bot${botToken}/deleteWebhook`, { method: "POST" }).catch(() => {});
      return jsonRes({ ok: true });
    }

    if (action === "webhook_info") {
      const infoResp = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, { signal: AbortSignal.timeout(10000) });
      const infoData = await infoResp.json().catch(() => ({}));
      const db = context.env?.DB;
      let dbRow = null;
      if (db) {
        await ensureTelegramSchema(db);
        dbRow = await db.prepare("SELECT chat_id, sync_pin, updated_at FROM todo_telegram WHERE chat_id = ?").bind(chatId).first();
      }
      return jsonRes({ ok: true, webhook: infoData.result || null, dbRow: dbRow || null, aiProvider: getAiProviderName(context.env) });
    }

    return jsonRes({ error: "지원하지 않는 action입니다." }, 400);
  } catch (err) {
    return jsonRes({ error: err?.message || "텔레그램 연동 중 오류가 발생했습니다." }, 502);
  }
}
