const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
  });
}

function isBlockedHostname(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === "::1" || h.startsWith("[fe80:") || h.startsWith("[fc") || h.startsWith("[fd")) return true;
  return false;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonRes({ error: "잘못된 요청 형식입니다." }, 400);
  }

  const rawUrl = String(body?.url || "").trim();
  if (!rawUrl) {
    return jsonRes({ error: "구글 캘린더 iCal(.ics) 주소를 입력해 주세요." }, 400);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return jsonRes({ error: "올바른 URL 형식이 아닙니다." }, 400);
  }

  if (parsed.protocol !== "https:") {
    return jsonRes({ error: "보안상 https:// 주소만 지원합니다." }, 400);
  }

  if (isBlockedHostname(parsed.hostname)) {
    return jsonRes({ error: "허용되지 않는 호스트 주소입니다." }, 400);
  }

  const targetUrl = parsed.toString();
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = cache ? new Request(targetUrl, { method: "GET" }) : null;

  try {
    if (cache && cacheKey) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const cachedText = await cached.text();
        if (cachedText && cachedText.indexOf("BEGIN:VCALENDAR") >= 0) {
          return jsonRes({ ok: true, ics: cachedText, cached: true });
        }
      }
    }

    const resp = await fetch(targetUrl, {
      method: "GET",
      headers: {
        "Accept": "text/calendar, text/plain;q=0.9, */*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; CalendarSync/1.0)"
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!resp.ok) {
      if (resp.status === 429) {
        return jsonRes({
          error: "구글 캘린더 서버가 일시적으로 요청을 제한했습니다(HTTP 429). 입력한 주소는 맞지만 공용 서버 IP가 잠시 제한된 상태입니다. 1~2분 뒤 다시 시도하거나, 주소를 새 탭에서 열어 .ics 파일을 내려받은 뒤 [📂 .ics 파일 열기]로 불러와 주세요."
        }, 429);
      }
      if (resp.status === 404) {
        return jsonRes({
          error: "구글 캘린더 주소를 찾을 수 없습니다(HTTP 404). 비공개 iCal(.ics) 주소가 올바른지 확인해 주세요."
        }, 404);
      }
      if (resp.status === 401 || resp.status === 403) {
        return jsonRes({
          error: `구글 캘린더 접근 권한이 없습니다(HTTP ${resp.status}). 'iCal 형식의 비공개 주소'를 복사했는지 확인해 주세요.`
        }, 403);
      }
      return jsonRes({ error: `구글 캘린더 응답 오류 (HTTP ${resp.status}). 잠시 후 다시 시도해 주세요.` }, 502);
    }

    const text = await resp.text();
    if (!text || text.indexOf("BEGIN:VCALENDAR") < 0) {
      return jsonRes({ error: "올바른 iCal(.ics) 캘린더 데이터가 아닙니다. 구글 캘린더 'iCal 형식의 비공개 주소'를 복사했는지 확인해 주세요." }, 422);
    }

    if (text.length > 5 * 1024 * 1024) {
      return jsonRes({ error: "캘린더 데이터 크기가 너무 큽니다 (5MB 초과)." }, 413);
    }

    if (cache && cacheKey) {
      await cache.put(
        cacheKey,
        new Response(text, {
          headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Cache-Control": "public, max-age=180"
          }
        })
      ).catch(() => {});
    }

    return jsonRes({ ok: true, ics: text });
  } catch (err) {
    return jsonRes({ error: "구글 캘린더 서버에 연결하지 못했습니다: " + (err?.message || "네트워크 오류") }, 502);
  }
}
