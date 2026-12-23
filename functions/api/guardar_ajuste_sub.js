import { guardarAjusteSub } from "../_lib/ajustes.js";
import { errorResponse, json, readJson } from "../_lib/http.js";

export async function onRequestPost(context) {
  try {
    const body = await readJson(context.request);
    const result = await guardarAjusteSub(
      context.env.DB,
      body.p_token,
      body.p_clave,
      body.p_sub,
      body.p_valor,
    );
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function onRequest(context) {
  if (context.request.method === "POST") return onRequestPost(context);
  return json({ message: "Método no permitido", code: "405" }, 405);
}
