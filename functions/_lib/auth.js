import bcrypt from "bcryptjs";
import { AppError, clientIp, isoMinus, nowIso, randomTokenHex, sha256Hex } from "./http.js";

const MSG_BLOQUEO = "Demasiados intentos. Esperá 15 minutos.";

async function contarIntentos(db, ip, desdeIso) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM app_private_intentos WHERE ip = ? AND en > ?")
    .bind(ip, desdeIso)
    .first();
  return Number(row?.n || 0);
}

async function contarIntentosGlobal(db, desdeIso) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM app_private_intentos WHERE en > ?")
    .bind(desdeIso)
    .first();
  return Number(row?.n || 0);
}

async function hmacHex(secret, payload) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function avisarBloqueo(db, env, tipo, intentos, ip) {
  try {
    const ventanaMs = tipo === "ip" ? 15 * 60 * 1000 : 60 * 60 * 1000;
    const desde = isoMinus(new Date(), ventanaMs);
    const existente = await db
      .prepare(
        `SELECT id FROM app_private_avisos_bloqueo
         WHERE tipo = ? AND en > ? AND (? = 'global' OR ip = ?)
         LIMIT 1`,
      )
      .bind(tipo, desde, tipo, ip)
      .first();
    if (existente) return;

    const url = env && env.AVISO_BLOQUEO_URL;
    const secret = env && env.AVISO_BLOQUEO_SECRET;
    if (!url || !secret) return;

    const hora = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const body = JSON.stringify({
      evento: "bloqueo",
      tipo,
      intentos,
      ip,
      hora,
    });
    const t = String(Math.floor(Date.now() / 1000));
    const sig = await hmacHex(secret, `${t}.${body}`);
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Dolcethel-Signature": `t=${t},v1=${sig}`,
      },
      body,
    });
    await db
      .prepare(
        "INSERT INTO app_private_avisos_bloqueo(tipo, ip, intentos, request_id) VALUES (?, ?, ?, ?)",
      )
      .bind(tipo, ip, intentos, resp.ok ? 1 : 0)
      .run();
    const hace7 = isoMinus(new Date(), 7 * 24 * 60 * 60 * 1000);
    await db.prepare("DELETE FROM app_private_avisos_bloqueo WHERE en < ?").bind(hace7).run();
  } catch {
    // un aviso fallido nunca debe impedir la respuesta de acceso
  }
}

async function chequearBloqueo(db, env, ip) {
  const ahora = new Date();
  const nip = await contarIntentos(db, ip, isoMinus(ahora, 15 * 60 * 1000));
  const ngl = await contarIntentosGlobal(db, isoMinus(ahora, 60 * 60 * 1000));
  if (nip >= 5 || ngl >= 30) {
    if (ngl >= 30) await avisarBloqueo(db, env, "global", ngl, ip);
    if (nip >= 5) await avisarBloqueo(db, env, "ip", nip, ip);
    return true;
  }
  return false;
}

export async function entrar(db, env, request, codigo) {
  const ip = clientIp(request);
  if (await chequearBloqueo(db, env, ip)) {
    return { ok: false, error: MSG_BLOQUEO };
  }

  const cfg = await db.prepare("SELECT codigo_hash FROM app_private_config WHERE id = 1").first();
  const hash = cfg && cfg.codigo_hash;
  let coincide = false;
  if (hash && codigo != null && String(codigo) !== "") {
    try {
      coincide = await bcrypt.compare(String(codigo), String(hash));
    } catch {
      coincide = false;
    }
  }

  if (!coincide) {
    await db.prepare("INSERT INTO app_private_intentos(ip, en) VALUES (?, ?)").bind(ip, nowIso()).run();
    await db
      .prepare("DELETE FROM app_private_intentos WHERE en < ?")
      .bind(isoMinus(new Date(), 2 * 24 * 60 * 60 * 1000))
      .run();
    const ahora = new Date();
    const nip = await contarIntentos(db, ip, isoMinus(ahora, 15 * 60 * 1000));
    const ngl = await contarIntentosGlobal(db, isoMinus(ahora, 60 * 60 * 1000));
    if (ngl >= 30) await avisarBloqueo(db, env, "global", ngl, ip);
    if (nip >= 5) await avisarBloqueo(db, env, "ip", nip, ip);
    return { ok: false, error: "Código incorrecto." };
  }

  const token = randomTokenHex();
  const tokenHash = await sha256Hex(token);
  const ahora = nowIso();
  const vence = nowIso(new Date(Date.now() + 180 * 24 * 60 * 60 * 1000));
  await db
    .prepare(
      "INSERT INTO app_private_sesiones(token_hash, creada, vence, ultimo_uso) VALUES (?, ?, ?, ?)",
    )
    .bind(tokenHash, ahora, vence, ahora)
    .run();
  await db.prepare("DELETE FROM app_private_sesiones WHERE vence < ?").bind(ahora).run();
  return { ok: true, token };
}

export async function validar(db, token) {
  const tokenHash = await sha256Hex(token == null ? "" : String(token));
  const ahora = nowIso();
  const sesion = await db
    .prepare("SELECT token_hash FROM app_private_sesiones WHERE token_hash = ? AND vence > ?")
    .bind(tokenHash, ahora)
    .first();
  if (!sesion) {
    throw new AppError("SESION_INVALIDA", 401, "28000");
  }
  await db
    .prepare("UPDATE app_private_sesiones SET ultimo_uso = ? WHERE token_hash = ?")
    .bind(ahora, tokenHash)
    .run();
}
