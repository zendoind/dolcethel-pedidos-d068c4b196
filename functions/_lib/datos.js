import { parseJsonValue } from "./http.js";
import { validar } from "./auth.js";

function asBool(v) {
  return v === true || v === 1 || v === "1";
}

function maxIso(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

export async function datos(db, token, desde) {
  await validar(db, token);
  const completo = desde == null || desde === "";
  let vDesde = null;
  if (!completo) {
    const t = new Date(desde);
    if (!Number.isNaN(t.getTime())) {
      vDesde = new Date(t.getTime() - 2 * 60 * 1000).toISOString().replace("Z", "+00:00");
    }
  }

  const maxPed = await db.prepare("SELECT MAX(actualizado_en) AS m FROM pedidos").first();
  const maxAj = await db.prepare("SELECT MAX(actualizado_en) AS m FROM ajustes").first();
  const hasta = maxIso(maxPed?.m, maxAj?.m) || "1970-01-01T00:00:00.000+00:00";

  let pedidosSql = `
    SELECT p.*, c.nombre AS cliente, c.telefono AS telefono
    FROM pedidos p
    JOIN clientes c ON c.id = p.cliente_id
  `;
  const binds = [];
  if (vDesde) {
    pedidosSql += " WHERE p.actualizado_en > ?";
    binds.push(vDesde);
  }
  pedidosSql += " ORDER BY p.creado_en, p.numero";
  const pedidosRows = (await db.prepare(pedidosSql).bind(...binds).all()).results || [];

  const ids = pedidosRows.map((p) => p.id);
  const itemsBy = new Map();
  const pagosBy = new Map();
  if (ids.length) {
    const idJson = JSON.stringify(ids);
    const items = (
      await db
        .prepare(
          `SELECT * FROM pedido_items
           WHERE pedido_id IN (SELECT value FROM json_each(?))
           ORDER BY id`,
        )
        .bind(idJson)
        .all()
    ).results || [];
    for (const it of items) {
      if (!itemsBy.has(it.pedido_id)) itemsBy.set(it.pedido_id, []);
      itemsBy.get(it.pedido_id).push({
        p: it.producto_nombre,
        n: it.porciones,
        q: it.cantidad,
        t: Number(it.subtotal) || 0,
        dec: it.decoracion,
        det: it.detalle,
      });
    }
    const pagos = (
      await db
        .prepare(
          `SELECT pedido_id, monto, tipo, forma FROM pagos
           WHERE pedido_id IN (SELECT value FROM json_each(?))`,
        )
        .bind(idJson)
        .all()
    ).results || [];
    for (const g of pagos) {
      if (!pagosBy.has(g.pedido_id)) pagosBy.set(g.pedido_id, []);
      pagosBy.get(g.pedido_id).push({
        monto: Number(g.monto) || 0,
        tipo: g.tipo,
        forma: g.forma,
      });
    }
  }

  const pedidos = pedidosRows.map((p) => ({
    id: p.id,
    clave_envio: p.clave_envio,
    numero: p.numero,
    fecha_pedido: p.fecha_pedido,
    mes_hoja: p.mes_hoja,
    fecha_entrega: p.fecha_entrega,
    hora_entrega: p.hora_entrega,
    modalidad: p.modalidad,
    calle: p.calle,
    nro: p.nro,
    zona: p.zona,
    referencias: p.referencias,
    envio: Number(p.envio) || 0,
    estado: p.estado,
    total: Number(p.total) || 0,
    forma_pago: p.forma_pago,
    prioridad: p.prioridad,
    observaciones: p.observaciones,
    descuento_stock: parseJsonValue(p.descuento_stock, {}),
    pago_desconocido: asBool(p.pago_desconocido),
    revisar: asBool(p.revisar),
    origen: p.origen,
    creado_en: p.creado_en,
    cliente: p.cliente,
    telefono: p.telefono,
    items: itemsBy.get(p.id) || [],
    pagos: pagosBy.get(p.id) || [],
  }));

  let ajustes;
  let incluirAjustes = completo;
  if (!completo && vDesde) {
    const reciente = await db
      .prepare("SELECT 1 AS n FROM ajustes WHERE actualizado_en > ? LIMIT 1")
      .bind(vDesde)
      .first();
    incluirAjustes = Boolean(reciente);
  } else if (!completo && !vDesde) {
    incluirAjustes = true;
  }
  if (incluirAjustes) {
    const rows = (await db.prepare("SELECT clave, valor FROM ajustes").all()).results || [];
    ajustes = {};
    for (const r of rows) ajustes[r.clave] = parseJsonValue(r.valor, r.valor);
  }

  const out = { hasta, completo, pedidos };
  if (ajustes !== undefined) out.ajustes = ajustes;
  return out;
}
