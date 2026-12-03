
    const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

const UID_RE = /^[a-zA-Z0-9-]{8,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clean(b) {
  const exercise = String(b.exercise || "").trim().slice(0, 80);
  const date = String(b.date || "");
  const sets = Math.floor(Number(b.sets));
  const reps = Math.floor(Number(b.reps));
  const weight = Number(b.weight);
  const unit = b.unit === "lb" ? "lb" : "kg";
  if (!exercise || !DATE_RE.test(date)) return null;
  if (!(sets > 0 && sets <= 1000)) return null;
  if (!(reps > 0 && reps <= 10000)) return null;
  if (!(weight >= 0 && weight <= 10000)) return null;
  return { exercise, date, sets, reps, weight, unit };
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAdmin(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return !!env.ADMIN_PASSWORD && safeEqual(token, env.ADMIN_PASSWORD);
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function handleAdmin(request, env, url) {
  if (!env.ADMIN_PASSWORD) {
    return json({ error: "ADMIN_PASSWORD is not set" }, 500);
  }
  if (!isAdmin(request, env)) return json({ error: "Wrong password" }, 401);

  const path = url.pathname;

  if (path === "/api/admin/stats" && request.method === "GET") {
    const totals = await env.DB.prepare(
      "SELECT COUNT(*) AS entries, COUNT(DISTINCT user_id) AS users FROM workouts"
    ).first();
    const top = await env.DB.prepare(
      "SELECT exercise, COUNT(*) AS count FROM workouts GROUP BY LOWER(exercise) ORDER BY count DESC LIMIT 5"
    ).all();
    return json({ ...totals, top: top.results });
  }

  if (path === "/api/admin/workouts" && request.method === "GET") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
    const stmt = q
      ? env.DB.prepare(
          "SELECT * FROM workouts WHERE exercise LIKE ? ORDER BY id DESC LIMIT 500"
        ).bind("%" + q + "%")
      : env.DB.prepare("SELECT * FROM workouts ORDER BY id DESC LIMIT 500");
    const { results } = await stmt.all();
    return json(results);
  }

  const m = path.match(/^\/api\/admin\/workouts\/(\d+)$/);
  if (m && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM workouts WHERE id = ?").bind(Number(m[1])).run();
    return json({ ok: true });
  }

  return json({ error: "Not found" }, 404);
}

async function handlePublic(request, env, url) {
  const uid = request.headers.get("X-User-Id") || "";
  if (!UID_RE.test(uid)) return json({ error: "Missing or invalid user id" }, 400);

  const m = url.pathname.match(/^\/api\/workouts(?:\/(\d+))?$/);
  if (!m) return json({ error: "Not found" }, 404);
  const id = m[1];

  if (!id && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, date, exercise, sets, reps, weight, unit FROM workouts WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT 1000"
    ).bind(uid).all();
    return json(results);
  }

  if (!id && request.method === "POST") {
    const body = await readBody(request);
    const w = body && clean(body);
    if (!w) return json({ error: "Invalid workout data" }, 400);
    const res = await env.DB.prepare(
      "INSERT INTO workouts (user_id, date, exercise, sets, reps, weight, unit) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(uid, w.date, w.exercise, w.sets, w.reps, w.weight, w.unit).run();
    return json({ id: res.meta.last_row_id, ...w }, 201);
  }

  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM workouts WHERE id = ? AND user_id = ?")
      .bind(Number(id), uid).run();
    return json({ ok: true });
  }

  return json({ error: "Method not allowed" }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    try {
      if (url.pathname.startsWith("/api/admin/")) {
        return await handleAdmin(request, env, url);
      }
      return await handlePublic(request, env, url);
    } catch (err) {
      return json({ error: "Server error" }, 500);
    }
  },
};
