import { AppError, parseJsonValue } from "./http.js";
import { validar } from "./auth.js";
import { auditar, leerFila } from "./audit.js";

function valorTexto(valor) {
  return JSON.stringify(valor);
}

export async function guardarAjuste(db, token, clave, valor) {
  await validar(db, token);
  if (clave == null || String(clave) === "") {
    throw new AppError("Falta la clave del ajuste");
  }
  const actual = await leerFila(db, "ajustes", "clave", clave);
  if (valor === null || valor === undefined) {
    if (actual) {
      await db.prepare("DELETE FROM ajustes WHERE clave = ?").bind(clave).run();
      await auditar(db, "ajustes", "DELETE", actual, null);
    }
    return null;
  }
  const texto = valorTexto(valor);
  if (actual) {
    await db.prepare("UPDATE ajustes SET valor = ? WHERE clave = ?").bind(texto, clave).run();
    const despues = await leerFila(db, "ajustes", "clave", clave);
    await auditar(db, "ajustes", "UPDATE", actual, despues);
  } else {
    await db.prepare("INSERT INTO ajustes(clave, valor) VALUES (?, ?)").bind(clave, texto).run();
    const despues = await leerFila(db, "ajustes", "clave", clave);
    await auditar(db, "ajustes", "INSERT", null, despues);
  }
  return null;
}

export async function guardarAjusteSub(db, token, clave, sub, valor) {
  await validar(db, token);
  if (clave == null || String(clave) === "") {
    throw new AppError("Falta la clave del ajuste");
  }
  if (sub == null || String(sub) === "") {
    throw new AppError("Falta la subclave del ajuste");
  }
  const actual = await leerFila(db, "ajustes", "clave", clave);
  if (valor === null || valor === undefined) {
    if (!actual) return null;
    const obj = parseJsonValue(actual.valor, {});
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      delete obj[sub];
    }
    await db.prepare("UPDATE ajustes SET valor = ? WHERE clave = ?").bind(JSON.stringify(obj ?? {}), clave).run();
    const despues = await leerFila(db, "ajustes", "clave", clave);
    await auditar(db, "ajustes", "UPDATE", actual, despues);
    return null;
  }
  if (!actual) {
    const nuevo = { [sub]: valor };
    await db.prepare("INSERT INTO ajustes(clave, valor) VALUES (?, ?)").bind(clave, JSON.stringify(nuevo)).run();
    const despues = await leerFila(db, "ajustes", "clave", clave);
    await auditar(db, "ajustes", "INSERT", null, despues);
    return null;
  }
  let obj = parseJsonValue(actual.valor, {});
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) obj = {};
  obj[sub] = valor;
  await db.prepare("UPDATE ajustes SET valor = ? WHERE clave = ?").bind(JSON.stringify(obj), clave).run();
  const despues = await leerFila(db, "ajustes", "clave", clave);
  await auditar(db, "ajustes", "UPDATE", actual, despues);
  return null;
}
