import { nowIso, parseJsonValue } from "./http.js";

function serializeRow(row) {
  if (!row) return null;
  const out = { ...row };
  if (typeof out.descuento_stock === "string") {
    out.descuento_stock = parseJsonValue(out.descuento_stock, {});
  }
  if (typeof out.valor === "string" && Object.prototype.hasOwnProperty.call(out, "clave")) {
    out.valor = parseJsonValue(out.valor, out.valor);
  }
  if (Object.prototype.hasOwnProperty.call(out, "pago_desconocido")) {
    out.pago_desconocido = Boolean(out.pago_desconocido);
  }
  if (Object.prototype.hasOwnProperty.call(out, "revisar")) {
    out.revisar = Boolean(out.revisar);
  }
  if (Object.prototype.hasOwnProperty.call(out, "activo")) {
    out.activo = Boolean(out.activo);
  }
  return out;
}

export async function auditar(db, tabla, accion, antes, despues) {
  const registro =
    (despues && (despues.id ?? despues.clave)) ??
    (antes && (antes.id ?? antes.clave)) ??
    null;
  await db
    .prepare(
      "INSERT INTO auditoria(tabla, registro, accion, antes, despues, en) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      tabla,
      registro == null ? null : String(registro),
      accion,
      accion === "INSERT" ? null : JSON.stringify(serializeRow(antes)),
      accion === "DELETE" ? null : JSON.stringify(serializeRow(despues)),
      nowIso(),
    )
    .run();
}

export async function leerFila(db, tabla, columna, valor) {
  return db.prepare(`SELECT * FROM ${tabla} WHERE ${columna} = ?`).bind(valor).first();
}
