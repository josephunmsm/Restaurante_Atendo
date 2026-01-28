// =======================================================
// ATENDO - DATABASE MANAGER (SQLite)
// =======================================================

const Database = require('better-sqlite3');
const path = require('path');

// Crear/abrir base de datos
const db = new Database(path.join(__dirname, 'atendo.db'), { verbose: console.log });

// Habilitar foreign keys
db.pragma('foreign_keys = ON');

// =======================================================
// CREAR TABLAS
// =======================================================

function initDatabase() {
  console.log('📦 Inicializando base de datos...');

  // Tabla: zonas
  db.exec(`
    CREATE TABLE IF NOT EXISTS zonas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      descripcion TEXT DEFAULT '',
      modo TEXT DEFAULT 'libre',
      max_alertas_cola INTEGER DEFAULT 5,
      estado TEXT DEFAULT 'activa',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  // Tabla: mesas
  db.exec(`
    CREATE TABLE IF NOT EXISTS mesas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mesa_id TEXT NOT NULL UNIQUE,
      codigo TEXT NOT NULL UNIQUE,
      numero INTEGER NOT NULL,
      zona_id INTEGER,
      capacidad INTEGER DEFAULT 4,
      estado TEXT DEFAULT 'disponible',
      activa INTEGER DEFAULT 1,
      mozo_asignado_id TEXT,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (zona_id) REFERENCES zonas(id) ON DELETE SET NULL
    )
  `);

  // Tabla: sesiones
  db.exec(`
    CREATE TABLE IF NOT EXISTS sesiones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sesion_id TEXT NOT NULL UNIQUE,
      mesa_id TEXT NOT NULL,
      nombre_comensal_principal TEXT NOT NULL,
      comensales_incorporados TEXT DEFAULT '[]',
      estado TEXT DEFAULT 'activa',
      creada_por TEXT,
      monto_cuenta REAL DEFAULT 0,
      created_at DATETIME DEFAULT (datetime('now')),
      closed_at DATETIME,
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE
    )
  `);

  // Tabla: alertas
  db.exec(`
    CREATE TABLE IF NOT EXISTS alertas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alerta_id TEXT NOT NULL UNIQUE,
      mesa_id TEXT NOT NULL,
      sesion_id TEXT,
      tipo TEXT NOT NULL,
      prioridad TEXT NOT NULL,
      estado TEXT DEFAULT 'pendiente',
      mozo_asignado TEXT,
      zona_asignada INTEGER,
      created_at DATETIME DEFAULT (datetime('now')),
      accepted_at DATETIME,
      completed_at DATETIME,
      notas TEXT,
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE,
      FOREIGN KEY (sesion_id) REFERENCES sesiones(sesion_id) ON DELETE SET NULL,
      FOREIGN KEY (zona_asignada) REFERENCES zonas(id) ON DELETE SET NULL
    )
  `);

  // =====================================================
  // AGREGAR COLUMNAS FALTANTES A ALERTAS (si no existen)
  // =====================================================

  // Función helper para agregar columna solo si no existe
  const agregarColumnaSegura = (nombreColumna, definicion) => {
    try {
      db.exec(`ALTER TABLE alertas ADD COLUMN ${nombreColumna} ${definicion}`);
      console.log(`  ✅ Columna '${nombreColumna}' agregada`);
    } catch (error) {
      // Columna ya existe, ignorar
      if (!error.message.includes('duplicate column')) {
        console.error(`  ⚠️ Error al agregar '${nombreColumna}':`, error.message);
      }
    }
  };

  console.log('🔧 Verificando columnas de alertas...');

  // Campos para control de reasignaciones
  agregarColumnaSegura('reasignaciones', 'INTEGER DEFAULT 0');
  agregarColumnaSegura('historial_mozos', "TEXT DEFAULT '[]'");

  // Campos para alertas especiales
  agregarColumnaSegura('alerta_admin', 'INTEGER DEFAULT 0');
  agregarColumnaSegura('critica', 'INTEGER DEFAULT 0');

  // Campos para alertas de módulos (cocina, bar, etc.)
  agregarColumnaSegura('modulo_id', 'TEXT');
  agregarColumnaSegura('modulo_nombre', 'TEXT');
  agregarColumnaSegura('modulo_icono', 'TEXT');
  agregarColumnaSegura('modulo_color', 'TEXT');

  // Campo para alertas de cuenta (monto a pagar)
  agregarColumnaSegura('monto', 'REAL');

  // Campo para cliente presencial (sin sesión QR)
  agregarColumnaSegura('cliente_presencial', 'INTEGER DEFAULT 0');

  console.log('✅ Verificación de columnas completada');

  // Tabla: mozos
  db.exec(`
    CREATE TABLE IF NOT EXISTS mozos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mozo_id TEXT NOT NULL UNIQUE,
      nombre TEXT NOT NULL,
      zona_id INTEGER,
      estado TEXT DEFAULT 'disponible',
      activo INTEGER DEFAULT 1,
      alertas_activas INTEGER DEFAULT 0,
      mesas_asignadas TEXT DEFAULT '[]',
      reasignaciones_realizadas INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (zona_id) REFERENCES zonas(id) ON DELETE SET NULL
    )
  `);

  // Tabla: modulos
  db.exec(`
    CREATE TABLE IF NOT EXISTS modulos (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      icono TEXT NOT NULL,
      tipo TEXT NOT NULL,
      color TEXT NOT NULL,
      activo INTEGER DEFAULT 1,
      orden INTEGER DEFAULT 0,
      descripcion TEXT DEFAULT '',
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  // Tabla: encuestas
  db.exec(`
    CREATE TABLE IF NOT EXISTS encuestas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      encuesta_id TEXT NOT NULL UNIQUE,
      mesa_id TEXT NOT NULL,
      sesion_id TEXT,
      calificacion_atencion INTEGER NOT NULL,
      calificacion_platos INTEGER NOT NULL,
      comentarios TEXT DEFAULT '',
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE,
      FOREIGN KEY (sesion_id) REFERENCES sesiones(sesion_id) ON DELETE SET NULL
    )
  `);

  // Tabla: categorias (para el menú)
  db.exec(`
    CREATE TABLE IF NOT EXISTS categorias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      orden INTEGER DEFAULT 0,
      activa INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  // Tabla: productos (items del menú)
  db.exec(`
    CREATE TABLE IF NOT EXISTS productos (
      id TEXT PRIMARY KEY,
      categoria_id INTEGER,
      nombre TEXT NOT NULL,
      descripcion TEXT DEFAULT '',
      precio REAL NOT NULL,
      destino TEXT DEFAULT 'cocina',
      activo INTEGER DEFAULT 1,
      orden INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE SET NULL
    )
  `);

  // Tabla de variantes de producto (opcional por producto)
  db.exec(`
    CREATE TABLE IF NOT EXISTS variantes_producto (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      producto_id TEXT NOT NULL,
      nombre TEXT NOT NULL,
      precio REAL NOT NULL,
      orden INTEGER DEFAULT 0,
      activa INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE
    )
  `);

  // Tabla: pedidos (uno por destino: cocina o bar)
  // NOTA: mesa_id y sesion_id pueden ser NULL para pedidos "para llevar"
  db.exec(`
    CREATE TABLE IF NOT EXISTS pedidos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mesa_id TEXT,
      sesion_id TEXT,
      mozo_id INTEGER,
      destino_modulo TEXT NOT NULL,
      estado TEXT DEFAULT 'pendiente',
      origen TEXT NOT NULL,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE,
      FOREIGN KEY (sesion_id) REFERENCES sesiones(sesion_id) ON DELETE CASCADE,
      FOREIGN KEY (mozo_id) REFERENCES mozos(id) ON DELETE SET NULL
    )
  `);

  // Migración: Si la tabla ya existe con NOT NULL, recrearla
  try {
    const tableInfo = db.prepare("PRAGMA table_info(pedidos)").all();
    const mesaIdCol = tableInfo.find(col => col.name === 'mesa_id');

    if (mesaIdCol && mesaIdCol.notnull === 1) {
      console.log('🔧 Migrando tabla pedidos para permitir NULL en mesa_id y sesion_id...');

      db.exec(`ALTER TABLE pedidos RENAME TO pedidos_old`);

      db.exec(`
        CREATE TABLE pedidos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mesa_id TEXT,
          sesion_id TEXT,
          mozo_id INTEGER,
          destino_modulo TEXT NOT NULL,
          estado TEXT DEFAULT 'pendiente',
          origen TEXT NOT NULL,
          tipo TEXT DEFAULT 'mesa',
          created_at DATETIME DEFAULT (datetime('now')),
          updated_at DATETIME DEFAULT (datetime('now')),
          FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE,
          FOREIGN KEY (sesion_id) REFERENCES sesiones(sesion_id) ON DELETE CASCADE,
          FOREIGN KEY (mozo_id) REFERENCES mozos(id) ON DELETE SET NULL
        )
      `);

      db.exec(`
        INSERT INTO pedidos (id, mesa_id, sesion_id, mozo_id, destino_modulo, estado, origen, created_at, updated_at)
        SELECT id, mesa_id, sesion_id, mozo_id, destino_modulo, estado, origen, created_at, updated_at
        FROM pedidos_old
      `);

      db.exec(`DROP TABLE pedidos_old`);

      console.log('✅ Migración de tabla pedidos completada');
    }
  } catch (error) {
    if (!error.message.includes('no such table')) {
      console.log('ℹ️ Tabla pedidos ya está correcta o no requiere migración');
    }
  }

  // Tabla: items de cada pedido
  db.exec(`
    CREATE TABLE IF NOT EXISTS pedido_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pedido_id INTEGER NOT NULL,
      producto_id TEXT NOT NULL,
      variante_id INTEGER,
      cantidad INTEGER NOT NULL,
      precio_unitario REAL NOT NULL,
      nota TEXT,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE,
      FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE,
      FOREIGN KEY (variante_id) REFERENCES variantes_producto(id) ON DELETE SET NULL
    )
  `);

  // =====================================================
  // AGREGAR COLUMNAS A PEDIDO_ITEMS (para tracking de estado)
  // =====================================================

  const agregarColumnaPedidoItems = (nombreColumna, definicion) => {
    try {
      db.exec(`ALTER TABLE pedido_items ADD COLUMN ${nombreColumna} ${definicion}`);
      console.log(`  ✅ Columna '${nombreColumna}' agregada a pedido_items`);
    } catch (error) {
      if (!error.message.includes('duplicate column')) {
        console.error(`  ⚠️ Error al agregar '${nombreColumna}':`, error.message);
      }
    }
  };

  console.log('🔧 Verificando columnas de pedido_items...');
  agregarColumnaPedidoItems('estado', "TEXT DEFAULT 'pendiente'");
  agregarColumnaPedidoItems('updated_at', "DATETIME DEFAULT (datetime('now'))");

  // Columnas para devoluciones/rectificaciones
  agregarColumnaPedidoItems('devuelto', "INTEGER DEFAULT 0");
  agregarColumnaPedidoItems('motivo_devolucion', "TEXT");
  agregarColumnaPedidoItems('correccion_necesaria', "TEXT");
  agregarColumnaPedidoItems('devuelto_at', "DATETIME");
  agregarColumnaPedidoItems('veces_devuelto', "INTEGER DEFAULT 0");

  // Columnas para cortesía y cancelación de items individuales
  agregarColumnaPedidoItems('es_cortesia', "INTEGER DEFAULT 0");
  agregarColumnaPedidoItems('motivo_cortesia', "TEXT");
  agregarColumnaPedidoItems('cancelado', "INTEGER DEFAULT 0");
  agregarColumnaPedidoItems('motivo_cancelacion', "TEXT");

  // Tabla: borradores de pedidos (temporales)
  db.exec(`
    CREATE TABLE IF NOT EXISTS pedidos_borrador (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mesa_id TEXT NOT NULL,
      mozo_id INTEGER,
      items_json TEXT NOT NULL,
      updated_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE CASCADE,
      FOREIGN KEY (mozo_id) REFERENCES mozos(id) ON DELETE SET NULL
    )
  `);

  console.log('✅ Tablas creadas correctamente');

  // =====================================================
  // AGREGAR COLUMNAS A SESIONES (para origen de activación)
  // =====================================================

  const agregarColumnaSesiones = (nombreColumna, definicion) => {
    try {
      db.exec(`ALTER TABLE sesiones ADD COLUMN ${nombreColumna} ${definicion}`);
      console.log(`  ✅ Columna sesiones.'${nombreColumna}' agregada`);
    } catch (error) {
      if (!error.message.includes('duplicate column')) {
        console.error(`  ⚠️ Error al agregar '${nombreColumna}':`, error.message);
      }
    }
  };

  console.log('🔧 Verificando columnas de sesiones...');

  // Campo para saber cómo se activó la sesión
  agregarColumnaSesiones('origen', "TEXT DEFAULT 'qr_cliente'");
  // Valores: 'qr_cliente', 'mozo_manual', 'pos_manual', 'admin_manual'

  // Campo para saber quién activó la sesión (si fue manual)
  agregarColumnaSesiones('activada_por', 'INTEGER');
  // ID del mozo que activó (NULL si fue por QR)

  console.log('✅ Verificación de columnas de sesiones completada');

  // =====================================================
  // AGREGAR COLUMNAS A PEDIDOS (para POS)
  // =====================================================

  const agregarColumnaPedidos = (nombreColumna, definicion) => {
    try {
      db.exec(`ALTER TABLE pedidos ADD COLUMN ${nombreColumna} ${definicion}`);
      console.log(`  ✅ Columna pedidos.'${nombreColumna}' agregada`);
    } catch (error) {
      if (!error.message.includes('duplicate column')) {
        console.error(`  ⚠️ Error al agregar '${nombreColumna}':`, error.message);
      }
    }
  };

  console.log('🔧 Verificando columnas de pedidos...');

  // Tipo de pedido: 'mesa' o 'para_llevar'
  agregarColumnaPedidos('tipo', "TEXT DEFAULT 'mesa'");

  // Urgente: si el cliente reclamó por demora
  agregarColumnaPedidos('urgente', "INTEGER DEFAULT 0");

  // Motivo de urgencia
  agregarColumnaPedidos('motivo_urgente', "TEXT");

  // Fecha en que se marcó como urgente
  agregarColumnaPedidos('urgente_at', "DATETIME");

  // ===== CORTESÍA =====
  // Si el pedido es cortesía (no se cobra)
  agregarColumnaPedidos('es_cortesia', "INTEGER DEFAULT 0");

  // Motivo de la cortesía
  agregarColumnaPedidos('motivo_cortesia', "TEXT");

  // ===== CANCELACIÓN =====
  // Si el pedido fue cancelado
  agregarColumnaPedidos('cancelado', "INTEGER DEFAULT 0");

  // Motivo de cancelación
  agregarColumnaPedidos('motivo_cancelacion', "TEXT");

  // Quién canceló (mozo_id)
  agregarColumnaPedidos('cancelado_por', "INTEGER");

  // Fecha de cancelación
  agregarColumnaPedidos('cancelado_at', "DATETIME");

  console.log('✅ Verificación de columnas de pedidos completada');

  // =====================================================
  // TABLAS PARA SISTEMA DE COBROS
  // =====================================================

  // Tabla: cobros (registro de pagos)
  db.exec(`
    CREATE TABLE IF NOT EXISTS cobros (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sesion_id TEXT,
      pedido_id INTEGER,
      mesa_id TEXT,
      monto REAL NOT NULL,
      propina REAL DEFAULT 0,
      metodo_pago TEXT NOT NULL,
      tipo_comprobante TEXT NOT NULL,
      cliente_documento TEXT,
      cliente_nombre TEXT,
      cliente_direccion TEXT,
      cobrado_por TEXT,
      cobrado_en TEXT DEFAULT 'mesa',
      estado TEXT DEFAULT 'pendiente_comprobante',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (sesion_id) REFERENCES sesiones(sesion_id) ON DELETE CASCADE,
      FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE,
      FOREIGN KEY (mesa_id) REFERENCES mesas(mesa_id) ON DELETE SET NULL,
      FOREIGN KEY (cobrado_por) REFERENCES mozos(mozo_id) ON DELETE SET NULL
    )
  `);

  // Agregar columna pedido_id si no existe
  try {
    db.exec(`ALTER TABLE cobros ADD COLUMN pedido_id INTEGER`);
    console.log('  ✅ Columna pedido_id agregada a cobros');
  } catch (error) {
    // Columna ya existe
  }

  // Hacer sesion_id nullable si es NOT NULL
  try {
    const tableInfo = db.prepare("PRAGMA table_info(cobros)").all();
    const sesionIdCol = tableInfo.find(col => col.name === 'sesion_id');
    if (sesionIdCol && sesionIdCol.notnull === 1) {
      console.log('  📝 Migrando tabla cobros para permitir NULL en sesion_id...');
      // SQLite no permite ALTER COLUMN, así que la migración se hará con datos nuevos
    }
  } catch (error) {
    // Ignorar
  }

  console.log('  ✅ Tabla cobros creada/verificada');

  // Tabla: cobro_items (items incluidos en cada cobro)
  db.exec(`
    CREATE TABLE IF NOT EXISTS cobro_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cobro_id INTEGER NOT NULL,
      pedido_item_id INTEGER NOT NULL,
      cantidad INTEGER NOT NULL,
      precio_unitario REAL NOT NULL,
      subtotal REAL NOT NULL,
      FOREIGN KEY (cobro_id) REFERENCES cobros(id) ON DELETE CASCADE,
      FOREIGN KEY (pedido_item_id) REFERENCES pedido_items(id) ON DELETE CASCADE
    )
  `);
  console.log('  ✅ Tabla cobro_items creada/verificada');

  // Tabla: comprobantes (boletas/facturas emitidas)
  db.exec(`
    CREATE TABLE IF NOT EXISTS comprobantes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cobro_id INTEGER NOT NULL,
      tipo TEXT NOT NULL,
      serie TEXT,
      numero TEXT,
      cliente_documento TEXT,
      cliente_nombre TEXT,
      cliente_direccion TEXT,
      monto_total REAL NOT NULL,
      estado TEXT DEFAULT 'emitido',
      emitido_por TEXT,
      emitido_at DATETIME DEFAULT (datetime('now')),
      anulado_at DATETIME,
      motivo_anulacion TEXT,
      FOREIGN KEY (cobro_id) REFERENCES cobros(id) ON DELETE CASCADE,
      FOREIGN KEY (emitido_por) REFERENCES mozos(mozo_id) ON DELETE SET NULL
    )
  `);
  console.log('  ✅ Tabla comprobantes creada/verificada');

  // =====================================================
  // AGREGAR COLUMNA entregado_at A COMPROBANTES
  // =====================================================
  const agregarColumnaComprobantes = (nombreColumna, definicion) => {
    try {
      db.exec(`ALTER TABLE comprobantes ADD COLUMN ${nombreColumna} ${definicion}`);
      console.log(`  ✅ Columna '${nombreColumna}' agregada a comprobantes`);
    } catch (error) {
      if (!error.message.includes('duplicate column')) {
        console.error(`  ⚠️ Error al agregar '${nombreColumna}':`, error.message);
      }
    }
  };

  console.log('🔧 Verificando columnas de comprobantes...');
  agregarColumnaComprobantes('entregado_at', "DATETIME");
  agregarColumnaComprobantes('entregado_por', "TEXT");
  
  // =====================================================
  // AGREGAR COLUMNA cobrado A PEDIDO_ITEMS
  // =====================================================

  agregarColumnaPedidoItems('cobrado', "INTEGER DEFAULT 0");
  agregarColumnaPedidoItems('cobro_id', "INTEGER");

  console.log('✅ Sistema de cobros inicializado');

    // =====================================================
    // TABLAS PARA SEGURIDAD DE COMPROBANTES
    // =====================================================

    // Tabla: configuracion_seguridad (PIN de admin, bloqueos, etc.)
    db.exec(`
      CREATE TABLE IF NOT EXISTS configuracion_seguridad (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clave TEXT NOT NULL UNIQUE,
        valor TEXT NOT NULL,
        updated_at DATETIME DEFAULT (datetime('now'))
      )
    `);

    // Insertar PIN por defecto si no existe (1234)
    try {
      db.exec(`
        INSERT OR IGNORE INTO configuracion_seguridad (clave, valor)
        VALUES ('pin_admin', '1234')
      `);
      db.exec(`
        INSERT OR IGNORE INTO configuracion_seguridad (clave, valor)
        VALUES ('intentos_fallidos', '0')
      `);
      db.exec(`
        INSERT OR IGNORE INTO configuracion_seguridad (clave, valor)
        VALUES ('bloqueado_hasta', '')
      `);
    } catch (error) {
      // Ignorar si ya existen
    }
    console.log('  ✅ Tabla configuracion_seguridad creada/verificada');

    // Tabla: historial_comprobantes (auditoría de modificaciones/anulaciones)
    db.exec(`
      CREATE TABLE IF NOT EXISTS historial_comprobantes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        comprobante_id INTEGER NOT NULL,
        tipo_operacion TEXT NOT NULL,
        monto_original REAL NOT NULL,
        monto_nuevo REAL,
        motivo TEXT NOT NULL,
        nota_credito_id INTEGER,
        nuevo_comprobante_id INTEGER,
        ejecutado_por TEXT,
        autorizado_por TEXT DEFAULT 'admin',
        created_at DATETIME DEFAULT (datetime('now')),
        FOREIGN KEY (comprobante_id) REFERENCES comprobantes(id) ON DELETE CASCADE,
        FOREIGN KEY (nota_credito_id) REFERENCES notas_credito(id) ON DELETE SET NULL,
        FOREIGN KEY (nuevo_comprobante_id) REFERENCES comprobantes(id) ON DELETE SET NULL
      )
    `);
    console.log('  ✅ Tabla historial_comprobantes creada/verificada');

    // Tabla: notas_credito (para facturas anuladas o modificadas)
    db.exec(`
      CREATE TABLE IF NOT EXISTS notas_credito (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        comprobante_id INTEGER NOT NULL,
        serie TEXT NOT NULL,
        numero TEXT NOT NULL,
        motivo TEXT NOT NULL,
        monto REAL NOT NULL,
        estado TEXT DEFAULT 'emitida',
        emitido_por TEXT,
        created_at DATETIME DEFAULT (datetime('now')),
        FOREIGN KEY (comprobante_id) REFERENCES comprobantes(id) ON DELETE CASCADE
      )
    `);
    console.log('  ✅ Tabla notas_credito creada/verificada');

    console.log('✅ Sistema de seguridad de comprobantes inicializado');

    modulos.inicializarModulosDefault();
}

// =======================================================
// FUNCIONES DE ZONAS
// =======================================================

const zonas = {
  // Crear zona
  crear: (nombre, descripcion = '', modo = 'libre', max_alertas_cola = 5) => {
    const stmt = db.prepare(`
      INSERT INTO zonas (nombre, descripcion, modo, max_alertas_cola)
      VALUES (?, ?, ?, ?)
    `);
    const result = stmt.run(nombre, descripcion, modo, max_alertas_cola);
    return { 
      id: result.lastInsertRowid, 
      nombre,
      descripcion,
      modo,
      max_alertas_cola,
      estado: 'activa'
    };
  },

  // Obtener todas las zonas
  obtenerTodas: () => {
    const stmt = db.prepare('SELECT * FROM zonas ORDER BY nombre');
    return stmt.all();
  },

  // Obtener zona por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare('SELECT * FROM zonas WHERE id = ?');
    return stmt.get(id);
  },

  // ✅ AGREGAR ESTA FUNCIÓN AQUÍ
  actualizar: (id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.descripcion !== undefined) {
      campos.push('descripcion = ?');
      valores.push(datos.descripcion);
    }
    if (datos.modo !== undefined) {
      campos.push('modo = ?');
      valores.push(datos.modo);
    }
    if (datos.max_alertas_cola !== undefined) {
      campos.push('max_alertas_cola = ?');
      valores.push(datos.max_alertas_cola);
    }

    if (campos.length === 0) return zonas.obtenerPorId(id);

    campos.push("updated_at = datetime('now', 'localtime')");
    valores.push(id);

    const stmt = db.prepare(`
      UPDATE zonas SET ${campos.join(', ')} WHERE id = ?
    `);
    stmt.run(...valores);

    return zonas.obtenerPorId(id);
  },

  // Eliminar zona
  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM zonas WHERE id = ?');
    return stmt.run(id);
  }
};

// =======================================================
// FUNCIONES DE MESAS
// =======================================================

const mesas = {
  // Crear mesa
  crear: (mesa_id, codigo, numero, zona_id, capacidad = 4) => {
    const stmt = db.prepare(`
      INSERT INTO mesas (mesa_id, codigo, numero, zona_id, capacidad)
      VALUES (?, ?, ?, ?, ?)
    `);
    const result = stmt.run(mesa_id, codigo, numero, zona_id, capacidad);
    return { 
      id: result.lastInsertRowid, 
      mesa_id, 
      codigo,
      numero, 
      zona_id, 
      capacidad,
      estado: 'disponible',
      activa: true,
      mozo_asignado_id: null
    };
  },

  // Obtener todas las mesas
  obtenerTodas: () => {
    const stmt = db.prepare(`
      SELECT m.*, z.nombre as zona_nombre
      FROM mesas m
      LEFT JOIN zonas z ON m.zona_id = z.id
      ORDER BY m.numero
    `);
    return stmt.all();
  },

  // Obtener mesa por ID
  obtenerPorId: (mesa_id) => {
    const stmt = db.prepare(`
      SELECT m.*, z.nombre as zona_nombre
      FROM mesas m
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE m.mesa_id = ?
    `);
    return stmt.get(mesa_id);
  },

  // Actualizar mesa
  actualizar: (mesa_id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.numero !== undefined) {
      campos.push('numero = ?');
      valores.push(datos.numero);
    }
    if (datos.zona_id !== undefined) {
      campos.push('zona_id = ?');
      valores.push(datos.zona_id);
    }
    if (datos.capacidad !== undefined) {
      campos.push('capacidad = ?');
      valores.push(datos.capacidad);
    }
    if (datos.estado !== undefined) {
      campos.push('estado = ?');
      valores.push(datos.estado);
    }
    if (datos.mozo_asignado_id !== undefined) {
      campos.push('mozo_asignado_id = ?');
      valores.push(datos.mozo_asignado_id);
    }

    if (campos.length === 0) return;

    valores.push(mesa_id);

    const stmt = db.prepare(`
      UPDATE mesas SET ${campos.join(', ')} WHERE mesa_id = ?
    `);
    return stmt.run(...valores);
  },

  // Eliminar mesa
  eliminar: (mesa_id) => {
    const stmt = db.prepare('DELETE FROM mesas WHERE mesa_id = ?');
    return stmt.run(mesa_id);
  },

  // Obtener mesas con consumo pendiente de cobro (para caja)
  obtenerConConsumoPendiente: () => {
    const stmt = db.prepare(`
      SELECT 
        m.mesa_id,
        m.numero as mesa_numero,
        z.nombre as zona_nombre,
        s.sesion_id,
        s.nombre_comensal_principal,
        s.created_at as sesion_inicio,
        COUNT(DISTINCT pi.id) as total_items,
        SUM(CASE WHEN pi.cobrado = 0 AND (p.cancelado = 0 OR p.cancelado IS NULL) AND (p.es_cortesia = 0 OR p.es_cortesia IS NULL) AND (pi.cancelado = 0 OR pi.cancelado IS NULL) AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL) THEN pi.cantidad * pi.precio_unitario ELSE 0 END) as monto_pendiente,
        SUM(CASE WHEN pi.cobrado = 1 THEN pi.cantidad * pi.precio_unitario ELSE 0 END) as monto_cobrado
      FROM mesas m
      JOIN sesiones s ON m.mesa_id = s.mesa_id AND s.estado = 'activa'
      JOIN pedidos p ON s.sesion_id = p.sesion_id
      JOIN pedido_items pi ON p.id = pi.pedido_id
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE m.estado = 'ocupada'
      GROUP BY m.mesa_id
      HAVING monto_pendiente > 0
      ORDER BY m.numero
    `);
    return stmt.all();
  }
};

// =======================================================
// FUNCIONES DE SESIONES
// =======================================================

const sesiones = {
  // Crear sesión (con soporte para origen y activada_por)
  crear: (sesion_id, mesa_id, nombre_comensal_principal, origen = 'qr_cliente', activada_por = null) => {
    const stmt = db.prepare(`
      INSERT INTO sesiones (sesion_id, mesa_id, nombre_comensal_principal, origen, activada_por)
      VALUES (?, ?, ?, ?, ?)
    `);
    const result = stmt.run(sesion_id, mesa_id, nombre_comensal_principal, origen, activada_por);

    // Obtener la sesión completa con created_at
    return sesiones.obtenerPorId(sesion_id);
  },

  // Obtener sesión activa de una mesa
  obtenerActivaPorMesa: (mesa_id) => {
    const stmt = db.prepare(`
      SELECT * FROM sesiones
      WHERE mesa_id = ? AND estado = 'activa'
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const sesion = stmt.get(mesa_id);
    if (sesion) {
      sesion.comensales_incorporados = JSON.parse(sesion.comensales_incorporados || '[]');
    }
    return sesion;
  },

  // Obtener sesión por ID
  obtenerPorId: (sesion_id) => {
    const stmt = db.prepare('SELECT * FROM sesiones WHERE sesion_id = ?');
    const sesion = stmt.get(sesion_id);
    if (sesion) {
      sesion.comensales_incorporados = JSON.parse(sesion.comensales_incorporados || '[]');
    }
    return sesion;
  },

  // Agregar comensal
  agregarComensal: (sesion_id, nombre_comensal) => {
    const sesion = sesiones.obtenerPorId(sesion_id);
    if (!sesion) return null;

    const comensales = sesion.comensales_incorporados;
    comensales.push(nombre_comensal);

    const stmt = db.prepare(`
      UPDATE sesiones SET comensales_incorporados = ?
      WHERE sesion_id = ?
    `);
    stmt.run(JSON.stringify(comensales), sesion_id);

    return sesiones.obtenerPorId(sesion_id);
  },

  // Cerrar sesión
  cerrar: (sesion_id) => {
    const stmt = db.prepare(`
      UPDATE sesiones
      SET estado = 'cerrada', closed_at = datetime('now')
      WHERE sesion_id = ?
    `);
    return stmt.run(sesion_id);
  },

  // Obtener todas las sesiones activas
    obtenerActivas: () => {
      const stmt = db.prepare(`
        SELECT s.*, m.numero as mesa_numero
        FROM sesiones s
        LEFT JOIN mesas m ON s.mesa_id = m.mesa_id
        WHERE s.estado = 'activa'
        ORDER BY s.created_at DESC
      `);
      const sesiones = stmt.all();
      return sesiones.map(s => {
        s.comensales_incorporados = JSON.parse(s.comensales_incorporados || '[]');
        return s;
      });
    },

    // Actualizar titular (cuando el titular se va y hay comensales)
    actualizarTitular: (sesion_id, nuevo_titular) => {
      const stmt = db.prepare(`
        UPDATE sesiones 
        SET nombre_comensal_principal = ?
        WHERE sesion_id = ?
      `);
      return stmt.run(nuevo_titular, sesion_id);
    },

    // Actualizar comensales incorporados
    actualizarComensales: (sesion_id, comensales_array) => {
      const stmt = db.prepare(`
        UPDATE sesiones 
        SET comensales_incorporados = ?
        WHERE sesion_id = ?
      `);
      return stmt.run(JSON.stringify(comensales_array), sesion_id);
    },

    // Actualizar campo creada_por
      actualizarCreadaPor: (sesion_id, creada_por) => {
        const stmt = db.prepare(`
          UPDATE sesiones 
          SET creada_por = ?
          WHERE sesion_id = ?
        `);
        return stmt.run(creada_por, sesion_id);
      },

      // Obtener sesiones activas con información del activador
      obtenerActivasConActivador: () => {
        const stmt = db.prepare(`
          SELECT s.*, m.numero as mesa_numero, m.zona_id,
                 mz.nombre as mozo_nombre
          FROM sesiones s
          LEFT JOIN mesas m ON s.mesa_id = m.mesa_id
          LEFT JOIN mozos mz ON s.activada_por = mz.id
          WHERE s.estado = 'activa'
          ORDER BY s.created_at DESC
        `);
        const resultado = stmt.all();
        return resultado.map(s => {
          s.comensales_incorporados = JSON.parse(s.comensales_incorporados || '[]');
          return s;
        });
      },

      // Actualizar origen de sesión (para migraciones o correcciones)
      actualizarOrigen: (sesion_id, origen, activada_por = null) => {
        const stmt = db.prepare(`
          UPDATE sesiones 
          SET origen = ?, activada_por = ?
          WHERE sesion_id = ?
        `);
        return stmt.run(origen, activada_por, sesion_id);
      }
  };

// =======================================================
// FUNCIONES DE ALERTAS
// =======================================================

const alertas = {
  // Crear alerta COMPLETA (ahora acepta objeto completo)
  crear: (alertaCompleta) => {
    const stmt = db.prepare(`
      INSERT INTO alertas (
        alerta_id, mesa_id, sesion_id, tipo, prioridad, estado,
        mozo_asignado, zona_asignada, reasignaciones, historial_mozos,
        alerta_admin, critica, modulo_id, modulo_nombre, modulo_icono,
        modulo_color, monto, cliente_presencial, notas
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      alertaCompleta.id,
      alertaCompleta.mesa_id,
      alertaCompleta.sesion_id || null,
      alertaCompleta.tipo,
      alertaCompleta.prioridad,
      alertaCompleta.estado || 'pendiente',
      alertaCompleta.mozo_asignado || null,
      alertaCompleta.zona_asignada || null,
      alertaCompleta.reasignaciones || 0,
      JSON.stringify(alertaCompleta.historial_mozos || []),
      alertaCompleta.alerta_admin ? 1 : 0,
      alertaCompleta.critica ? 1 : 0,
      alertaCompleta.modulo_id || null,
      alertaCompleta.modulo_nombre || null,
      alertaCompleta.modulo_icono || null,
      alertaCompleta.modulo_color || null,
      alertaCompleta.monto || null,
      alertaCompleta.cliente_presencial ? 1 : 0,
      alertaCompleta.notas || null
    );

    return alertaCompleta;
  },

  // Obtener todas las alertas (formato compatible con código actual)
  obtenerTodas: () => {
    const stmt = db.prepare(`
      SELECT a.*, m.numero as mesa_numero, z.nombre as zona_nombre
      FROM alertas a
      LEFT JOIN mesas m ON a.mesa_id = m.mesa_id
      LEFT JOIN zonas z ON a.zona_asignada = z.id
      ORDER BY a.created_at DESC
    `);

    const alertas = stmt.all();

    // Convertir formato SQLite a formato esperado por el frontend
    return alertas.map(a => ({
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      prioridad: a.prioridad,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      aceptada_en: a.accepted_at ? new Date(a.accepted_at) : null, // ✅ Convertir a Date
      resuelta_en: a.completed_at ? new Date(a.completed_at) : null, // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado,
      zona_asignada: a.zona_asignada,
      reasignaciones: a.reasignaciones || 0,
      historial_mozos: JSON.parse(a.historial_mozos || '[]'),
      alerta_admin: a.alerta_admin === 1,
      critica: a.critica === 1,
      modulo_id: a.modulo_id,
      modulo_nombre: a.modulo_nombre,
      modulo_icono: a.modulo_icono,
      modulo_color: a.modulo_color,
      monto: a.monto,
      cliente_presencial: a.cliente_presencial === 1,
      notas: a.notas,
      // Campos extras del JOIN
      mesa_numero: a.mesa_numero,
      zona_nombre: a.zona_nombre
    }));
  },

  // Obtener alertas activas (pendientes, en_atencion, aceptadas)
  obtenerActivas: () => {
    const stmt = db.prepare(`
      SELECT a.*, m.numero as mesa_numero, z.nombre as zona_nombre
      FROM alertas a
      LEFT JOIN mesas m ON a.mesa_id = m.mesa_id
      LEFT JOIN zonas z ON a.zona_asignada = z.id
      WHERE a.estado IN ('pendiente', 'en_atencion', 'aceptada')
      ORDER BY 
        CASE a.prioridad
          WHEN 'critica' THEN 1
          WHEN 'alta' THEN 2
          WHEN 'normal' THEN 3
        END,
        a.created_at ASC
    `);

    const alertas = stmt.all();
    return alertas.map(a => ({
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      prioridad: a.prioridad,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      aceptada_en: a.accepted_at ? new Date(a.accepted_at) : null, // ✅ Convertir a Date
      resuelta_en: a.completed_at ? new Date(a.completed_at) : null, // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado,
      zona_asignada: a.zona_asignada,
      reasignaciones: a.reasignaciones || 0,
      historial_mozos: JSON.parse(a.historial_mozos || '[]'),
      alerta_admin: a.alerta_admin === 1,
      critica: a.critica === 1,
      modulo_id: a.modulo_id,
      modulo_nombre: a.modulo_nombre,
      modulo_icono: a.modulo_icono,
      modulo_color: a.modulo_color,
      monto: a.monto,
      cliente_presencial: a.cliente_presencial === 1,
      mesa_numero: a.mesa_numero,
      zona_nombre: a.zona_nombre
    }));
  },

  // Obtener alerta por ID
  obtenerPorId: (alerta_id) => {
    const stmt = db.prepare(`
      SELECT a.*, m.numero as mesa_numero, z.nombre as zona_nombre
      FROM alertas a
      LEFT JOIN mesas m ON a.mesa_id = m.mesa_id
      LEFT JOIN zonas z ON a.zona_asignada = z.id
      WHERE a.alerta_id = ?
    `);

    const a = stmt.get(alerta_id);
    if (!a) return null;

    return {
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      prioridad: a.prioridad,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      aceptada_en: a.accepted_at ? new Date(a.accepted_at) : null, // ✅ Convertir a Date
      resuelta_en: a.completed_at ? new Date(a.completed_at) : null, // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado,
      zona_asignada: a.zona_asignada,
      reasignaciones: a.reasignaciones || 0,
      historial_mozos: JSON.parse(a.historial_mozos || '[]'),
      modulo_id: a.modulo_id,
      modulo_nombre: a.modulo_nombre,
      modulo_icono: a.modulo_icono,
      modulo_color: a.modulo_color,
      monto: a.monto,
      mesa_numero: a.mesa_numero
    };
  },

  // Obtener alertas de un mozo específico
  obtenerPorMozo: (mozo_id, soloActivas = true) => {
    let query = `
      SELECT a.*, m.numero as mesa_numero
      FROM alertas a
      LEFT JOIN mesas m ON a.mesa_id = m.mesa_id
      WHERE a.mozo_asignado = ?
    `;

    if (soloActivas) {
      query += ` AND a.estado IN ('pendiente', 'en_atencion', 'aceptada')`;
    }

    query += ` ORDER BY a.created_at ASC`;

    const stmt = db.prepare(query);
    const alertas = stmt.all(mozo_id);

    return alertas.map(a => ({
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      prioridad: a.prioridad,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      aceptada_en: a.accepted_at ? new Date(a.accepted_at) : null, // ✅ Convertir a Date
      resuelta_en: a.completed_at ? new Date(a.completed_at) : null, // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado,
      reasignaciones: a.reasignaciones || 0,
      modulo_id: a.modulo_id,
      modulo_nombre: a.modulo_nombre,
      monto: a.monto,
      mesa_numero: a.mesa_numero
    }));
  },

  // Obtener alertas de una mesa
  obtenerPorMesa: (mesa_id, incluirCanceladas = false) => {
    let query = `
      SELECT * FROM alertas
      WHERE mesa_id = ?
    `;

    if (!incluirCanceladas) {
      query += ` AND estado != 'cancelada'`;
    }

    query += ` ORDER BY created_at DESC`;

    const stmt = db.prepare(query);
    const alertas = stmt.all(mesa_id);

    return alertas.map(a => ({
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      prioridad: a.prioridad,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      aceptada_en: a.accepted_at ? new Date(a.accepted_at) : null, // ✅ Convertir a Date
      resuelta_en: a.completed_at ? new Date(a.completed_at) : null, // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado,
      reasignaciones: a.reasignaciones || 0,
      modulo_id: a.modulo_id,
      modulo_nombre: a.modulo_nombre,
      monto: a.monto
    }));
  },

  // Actualizar alerta
  actualizar: (alerta_id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.estado !== undefined) {
      campos.push('estado = ?');
      valores.push(datos.estado);

      // Auto-actualizar timestamps según estado
      if (datos.estado === 'aceptada' && datos.aceptada_en === undefined) {
        campos.push("accepted_at = datetime('now')");
      }
      if (datos.estado === 'atendida' && datos.resuelta_en === undefined) {
        campos.push("completed_at = datetime('now')");
      }
    }

    if (datos.mozo_asignado !== undefined) {
      campos.push('mozo_asignado = ?');
      valores.push(datos.mozo_asignado);
    }

    if (datos.aceptada_en !== undefined) {
      campos.push('accepted_at = ?');
      // ✅ Convertir Date a string ISO si es necesario
      valores.push(datos.aceptada_en ? 
        (datos.aceptada_en instanceof Date ? datos.aceptada_en.toISOString() : datos.aceptada_en) 
        : null
      );
    }

    if (datos.resuelta_en !== undefined) {
      campos.push('completed_at = ?');
      // ✅ Convertir Date a string ISO si es necesario
      valores.push(datos.resuelta_en ? 
        (datos.resuelta_en instanceof Date ? datos.resuelta_en.toISOString() : datos.resuelta_en) 
        : null
      );
    }

    if (datos.reasignaciones !== undefined) {
      campos.push('reasignaciones = ?');
      valores.push(datos.reasignaciones);
    }

    if (datos.historial_mozos !== undefined) {
      campos.push('historial_mozos = ?');
      valores.push(JSON.stringify(datos.historial_mozos));
    }

    if (datos.notas !== undefined) {
      campos.push('notas = ?');
      valores.push(datos.notas);
    }

    if (campos.length === 0) return;

    valores.push(alerta_id);

    const stmt = db.prepare(`
      UPDATE alertas SET ${campos.join(', ')} WHERE alerta_id = ?
    `);

    return stmt.run(...valores);
  },

  // Eliminar alerta
  eliminar: (alerta_id) => {
    const stmt = db.prepare('DELETE FROM alertas WHERE alerta_id = ?');
    return stmt.run(alerta_id);
  },

  // Buscar alerta reciente en una mesa (para evitar duplicados)
  obtenerRecientePorMesa: (mesa_id, minutosAtras = 5) => {
    const stmt = db.prepare(`
      SELECT * FROM alertas
      WHERE mesa_id = ?
        AND estado NOT IN ('cancelada', 'atendida')
        AND datetime(created_at) > datetime('now', '-${minutosAtras} minutes')
      ORDER BY created_at DESC
      LIMIT 1
    `);

    const a = stmt.get(mesa_id);

    // Log de depuración
    console.log(`🔎 DB.obtenerRecientePorMesa(${mesa_id}, ${minutosAtras}min):`);
    if (a) {
      console.log(`   Encontrada: ID=${a.alerta_id}, estado=${a.estado}, created=${a.created_at}`);
    } else {
      console.log(`   No encontrada (ninguna alerta activa en los últimos ${minutosAtras} minutos)`);
    }

    if (!a) return null;

    return {
      id: a.alerta_id,
      mesa_id: a.mesa_id,
      sesion_id: a.sesion_id,
      tipo: a.tipo,
      estado: a.estado,
      creada_en: new Date(a.created_at), // ✅ Convertir a Date
      mozo_asignado: a.mozo_asignado
    };
  },

  // Obtener alertas por sesión
  obtenerPorSesion: (sesion_id) => {
    const stmt = db.prepare(`
      SELECT * FROM alertas
      WHERE sesion_id = ?
      ORDER BY created_at DESC
    `);
    return stmt.all(sesion_id);
  }
};

// =======================================================
// FUNCIONES DE MOZOS
// =======================================================

const mozos = {
  // Crear mozo
  crear: (mozo_id, nombre, zona_id) => {
    const stmt = db.prepare(`
      INSERT INTO mozos (mozo_id, nombre, zona_id)
      VALUES (?, ?, ?)
    `);
    const result = stmt.run(mozo_id, nombre, zona_id);
    return { 
      id: result.lastInsertRowid, 
      mozo_id,
      nombre, 
      zona_id, 
      estado: 'disponible', 
      activo: true,
      alertas_activas: 0,
      mesas_asignadas: [],
      reasignaciones_realizadas: 0
    };
  },

  // Obtener todos los mozos
  obtenerTodos: () => {
    const stmt = db.prepare(`
      SELECT m.*, z.nombre as zona_nombre
      FROM mozos m
      LEFT JOIN zonas z ON m.zona_id = z.id
      ORDER BY m.nombre
    `);
    return stmt.all();
  },

  // Obtener mozo por ID
  obtenerPorId: (mozo_id) => {
    const stmt = db.prepare(`
      SELECT m.*, z.nombre as zona_nombre
      FROM mozos m
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE m.mozo_id = ?
    `);
    return stmt.get(mozo_id);
  },

  // Actualizar mozo
  actualizar: (mozo_id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.zona_id !== undefined) {
      campos.push('zona_id = ?');
      valores.push(datos.zona_id);
    }
    if (datos.estado !== undefined) {
      campos.push('estado = ?');
      valores.push(datos.estado);
    }
    if (datos.activo !== undefined) {
      campos.push('activo = ?');
      valores.push(datos.activo ? 1 : 0);
    }
    if (datos.alertas_activas !== undefined) {
      campos.push('alertas_activas = ?');
      valores.push(datos.alertas_activas);
    }
    if (datos.mesas_asignadas !== undefined) {
      campos.push('mesas_asignadas = ?');
      valores.push(JSON.stringify(datos.mesas_asignadas));
    }
    if (datos.reasignaciones_realizadas !== undefined) {
      campos.push('reasignaciones_realizadas = ?');
      valores.push(datos.reasignaciones_realizadas);
    }

    if (campos.length === 0) return;

    valores.push(mozo_id);

    const stmt = db.prepare(`
      UPDATE mozos SET ${campos.join(', ')} WHERE mozo_id = ?
    `);
    return stmt.run(...valores);
  },

  // Eliminar mozo
  eliminar: (mozo_id) => {
    const stmt = db.prepare('DELETE FROM mozos WHERE mozo_id = ?');
    return stmt.run(mozo_id);
  }
};

// =======================================================
// FUNCIONES DE MÓDULOS
// =======================================================

const modulos = {
  // Crear módulo
  crear: (id, nombre, icono, tipo, color, orden = 0, descripcion = '') => {
    const stmt = db.prepare(`
      INSERT INTO modulos (id, nombre, icono, tipo, color, orden, descripcion)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(id, nombre, icono, tipo, color, orden, descripcion);
    return { id, nombre, icono, tipo, color, activo: true, orden, descripcion };
  },

  // Obtener todos los módulos
  obtenerTodos: () => {
    const stmt = db.prepare('SELECT * FROM modulos ORDER BY orden, nombre');
    return stmt.all().map(m => ({
      ...m,
      activo: m.activo === 1
    }));
  },

  // Obtener módulo por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare('SELECT * FROM modulos WHERE id = ?');
    const modulo = stmt.get(id);
    if (modulo) {
      modulo.activo = modulo.activo === 1;
    }
    return modulo;
  },

  // Actualizar módulo
  actualizar: (id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.icono !== undefined) {
      campos.push('icono = ?');
      valores.push(datos.icono);
    }
    if (datos.color !== undefined) {
      campos.push('color = ?');
      valores.push(datos.color);
    }
    if (datos.activo !== undefined) {
      campos.push('activo = ?');
      valores.push(datos.activo ? 1 : 0);
    }
    if (datos.orden !== undefined) {
      campos.push('orden = ?');
      valores.push(datos.orden);
    }
    if (datos.descripcion !== undefined) {
      campos.push('descripcion = ?');
      valores.push(datos.descripcion);
    }

    if (campos.length === 0) return modulos.obtenerPorId(id);

    valores.push(id);

    try {
      const stmt = db.prepare(`
        UPDATE modulos SET ${campos.join(', ')} WHERE id = ?
      `);
      stmt.run(...valores);

      // ✅ Devolver módulo actualizado (con activo convertido a booleano)
      return modulos.obtenerPorId(id);
    } catch (error) {
      console.error('❌ Error al actualizar módulo:', error);
      throw error;
    }
  },

  // Eliminar módulo
  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM modulos WHERE id = ?');
    return stmt.run(id);
  },

  // Inicializar módulos por defecto (seed)
  inicializarModulosDefault: () => {
    const count = db.prepare('SELECT COUNT(*) as count FROM modulos').get();

    if (count.count === 0) {
      console.log('📦 Inicializando módulos por defecto...');

      const modulosDefault = [
        { id: 'cocina', nombre: 'Cocina', icono: '👨‍🍳', tipo: 'cocina', color: '#ef4444', orden: 1, descripcion: 'Preparación de platos' },
        { id: 'bar', nombre: 'Bar', icono: '🍹', tipo: 'bar', color: '#f59e0b', orden: 2, descripcion: 'Preparación de bebidas' },
        { id: 'caja', nombre: 'Caja', icono: '💵', tipo: 'caja', color: '#10b981', orden: 3, descripcion: 'Gestión de pagos y cuentas' },
        { id: 'anfitrion', nombre: 'Anfitrión', icono: '🎩', tipo: 'anfitrion', color: '#6366f1', orden: 4, descripcion: 'Gestión de mesas y recepción' }
      ];

      modulosDefault.forEach(m => {
        modulos.crear(m.id, m.nombre, m.icono, m.tipo, m.color, m.orden, m.descripcion);
      });

      console.log('✅ Módulos por defecto creados');
    }
  }
};

// =======================================================
// FUNCIONES DE ENCUESTAS
// =======================================================

const encuestas = {
  // Crear encuesta
  crear: (encuesta_id, mesa_id, sesion_id, calificacion_atencion, calificacion_platos, comentarios) => {
    const stmt = db.prepare(`
      INSERT INTO encuestas (encuesta_id, mesa_id, sesion_id, calificacion_atencion, calificacion_platos, comentarios)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(encuesta_id, mesa_id, sesion_id, calificacion_atencion, calificacion_platos, comentarios);
    return {
      id: encuesta_id,
      mesa_id,
      sesion_id,
      calificacion_atencion,
      calificacion_platos,
      comentarios,
      creada_en: new Date()
    };
  },

  // Obtener todas las encuestas
  obtenerTodas: () => {
    const stmt = db.prepare(`
      SELECT * FROM encuestas ORDER BY created_at DESC
    `);
    return stmt.all().map(e => ({
      id: e.encuesta_id,
      mesa_id: e.mesa_id,
      sesion_id: e.sesion_id,
      calificacion_atencion: e.calificacion_atencion,
      calificacion_platos: e.calificacion_platos,
      comentarios: e.comentarios,
      creada_en: new Date(e.created_at)
    }));
  },

  // Obtener encuestas de hoy
  obtenerHoy: () => {
    const stmt = db.prepare(`
      SELECT * FROM encuestas 
      WHERE DATE(created_at) = DATE('now', 'localtime')
      ORDER BY created_at DESC
    `);
    return stmt.all().map(e => ({
      id: e.encuesta_id,
      mesa_id: e.mesa_id,
      sesion_id: e.sesion_id,
      calificacion_atencion: e.calificacion_atencion,
      calificacion_platos: e.calificacion_platos,
      comentarios: e.comentarios,
      creada_en: new Date(e.created_at)
    }));
  },

  // Obtener promedios de satisfacción
  obtenerPromedios: () => {
    const stmt = db.prepare(`
      SELECT 
        COALESCE(AVG(calificacion_atencion), 0) as promedio_atencion,
        COALESCE(AVG(calificacion_platos), 0) as promedio_platos,
        COUNT(*) as total
      FROM encuestas
    `);
    const result = stmt.get();
    return {
      satisfaccion_atencion: parseFloat(result.promedio_atencion.toFixed(2)),
      satisfaccion_platos: parseFloat(result.promedio_platos.toFixed(2)),
      total_encuestas: result.total
    };
  },

  // Obtener cantidad de encuestas de hoy
  contarHoy: () => {
    const stmt = db.prepare(`
      SELECT COUNT(*) as count FROM encuestas 
      WHERE DATE(created_at) = DATE('now', 'localtime')
    `);
    return stmt.get().count;
  }
};

// =======================================================
// FUNCIONES DE CATEGORÍAS
// =======================================================

const categorias = {
  // Crear categoría
  crear: (nombre, orden = 0) => {
    const stmt = db.prepare(`
      INSERT INTO categorias (nombre, orden)
      VALUES (?, ?)
    `);
    const result = stmt.run(nombre, orden);
    return {
      id: result.lastInsertRowid,
      nombre,
      orden,
      activa: true
    };
  },

  // Obtener todas las categorías
  obtenerTodas: () => {
    const stmt = db.prepare('SELECT * FROM categorias ORDER BY orden, nombre');
    return stmt.all().map(c => ({
      ...c,
      activa: c.activa === 1
    }));
  },

  // Obtener solo categorías activas
  obtenerActivas: () => {
    const stmt = db.prepare('SELECT * FROM categorias WHERE activa = 1 ORDER BY orden, nombre');
    return stmt.all().map(c => ({
      ...c,
      activa: true
    }));
  },

  // Obtener categoría por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare('SELECT * FROM categorias WHERE id = ?');
    const categoria = stmt.get(id);
    if (categoria) {
      categoria.activa = categoria.activa === 1;
    }
    return categoria;
  },

  // Actualizar categoría
  actualizar: (id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.orden !== undefined) {
      campos.push('orden = ?');
      valores.push(datos.orden);
    }
    if (datos.activa !== undefined) {
      campos.push('activa = ?');
      valores.push(datos.activa ? 1 : 0);
    }

    if (campos.length === 0) return categorias.obtenerPorId(id);

    valores.push(id);

    const stmt = db.prepare(`
      UPDATE categorias SET ${campos.join(', ')} WHERE id = ?
    `);
    stmt.run(...valores);

    return categorias.obtenerPorId(id);
  },

  // Eliminar categoría
  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM categorias WHERE id = ?');
    return stmt.run(id);
  },

  // Contar productos en una categoría
  contarProductos: (id) => {
    const stmt = db.prepare('SELECT COUNT(*) as count FROM productos WHERE categoria_id = ?');
    return stmt.get(id).count;
  }
};

// =======================================================
// FUNCIONES DE PRODUCTOS
// =======================================================

const productos = {
  // Crear producto
  crear: (id, categoria_id, nombre, descripcion, precio, destino = 'cocina', orden = 0) => {
    const stmt = db.prepare(`
      INSERT INTO productos (id, categoria_id, nombre, descripcion, precio, destino, orden)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(id, categoria_id, nombre, descripcion, precio, destino, orden);
    return {
      id,
      categoria_id,
      nombre,
      descripcion,
      precio,
      destino,
      activo: true,
      orden
    };
  },

  // Obtener todos los productos
  obtenerTodos: () => {
    const stmt = db.prepare(`
      SELECT p.*, c.nombre as categoria_nombre
      FROM productos p
      LEFT JOIN categorias c ON p.categoria_id = c.id
      ORDER BY c.orden, p.orden, p.nombre
    `);
    return stmt.all().map(p => ({
      ...p,
      activo: p.activo === 1
    }));
  },

  // Obtener solo productos activos
  obtenerActivos: () => {
    const stmt = db.prepare(`
      SELECT p.*, c.nombre as categoria_nombre
      FROM productos p
      LEFT JOIN categorias c ON p.categoria_id = c.id
      WHERE p.activo = 1
      ORDER BY c.orden, p.orden, p.nombre
    `);
    return stmt.all().map(p => ({
      ...p,
      activo: true
    }));
  },

  // Obtener productos por categoría
  obtenerPorCategoria: (categoria_id) => {
    const stmt = db.prepare(`
      SELECT * FROM productos 
      WHERE categoria_id = ? 
      ORDER BY orden, nombre
    `);
    return stmt.all(categoria_id).map(p => ({
      ...p,
      activo: p.activo === 1
    }));
  },

  // Obtener productos activos por categoría
  obtenerActivosPorCategoria: (categoria_id) => {
    const stmt = db.prepare(`
      SELECT * FROM productos 
      WHERE categoria_id = ? AND activo = 1
      ORDER BY orden, nombre
    `);
    return stmt.all(categoria_id).map(p => ({
      ...p,
      activo: true
    }));
  },

  // Obtener producto por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare(`
      SELECT p.*, c.nombre as categoria_nombre
      FROM productos p
      LEFT JOIN categorias c ON p.categoria_id = c.id
      WHERE p.id = ?
    `);
    const producto = stmt.get(id);
    if (producto) {
      producto.activo = producto.activo === 1;
    }
    return producto;
  },

  // Actualizar producto
  actualizar: (id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.categoria_id !== undefined) {
      campos.push('categoria_id = ?');
      valores.push(datos.categoria_id);
    }
    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.descripcion !== undefined) {
      campos.push('descripcion = ?');
      valores.push(datos.descripcion);
    }
    if (datos.precio !== undefined) {
      campos.push('precio = ?');
      valores.push(datos.precio);
    }
    if (datos.destino !== undefined) {
      campos.push('destino = ?');
      valores.push(datos.destino);
    }
    if (datos.activo !== undefined) {
      campos.push('activo = ?');
      valores.push(datos.activo ? 1 : 0);
    }
    if (datos.orden !== undefined) {
      campos.push('orden = ?');
      valores.push(datos.orden);
    }

    if (campos.length === 0) return productos.obtenerPorId(id);

    valores.push(id);

    const stmt = db.prepare(`
      UPDATE productos SET ${campos.join(', ')} WHERE id = ?
    `);
    stmt.run(...valores);

    return productos.obtenerPorId(id);
  },

  // Eliminar producto
  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM productos WHERE id = ?');
    return stmt.run(id);
  },

  // Buscar productos por nombre
  buscar: (termino) => {
    const stmt = db.prepare(`
      SELECT p.*, c.nombre as categoria_nombre
      FROM productos p
      LEFT JOIN categorias c ON p.categoria_id = c.id
      WHERE p.nombre LIKE ? AND p.activo = 1
      ORDER BY p.nombre
    `);
    return stmt.all(`%${termino}%`).map(p => ({
      ...p,
      activo: true
    }));
  }
};

// =====================================================
// VARIANTES DE PRODUCTO
// =====================================================

const variantes = {
  crear: (producto_id, nombre, precio, orden = 0) => {
    const stmt = db.prepare(`
      INSERT INTO variantes_producto (producto_id, nombre, precio, orden)
      VALUES (?, ?, ?, ?)
    `);
    const result = stmt.run(producto_id, nombre, precio, orden);
    return {
      id: result.lastInsertRowid,
      producto_id,
      nombre,
      precio,
      orden,
      activa: true
    };
  },

  obtenerPorProducto: (producto_id) => {
    const stmt = db.prepare(`
      SELECT * FROM variantes_producto 
      WHERE producto_id = ? 
      ORDER BY orden ASC, id ASC
    `);
    return stmt.all(producto_id).map(v => ({
      ...v,
      activa: v.activa === 1
    }));
  },

  obtenerActivasPorProducto: (producto_id) => {
    const stmt = db.prepare(`
      SELECT * FROM variantes_producto 
      WHERE producto_id = ? AND activa = 1
      ORDER BY orden ASC, id ASC
    `);
    return stmt.all(producto_id).map(v => ({
      ...v,
      activa: true
    }));
  },

  obtenerPorId: (id) => {
    const stmt = db.prepare('SELECT * FROM variantes_producto WHERE id = ?');
    const variante = stmt.get(id);
    if (variante) {
      variante.activa = variante.activa === 1;
    }
    return variante;
  },

  actualizar: (id, datos) => {
    const campos = [];
    const valores = [];

    if (datos.nombre !== undefined) {
      campos.push('nombre = ?');
      valores.push(datos.nombre);
    }
    if (datos.precio !== undefined) {
      campos.push('precio = ?');
      valores.push(datos.precio);
    }
    if (datos.orden !== undefined) {
      campos.push('orden = ?');
      valores.push(datos.orden);
    }
    if (datos.activa !== undefined) {
      campos.push('activa = ?');
      valores.push(datos.activa ? 1 : 0);
    }

    if (campos.length === 0) return variantes.obtenerPorId(id);

    valores.push(id);

    const stmt = db.prepare(`
      UPDATE variantes_producto SET ${campos.join(', ')} WHERE id = ?
    `);
    stmt.run(...valores);

    return variantes.obtenerPorId(id);
  },

  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM variantes_producto WHERE id = ?');
    return stmt.run(id);
  },

  eliminarPorProducto: (producto_id) => {
    const stmt = db.prepare('DELETE FROM variantes_producto WHERE producto_id = ?');
    return stmt.run(producto_id);
  }
};

// =======================================================
// FUNCIONES DE PEDIDOS
// =======================================================

const pedidos = {
  // Crear pedido (ahora con tipo: 'mesa' o 'para_llevar')
  crear: (mesa_id, sesion_id, mozo_id, destino_modulo, origen, tipo = 'mesa') => {
    const stmt = db.prepare(`
      INSERT INTO pedidos (mesa_id, sesion_id, mozo_id, destino_modulo, origen, tipo)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(mesa_id, sesion_id, mozo_id, destino_modulo, origen, tipo);
    return pedidos.obtenerPorId(result.lastInsertRowid);
  },

  // Obtener pedido por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre, mz.mozo_id as mozo_uuid
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      WHERE p.id = ?
    `);
    return stmt.get(id);
  },

  // Obtener pedidos por sesión
  obtenerPorSesion: (sesion_id) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      WHERE p.sesion_id = ?
      ORDER BY p.created_at DESC
    `);
    return stmt.all(sesion_id);
  },

  // Obtener pedidos por mesa (sesión activa)
  obtenerPorMesa: (mesa_id) => {
    const stmt = db.prepare(`
      SELECT p.*, mz.nombre as mozo_nombre
      FROM pedidos p
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      LEFT JOIN sesiones s ON p.sesion_id = s.sesion_id
      WHERE p.mesa_id = ? AND s.estado = 'activa'
      ORDER BY p.created_at DESC
    `);
    return stmt.all(mesa_id);
  },

  // Obtener pedidos por destino (para módulos cocina/bar)
  obtenerPorDestino: (destino_modulo, estado = null) => {
    let query = `
      SELECT p.*, 
             m.numero as mesa_numero, 
             mz.nombre as mozo_nombre,
             z.nombre as zona_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE p.destino_modulo = ?
    `;
    const params = [destino_modulo];

    if (estado) {
      query += ' AND p.estado = ?';
      params.push(estado);
    }

    query += ' ORDER BY p.created_at ASC';

    const stmt = db.prepare(query);
    return stmt.all(...params);
  },

  // Obtener pedidos pendientes (para módulos)
  obtenerPendientesPorDestino: (destino_modulo) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre, z.nombre as zona_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE p.destino_modulo = ? AND p.estado = 'pendiente'
      ORDER BY p.created_at ASC
    `);
    return stmt.all(destino_modulo);
  },

  // Obtener historial de pedidos entregados (para módulos)
  obtenerHistorialPorDestino: (destino_modulo, limite = 50) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre, z.nombre as zona_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE p.destino_modulo = ? AND p.estado = 'entregado'
      ORDER BY p.updated_at DESC
      LIMIT ?
    `);
    return stmt.all(destino_modulo, limite);
  },

  // Actualizar estado del pedido
  actualizarEstado: (id, estado) => {
    const stmt = db.prepare(`
      UPDATE pedidos 
      SET estado = ?, updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(estado, id);
    return pedidos.obtenerPorId(id);
  },

  // Obtener pedidos activos de un mozo (pendientes, en_preparacion, listos)
  obtenerActivosPorMozo: (mozo_id) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre, mz.mozo_id as mozo_uuid, z.nombre as zona_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      LEFT JOIN zonas z ON m.zona_id = z.id
      WHERE p.mozo_id = ? 
        AND (p.cancelado = 0 OR p.cancelado IS NULL)
        AND (
          p.estado IN ('pendiente', 'en_preparacion', 'listo')
          OR (p.estado = 'entregado' AND p.updated_at >= datetime('now', '-20 minutes'))
        )
      ORDER BY p.urgente DESC, p.created_at ASC
    `);
    return stmt.all(mozo_id);
  },

  // Marcar pedido como urgente
  marcarUrgente: (id, motivo = 'Cliente reclamó por demora') => {
    const stmt = db.prepare(`
      UPDATE pedidos 
      SET urgente = 1, motivo_urgente = ?, urgente_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(motivo, id);
    return pedidos.obtenerPorId(id);
  },

  // Quitar marca de urgente
  quitarUrgente: (id) => {
    const stmt = db.prepare(`
      UPDATE pedidos 
      SET urgente = 0, motivo_urgente = NULL, urgente_at = NULL, updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(id);
    return pedidos.obtenerPorId(id);
  },

  // Cancelar pedido
  cancelar: (id, motivo, cancelado_por) => {
    const stmt = db.prepare(`
      UPDATE pedidos 
      SET cancelado = 1, 
          motivo_cancelacion = ?, 
          cancelado_por = ?,
          cancelado_at = datetime('now'),
          estado = 'cancelado',
          updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(motivo, cancelado_por, id);
    return pedidos.obtenerPorId(id);
  },

  // Marcar pedido como cortesía
  marcarCortesia: (id, motivo) => {
    const stmt = db.prepare(`
      UPDATE pedidos 
      SET es_cortesia = 1, motivo_cortesia = ?, updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(motivo, id);
    return pedidos.obtenerPorId(id);
  },

  // Obtener precuenta para cliente (pedidos con items de una sesión)
  obtenerPrecuenta: (sesion_id) => {
    // Obtener pedidos de la sesión
    const stmtPedidos = db.prepare(`
      SELECT 
        p.id,
        p.mesa_id,
        p.sesion_id,
        p.destino_modulo,
        p.estado,
        p.created_at,
        p.updated_at,
        p.es_cortesia,
        p.motivo_cortesia,
        m.numero as mesa_numero,
        mz.nombre as mozo_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      WHERE p.sesion_id = ? AND (p.cancelado = 0 OR p.cancelado IS NULL)
      ORDER BY p.created_at ASC
    `);
    const pedidosRaw = stmtPedidos.all(sesion_id);

    // Para cada pedido, obtener sus items
    const stmtItems = db.prepare(`
      SELECT 
        pi.id,
        pi.pedido_id,
        pi.producto_id,
        pi.variante_id,
        pi.cantidad,
        pi.precio_unitario,
        pi.nota,
        pi.estado,
        pi.created_at,
        pi.updated_at,
        pi.cobrado,
        pi.cobro_id,
        pi.devuelto,
        pi.es_cortesia,
        pi.cancelado,
        pr.nombre as producto_nombre,
        pr.destino,
        v.nombre as variante_nombre
      FROM pedido_items pi
      LEFT JOIN productos pr ON pi.producto_id = pr.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE pi.pedido_id = ?
      ORDER BY pi.created_at ASC
    `);

    const pedidosConItems = pedidosRaw.map(pedido => {
    const items = stmtItems.all(pedido.id);
    // Calcular subtotal excluyendo items cortesía y cancelados
    const subtotal = pedido.es_cortesia === 1 ? 0 : items.reduce((sum, item) => {
      // No sumar si el item es cortesía o está cancelado
      if (item.es_cortesia === 1 || item.cancelado === 1) return sum;
      return sum + (item.precio_unitario * item.cantidad);
    }, 0);

      return {
        ...pedido,
        items,
        subtotal
      };
    });

    // Calcular total general
    const total = pedidosConItems.reduce((sum, p) => sum + p.subtotal, 0);

    // Verificar si todos los items están entregados (excluyendo cancelados)
    const todosEntregados = pedidosConItems.length > 0 && pedidosConItems.every(p => 
      p.items.filter(item => item.cancelado !== 1).every(item => item.estado === 'entregado')
    );

    // Obtener cobros de la sesion con info de comprobante
    const stmtCobros = db.prepare(`
      SELECT 
        c.id,
        c.monto,
        c.metodo_pago,
        c.tipo_comprobante,
        c.estado as cobro_estado,
        c.created_at,
        cp.id as comprobante_id,
        cp.serie,
        cp.numero,
        cp.estado as comprobante_estado,
        cp.entregado_at as comprobante_entregado_at
      FROM cobros c
      LEFT JOIN comprobantes cp ON cp.cobro_id = c.id
      WHERE c.sesion_id = ?
      ORDER BY c.created_at ASC
    `);
    const cobros = stmtCobros.all(sesion_id);

    // Calcular totales de cobro
    const totalCobrado = cobros.reduce((sum, c) => sum + (c.monto || 0), 0);
    const totalPendiente = total - totalCobrado;
    const todosCobrados = totalPendiente <= 0 && pedidosConItems.length > 0;

    return {
      pedidos: pedidosConItems,
      total,
      todosEntregados,
      cantidadPedidos: pedidosConItems.length,
      cantidadItems: pedidosConItems.reduce((sum, p) => sum + p.items.length, 0),
      // Info de cobros
      cobros,
      totalCobrado,
      totalPendiente,
      todosCobrados
    };
  },

  // Obtener todos los pedidos (para admin)
  obtenerTodos: (limite = 100) => {
    const stmt = db.prepare(`
      SELECT p.*, m.numero as mesa_numero, mz.nombre as mozo_nombre
      FROM pedidos p
      LEFT JOIN mesas m ON p.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON p.mozo_id = mz.id
      ORDER BY p.created_at DESC
      LIMIT ?
    `);
    return stmt.all(limite);
  },

  // Obtener pedidos "para llevar" pendientes de cobro
  obtenerParaLlevarPendientes: () => {
    const stmt = db.prepare(`
      SELECT p.id, p.estado, p.origen, p.created_at,
             GROUP_CONCAT(DISTINCT pi.id) as item_ids,
             SUM(CASE WHEN (pi.cancelado = 0 OR pi.cancelado IS NULL) AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL) THEN pi.cantidad * pi.precio_unitario ELSE 0 END) as total,
             COUNT(CASE WHEN (pi.cancelado = 0 OR pi.cancelado IS NULL) AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL) THEN 1 END) as total_items,
             SUM(CASE WHEN pi.cobrado = 1 THEN 1 ELSE 0 END) as items_cobrados
      FROM pedidos p
      JOIN pedido_items pi ON pi.pedido_id = p.id
      WHERE p.mesa_id IS NULL 
        AND p.sesion_id IS NULL
        AND p.origen = 'caja'
        AND p.estado != 'cancelado'
        AND (p.es_cortesia = 0 OR p.es_cortesia IS NULL)
      GROUP BY p.id
      HAVING total_items > 0 AND items_cobrados < total_items
      ORDER BY p.created_at DESC
    `);

    const pedidos = stmt.all();

    // Obtener items de cada pedido (excluyendo cortesías y cancelados)
    const stmtItems = db.prepare(`
      SELECT pi.*, pr.nombre as producto_nombre, v.nombre as variante_nombre
      FROM pedido_items pi
      LEFT JOIN productos pr ON pi.producto_id = pr.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE pi.pedido_id = ? 
        AND (pi.cobrado = 0 OR pi.cobrado IS NULL)
        AND (pi.cancelado = 0 OR pi.cancelado IS NULL)
        AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL)
    `);

    return pedidos.map(pedido => ({
      ...pedido,
      items: stmtItems.all(pedido.id)
    }));
  }
    
};

// =======================================================
// FUNCIONES DE PEDIDO_ITEMS
// =======================================================

const pedidoItems = {
  // Crear item de pedido
  crear: (pedido_id, producto_id, variante_id, cantidad, precio_unitario, nota = null) => {
    const stmt = db.prepare(`
      INSERT INTO pedido_items (pedido_id, producto_id, variante_id, cantidad, precio_unitario, nota)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(pedido_id, producto_id, variante_id, cantidad, precio_unitario, nota);
    return pedidoItems.obtenerPorId(result.lastInsertRowid);
  },

  // Obtener item por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare(`
      SELECT pi.*, pr.nombre as producto_nombre, v.nombre as variante_nombre
      FROM pedido_items pi
      LEFT JOIN productos pr ON pi.producto_id = pr.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE pi.id = ?
    `);
    return stmt.get(id);
  },

  // Obtener items de un pedido
  obtenerPorPedido: (pedido_id) => {
    const stmt = db.prepare(`
      SELECT pi.*, pr.nombre as producto_nombre, pr.destino,
             v.nombre as variante_nombre
      FROM pedido_items pi
      LEFT JOIN productos pr ON pi.producto_id = pr.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE pi.pedido_id = ?
      ORDER BY pi.id ASC
    `);
    return stmt.all(pedido_id);
  },

  // Crear múltiples items (para un pedido completo)
  crearMultiples: (pedido_id, items) => {
    const stmt = db.prepare(`
      INSERT INTO pedido_items (pedido_id, producto_id, variante_id, cantidad, precio_unitario, nota)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const insertados = [];
    for (const item of items) {
      const result = stmt.run(
        pedido_id,
        item.producto_id,
        item.variante_id || null,
        item.cantidad,
        item.precio_unitario,
        item.nota || null
      );
      insertados.push({ id: result.lastInsertRowid, ...item });
    }
    return insertados;
  },
  // Actualizar estado de un item
  actualizarEstado: (id, estado) => {
    const estadosValidos = ['pendiente', 'en_preparacion', 'listo', 'entregado'];
    if (!estadosValidos.includes(estado)) {
      throw new Error('Estado inválido');
    }

    // Si el estado es 'listo' o 'entregado', limpiar la marca de devuelto
    // (significa que la rectificación fue completada)
    if (estado === 'listo' || estado === 'entregado') {
      const stmt = db.prepare(`
        UPDATE pedido_items 
        SET estado = ?, devuelto = 0, updated_at = datetime('now')
        WHERE id = ?
      `);
      stmt.run(estado, id);
    } else {
      const stmt = db.prepare(`
        UPDATE pedido_items 
        SET estado = ?, updated_at = datetime('now')
        WHERE id = ?
      `);
      stmt.run(estado, id);
    }
    return pedidoItems.obtenerPorId(id);
  },

  // Verificar si todos los items de un pedido están en cierto estado
  todosTienenEstado: (pedido_id, estado) => {
    const stmt = db.prepare(`
      SELECT COUNT(*) as total,
             SUM(CASE WHEN estado = ? THEN 1 ELSE 0 END) as con_estado
      FROM pedido_items
      WHERE pedido_id = ?
    `);
    const result = stmt.get(estado, pedido_id);
    return result.total > 0 && result.total === result.con_estado;
  },

  // Contar items por estado en un pedido
  contarPorEstado: (pedido_id) => {
    const stmt = db.prepare(`
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN estado = 'pendiente' THEN 1 ELSE 0 END) as pendientes,
        SUM(CASE WHEN estado = 'en_preparacion' THEN 1 ELSE 0 END) as en_preparacion,
        SUM(CASE WHEN estado = 'listo' THEN 1 ELSE 0 END) as listos,
        SUM(CASE WHEN estado = 'entregado' THEN 1 ELSE 0 END) as entregados
      FROM pedido_items
      WHERE pedido_id = ?
    `);
        return stmt.get(pedido_id);
  },
      
      // Actualizar estado de TODOS los items de un pedido
      actualizarEstadoTodos: (pedido_id, estado) => {
          const estadosValidos = ['pendiente', 'en_preparacion', 'listo', 'entregado'];
          if (!estadosValidos.includes(estado)) {
            throw new Error('Estado inválido');
          }

          // Si el estado es 'listo' o 'entregado', limpiar la marca de devuelto
          if (estado === 'listo' || estado === 'entregado') {
            const stmt = db.prepare(`
              UPDATE pedido_items 
              SET estado = ?, devuelto = 0, updated_at = datetime('now')
              WHERE pedido_id = ?
            `);
            const result = stmt.run(estado, pedido_id);
            return result.changes;
          } else {
            const stmt = db.prepare(`
              UPDATE pedido_items 
              SET estado = ?, updated_at = datetime('now')
              WHERE pedido_id = ?
            `);
            const result = stmt.run(estado, pedido_id);
            return result.changes;
          }
        },

        // Marcar item como devuelto para rectificación
        marcarDevuelto: (id, motivo, correccion) => {
          const stmt = db.prepare(`
            UPDATE pedido_items 
            SET devuelto = 1,
                motivo_devolucion = ?,
                correccion_necesaria = ?,
                devuelto_at = datetime('now'),
                veces_devuelto = veces_devuelto + 1,
                estado = 'pendiente',
                updated_at = datetime('now')
            WHERE id = ?
          `);
          stmt.run(motivo, correccion, id);
          return pedidoItems.obtenerPorId(id);
        },

        // Limpiar marca de devuelto (cuando cocina lo rectifica)
        limpiarDevuelto: (id) => {
          const stmt = db.prepare(`
            UPDATE pedido_items 
            SET devuelto = 0,
                updated_at = datetime('now')
            WHERE id = ?
          `);
          stmt.run(id);
          return pedidoItems.obtenerPorId(id);
        },

        // Marcar item individual como cortesía
        marcarCortesia: (id, motivo) => {
          const stmt = db.prepare(`
            UPDATE pedido_items 
            SET es_cortesia = 1,
                motivo_cortesia = ?,
                updated_at = datetime('now')
            WHERE id = ?
          `);
          stmt.run(motivo, id);
          return pedidoItems.obtenerPorId(id);
        },

        // Cancelar item individual
        cancelar: (id, motivo) => {
          const stmt = db.prepare(`
            UPDATE pedido_items 
            SET cancelado = 1,
                motivo_cancelacion = ?,
                updated_at = datetime('now')
            WHERE id = ?
          `);
          stmt.run(motivo, id);
          return pedidoItems.obtenerPorId(id);
        },

        // Obtener items pendientes de cobro por sesión
        obtenerPendientesCobro: (sesion_id) => {
          const stmt = db.prepare(`
            SELECT 
              pi.id,
              pi.pedido_id,
              pi.producto_id,
              pi.variante_id,
              pi.cantidad,
              pi.precio_unitario,
              pi.nota,
              pi.estado,
              pi.cobrado,
              pi.cobro_id,
              pr.nombre as producto_nombre,
              v.nombre as variante_nombre,
              p.es_cortesia,
              p.cancelado
            FROM pedido_items pi
            JOIN pedidos p ON pi.pedido_id = p.id
            LEFT JOIN productos pr ON pi.producto_id = pr.id
            LEFT JOIN variantes_producto v ON pi.variante_id = v.id
            WHERE p.sesion_id = ?
              AND (pi.cobrado = 0 OR pi.cobrado IS NULL)
              AND (p.cancelado = 0 OR p.cancelado IS NULL)
              AND (p.es_cortesia = 0 OR p.es_cortesia IS NULL)
              AND (pi.cancelado = 0 OR pi.cancelado IS NULL)
              AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL)
            ORDER BY p.created_at ASC, pi.id ASC
          `);
          return stmt.all(sesion_id);
        }
      };

    // =======================================================
    // FUNCIONES DE PEDIDOS_BORRADOR
    // =======================================================

const pedidosBorrador = {
  // Guardar o actualizar borrador
  guardar: (mesa_id, mozo_id, items_json) => {
    // Verificar si ya existe un borrador para esta mesa/mozo
    const existente = pedidosBorrador.obtener(mesa_id, mozo_id);

    if (existente) {
      // Actualizar
      const stmt = db.prepare(`
        UPDATE pedidos_borrador 
        SET items_json = ?, updated_at = datetime('now')
        WHERE id = ?
      `);
      stmt.run(JSON.stringify(items_json), existente.id);
      return pedidosBorrador.obtenerPorId(existente.id);
    } else {
      // Crear nuevo
      const stmt = db.prepare(`
        INSERT INTO pedidos_borrador (mesa_id, mozo_id, items_json)
        VALUES (?, ?, ?)
      `);
      const result = stmt.run(mesa_id, mozo_id, JSON.stringify(items_json));
      return pedidosBorrador.obtenerPorId(result.lastInsertRowid);
    }
  },

  // Obtener borrador por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare('SELECT * FROM pedidos_borrador WHERE id = ?');
    const borrador = stmt.get(id);
    if (borrador) {
      borrador.items_json = JSON.parse(borrador.items_json);
    }
    return borrador;
  },

  // Obtener borrador por mesa y mozo
  obtener: (mesa_id, mozo_id) => {
    const stmt = db.prepare(`
      SELECT * FROM pedidos_borrador 
      WHERE mesa_id = ? AND (mozo_id = ? OR mozo_id IS NULL)
      ORDER BY updated_at DESC
      LIMIT 1
    `);
    const borrador = stmt.get(mesa_id, mozo_id);
    if (borrador) {
      borrador.items_json = JSON.parse(borrador.items_json);
    }
    return borrador;
  },

  // Obtener borrador solo por mesa (para POS sin mozo identificado)
  obtenerPorMesa: (mesa_id) => {
    const stmt = db.prepare(`
      SELECT * FROM pedidos_borrador 
      WHERE mesa_id = ?
      ORDER BY updated_at DESC
      LIMIT 1
    `);
    const borrador = stmt.get(mesa_id);
    if (borrador) {
      borrador.items_json = JSON.parse(borrador.items_json);
    }
    return borrador;
  },

  // Eliminar borrador
  eliminar: (id) => {
    const stmt = db.prepare('DELETE FROM pedidos_borrador WHERE id = ?');
    return stmt.run(id);
  },

  // Eliminar borrador por mesa
  eliminarPorMesa: (mesa_id) => {
    const stmt = db.prepare('DELETE FROM pedidos_borrador WHERE mesa_id = ?');
    return stmt.run(mesa_id);
  },

  // Limpiar borradores antiguos (más de 24 horas)
  limpiarAntiguos: () => {
    const stmt = db.prepare(`
      DELETE FROM pedidos_borrador 
      WHERE updated_at < datetime('now', '-24 hours')
    `);
    return stmt.run();
  }
};

// =======================================================
// FUNCIONES DE COBROS
// =======================================================

const cobros = {
  // Crear cobro
  crear: (datos) => {
    const stmt = db.prepare(`
      INSERT INTO cobros (
        sesion_id, pedido_id, mesa_id, monto, propina, metodo_pago, 
        tipo_comprobante, cliente_documento, cliente_nombre, 
        cliente_direccion, cobrado_por, cobrado_en, estado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      datos.sesion_id || null,
      datos.pedido_id || null,
      datos.mesa_id || null,
      datos.monto,
      datos.propina || 0,
      datos.metodo_pago,
      datos.tipo_comprobante,
      datos.cliente_documento || null,
      datos.cliente_nombre || null,
      datos.cliente_direccion || null,
      datos.cobrado_por || null,
      datos.cobrado_en || 'mesa',
      'pendiente_comprobante'
    );
    return cobros.obtenerPorId(result.lastInsertRowid);
  },

  // Obtener cobro por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare(`
      SELECT c.*, m.numero as mesa_numero, mz.nombre as mozo_nombre
      FROM cobros c
      LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON c.cobrado_por = mz.mozo_id
      WHERE c.id = ?
    `);
    return stmt.get(id);
  },

  // Obtener cobros pendientes de comprobante
  obtenerPendientesComprobante: () => {
    const stmt = db.prepare(`
      SELECT c.*, m.numero as mesa_numero, mz.nombre as mozo_nombre
      FROM cobros c
      LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON c.cobrado_por = mz.mozo_id
      WHERE c.estado = 'pendiente_comprobante'
      ORDER BY c.created_at DESC
    `);
    return stmt.all();
  },

  // Obtener cobros por sesión
  obtenerPorSesion: (sesion_id) => {
    const stmt = db.prepare(`
      SELECT c.*, m.numero as mesa_numero, mz.nombre as mozo_nombre
      FROM cobros c
      LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
      LEFT JOIN mozos mz ON c.cobrado_por = mz.id
      WHERE c.sesion_id = ?
      ORDER BY c.created_at DESC
    `);
    return stmt.all(sesion_id);
  },

  // Actualizar estado del cobro
  actualizarEstado: (id, estado) => {
    const stmt = db.prepare(`
      UPDATE cobros SET estado = ?, updated_at = datetime('now')
      WHERE id = ?
    `);
    stmt.run(estado, id);
    return cobros.obtenerPorId(id);
  },

  // Obtener total cobrado de una sesión
  obtenerTotalCobradoPorSesion: (sesion_id) => {
    const stmt = db.prepare(`
      SELECT COALESCE(SUM(monto), 0) as total_cobrado,
             COALESCE(SUM(propina), 0) as total_propinas
      FROM cobros
      WHERE sesion_id = ? AND estado != 'anulado'
    `);
    return stmt.get(sesion_id);
  }
};

// =======================================================
// FUNCIONES DE COBRO_ITEMS
// =======================================================

const cobroItems = {
  // Agregar item a cobro
  agregar: (cobro_id, pedido_item_id, cantidad, precio_unitario) => {
    const subtotal = cantidad * precio_unitario;
    const stmt = db.prepare(`
      INSERT INTO cobro_items (cobro_id, pedido_item_id, cantidad, precio_unitario, subtotal)
      VALUES (?, ?, ?, ?, ?)
    `);
    const result = stmt.run(cobro_id, pedido_item_id, cantidad, precio_unitario, subtotal);

    // Marcar el pedido_item como cobrado
    const stmtUpdate = db.prepare(`
      UPDATE pedido_items SET cobrado = 1, cobro_id = ? WHERE id = ?
    `);
    stmtUpdate.run(cobro_id, pedido_item_id);

    return { id: result.lastInsertRowid, cobro_id, pedido_item_id, cantidad, precio_unitario, subtotal };
  },

  // Obtener items de un cobro
  obtenerPorCobro: (cobro_id) => {
    const stmt = db.prepare(`
      SELECT ci.*, 
             p.nombre as producto_nombre, 
             v.nombre as variante_nombre
      FROM cobro_items ci
      JOIN pedido_items pi ON ci.pedido_item_id = pi.id
      JOIN productos p ON pi.producto_id = p.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE ci.cobro_id = ?
    `);
    return stmt.all(cobro_id);
  }
};

// =======================================================
// FUNCIONES DE COMPROBANTES
// =======================================================

const comprobantes = {
  // Crear comprobante
  crear: (datos) => {
    const stmt = db.prepare(`
      INSERT INTO comprobantes (
        cobro_id, tipo, serie, numero, cliente_documento,
        cliente_nombre, cliente_direccion, monto_total, emitido_por
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      datos.cobro_id,
      datos.tipo,
      datos.serie || null,
      datos.numero || null,
      datos.cliente_documento || null,
      datos.cliente_nombre || null,
      datos.cliente_direccion || null,
      datos.monto_total,
      datos.emitido_por || null
    );

    // Actualizar estado del cobro a completado
    cobros.actualizarEstado(datos.cobro_id, 'completado');

    return comprobantes.obtenerPorId(result.lastInsertRowid);
  },

  // Obtener comprobante por ID
  obtenerPorId: (id) => {
    const stmt = db.prepare(`
      SELECT cp.*, c.mesa_id, c.sesion_id, m.numero as mesa_numero
      FROM comprobantes cp
      JOIN cobros c ON cp.cobro_id = c.id
      LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
      WHERE cp.id = ?
    `);
    return stmt.get(id);
  },

  // Obtener comprobante por cobro
  obtenerPorCobro: (cobro_id) => {
    const stmt = db.prepare('SELECT * FROM comprobantes WHERE cobro_id = ?');
    return stmt.get(cobro_id);
  },

  // Anular comprobante
  anular: (id, motivo) => {
    const stmt = db.prepare(`
      UPDATE comprobantes 
      SET estado = 'anulado', anulado_at = datetime('now'), motivo_anulacion = ?
      WHERE id = ?
    `);
    stmt.run(motivo, id);
    return comprobantes.obtenerPorId(id);
  },

  // Obtener siguiente número de comprobante
  obtenerSiguienteNumero: (tipo, serie) => {
    const stmt = db.prepare(`
      SELECT MAX(CAST(numero AS INTEGER)) as ultimo
      FROM comprobantes
      WHERE tipo = ? AND serie = ?
    `);
    const result = stmt.get(tipo, serie);
    const siguiente = (result.ultimo || 0) + 1;
    return siguiente.toString().padStart(8, '0');
  },

  // Marcar comprobante como entregado por el mozo
    marcarEntregado: (id, mozo_id = null) => {
      const stmt = db.prepare(`
        UPDATE comprobantes 
        SET entregado_at = datetime('now'), entregado_por = ?
        WHERE id = ?
      `);
      stmt.run(mozo_id, id);
      return comprobantes.obtenerPorId(id);
    },

    // Obtener comprobantes emitidos (para historial en caja)
    obtenerEmitidos: (limite = 50) => {
      const stmt = db.prepare(`
        SELECT cp.*, c.mesa_id, c.sesion_id, c.metodo_pago, c.propina,
               m.numero as mesa_numero, mz.nombre as cajero_nombre
        FROM comprobantes cp
        JOIN cobros c ON cp.cobro_id = c.id
        LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
        LEFT JOIN mozos mz ON cp.emitido_por = mz.mozo_id
        ORDER BY cp.emitido_at DESC
        LIMIT ?
      `);
      return stmt.all(limite);
    }
  };

  // =======================================================
  // FUNCIONES DE CONFIGURACIÓN DE SEGURIDAD
  // =======================================================

  const configuracionSeguridad = {
    // Obtener valor de configuración
    obtener: (clave) => {
      const stmt = db.prepare('SELECT valor FROM configuracion_seguridad WHERE clave = ?');
      const result = stmt.get(clave);
      return result ? result.valor : null;
    },

    // Establecer valor de configuración
    establecer: (clave, valor) => {
      const stmt = db.prepare(`
        INSERT INTO configuracion_seguridad (clave, valor, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(clave) DO UPDATE SET valor = ?, updated_at = datetime('now')
      `);
      stmt.run(clave, valor, valor);
      return { clave, valor };
    },

    // Obtener PIN de admin
    obtenerPinAdmin: () => {
      return configuracionSeguridad.obtener('pin_admin') || '1234';
    },

    // Cambiar PIN de admin
    cambiarPinAdmin: (nuevoPin) => {
      return configuracionSeguridad.establecer('pin_admin', nuevoPin);
    },

    // Verificar PIN
    verificarPin: (pin) => {
      const pinAdmin = configuracionSeguridad.obtenerPinAdmin();
      return pin === pinAdmin;
    },

    // Obtener intentos fallidos
    obtenerIntentosFallidos: () => {
      const valor = configuracionSeguridad.obtener('intentos_fallidos');
      return parseInt(valor) || 0;
    },

    // Incrementar intentos fallidos
    incrementarIntentosFallidos: () => {
      const intentos = configuracionSeguridad.obtenerIntentosFallidos() + 1;
      configuracionSeguridad.establecer('intentos_fallidos', intentos.toString());
      return intentos;
    },

    // Resetear intentos fallidos
    resetearIntentosFallidos: () => {
      configuracionSeguridad.establecer('intentos_fallidos', '0');
    },

    // Bloquear sistema por X minutos
    bloquearSistema: (minutos = 15) => {
      const hasta = new Date(Date.now() + minutos * 60 * 1000).toISOString();
      configuracionSeguridad.establecer('bloqueado_hasta', hasta);
      return hasta;
    },

    // Verificar si está bloqueado
    estaBloqueado: () => {
      const bloqueadoHasta = configuracionSeguridad.obtener('bloqueado_hasta');
      if (!bloqueadoHasta) return { bloqueado: false };

      const hasta = new Date(bloqueadoHasta);
      const ahora = new Date();

      if (ahora < hasta) {
        const restante = Math.ceil((hasta - ahora) / 1000);
        return { bloqueado: true, segundos_restantes: restante, hasta: bloqueadoHasta };
      }

      configuracionSeguridad.establecer('bloqueado_hasta', '');
      configuracionSeguridad.resetearIntentosFallidos();
      return { bloqueado: false };
    },

    // Desbloquear manualmente
    desbloquear: () => {
      configuracionSeguridad.establecer('bloqueado_hasta', '');
      configuracionSeguridad.resetearIntentosFallidos();
    }
  };

  // =======================================================
  // FUNCIONES DE HISTORIAL DE COMPROBANTES
  // =======================================================

  const historialComprobantes = {
    // Registrar operación en historial
    registrar: (datos) => {
      const stmt = db.prepare(`
        INSERT INTO historial_comprobantes (
          comprobante_id, tipo_operacion, monto_original, monto_nuevo,
          motivo, nota_credito_id, nuevo_comprobante_id, ejecutado_por, autorizado_por
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        datos.comprobante_id,
        datos.tipo_operacion,
        datos.monto_original,
        datos.monto_nuevo || null,
        datos.motivo,
        datos.nota_credito_id || null,
        datos.nuevo_comprobante_id || null,
        datos.ejecutado_por || null,
        datos.autorizado_por || 'admin'
      );
      return historialComprobantes.obtenerPorId(result.lastInsertRowid);
    },

    // Obtener por ID
    obtenerPorId: (id) => {
      const stmt = db.prepare(`
        SELECT h.*, 
               cp.serie as comprobante_serie, cp.numero as comprobante_numero, cp.tipo as comprobante_tipo,
               nc.serie as nc_serie, nc.numero as nc_numero,
               ncp.serie as nuevo_serie, ncp.numero as nuevo_numero
        FROM historial_comprobantes h
        LEFT JOIN comprobantes cp ON h.comprobante_id = cp.id
        LEFT JOIN notas_credito nc ON h.nota_credito_id = nc.id
        LEFT JOIN comprobantes ncp ON h.nuevo_comprobante_id = ncp.id
        WHERE h.id = ?
      `);
      return stmt.get(id);
    },

    // Obtener historial completo
    obtenerTodos: (limite = 100) => {
      const stmt = db.prepare(`
        SELECT h.*, 
               cp.serie as comprobante_serie, cp.numero as comprobante_numero, cp.tipo as comprobante_tipo,
               c.mesa_id, m.numero as mesa_numero,
               nc.serie as nc_serie, nc.numero as nc_numero,
               ncp.serie as nuevo_serie, ncp.numero as nuevo_numero
        FROM historial_comprobantes h
        LEFT JOIN comprobantes cp ON h.comprobante_id = cp.id
        LEFT JOIN cobros c ON cp.cobro_id = c.id
        LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
        LEFT JOIN notas_credito nc ON h.nota_credito_id = nc.id
        LEFT JOIN comprobantes ncp ON h.nuevo_comprobante_id = ncp.id
        ORDER BY h.created_at DESC
        LIMIT ?
      `);
      return stmt.all(limite);
    },

    // Obtener historial por comprobante
    obtenerPorComprobante: (comprobante_id) => {
      const stmt = db.prepare(`
        SELECT * FROM historial_comprobantes 
        WHERE comprobante_id = ? 
        ORDER BY created_at DESC
      `);
      return stmt.all(comprobante_id);
    },

    // Obtener historial por rango de fechas
    obtenerPorFechas: (fechaDesde, fechaHasta) => {
      const stmt = db.prepare(`
        SELECT h.*, 
               cp.serie as comprobante_serie, cp.numero as comprobante_numero, cp.tipo as comprobante_tipo,
               c.mesa_id, m.numero as mesa_numero
        FROM historial_comprobantes h
        LEFT JOIN comprobantes cp ON h.comprobante_id = cp.id
        LEFT JOIN cobros c ON cp.cobro_id = c.id
        LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
        WHERE date(h.created_at) BETWEEN date(?) AND date(?)
        ORDER BY h.created_at DESC
      `);
      return stmt.all(fechaDesde, fechaHasta);
    }
  };

  // =======================================================
  // FUNCIONES DE NOTAS DE CRÉDITO
  // =======================================================

  const notasCredito = {
    // Crear nota de crédito
    crear: (datos) => {
      const stmt1 = db.prepare(`
        SELECT MAX(CAST(numero AS INTEGER)) as ultimo
        FROM notas_credito
        WHERE serie = ?
      `);
      const result = stmt1.get(datos.serie || 'NC01');
      const siguiente = ((result?.ultimo || 0) + 1).toString().padStart(8, '0');

      const stmt = db.prepare(`
        INSERT INTO notas_credito (
          comprobante_id, serie, numero, motivo, monto, emitido_por
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      const insertResult = stmt.run(
        datos.comprobante_id,
        datos.serie || 'NC01',
        siguiente,
        datos.motivo,
        datos.monto,
        datos.emitido_por || null
      );
      return notasCredito.obtenerPorId(insertResult.lastInsertRowid);
    },

    // Obtener por ID
    obtenerPorId: (id) => {
      const stmt = db.prepare(`
        SELECT nc.*, cp.tipo as comprobante_tipo, cp.serie as comprobante_serie, 
               cp.numero as comprobante_numero
        FROM notas_credito nc
        LEFT JOIN comprobantes cp ON nc.comprobante_id = cp.id
        WHERE nc.id = ?
      `);
      return stmt.get(id);
    },

    // Obtener por comprobante
    obtenerPorComprobante: (comprobante_id) => {
      const stmt = db.prepare('SELECT * FROM notas_credito WHERE comprobante_id = ?');
      return stmt.get(comprobante_id);
    },

    // Obtener todas
    obtenerTodas: (limite = 50) => {
      const stmt = db.prepare(`
        SELECT nc.*, cp.tipo as comprobante_tipo, cp.serie as comprobante_serie, 
               cp.numero as comprobante_numero, c.mesa_id, m.numero as mesa_numero
        FROM notas_credito nc
        LEFT JOIN comprobantes cp ON nc.comprobante_id = cp.id
        LEFT JOIN cobros c ON cp.cobro_id = c.id
        LEFT JOIN mesas m ON c.mesa_id = m.mesa_id
        ORDER BY nc.created_at DESC
        LIMIT ?
      `);
      return stmt.all(limite);
    }
  };

  // =======================================================
  // EXPORTAR
  // =======================================================

  module.exports = {
    db,
    initDatabase,
    zonas,
    mesas,
    sesiones,
    alertas,
    mozos,
    modulos,
    encuestas,
    categorias,
    productos,
    variantes,
    pedidos,
    pedidoItems,
    pedidosBorrador,
    cobros,
    cobroItems,
    comprobantes,
    configuracionSeguridad,
    historialComprobantes,
    notasCredito
};