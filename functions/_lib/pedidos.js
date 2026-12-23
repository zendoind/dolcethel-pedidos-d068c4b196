import { validar } from "./auth.js";
import { auditar, leerFila } from "./audit.js";
import {
  AppError,
  asNumber,
  digitsOnly,
  emptyToNull,
  fechaTucuman,
  last10,
  nowIso,
  parseJsonValue,
  uuid,
} from "./http.js";

async function buscarClientePorNombre(db, nombre) {
  const rows = (await db.prepare("SELECT * FROM clientes ORDER BY creado_en").all()).results || [];
  const target = nombre.toLowerCase();
  return rows.find((c) => String(c.nombre).toLowerCase() === target) || null;
}

async function upsertCliente(db, nombre, telefono) {
  const existente = await buscarClientePorNombre(db, nombre);
  if (!existente) {
    const id = uuid();
    await db
      .prepare("INSERT INTO clientes(id, nombre, telefono, creado_en) VALUES (?, ?, ?, ?)")
      .bind(id, nombre, telefono, nowIso())
      .run();
    return id;
  }
  if (telefono != null) {
    const actualNorm = existente.telefono_norm || last10(digitsOnly(existente.telefono) || "");
    if (actualNorm !== last10(telefono)) {
      await db.prepare("UPDATE clientes SET telefono = ? WHERE id = ?").bind(telefono, existente.id).run();
    }
  }
  return existente.id;
}

async function siguienteNumero(db) {
  const row = await db.prepare("SELECT COALESCE(MAX(numero), 0) AS n FROM pedidos").first();
  return Number(row?.n || 0) + 1;
}

async function insertarItems(db, pedidoId, items) {
  for (const it of items || []) {
    const porcionesRaw = it && it.n;
    let porciones = null;
    if (porcionesRaw !== undefined && porcionesRaw !== null && String(porcionesRaw) !== "" && String(porcionesRaw) !== "0") {
      const n = parseInt(porcionesRaw, 10);
      if (Number.isFinite(n) && n > 0) porciones = n;
    }
    const cantidad = Math.max(parseInt(it && it.q, 10) || 1, 1);
    await db
      .prepare(
        `INSERT INTO pedido_items(id, pedido_id, producto_nombre, porciones, cantidad, subtotal, decoracion, detalle)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        uuid(),
        pedidoId,
        emptyToNull(it && it.p) || "Sin especificar",
        porciones,
        cantidad,
        asNumber(it && it.t, 0),
        emptyToNull(it && it.dec),
        emptyToNull(it && it.det),
      )
      .run();
  }
}

async function borrarPagosTipo(db, pedidoId, tipos) {
  const actuales = (
    await db
      .prepare(
        `SELECT * FROM pagos WHERE pedido_id = ? AND tipo IN (SELECT value FROM json_each(?))`,
      )
      .bind(pedidoId, JSON.stringify(tipos))
      .all()
  ).results || [];
  for (const pago of actuales) {
    await db.prepare("DELETE FROM pagos WHERE id = ?").bind(pago.id).run();
    await auditar(db, "pagos", "DELETE", pago, null);
  }
}

async function insertarPago(db, pedidoId, monto, tipo, forma) {
  const id = uuid();
  const fecha = fechaTucuman();
  await db
    .prepare(
      "INSERT INTO pagos(id, pedido_id, monto, fecha, tipo, forma, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, pedidoId, monto, fecha, tipo, forma, nowIso())
    .run();
  const despues = await leerFila(db, "pagos", "id", id);
  await auditar(db, "pagos", "INSERT", null, despues);
}

export async function guardarPedido(db, token, p) {
  await validar(db, token);
  const payload = p && typeof p === "object" ? p : {};
  const nombre = String(payload.cliente ?? "").trim();
  const telefono = digitsOnly(payload.telefono);
  if (!nombre) throw new AppError("Falta el nombre del cliente");

  const total = asNumber(payload.total, 0);
  const sena = asNumber(payload.sena, 0);
  if (total < 0) throw new AppError("Total inválido");
  if (sena < 0 || sena > total) throw new AppError("La seña debe estar entre 0 y el total");
  const estado = emptyToNull(payload.estado) || "pendiente";

  const clienteId = await upsertCliente(db, nombre, telefono);

  let pedidoId = emptyToNull(payload.id);
  let clave = null;
  if (!pedidoId) {
    clave = emptyToNull(payload.clave_envio) || uuid();
    const existente = await db.prepare("SELECT id FROM pedidos WHERE clave_envio = ?").bind(clave).first();
    if (existente) pedidoId = existente.id;
  }

  const descuento = payload.descuento_stock == null ? {} : payload.descuento_stock;
  const descuentoTxt = typeof descuento === "string" ? descuento : JSON.stringify(descuento);
  const modalidad = emptyToNull(payload.modalidad) || "Retiro";
  const envio = asNumber(payload.envio, 0);
  const formaPago = emptyToNull(payload.forma_pago);

  if (!pedidoId) {
    pedidoId = uuid();
    const numero = await siguienteNumero(db);
    const ahora = nowIso();
    const fechaPedido = emptyToNull(payload.fecha_pedido) || fechaTucuman();
    const entregadoEn = estado === "entregado" ? ahora : null;
    await db
      .prepare(
        `INSERT INTO pedidos(
           id, clave_envio, numero, cliente_id, fecha_pedido, fecha_entrega, hora_entrega, modalidad,
           calle, nro, zona, referencias, envio, estado, total, forma_pago, prioridad, observaciones,
           descuento_stock, creado_en, actualizado_en, entregado_en
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        pedidoId,
        clave,
        numero,
        clienteId,
        fechaPedido,
        emptyToNull(payload.fecha_entrega),
        emptyToNull(payload.hora_entrega),
        modalidad,
        emptyToNull(payload.calle),
        emptyToNull(payload.nro),
        emptyToNull(payload.zona),
        emptyToNull(payload.referencias),
        envio,
        estado,
        total,
        formaPago,
        emptyToNull(payload.prioridad),
        emptyToNull(payload.observaciones),
        descuentoTxt,
        ahora,
        ahora,
        entregadoEn,
      )
      .run();
  } else {
    const antes = await leerFila(db, "pedidos", "id", pedidoId);
    if (!antes) throw new AppError("El pedido ya no existe");
    const prioridad = emptyToNull(payload.prioridad) || antes.prioridad;
    const pagoDesconocido = estado === "pendiente" ? 0 : antes.pago_desconocido;
    await db
      .prepare(
        `UPDATE pedidos SET
           cliente_id = ?, fecha_entrega = ?, hora_entrega = ?, modalidad = ?,
           calle = ?, nro = ?, zona = ?, referencias = ?, envio = ?, estado = ?, total = ?,
           forma_pago = ?, prioridad = ?, observaciones = ?, descuento_stock = ?, pago_desconocido = ?
         WHERE id = ?`,
      )
      .bind(
        clienteId,
        emptyToNull(payload.fecha_entrega),
        emptyToNull(payload.hora_entrega),
        modalidad,
        emptyToNull(payload.calle),
        emptyToNull(payload.nro),
        emptyToNull(payload.zona),
        emptyToNull(payload.referencias),
        envio,
        estado,
        total,
        formaPago,
        prioridad,
        emptyToNull(payload.observaciones),
        descuentoTxt,
        pagoDesconocido,
        pedidoId,
      )
      .run();
    const despues = await leerFila(db, "pedidos", "id", pedidoId);
    await auditar(db, "pedidos", "UPDATE", antes, despues);
    if (Object.prototype.hasOwnProperty.call(payload, "items")) {
      await db.prepare("DELETE FROM pedido_items WHERE pedido_id = ?").bind(pedidoId).run();
    }
  }

  if (Object.prototype.hasOwnProperty.call(payload, "items")) {
    const hay = await db.prepare("SELECT 1 AS n FROM pedido_items WHERE pedido_id = ? LIMIT 1").bind(pedidoId).first();
    if (!hay) await insertarItems(db, pedidoId, Array.isArray(payload.items) ? payload.items : []);
  }

  await borrarPagosTipo(db, pedidoId, ["sena", "saldo"]);
  if (sena > 0) await insertarPago(db, pedidoId, sena, "sena", formaPago);

  const ped = await leerFila(db, "pedidos", "id", pedidoId);
  const desc = Boolean(ped && (ped.pago_desconocido === 1 || ped.pago_desconocido === true));
  if (estado === "entregado" && !desc) {
    const sum = await db.prepare("SELECT COALESCE(SUM(monto), 0) AS s FROM pagos WHERE pedido_id = ?").bind(pedidoId).first();
    const restante = total - Number(sum?.s || 0);
    if (restante > 0) await insertarPago(db, pedidoId, restante, "saldo", formaPago);
  }

  const final = await db.prepare("SELECT id, numero FROM pedidos WHERE id = ?").bind(pedidoId).first();
  return { id: final.id, numero: final.numero };
}

export function parseDescuento(valor) {
  return parseJsonValue(valor, {});
}
