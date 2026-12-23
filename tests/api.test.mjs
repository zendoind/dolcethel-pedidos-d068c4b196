import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";

const ROOT = new URL("..", import.meta.url).pathname;
const PORT = 8788;
const BASE = `http://127.0.0.1:${PORT}`;
const CODIGO = "2468";
const PERSIST = join(tmpdir(), `dolcethel-d1-test-${process.pid}`);

let server;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + "/");
      if (r.ok) return;
    } catch {
      // still booting
    }
    await sleep(500);
  }
  throw new Error("El servidor local no arrancó");
}

async function rpc(fn, args, headers = {}) {
  const r = await fetch(`${BASE}/api/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  let j = null;
  try {
    j = txt ? JSON.parse(txt) : null;
  } catch {
    j = { raw: txt };
  }
  return { status: r.status, body: j };
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("close", (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${cmd} ${args.join(" ")} failed (${code}): ${err || out}`));
    });
  });
}

before(async () => {
  rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(PERSIST, { recursive: true });
  await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    "--file=./migrations/0001_schema.sql",
  ]);
  const hash = bcrypt.hashSync(CODIGO, 10).replace(/^\$2b\$/, "$2a$");
  const seed = join(PERSIST, "seed.sql");
  writeFileSync(seed, `INSERT INTO app_private_config(id, codigo_hash) VALUES (1, '${hash}');\n`);
  await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    `--file=${seed}`,
  ]);

  server = spawn(
    "npx",
    ["wrangler", "pages", "dev", ".", "--port", String(PORT), "--persist-to", PERSIST, "--ip", "127.0.0.1"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  server.stdout.on("data", (d) => process.stdout.write(d));
  server.stderr.on("data", (d) => process.stderr.write(d));
  await waitForServer();
});

after(() => {
  if (server && server.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      try {
        server.kill("SIGTERM");
      } catch {
        // already stopped
      }
    }
  }
  rmSync(PERSIST, { recursive: true, force: true });
});

test("index.html carga y ya no apunta a Supabase", async () => {
  const r = await fetch(BASE + "/");
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Dolcethel/);
  assert.match(html, /\/api\/'\s*\+\s*fn/);
  assert.doesNotMatch(html, /supabase\.co/);
  assert.doesNotMatch(html, /sb_publishable_/);
});

test("login inválido y login válido", async () => {
  const bad = await rpc("entrar", { p_codigo: "0000" }, { "CF-Connecting-IP": "203.0.113.10" });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.error, "Código incorrecto.");

  const ok = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.10" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(typeof ok.body.token, "string");
  assert.equal(ok.body.token.length, 64);
  assert.match(ok.body.token, /^[0-9a-f]+$/);
});

test("bloqueo global tras 30 intentos fallidos en 1 hora", async () => {
  const inserts = Array.from({ length: 30 }, (_, i) =>
    `INSERT INTO app_private_intentos(ip, en) VALUES ('198.51.100.${i + 1}', strftime('%Y-%m-%dT%H:%M:%f+00:00','now'));`,
  ).join("\n");
  const seed = join(PERSIST, "global-lock.sql");
  writeFileSync(seed, inserts + "\n");
  await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    `--file=${seed}`,
  ]);
  const blocked = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.88" });
  assert.equal(blocked.body.ok, false);
  assert.equal(blocked.body.error, "Demasiados intentos. Esperá 15 minutos.");
  await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    "--command",
    "DELETE FROM app_private_intentos",
  ]);
});

test("bloqueo por IP tras 5 intentos fallidos", async () => {
  const ip = { "CF-Connecting-IP": "203.0.113.77" };
  for (let i = 0; i < 5; i++) {
    const r = await rpc("entrar", { p_codigo: "malo" }, ip);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.error, "Código incorrecto.");
  }
  const blocked = await rpc("entrar", { p_codigo: CODIGO }, ip);
  assert.equal(blocked.body.ok, false);
  assert.equal(blocked.body.error, "Demasiados intentos. Esperá 15 minutos.");
});

test("datos exige sesión y devuelve la estructura anidada", async () => {
  const denied = await rpc("datos", { p_token: "no-vale", p_desde: null });
  assert.equal(denied.status, 401);
  assert.equal(denied.body.code, "28000");

  const login = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.11" });
  const token = login.body.token;
  const d = await rpc("datos", { p_token: token, p_desde: null });
  assert.equal(d.status, 200);
  assert.equal(d.body.completo, true);
  assert.ok(Array.isArray(d.body.pedidos));
  assert.equal(typeof d.body.hasta, "string");
  assert.equal(typeof d.body.ajustes, "object");
});

test("guardar_pedido alta, reintento idempotente, edición y pagos", async () => {
  const login = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.12" });
  const token = login.body.token;
  const clave = "11111111-1111-4111-8111-111111111111";
  const alta = {
    id: null,
    clave_envio: clave,
    cliente: "Ana Pérez",
    telefono: "381 555-0101",
    fecha_pedido: "2026-12-20",
    fecha_entrega: "2026-12-24",
    hora_entrega: "18:30",
    modalidad: "Delivery",
    calle: "San Martín",
    nro: "100",
    zona: "Centro",
    referencias: "timbre 2",
    envio: 1500,
    total: 20000,
    sena: 5000,
    forma_pago: "Transferencia",
    observaciones: "sin nueces",
    descuento_stock: { "HA-01": 100 },
    estado: "pendiente",
    items: [{ p: "Torta María Luisa", n: 20, q: 1, t: 18500, dec: "frutillas", det: null }],
  };

  const creado = await rpc("guardar_pedido", { p_token: token, p: alta });
  assert.equal(creado.status, 200);
  assert.ok(creado.body.id);
  assert.equal(typeof creado.body.numero, "number");

  const reintento = await rpc("guardar_pedido", { p_token: token, p: alta });
  assert.equal(reintento.status, 200);
  assert.equal(reintento.body.id, creado.body.id);
  assert.equal(reintento.body.numero, creado.body.numero);

  const d1 = await rpc("datos", { p_token: token, p_desde: null });
  const pedidos = d1.body.pedidos.filter((p) => p.clave_envio === clave);
  assert.equal(pedidos.length, 1);
  const ped = pedidos[0];
  assert.equal(ped.cliente, "Ana Pérez");
  assert.equal(ped.telefono, "3815550101");
  assert.equal(ped.items.length, 1);
  assert.equal(ped.items[0].p, "Torta María Luisa");
  assert.equal(ped.items[0].n, 20);
  assert.equal(ped.pagos.filter((g) => g.tipo === "sena").length, 1);
  assert.equal(ped.pagos.find((g) => g.tipo === "sena").monto, 5000);
  assert.equal(ped.descuento_stock["HA-01"], 100);
  assert.equal(ped.pago_desconocido, false);

  const edit = {
    ...alta,
    id: creado.body.id,
    cliente: "ana pérez",
    telefono: "3815559999",
    total: 22000,
    sena: 5000,
    estado: "entregado",
    items: [
      { p: "Torta María Luisa", n: 20, q: 1, t: 18500, dec: "drip", det: null },
      { p: "Mini Cake", n: 0, q: 2, t: 3500, dec: null, det: null },
    ],
  };
  const editado = await rpc("guardar_pedido", { p_token: token, p: edit });
  assert.equal(editado.body.id, creado.body.id);

  const d2 = await rpc("datos", { p_token: token, p_desde: null });
  const ped2 = d2.body.pedidos.find((p) => p.id === creado.body.id);
  assert.equal(ped2.estado, "entregado");
  assert.equal(ped2.total, 22000);
  assert.equal(ped2.telefono, "3815559999");
  assert.equal(ped2.items.length, 2);
  const sena = ped2.pagos.filter((g) => g.tipo === "sena");
  const saldo = ped2.pagos.filter((g) => g.tipo === "saldo");
  assert.equal(sena.length, 1);
  assert.equal(saldo.length, 1);
  assert.equal(sena[0].monto + saldo[0].monto, 22000);

  const d3 = await rpc("datos", { p_token: token, p_desde: d2.body.hasta });
  assert.equal(d3.body.completo, false);

  const aud = await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    "--json",
    "--command",
    "SELECT tabla, accion FROM auditoria ORDER BY id",
  ]);
  assert.match(aud.out, /"tabla": "pedidos"/);
  assert.match(aud.out, /"tabla": "pagos"/);
});

test("guardar_ajuste y guardar_ajuste_sub", async () => {
  const login = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.13" });
  const token = login.body.token;

  const a1 = await rpc("guardar_ajuste", { p_token: token, p_clave: "um", p_valor: 21 });
  assert.equal(a1.status, 200);

  const s1 = await rpc("guardar_ajuste_sub", {
    p_token: token,
    p_clave: "px",
    p_sub: "HA-01",
    p_valor: 23000,
  });
  assert.equal(s1.status, 200);
  const s2 = await rpc("guardar_ajuste_sub", {
    p_token: token,
    p_clave: "px",
    p_sub: "AZ-01",
    p_valor: 39000,
  });
  assert.equal(s2.status, 200);

  let d = await rpc("datos", { p_token: token, p_desde: null });
  assert.equal(d.body.ajustes.um, 21);
  assert.equal(d.body.ajustes.px["HA-01"], 23000);
  assert.equal(d.body.ajustes.px["AZ-01"], 39000);

  await rpc("guardar_ajuste_sub", { p_token: token, p_clave: "px", p_sub: "HA-01", p_valor: null });
  d = await rpc("datos", { p_token: token, p_desde: null });
  assert.equal(d.body.ajustes.px["HA-01"], undefined);
  assert.equal(d.body.ajustes.px["AZ-01"], 39000);

  await rpc("guardar_ajuste", { p_token: token, p_clave: "um", p_valor: null });
  d = await rpc("datos", { p_token: token, p_desde: null });
  assert.equal(d.body.ajustes.um, undefined);
});

test("sesión inválida en escrituras", async () => {
  const r = await rpc("guardar_pedido", { p_token: "x", p: { cliente: "X" } });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "28000");
});

test("sha256 del token no se guarda en claro", async () => {
  const login = await rpc("entrar", { p_codigo: CODIGO }, { "CF-Connecting-IP": "203.0.113.14" });
  const token = login.body.token;
  const hash = createHash("sha256").update(token).digest("hex");
  const q = await run("npx", [
    "wrangler",
    "d1",
    "execute",
    "dolcethel",
    "--local",
    "--persist-to",
    PERSIST,
    "--json",
    "--command",
    `SELECT token_hash FROM app_private_sesiones WHERE token_hash = '${hash}'`,
  ]);
  assert.match(q.out, new RegExp(hash));
  assert.doesNotMatch(q.out, new RegExp(token));
});
