# Dolcethel · pedidos

ERP interno de Dolcethel. Esta rama migra el backend de Supabase RPCs a **Cloudflare Pages Functions + D1**.

Producción actual (GitHub Pages + Supabase) no se toca hasta que el dueño pruebe y apruebe el corte.

## Qué hay en esta rama

- `index.html` llama a `/api/entrar`, `/api/datos`, `/api/guardar_pedido`, `/api/guardar_ajuste` y `/api/guardar_ajuste_sub`.
- Las Functions viven en `functions/api/` y usan el binding D1 `DB`.
- El esquema SQLite ya aplicado en D1 `dolcethel` está copiado en `migrations/0001_schema.sql`. **No aplicar esa migración sobre la base de producción**: las tablas ya existen.

## Desarrollo local

```bash
npm install
npx wrangler d1 execute dolcethel --local --file=./migrations/0001_schema.sql
npx wrangler pages dev . --port 8788
```

Cargá un hash bcrypt `$2a$` en `app_private_config` de la base local antes de probar el login.

## Cloudflare Pages

- Binding D1: `DB` → `dolcethel` (`08e2a257-f575-4fb0-b9c4-5dcdbf4c67f8`)
- Aviso de bloqueo (opcional): `AVISO_BLOQUEO_URL` y `AVISO_BLOQUEO_SECRET`. Si no están, el login sigue funcionando.
