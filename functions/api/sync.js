const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
let schemaReady = false;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Sync-Pin"
};

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
  });
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function randomHex(lenBytes) {
  const buf = new Uint8Array(lenBytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return toHex(bits);
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeUsername(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isValidUsername(u) {
  return /^[a-z0-9_@.-]{3,40}$/.test(u);
}

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS todo_users (username TEXT PRIMARY KEY, display_name TEXT NOT NULL, pw_salt TEXT NOT NULL, pw_hash TEXT NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS todo_sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS todo_sync (pin TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)")
  ]);
  schemaReady = true;
}

function getBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return "";
}

async function getSessionUser(db, token) {
  if (!token || token.length < 16) return null;
  const row = await db.prepare(
    "SELECT s.username, s.expires_at, u.display_name FROM todo_sessions s JOIN todo_users u ON u.username = s.username WHERE s.token = ?"
  ).bind(token).first();
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    await db.prepare("DELETE FROM todo_sessions WHERE token = ?").bind(token).run();
    return null;
  }
  return { username: row.username, displayName: row.display_name };
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (!env.DB) {
    return jsonRes({ error: "D1 DB binding missing" }, 500);
  }
  await ensureSchema(env.DB);

  if (request.method === "GET") {
    const token = getBearerToken(request);
    const pin = (request.headers.get("X-Sync-Pin") || "").trim();
    const url = new URL(request.url);
    const since = Number(url.searchParams.get("since") || "0");

    let key = "";
    let user = null;
    if (token) {
      user = await getSessionUser(env.DB, token);
      if (!user) return jsonRes({ error: "로그인이 필요합니다." }, 401);
      key = "user:" + user.username;
    } else if (pin.length >= 4) {
      key = pin;
    } else {
      return jsonRes({ error: "로그인 또는 4자리 이상 PIN이 필요합니다." }, 401);
    }

    const row = await env.DB.prepare("SELECT state_json, updated_at FROM todo_sync WHERE pin = ?").bind(key).first();
    if (!row) return jsonRes({ state: null, user });
    if (since > 0 && Number(row.updated_at) <= since) {
      return jsonRes({ unchanged: true, updatedAt: Number(row.updated_at), user });
    }
    return jsonRes({ state: JSON.parse(row.state_json), updatedAt: Number(row.updated_at), user });
  }

  if (request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonRes({ error: "잘못된 요청 형식입니다." }, 400);
    }
    const action = String(body.action || "push");

    if (action === "register") {
      const username = normalizeUsername(body.username);
      const password = String(body.password || "");
      const displayName = String(body.displayName || "").trim().slice(0, 30) || username;
      if (!isValidUsername(username)) {
        return jsonRes({ error: "아이디는 영문·숫자·._@- 조합 3~40자로 입력해 주세요." }, 400);
      }
      if (password.length < 4) {
        return jsonRes({ error: "비밀번호는 4자리 이상으로 입력해 주세요." }, 400);
      }
      const existing = await env.DB.prepare("SELECT username FROM todo_users WHERE username = ?").bind(username).first();
      if (existing) {
        return jsonRes({ error: "이미 사용 중인 아이디입니다. 로그인하거나 다른 아이디를 입력하세요." }, 409);
      }
      const salt = randomHex(16);
      const pwHash = await hashPassword(password, salt);
      const now = Date.now();
      const token = randomHex(32);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO todo_users (username, display_name, pw_salt, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)").bind(username, displayName, salt, pwHash, now),
        env.DB.prepare("INSERT INTO todo_sessions (token, username, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(token, username, now, now + SESSION_TTL_MS)
      ]);
      let updatedAt = 0;
      if (body.initialState && typeof body.initialState === "object") {
        updatedAt = now;
        await env.DB.prepare(
          "INSERT INTO todo_sync (pin, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(pin) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at"
        ).bind("user:" + username, JSON.stringify(body.initialState), updatedAt).run();
      }
      return jsonRes({ ok: true, token, user: { username, displayName }, updatedAt });
    }

    if (action === "login") {
      const username = normalizeUsername(body.username);
      const password = String(body.password || "");
      if (!username || !password) {
        return jsonRes({ error: "아이디와 비밀번호를 모두 입력해 주세요." }, 400);
      }
      const u = await env.DB.prepare(
        "SELECT username, display_name, pw_salt, pw_hash FROM todo_users WHERE username = ?"
      ).bind(username).first();
      if (!u) {
        return jsonRes({ error: "아이디 또는 비밀번호가 일치하지 않습니다." }, 401);
      }
      const candidate = await hashPassword(password, u.pw_salt);
      if (!timingSafeEqualHex(candidate, u.pw_hash)) {
        return jsonRes({ error: "아이디 또는 비밀번호가 일치하지 않습니다." }, 401);
      }
      const now = Date.now();
      const token = randomHex(32);
      await env.DB.prepare("INSERT INTO todo_sessions (token, username, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(token, u.username, now, now + SESSION_TTL_MS).run();
      const syncRow = await env.DB.prepare("SELECT state_json, updated_at FROM todo_sync WHERE pin = ?").bind("user:" + u.username).first();
      return jsonRes({
        ok: true,
        token,
        user: { username: u.username, displayName: u.display_name },
        state: syncRow ? JSON.parse(syncRow.state_json) : null,
        updatedAt: syncRow ? Number(syncRow.updated_at) : 0
      });
    }

    if (action === "logout") {
      const token = getBearerToken(request);
      if (token) {
        await env.DB.prepare("DELETE FROM todo_sessions WHERE token = ?").bind(token).run();
      }
      return jsonRes({ ok: true });
    }

    const token = getBearerToken(request);
    const pin = (request.headers.get("X-Sync-Pin") || "").trim();
    let key = "";
    let user = null;
    if (token) {
      user = await getSessionUser(env.DB, token);
      if (!user) return jsonRes({ error: "세션이 만료되었거나 로그인이 필요합니다." }, 401);
      key = "user:" + user.username;
    } else if (pin.length >= 4) {
      key = pin;
    } else {
      return jsonRes({ error: "로그인 또는 4자리 이상 PIN이 필요합니다." }, 401);
    }

    const now = Number(body.updatedAt) || Date.now();
    const jsonStr = JSON.stringify(body.state || {});
    await env.DB.prepare(
      "INSERT INTO todo_sync (pin, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(pin) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at"
    ).bind(key, jsonStr, now).run();
    return jsonRes({ ok: true, updatedAt: now, user });
  }

  return new Response("Method Not Allowed", { status: 405, headers: CORS_HEADERS });
}
