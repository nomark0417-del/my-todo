const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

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

function todayKstIso() {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

async function ensureTelegramSchema(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS todo_sync (pin TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS todo_telegram (chat_id TEXT PRIMARY KEY, bot_token TEXT NOT NULL, sync_pin TEXT NOT NULL, webhook_secret TEXT NOT NULL, updated_at INTEGER NOT NULL)")
  ]);
}

async function sendTelegramMessage(botToken, chatId, text) {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.description || `Telegram API 오류 (${resp.status})`);
  }
  return data;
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

  if (rawText === "/start" || rawText === "/help") {
    await sendTelegramMessage(
      row.bot_token,
      row.chat_id,
      "📌 MY-TO DO 텔레그램 연동 사용법\n\n• 아무 메시지나 보내면 '오늘 할 일'에 바로 추가됩니다.\n• /add 할 일 내용 : 오늘 할 일 추가\n• /today : 오늘 할 일·일정 목록 확인"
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
  if (rawText === "/today") {
    const items = (state.tasks || []).filter((t) => !t.done && t.kind !== "note" && (t.myDay || t.dueDate === today || t.startDate === today));
    if (!items.length) {
      await sendTelegramMessage(row.bot_token, row.chat_id, `☀️ 오늘(${today}) 등록된 할 일·일정이 없습니다.`).catch(() => {});
    } else {
      const lines = items.slice(0, 20).map((t, i) => {
        const prefix = t.kind === "event" ? "📅" : "☑️";
        const time = t.dueTime ? ` (${t.dueTime})` : "";
        return `${i + 1}. ${prefix} ${t.title}${time}`;
      });
      await sendTelegramMessage(row.bot_token, row.chat_id, `☀️ 오늘(${today}) 할 일·일정 (${items.length}건)\n\n${lines.join("\n")}`).catch(() => {});
    }
    return jsonRes({ ok: true });
  }

  const title = rawText.replace(/^\/add\s+/i, "").trim().slice(0, 120);
  if (!title) return jsonRes({ ok: true });

  const now = Date.now();
  const defaultListId = (state.lists && state.lists[0] && state.lists[0].id) || "list_default";
  state.tasks = Array.isArray(state.tasks) ? state.tasks : [];
  state.tasks.unshift({
    id: `tg_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "todo",
    title,
    listId: defaultListId,
    myDay: true,
    starred: false,
    ddayPin: false,
    sticker: "💬",
    done: false,
    startDate: "",
    dueDate: today,
    dueTime: "",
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

  await sendTelegramMessage(row.bot_token, row.chat_id, `✅ 오늘 할 일에 추가했습니다:\n"${title}"`).catch(() => {});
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

      await sendTelegramMessage(botToken, chatId, "🔗 MY-TO DO 양방향 웹훅이 연결되었습니다!\n이제 여기로 메시지를 보내면 앱의 '오늘 할 일'에 자동 추가됩니다. (/today 로 오늘 목록 조회 가능)").catch(() => {});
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
      return jsonRes({ ok: true, webhook: infoData.result || null, dbRow: dbRow || null });
    }

    return jsonRes({ error: "지원하지 않는 action입니다." }, 400);
  } catch (err) {
    return jsonRes({ error: err?.message || "텔레그램 연동 중 오류가 발생했습니다." }, 502);
  }
}
