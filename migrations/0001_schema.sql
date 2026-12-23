-- Dolcethel: esquema SQLite / Cloudflare D1 (Etapa 2A).
-- Traducido desde el respaldo /workspace/supabase-backups/2026-12-20/dolcethel/schema.sql
-- (esquema al 20/12; confirmar contra el respaldo fresco 2026-12-23 antes de aplicar).
-- Tipos: bigint/identity -> INTEGER; uuid/timestamptz/date/time/jsonb -> TEXT (ISO);
-- boolean -> INTEGER 0/1; numeric -> REAL. Tablas app_private.* -> app_private_*.
-- IDs originales se conservan (sin AUTOINCREMENT).
PRAGMA foreign_keys = ON;

CREATE TABLE clientes (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  telefono TEXT,
  telefono_norm TEXT GENERATED ALWAYS AS (NULLIF(substr(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(COALESCE(telefono,''),' ',''),'-',''),'(',''),')',''),'+',''),'.',''),'/',''),'a',''),'_',''),'*',''),'#',''), -10), '')) STORED,
  canal_origen TEXT CHECK (canal_origen IN ('whatsapp','instagram','otro')),
  notas TEXT,
  creado_en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE TABLE pedidos (
  id TEXT PRIMARY KEY,
  clave_envio TEXT UNIQUE,
  numero INTEGER NOT NULL UNIQUE,
  numero_crm INTEGER,
  cliente_id TEXT NOT NULL REFERENCES clientes(id) ON DELETE RESTRICT,
  fecha_pedido TEXT NOT NULL DEFAULT (date('now','-3 hours')),
  mes_hoja TEXT,
  fecha_entrega TEXT,
  hora_entrega TEXT,
  modalidad TEXT NOT NULL DEFAULT 'Retiro' CHECK (modalidad IN ('Retiro','Delivery')),
  calle TEXT,
  nro TEXT,
  zona TEXT,
  referencias TEXT,
  envio REAL NOT NULL DEFAULT 0 CHECK (envio >= 0),
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','entregado','cancelado','perdido','devuelto','no_retiro','potencial')),
  total REAL NOT NULL DEFAULT 0 CHECK (total >= 0),
  forma_pago TEXT,
  prioridad TEXT,
  observaciones TEXT,
  descuento_stock TEXT NOT NULL DEFAULT '{}',
  pago_desconocido INTEGER NOT NULL DEFAULT 0,
  origen TEXT NOT NULL DEFAULT 'app',
  revisar INTEGER NOT NULL DEFAULT 0,
  nota_migracion TEXT,
  creado_en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
  actualizado_en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
  entregado_en TEXT
);

CREATE TABLE pedido_items (
  id TEXT PRIMARY KEY,
  pedido_id TEXT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  producto_nombre TEXT NOT NULL,
  porciones INTEGER CHECK (porciones IS NULL OR porciones > 0),
  cantidad INTEGER NOT NULL DEFAULT 1 CHECK (cantidad > 0),
  subtotal REAL NOT NULL DEFAULT 0,
  decoracion TEXT,
  detalle TEXT
);

CREATE TABLE pagos (
  id TEXT PRIMARY KEY,
  pedido_id TEXT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  monto REAL NOT NULL CHECK (monto > 0),
  fecha TEXT NOT NULL DEFAULT (date('now','-3 hours')),
  tipo TEXT NOT NULL DEFAULT 'saldo' CHECK (tipo IN ('sena','saldo','migrado')),
  forma TEXT,
  creado_en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE TABLE productos (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  categoria TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  costo_material REAL,
  costo_empaque REAL,
  precio_estandar REAL,
  precio_personalizado REAL,
  precio_emergencia REAL
);

CREATE TABLE auditoria (
  id INTEGER PRIMARY KEY,
  tabla TEXT NOT NULL,
  registro TEXT,
  accion TEXT NOT NULL,
  antes TEXT,
  despues TEXT,
  en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE TABLE ajustes (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL,
  actualizado_en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE TABLE app_private_avisos_bloqueo (
  id INTEGER PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('ip','global')),
  ip TEXT,
  intentos INTEGER,
  en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
  request_id INTEGER
);

CREATE TABLE app_private_config (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  codigo_hash TEXT NOT NULL
);

CREATE TABLE app_private_intentos (
  id INTEGER PRIMARY KEY,
  ip TEXT,
  en TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE TABLE app_private_sesiones (
  token_hash TEXT PRIMARY KEY,
  creada TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
  vence TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now','+180 days')),
  ultimo_uso TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);

CREATE INDEX intentos_en_idx ON app_private_intentos (en);
CREATE INDEX auditoria_en_idx ON auditoria (en DESC);
CREATE INDEX clientes_tel_idx ON clientes (telefono_norm);
CREATE INDEX clientes_nombre_idx ON clientes (lower(nombre));
CREATE INDEX pagos_pedido_idx ON pagos (pedido_id);
CREATE INDEX items_pedido_idx ON pedido_items (pedido_id);
CREATE INDEX pedidos_entrega_idx ON pedidos (fecha_entrega);
CREATE INDEX pedidos_cliente_idx ON pedidos (cliente_id);
CREATE INDEX pedidos_act_idx ON pedidos (actualizado_en);

-- Sellos equivalentes a app_private.trg_sello()
CREATE TRIGGER pedidos_sello_upd AFTER UPDATE ON pedidos FOR EACH ROW
BEGIN
  UPDATE pedidos SET actualizado_en = strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
    entregado_en = CASE WHEN NEW.estado = 'entregado' AND OLD.estado IS NOT 'entregado'
                        THEN strftime('%Y-%m-%dT%H:%M:%f+00:00','now') ELSE NEW.entregado_en END
  WHERE id = NEW.id;
END;
CREATE TRIGGER ajustes_sello_upd AFTER UPDATE ON ajustes FOR EACH ROW
BEGIN
  UPDATE ajustes SET actualizado_en = strftime('%Y-%m-%dT%H:%M:%f+00:00','now') WHERE clave = NEW.clave;
END;
