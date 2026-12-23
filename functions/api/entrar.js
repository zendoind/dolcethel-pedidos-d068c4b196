import { entrar } from "../_lib/auth.js";
import { errorResponse, json, readJson } from "../_lib/http.js";

export async function onRequestPost(context) {
  try {
    const body = await readJson(context.request);
    const result = await entrar(context.env.DB, context.env, context.request, body.p_codigo);
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function onRequest(context) {
  if (context.request.method === "POST") return onRequestPost(context);
  return json({ message: "Método no permitido", code: "405" }, 405);
}
