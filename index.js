const express = require("express");
const cors = require("cors");
const http = require("http");
const { Server } = require("socket.io");
const { v4: uuidv4 } = require("uuid");
// Importar módulo de base de datos
const database = require('./database');
const { db } = database; // Extraer db para queries directas

const app = express();
const server = http.createServer(app);

// Configurar Socket.IO con CORS
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  transports: ['polling', 'websocket'],
  allowEIO3: true,
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(cors());
app.use(express.json());

// Configurar tipos MIME correctos
app.use((req, res, next) => {
  if (req.path.endsWith('.js')) {
    res.type('application/javascript');
  } else if (req.path.endsWith('.html')) {
    res.type('text/html');
  }
  next();
});

// Servir archivos estáticos
app.use(express.static(".")); // Sirve desde la raíz
app.use(express.static("public")); // También desde public

// ✅ NUEVO: Ruta de redirección para QR cortos
app.get('/m/:codigo', (req, res) => {
  const codigo = req.params.codigo.toUpperCase();
  res.redirect(`/index_cliente.html?mesa=${codigo}`);
});

// =====================================================
// ESTADO Y CACHÉ OPTIMIZADO
// =====================================================

// =====================================================
// ESTADO TEMPORAL (Migración gradual a SQLite)
// =====================================================

const state = {
  // ZONAS: Migrado a SQLite ✅
  // MESAS: Migrado a SQLite ✅
  // MOZOS: Migrado a SQLite ✅
  // MÓDULOS: Migrado a SQLite ✅
  // ENCUESTAS: Migrado a SQLite ✅
  alertas: []       // Híbrido: persiste en SQLite, se carga a memoria al iniciar
};

// Índices en memoria para búsquedas O(1) - se reconstruyen desde SQLite
const indices = {
  mesasPorId: new Map(),
  mozosPorId: new Map(),
  zonasPorId: new Map()
  // MÓDULOS: Se accede directo con database.modulos.obtenerPorId()
};

// Función para reconstruir índices
function reconstruirIndices() {
  // Mesas ahora vienen de SQLite
  try {
    const mesas = database.mesas.obtenerTodas();
    const mesasFormateadas = mesas.map(m => ({
      id: m.mesa_id,
      codigo: m.codigo,
      numero: m.numero,
      capacidad: m.capacidad,
      zona: m.zona_nombre || '',
      zona_id: m.zona_id,
      estado: m.estado,
      activa: m.activa === 1,
      mozo_asignado_id: m.mozo_asignado_id
    }));
    indices.mesasPorId = new Map(mesasFormateadas.map(m => [m.id, m]));
  } catch (error) {
    console.error('Error al reconstruir índices de mesas:', error);
    indices.mesasPorId = new Map();
  }

  // Mozos ahora vienen de SQLite
  try {
    const mozos = database.mozos.obtenerTodos();
    const mozosFormateados = mozos.map(m => ({
      id: m.mozo_id,
      nombre: m.nombre,
      estado: m.estado,
      activo: m.activo === 1,
      zona_id: m.zona_id,
      mesa_actual: null,
      alertas_activas: m.alertas_activas || 0,
      cola: [],
      mesas_asignadas: JSON.parse(m.mesas_asignadas || '[]'),
      reasignaciones_realizadas: m.reasignaciones_realizadas || 0
    }));
    indices.mozosPorId = new Map(mozosFormateados.map(m => [m.id, m]));
  } catch (error) {
    console.error('Error al reconstruir índices de mozos:', error);
    indices.mozosPorId = new Map();
  }

  // Zonas ahora vienen de SQLite
  try {
    const zonas = database.zonas.obtenerTodas();
    indices.zonasPorId = new Map(zonas.map(z => [z.id, z]));
  } catch (error) {
    console.error('Error al reconstruir índices de zonas:', error);
    indices.zonasPorId = new Map();
  }  
}


// =====================================================
// GESTIÓN DE CONEXIONES WEBSOCKET
// =====================================================

const conexiones = {
  clientes: new Map(),    // mesa_id -> socket
  mozos: new Map(),       // mozo_id -> socket
  modulos: new Map(),     // modulo_id -> socket
  admins: new Set()       // Set de sockets de admin
};

io.on('connection', (socket) => {
  console.log(`✅ Nueva conexión: ${socket.id}`);

  // Registrar cliente (comensal)
  socket.on('registrar_cliente', ({ mesa_id, sesion_id }) => {
    conexiones.clientes.set(mesa_id, socket);
    socket.mesa_id = mesa_id;
    socket.sesion_id = sesion_id;
    socket.tipo = 'cliente';

    console.log(`👤 Cliente registrado - Mesa ${mesa_id}`);
    console.log(`🔍 Socket guardado en conexiones.clientes con key: ${mesa_id}`);
    console.log(`🔍 Total clientes conectados: ${conexiones.clientes.size}`);

    // NUEVO: Enviar confirmación al cliente
    socket.emit('registro_confirmado', { 
      mesa_id, 
      sesion_id,
      mensaje: 'Registro exitoso' 
    });

    // ✅ Enviar estado actual de alertas de esa mesa y sesión
    const alertasDeMesa = state.alertas.filter(a => 
      a.mesa_id === mesa_id && 
      a.sesion_id === sesion_id &&
      a.estado !== 'cancelada' &&
      a.estado !== 'atendida'
    );

    if (alertasDeMesa.length > 0) {
      const alertaEnriquecida = enrichAlertaConMozo(alertasDeMesa[0]);
      socket.emit('alerta_actualizada', alertaEnriquecida);
      console.log(`📤 Alerta activa enviada al cliente de mesa ${mesa_id}`);
    }
  });

  // Registrar mozo
  socket.on('registrar_mozo', ({ mozo_id }) => {
    conexiones.mozos.set(mozo_id, socket);
    socket.mozo_id = mozo_id;
    socket.tipo = 'mozo';

    console.log(`\n👨‍💼 MOZO REGISTRADO:`);
    console.log(`   ID: ${mozo_id}`);
    console.log(`   Socket ID: ${socket.id}`);

    // ✅ DEBUG: Verificar estado completo
    console.log(`\n🔍 DEBUG - Estado al registrar mozo:`);
    console.log(`   Total alertas en memoria: ${state.alertas.length}`);
    console.log(`   Mozos en índice: ${indices.mozosPorId.size}`);
    console.log(`   Mozo existe en índice: ${indices.mozosPorId.has(mozo_id)}`);

    // Mostrar TODAS las alertas en memoria
    if (state.alertas.length > 0) {
      console.log(`\n   📋 Alertas en memoria:`);
      state.alertas.forEach((a, i) => {
        console.log(`   ${i + 1}. Mesa ${a.mesa_id} - Mozo: ${a.mozo_asignado || 'sin asignar'} - Estado: ${a.estado}`);
      });
    }

    // ✅ Filtrar alertas del mozo
    const alertasDelMozo = state.alertas.filter(a => 
      a.mozo_asignado === mozo_id && 
      (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
    );

    console.log(`\n   🎯 Alertas para ${mozo_id}: ${alertasDelMozo.length}`);

    if (alertasDelMozo.length > 0) {
      alertasDelMozo.forEach(a => {
        console.log(`     - Mesa ${a.mesa_numero || a.mesa_id}: ${a.tipo} (${a.estado})`);
      });
    }

    // ✅ Enriquecer cada alerta con info del mozo
    const alertasEnriquecidas = alertasDelMozo.map(a => enrichAlertaConMozo(a));

    console.log(`\n   📋 Alertas enriquecidas: ${alertasEnriquecidas.length}`);
    if (alertasEnriquecidas.length > 0) {
      alertasEnriquecidas.forEach(a => {
        console.log(`     - Mesa ${a.mesa_numero}: mozo_nombre = ${a.mozo_nombre || 'NULL'}`);
      });
    }

    socket.emit('alertas_actualizadas', alertasEnriquecidas);

    console.log(`   📤 Enviadas ${alertasEnriquecidas.length} alertas a ${mozo_id}\n`);
  });

  // Registrar módulo
  socket.on('registrar_modulo', ({ modulo_id }) => {
    conexiones.modulos.set(modulo_id, socket);
    socket.modulo_id = modulo_id;
    socket.tipo = 'modulo';

    console.log(`📦 Módulo registrado - ${modulo_id}`);
  });

  // Registrar admin
  socket.on('registrar_admin', () => {
    conexiones.admins.add(socket);
    socket.tipo = 'admin';

    console.log(`👔 Admin registrado`);
  });

  // Desconexión
  socket.on('disconnect', () => {
    if (socket.tipo === 'cliente' && socket.mesa_id) {
      conexiones.clientes.delete(socket.mesa_id);
      console.log(`👋 Cliente desconectado - Mesa ${socket.mesa_id}`);
    } else if (socket.tipo === 'mozo' && socket.mozo_id) {
      conexiones.mozos.delete(socket.mozo_id);
      console.log(`👋 Mozo desconectado - ${socket.mozo_id}`);
    } else if (socket.tipo === 'modulo' && socket.modulo_id) {
      conexiones.modulos.delete(socket.modulo_id);
      console.log(`👋 Módulo desconectado - ${socket.modulo_id}`);
    } else if (socket.tipo === 'admin') {
      conexiones.admins.delete(socket);
      console.log(`👋 Admin desconectado`);
    }
  });
});

// =====================================================
// FUNCIONES DE EMISIÓN WEBSOCKET
// =====================================================

function notificarCliente(mesa_id, evento, datos) {
  console.log(`📤 Intentando notificar cliente - Mesa: ${mesa_id}, Evento: ${evento}`);
  console.log(`🔍 ¿Cliente conectado? ${conexiones.clientes.has(mesa_id)}`);

  const socket = conexiones.clientes.get(mesa_id);
  if (socket) {
    console.log(`✅ Enviando evento "${evento}" al cliente de mesa ${mesa_id}`);
    socket.emit(evento, datos);
  } else {
    console.log(`❌ No hay cliente conectado para mesa ${mesa_id}`);
    console.log(`🔍 Clientes conectados:`, Array.from(conexiones.clientes.keys()));
  }
}

function notificarMozo(mozo_id, evento, datos) {
  const socket = conexiones.mozos.get(mozo_id);
  if (socket) {
    socket.emit(evento, datos);
  }
}

function notificarModulo(modulo_id, evento, datos) {
  const socket = conexiones.modulos.get(modulo_id);
  if (socket) {
    socket.emit(evento, datos);
  }
}

function notificarAdmins(evento, datos) {
  conexiones.admins.forEach(socket => {
    socket.emit(evento, datos);
  });
}

function notificarTodos(evento, datos) {
  io.emit(evento, datos);
}

// =====================================================
// FUNCIONES DE FORMATEO (SQLite → Frontend)
// =====================================================

function formatearMesa(mesa) {
  if (!mesa) return null;
  return {
    id: mesa.mesa_id,
    codigo: mesa.codigo,
    numero: mesa.numero,
    capacidad: mesa.capacidad,
    zona: mesa.zona_nombre || '',
    zona_id: mesa.zona_id,
    estado: mesa.estado,
    activa: mesa.activa === 1,
    mozo_asignado_id: mesa.mozo_asignado_id
  };
}

function formatearMozo(mozo) {
  if (!mozo) return null;
  return {
    id: mozo.mozo_id,
    nombre: mozo.nombre,
    estado: mozo.estado,
    activo: mozo.activo === 1,
    zona_id: mozo.zona_id,
    zona_nombre: mozo.zona_nombre || null,
    mesa_actual: null,
    alertas_activas: mozo.alertas_activas || 0,
    cola: [],
    mesas_asignadas: typeof mozo.mesas_asignadas === 'string' 
      ? JSON.parse(mozo.mesas_asignadas || '[]') 
      : (mozo.mesas_asignadas || []),
    reasignaciones_realizadas: mozo.reasignaciones_realizadas || 0
  };
}

function formatearSesion(sesion) {
  if (!sesion) return null;
  return {
    id: sesion.sesion_id,
    sesion_id: sesion.sesion_id,
    mesa_id: sesion.mesa_id,
    nombre_comensal_principal: sesion.nombre_comensal_principal,
    comensales_incorporados: typeof sesion.comensales_incorporados === 'string'
      ? JSON.parse(sesion.comensales_incorporados || '[]')
      : (sesion.comensales_incorporados || []),
    estado: sesion.estado,
    creada_en: sesion.created_at || sesion.creada_en,
    cerrada_en: sesion.closed_at || sesion.cerrada_en,
    creada_por: sesion.creada_por || null
  };
}

// =====================================================
// FUNCIONES AUXILIARES OPTIMIZADAS
// =====================================================

function enrichAlertaConMozo(alerta) {
  if (!alerta) return null;

  // Si no tiene mozo asignado, devolver la alerta tal cual
  if (!alerta.mozo_asignado) {
    return {
      ...alerta,
      mozo_nombre: null,
      mozo_zona_id: null
    };
  }

  // Buscar info del mozo en los índices
  const mozo = indices.mozosPorId.get(alerta.mozo_asignado);

  if (!mozo) {
    console.warn(`⚠️ Mozo ${alerta.mozo_asignado} no encontrado en índices`);
    return {
      ...alerta,
      mozo_nombre: 'Mozo no encontrado',
      mozo_zona_id: null
    };
  }

  // Devolver alerta enriquecida con datos del mozo
  return {
    ...alerta,
    mozo_nombre: mozo.nombre,
    mozo_zona_id: mozo.zona_id
  };
}

function contarAlertasEnCola(mozo_id) {
  return state.alertas.filter(a => 
    a.mozo_asignado === mozo_id && 
    a.estado === 'pendiente'
  ).length;
}

function puedeIrAOtraZona(tipo, automatica = false) {
  // Alertas del sistema o módulos SÍ pueden ir a otras zonas
  const tiposInterZona = ['limpieza', 'modulo_listo', 'cuenta', 'comprobante_listo'];
  return automatica === true || tiposInterZona.includes(tipo);
}

function encontrarMozoDisponible(mesa_id, zona_id, mozoPreferido = null, permitirInterZona = true) {
  const zona = indices.zonasPorId.get(zona_id);
  const maxCola = zona ? zona.max_alertas_cola : 5;

  // 1. Si hay mozo preferido y tiene espacio
  if (mozoPreferido) {
    const mozo = indices.mozosPorId.get(mozoPreferido);
    if (mozo && mozo.activo && contarAlertasEnCola(mozo.id) < maxCola) {
      return mozo;
    }
  }

  // 2. Mozos de la misma zona con espacio
  const mozosDeZona = Array.from(indices.mozosPorId.values()).filter(m => 
    m.activo && 
    m.zona_id === zona_id &&
    contarAlertasEnCola(m.id) < maxCola
  );

  if (mozosDeZona.length > 0) {
    return mozosDeZona.reduce((prev, curr) => {
      const cargaPrev = prev.alertas_activas + contarAlertasEnCola(prev.id);
      const cargaCurr = curr.alertas_activas + contarAlertasEnCola(curr.id);
      return cargaCurr < cargaPrev ? curr : prev;
    });
  }

  // 3. Mozos de otras zonas SOLO si la alerta lo permite Y están libres o casi libres
  if (permitirInterZona) {
    const mozosInterZona = Array.from(indices.mozosPorId.values()).filter(m => {
      if (!m.activo) return false;
      if (m.zona_id === zona_id) return false;

      const alertasEnCola = contarAlertasEnCola(m.id);

      // Permitir SOLO si están libres o casi libres
      return (m.alertas_activas === 0) || 
             (m.alertas_activas === 1 && alertasEnCola === 0);
    });

    if (mozosInterZona.length > 0) {
      return mozosInterZona.reduce((prev, curr) => {
        const cargaPrev = prev.alertas_activas + contarAlertasEnCola(prev.id);
        const cargaCurr = curr.alertas_activas + contarAlertasEnCola(curr.id);
        return cargaCurr < cargaPrev ? curr : prev;
      });
    }
  }

  // 4. SOBRECARGAR mozos de la ZONA ORIGINAL (aunque estén llenos)
  const todosMozosZona = Array.from(indices.mozosPorId.values()).filter(m => 
    m.activo && m.zona_id === zona_id
  );

  if (todosMozosZona.length > 0) {
    console.log(`⚠️ Sobrecargando mozos de zona ${zona ? zona.nombre : zona_id} (sin espacio disponible)`);
    return todosMozosZona.reduce((prev, curr) => {
      const cargaPrev = prev.alertas_activas + contarAlertasEnCola(prev.id);
      const cargaCurr = curr.alertas_activas + contarAlertasEnCola(curr.id);
      return cargaCurr < cargaPrev ? curr : prev;
    });
  }

  // 5. ÚLTIMO RECURSO: cualquier mozo activo (solo si la alerta lo permite)
  if (permitirInterZona) {
    const todosMozos = Array.from(indices.mozosPorId.values()).filter(m => m.activo);

    if (todosMozos.length > 0) {
      console.log(`🆘 ÚLTIMO RECURSO: asignando a cualquier mozo activo (sin mozos en zona original)`);
      return todosMozos.reduce((prev, curr) => {
        const cargaPrev = prev.alertas_activas + contarAlertasEnCola(prev.id);
        const cargaCurr = curr.alertas_activas + contarAlertasEnCola(curr.id);
        return cargaCurr < cargaPrev ? curr : prev;
      });
    }
  }

  // 6. No hay mozos disponibles
  console.log(`❌ No hay mozos disponibles${!permitirInterZona ? ' en la zona' : ''}`);
  return null;
}

// ✅ NUEVA FUNCIÓN: Buscar mozo SOLO para reasignación
function encontrarMozoParaReasignacion(mesa_id, zona_id, mozoExcluir) {
  const zona = indices.zonasPorId.get(zona_id);

  // 1. Mozos de la misma zona que estén libres o casi libres
  const mozosDeZonaLibres = Array.from(indices.mozosPorId.values()).filter(m => {
    if (!m.activo) return false;
    if (m.zona_id !== zona_id) return false;
    if (m.id === mozoExcluir) return false;

    const alertasEnCola = contarAlertasEnCola(m.id);

    // ✅ SOLO mozos libres o casi libres
    return (m.alertas_activas === 0) || 
           (m.alertas_activas === 1 && alertasEnCola === 0);
  });

  if (mozosDeZonaLibres.length > 0) {
    return mozosDeZonaLibres.reduce((prev, curr) => {
      const colaPrev = contarAlertasEnCola(prev.id);
      const colaCurr = contarAlertasEnCola(curr.id);

      if (colaCurr < colaPrev) return curr;
      if (colaPrev < colaCurr) return prev;

      return prev.alertas_activas < curr.alertas_activas ? prev : curr;
    });
  }

  // 2. Mozos de otras zonas que estén libres o casi libres
  const mozosInterZonaLibres = Array.from(indices.mozosPorId.values()).filter(m => {
    if (!m.activo) return false;
    if (m.id === mozoExcluir) return false;

    const alertasEnCola = contarAlertasEnCola(m.id);

    // ✅ SOLO mozos libres o casi libres
    return (m.alertas_activas === 0) || 
           (m.alertas_activas === 1 && alertasEnCola === 0);
  });

  if (mozosInterZonaLibres.length > 0) {
    return mozosInterZonaLibres.reduce((prev, curr) => {
      const colaPrev = contarAlertasEnCola(prev.id);
      const colaCurr = contarAlertasEnCola(curr.id);

      if (colaCurr < colaPrev) return curr;
      if (colaPrev < colaCurr) return prev;

      return prev.alertas_activas < curr.alertas_activas ? prev : curr;
    });
  }

  // 3. No hay mozos disponibles para reasignación
  return null;
}

function asignarMozoAAlerta(alerta, mesa_id, zona_id, mozoPreferido = null) {
  const zona = indices.zonasPorId.get(zona_id);
  const mesa = indices.mesasPorId.get(mesa_id);
  const maxCola = zona ? zona.max_alertas_cola : 5;

  // ✅ NUEVO: Determinar si la alerta puede ir a otra zona
  const permitirInterZona = puedeIrAOtraZona(alerta.tipo, alerta.automatica);

  // ✅ Logging para debug
  console.log(`\n🔍 ASIGNANDO ALERTA - Mesa ${mesa?.numero || '?'} - Tipo: ${alerta.tipo}`);
  console.log(`   Zona: ${zona?.nombre || 'Sin zona'} - Modo: ${zona?.modo || '?'}`);
  console.log(`   ¿Puede ir a otra zona?: ${permitirInterZona ? 'SÍ' : 'NO'}`);

  // Mostrar estado actual de mozos ANTES de asignar
  const todosLosMozos = Array.from(indices.mozosPorId.values()).filter(m => m.activo);
  console.log(`   Estado de mozos ANTES de asignar:`);
  todosLosMozos.forEach(m => {
    const enCola = contarAlertasEnCola(m.id);
    const enZona = m.zona_id === zona_id ? '✓' : '✗';
    console.log(`   ${enZona} ${m.nombre}: ${m.alertas_activas} activa(s), ${enCola} en cola`);
  });

  // ✅ En modo asignación automática con mozo asignado
  if (zona && zona.modo === 'asignacion_automatica' && mesa && mesa.mozo_asignado_id) {
    const mozoAsignado = indices.mozosPorId.get(mesa.mozo_asignado_id);
    if (mozoAsignado && mozoAsignado.activo) {
      const alertasEnCola = contarAlertasEnCola(mozoAsignado.id);

      // ✅ Si tiene espacio, asignar normalmente
      if (alertasEnCola < maxCola) {
        alerta.mozo_asignado = mozoAsignado.id;
        if (mozoAsignado.alertas_activas === 0) {
          alerta.estado = 'en_atencion';
          mozoAsignado.alertas_activas = 1;
          database.mozos.actualizar(mozoAsignado.id, { alertas_activas: 1 });
        } else {
          alerta.estado = 'pendiente';
        }
        console.log(`✅ [ASIGNACIÓN-AUTO] Alerta asignada a mozo de mesa: ${mozoAsignado.nombre} (${alertasEnCola + 1}/${maxCola})`);
        return mozoAsignado;
      } else {
        // ✅ Si está lleno, buscar ayuda respetando restricción de zona
        console.log(`⚠️ [ASIGNACIÓN-AUTO] Mozo ${mozoAsignado.nombre} está lleno (${alertasEnCola}/${maxCola}), buscando ayuda...`);
        const mozoAyuda = encontrarMozoDisponible(mesa_id, zona_id, null, permitirInterZona);

        // Si encontró ayuda válida, usarla
        if (mozoAyuda && mozoAyuda.id !== mozoAsignado.id) {
          alerta.mozo_asignado = mozoAyuda.id;
          if (mozoAyuda.alertas_activas === 0) {
            alerta.estado = 'en_atencion';
            mozoAyuda.alertas_activas = 1;
            database.mozos.actualizar(mozoAyuda.id, { alertas_activas: 1 });
          } else {
            alerta.estado = 'pendiente';
          }
          console.log(`✅ [ASIGNACIÓN-AUTO] Ayuda encontrada: ${mozoAyuda.nombre}${mozoAyuda.zona_id !== zona_id ? ' (otra zona)' : ''}`);
          return mozoAyuda;
        } else {
          // ✅ NO hay ayuda válida → SOBRECARGAR al mozo asignado
          alerta.mozo_asignado = mozoAsignado.id;
          alerta.estado = 'pendiente';
          console.log(`🔴 [ASIGNACIÓN-AUTO] Sin ayuda disponible, sobrecargando a ${mozoAsignado.nombre} (${alertasEnCola + 1}/${maxCola})`);
          return mozoAsignado;
        }
      }
    }
  }

  // Si no es modo asignación o mozo asignado inactivo, usar lógica normal
  const mozo = encontrarMozoDisponible(mesa_id, zona_id, mozoPreferido, permitirInterZona);

  if (mozo) {
    alerta.mozo_asignado = mozo.id;

    if (mozo.alertas_activas === 0) {
      alerta.estado = 'en_atencion';
      mozo.alertas_activas = 1;
      database.mozos.actualizar(mozo.id, { alertas_activas: 1 });
    } else {
      alerta.estado = 'pendiente';
    }

    // ✅ Logging después de asignar
    const enCola = contarAlertasEnCola(mozo.id);
    const enOtraZona = mozo.zona_id !== zona_id ? ' (INTER-ZONA)' : '';
    console.log(`✅ [MODO-${zona?.modo?.toUpperCase() || 'LIBRE'}] Alerta asignada: ${mozo.nombre} (${mozo.alertas_activas} activa(s), ${enCola} en cola)${enOtraZona}\n`);

    return mozo;
  }

  console.log(`❌ No se encontró mozo disponible\n`);
  return null;
}

function redistribuirAlertasDeMozo(mozo_id) {
  const mozo = indices.mozosPorId.get(mozo_id);
  if (!mozo) return;

  const alertasDelMozo = state.alertas.filter(a => 
    a.mozo_asignado === mozo_id && 
    (a.estado === 'en_atencion' || a.estado === 'aceptada' || a.estado === 'pendiente')
  );

  if (alertasDelMozo.length === 0) {
    mozo.alertas_activas = 0;
    // Persistir en SQLite
    database.mozos.actualizar(mozo_id, { alertas_activas: 0 });
    return;
  }

  console.log(`   📋 Redistribuyendo ${alertasDelMozo.length} alerta(s)...`);

  // ✅ PASO 1: Separar alertas por prioridad
  const alertasEnAtencion = alertasDelMozo.filter(a => 
    a.estado === 'en_atencion' || a.estado === 'aceptada'
  );
  const alertasPendientes = alertasDelMozo.filter(a => 
    a.estado === 'pendiente'
  );

  console.log(`      ${alertasEnAtencion.length} en atención, ${alertasPendientes.length} pendientes`);

  // ✅ PASO 2: Buscar mozos disponibles en la zona
  const zona = indices.zonasPorId.get(mozo.zona_id);
  const maxCola = zona ? zona.max_alertas_cola : 5;

  let mozosZonaConEspacio = Array.from(indices.mozosPorId.values()).filter(m => {
    if (!m.activo) return false;
    if (m.id === mozo_id) return false;
    if (m.zona_id !== mozo.zona_id) return false;

    const enCola = contarAlertasEnCola(m.id);
    return enCola < maxCola;
  });

  // ✅ PASO 3: Buscar mozos libres/casi libres de otras zonas SOLO si no hay espacio en zona
  let mozosInterZonaLibres = [];

  if (mozosZonaConEspacio.length === 0) {
    mozosInterZonaLibres = Array.from(indices.mozosPorId.values()).filter(m => {
      if (!m.activo) return false;
      if (m.id === mozo_id) return false;
      if (m.zona_id === mozo.zona_id) return false;

      const enCola = contarAlertasEnCola(m.id);

      return (m.alertas_activas === 0) || 
             (m.alertas_activas === 1 && enCola === 0);
    });
  }

  // ✅ PASO 4: Combinar mozos disponibles (zona primero, luego inter-zona)
  let mozosDisponibles = [...mozosZonaConEspacio, ...mozosInterZonaLibres];

  // ✅ PASO 5: Si no hay mozos disponibles, buscar cualquier mozo activo de la zona
  if (mozosDisponibles.length === 0) {
    mozosDisponibles = Array.from(indices.mozosPorId.values()).filter(m => 
      m.activo && m.id !== mozo_id && m.zona_id === mozo.zona_id
    );
  }

  // ✅ PASO 6: Si aún no hay, buscar cualquier mozo activo
  if (mozosDisponibles.length === 0) {
    mozosDisponibles = Array.from(indices.mozosPorId.values()).filter(m => 
      m.activo && m.id !== mozo_id
    );
  }

  // ✅ PASO 7: Si no hay mozos, cancelar alertas
  if (mozosDisponibles.length === 0) {
    console.log(`   ⚠️ No hay mozos disponibles, cancelando alertas...`);

    alertasDelMozo.forEach(a => {
      a.estado = 'cancelada';
      notificarCliente(a.mesa_id, 'alerta_cancelada', { 
        alerta_id: a.id,
        razon: 'No hay mozos disponibles' 
      });
    });
    mozo.alertas_activas = 0;
    return;
  }

  console.log(`   🎯 Mozos disponibles: ${mozosDisponibles.map(m => {
    const enZona = m.zona_id === mozo.zona_id ? '✓' : '✗';
    return `${enZona} ${m.nombre}`;
  }).join(', ')}`);

  // ✅ PASO 8: Redistribuir alertas PRIORIZANDO las que estaban en atención
  const todasLasAlertas = [...alertasEnAtencion, ...alertasPendientes];

  todasLasAlertas.forEach((alerta, index) => {
    // ✅ CRÍTICO: Filtrar solo mozos de la zona CON ESPACIO primero
    const mozosZona = mozosDisponibles.filter(m => m.zona_id === mozo.zona_id);
    const mozosOtraZona = mozosDisponibles.filter(m => m.zona_id !== mozo.zona_id);

    // Ordenar mozos de la zona por carga
    if (mozosZona.length > 0) {
      mozosZona.sort((a, b) => {
        const cargaA = a.alertas_activas + contarAlertasEnCola(a.id);
        const cargaB = b.alertas_activas + contarAlertasEnCola(b.id);
        return cargaA - cargaB;
      });
    }

    // Ordenar mozos de otra zona por carga
    if (mozosOtraZona.length > 0) {
      mozosOtraZona.sort((a, b) => {
        const cargaA = a.alertas_activas + contarAlertasEnCola(a.id);
        const cargaB = b.alertas_activas + contarAlertasEnCola(b.id);
        return cargaA - cargaB;
      });
    }

    // ✅ Elegir mozo: primero intentar zona, luego otra zona
    let mozoDestino;

    if (mozosZona.length > 0) {
      const mozoZona = mozosZona[0];
      const enColaZona = contarAlertasEnCola(mozoZona.id);

      // Si el mozo de la zona tiene espacio, usarlo
      if (enColaZona < maxCola) {
        mozoDestino = mozoZona;
      } else if (mozosOtraZona.length > 0) {
        // Si no tiene espacio, ir a otra zona
        mozoDestino = mozosOtraZona[0];
      } else {
        // Si no hay otra opción, sobrecargar al de la zona
        mozoDestino = mozoZona;
      }
    } else {
      // No hay mozos en la zona, usar otra zona
      mozoDestino = mozosOtraZona[0];
    }

    const estabaEnAtencion = (alerta.estado === 'en_atencion' || alerta.estado === 'aceptada');

    alerta.mozo_asignado = mozoDestino.id;
    alerta.aceptada_en = null;

    // Si el mozo está libre Y la alerta estaba en atención
    if (mozoDestino.alertas_activas === 0 && estabaEnAtencion) {
      alerta.estado = 'en_atencion';
      mozoDestino.alertas_activas = 1;
      // Persistir en SQLite
      database.mozos.actualizar(mozoDestino.id, { alertas_activas: mozoDestino.alertas_activas });
    } else {
      alerta.estado = 'pendiente';
    }

    // Notificar nuevo mozo
    notificarMozo(mozoDestino.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

    // Notificar cliente del cambio
    notificarCliente(alerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(alerta));

    // ✅ NUEVO: Notificar admins de actualización
    notificarAdmins('alerta_actualizada', enrichAlertaConMozo(alerta));

    // Logging
    const mesa = indices.mesasPorId.get(alerta.mesa_id);
    const enZona = mozoDestino.zona_id === mozo.zona_id ? '✓ zona' : '✗ inter-zona';
    const cargaActual = mozoDestino.alertas_activas + contarAlertasEnCola(mozoDestino.id);
    console.log(`   🔄 Mesa ${mesa?.numero || '?'} (${alerta.tipo}) → ${mozoDestino.nombre} [${alerta.estado}] (${enZona}, carga: ${cargaActual})`);
  });

  mozo.alertas_activas = 0;

  // ✅ NUEVO: Notificar admins de actualización de mozos
  notificarAdmins('mozos_actualizados', {});

  // ✅ Logging de estado final
  console.log(`\n📊 Estado final después de redistribución:`);
  const mozosActualizados = Array.from(indices.mozosPorId.values()).filter(m => 
    m.activo && mozosDisponibles.some(d => d.id === m.id)
  );

  mozosActualizados.forEach(m => {
    const enCola = contarAlertasEnCola(m.id);
    const enZona = m.zona_id === mozo.zona_id ? '(misma zona)' : '(otra zona)';
    console.log(`   ${m.nombre}: ${m.alertas_activas} activa(s), ${enCola} en cola ${enZona}`);
  });
  console.log('');
}

function asignarMesasAutomaticamente(zona_id) {
  const zona = indices.zonasPorId.get(zona_id);
  if (!zona || zona.modo !== 'asignacion_automatica') return;

  const mozosActivos = Array.from(indices.mozosPorId.values()).filter(m => 
    m.activo && m.zona_id === zona_id
  );

  // Si no hay mozos, desasignar todas las mesas
  if (mozosActivos.length === 0) {
    const mesasDeZona = Array.from(indices.mesasPorId.values()).filter(m => m.zona_id === zona_id);
    mesasDeZona.forEach(mesa => {
      mesa.mozo_asignado_id = null;
      // Persistir en SQLite
      database.mesas.actualizar(mesa.id, { mozo_asignado_id: null });
    });    
    console.log(`⚠️ No hay mozos en zona ${zona.nombre}, todas las mesas sin asignar`);
    return;
  }

  const mesasDeZona = Array.from(indices.mesasPorId.values()).filter(m => 
    m.zona_id === zona_id && m.activa
  );

  // Ordenar mesas por ID para mantener consistencia
  mesasDeZona.sort((a, b) => a.id.localeCompare(b.id));

  console.log(`\n🔄 ASIGNACIÓN INCREMENTAL EN ZONA ${zona.nombre}:`);
  console.log(`   Mozos activos: ${mozosActivos.map(m => m.nombre).join(', ')}`);
  console.log(`   Mesas activas: ${mesasDeZona.map(m => m.numero).join(', ')}\n`);

  // ✅ ASIGNACIÓN INCREMENTAL: Solo asignar mesas que NO tienen mozo
  let mesasReasignadas = 0;

  mesasDeZona.forEach(mesa => {
    // Si la mesa YA tiene un mozo asignado y ese mozo está activo, NO reasignar
    if (mesa.mozo_asignado_id) {
      const mozoActual = indices.mozosPorId.get(mesa.mozo_asignado_id);

      if (mozoActual && mozoActual.activo && mozoActual.zona_id === zona_id) {
        console.log(`   ✓ Mesa ${mesa.numero} → ${mozoActual.nombre} (sin cambios)`);
        return; // Mantener asignación actual
      }
    }

    // Si llegamos aquí, la mesa NO tiene mozo o el mozo no está disponible
    // Encontrar el mozo con MENOS mesas asignadas
    const mesasPorMozo = mozosActivos.map(mozo => {
      const mesasAsignadas = mesasDeZona.filter(m => m.mozo_asignado_id === mozo.id).length;
      return { mozo, cantidad: mesasAsignadas };
    });

    const mozoConMenosMesas = mesasPorMozo.reduce((prev, curr) => 
      curr.cantidad < prev.cantidad ? curr : prev
    );

    mesa.mozo_asignado_id = mozoConMenosMesas.mozo.id;
    // Persistir en SQLite
    database.mesas.actualizar(mesa.id, { mozo_asignado_id: mozoConMenosMesas.mozo.id });
    mesasReasignadas++;

    console.log(`   📌 Mesa ${mesa.numero} → ${mozoConMenosMesas.mozo.nombre} (nueva asignación)`);
  });

  // Actualizar mesas_asignadas de cada mozo
  mozosActivos.forEach(mozo => {
    mozo.mesas_asignadas = mesasDeZona
      .filter(m => m.mozo_asignado_id === mozo.id)
      .map(m => m.id);
  });

  // Persistir mesas_asignadas en SQLite
  mozosActivos.forEach(mozo => {
    database.mozos.actualizar(mozo.id, { mesas_asignadas: mozo.mesas_asignadas });
  });
  
  console.log(`\n✅ Asignación incremental completada:`);
  mozosActivos.forEach(mozo => {
    console.log(`   ${mozo.nombre}: ${mozo.mesas_asignadas.length} mesa(s) - ${mozo.mesas_asignadas.map(id => {
      const m = indices.mesasPorId.get(id);
      return m ? m.numero : '?';
    }).join(', ') || 'ninguna'}`);
  });
  console.log(`   Mesas reasignadas: ${mesasReasignadas}\n`);

  // Notificar a todos los mozos de la zona
  mozosActivos.forEach(mozo => {
    notificarMozo(mozo.id, 'mesas_actualizadas', {
      mesas_asignadas: mozo.mesas_asignadas
    });
  });

  // Notificar a los admins
  notificarAdmins('mesas_actualizadas', {
    zona_id: zona.id,
    mozos_actualizados: mozosActivos.map(m => ({
      id: m.id,
      nombre: m.nombre,
      mesas_asignadas: m.mesas_asignadas
    }))
  });
}

function reasignarMesaPorSesionNueva(mesa_id) {
  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa || !mesa.zona_id) return;

  const zona = indices.zonasPorId.get(mesa.zona_id);
  if (!zona || zona.modo !== 'asignacion_automatica') return;

  const mozosActivos = Array.from(indices.mozosPorId.values()).filter(m => 
    m.activo && m.zona_id === zona.id
  );

  if (mozosActivos.length === 0) return;

  const mesasDeZona = Array.from(indices.mesasPorId.values()).filter(m => 
    m.zona_id === zona.id && m.activa
  );

  // Calcular cuántas mesas tiene cada mozo
  const mesasPorMozo = mozosActivos.map(mozo => {
    const cantidad = mesasDeZona.filter(m => m.mozo_asignado_id === mozo.id).length;
    return { mozo, cantidad };
  });

  // Ordenar de menor a mayor cantidad de mesas
  mesasPorMozo.sort((a, b) => a.cantidad - b.cantidad);

  const mozoConMenos = mesasPorMozo[0];
  const mozoConMas = mesasPorMozo[mesasPorMozo.length - 1];

  // Solo reasignar si hay diferencia de 2 o más mesas
  const diferencia = mozoConMas.cantidad - mozoConMenos.cantidad;

  if (diferencia >= 2) {
    const mozoActual = indices.mozosPorId.get(mesa.mozo_asignado_id);

    console.log(`\n⚖️ REBALANCEO EN ZONA ${zona.nombre}:`);
    console.log(`   Mesa ${mesa.numero} tiene nueva sesión`);
    console.log(`   Mozo actual: ${mozoActual ? mozoActual.nombre : 'ninguno'} (${mozoActual ? mesasDeZona.filter(m => m.mozo_asignado_id === mozoActual.id).length : 0} mesas)`);
    console.log(`   Mozo con menos: ${mozoConMenos.mozo.nombre} (${mozoConMenos.cantidad} mesas)`);
    console.log(`   Diferencia: ${diferencia} mesas`);

    // Si el mozo actual es el que tiene MÁS mesas, reasignar
    if (mozoActual && mozoActual.id === mozoConMas.mozo.id) {
      const mozoAnterior = mesa.mozo_asignado_id;
      mesa.mozo_asignado_id = mozoConMenos.mozo.id;
      // Persistir en SQLite
      database.mesas.actualizar(mesa.id, { mozo_asignado_id: mozoConMenos.mozo.id });
      
      // Actualizar mesas_asignadas
      mozosActivos.forEach(mozo => {
        mozo.mesas_asignadas = mesasDeZona
          .filter(m => m.mozo_asignado_id === mozo.id)
          .map(m => m.id);
      });

      console.log(`   ✅ Mesa ${mesa.numero} reasignada: ${mozoActual.nombre} → ${mozoConMenos.mozo.nombre}`);

      // Reasignar alertas activas de esta mesa
      const alertasActivas = state.alertas.filter(a => 
        a.mesa_id === mesa.id && 
        (a.estado === 'en_atencion' || a.estado === 'aceptada' || a.estado === 'pendiente')
      );

      alertasActivas.forEach(alerta => {
        if (alerta.mozo_asignado === mozoAnterior) {
          const mozoAnt = indices.mozosPorId.get(mozoAnterior);
          if (mozoAnt && mozoAnt.alertas_activas > 0) {
            mozoAnt.alertas_activas -= 1;
            // Persistir en SQLite
            database.mozos.actualizar(mozoAnt.id, { alertas_activas: mozoAnt.alertas_activas });
          }

          alerta.mozo_asignado = mozoConMenos.mozo.id;
          alerta.aceptada_en = null;

          if (mozoConMenos.mozo.alertas_activas === 0) {
            alerta.estado = 'en_atencion';
            mozoConMenos.mozo.alertas_activas += 1;
            // Persistir en SQLite
            database.mozos.actualizar(mozoConMenos.mozo.id, { alertas_activas: mozoConMenos.mozo.alertas_activas });
          } else {
            alerta.estado = 'pendiente';
          }

          // Notificar mozos
          notificarMozo(mozoAnterior, 'alerta_reasignada', { alerta_id: alerta.id });
          notificarMozo(mozoConMenos.mozo.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

          // Notificar cliente
          notificarCliente(alerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(alerta));
        }
      });

      // Notificar mozos y admins
      notificarMozo(mozoAnterior, 'mesas_actualizadas', {
        mesas_asignadas: mozosActivos.find(m => m.id === mozoAnterior)?.mesas_asignadas || []
      });
      notificarMozo(mozoConMenos.mozo.id, 'mesas_actualizadas', {
        mesas_asignadas: mozoConMenos.mozo.mesas_asignadas
      });
      notificarAdmins('mesas_actualizadas', {
        zona_id: zona.id
      });

      console.log(`\n   Estado después del rebalanceo:`);
      mozosActivos.forEach(mozo => {
        console.log(`   ${mozo.nombre}: ${mozo.mesas_asignadas.length} mesa(s)`);
      });
      console.log('');

      return true; // Reasignación realizada
    }
  }

  console.log(`\n⚖️ No se requiere rebalanceo en zona ${zona.nombre} (diferencia: ${diferencia})`);
  return false; // No se reasignó
}

function redistribuirMesasDeMozo(mozo_id) {
  const mozo = indices.mozosPorId.get(mozo_id);
  if (!mozo) return;

  const mesasDelMozo = [...(mozo.mesas_asignadas || [])];
  mesasDelMozo.forEach(mesa_id => {
    const mesa = indices.mesasPorId.get(mesa_id);
    if (mesa) {
      mesa.mozo_asignado_id = null;
      // Persistir en SQLite
      database.mesas.actualizar(mesa.id, { mozo_asignado_id: null });
    }
  });
  mozo.mesas_asignadas = [];
  // Persistir en SQLite
  database.mozos.actualizar(mozo_id, { mesas_asignadas: [] });
  
  if (!mozo.zona_id) return;

  const zona = indices.zonasPorId.get(mozo.zona_id);
  if (!zona || zona.modo !== 'asignacion_automatica') return;

  asignarMesasAutomaticamente(mozo.zona_id);
}

function crearAlertaLimpieza(mesa_id, sesion_id_cerrada) {
  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return;

  const alerta = {
    id: uuidv4(),
    mesa_id,
    sesion_id: sesion_id_cerrada,
    tipo: 'limpieza',
    prioridad: 'normal',
    estado: 'pendiente',
    creada_en: new Date(),
    aceptada_en: null,
    resuelta_en: null,
    mozo_asignado: null,
    automatica: true
  };

  state.alertas.push(alerta);

  const zona = indices.zonasPorId.get(mesa.zona_id);

  if (zona && zona.modo === 'asignacion_automatica' && mesa.mozo_asignado_id) {
    const mozoAsignado = indices.mozosPorId.get(mesa.mozo_asignado_id);

    if (mozoAsignado && mozoAsignado.activo) {
      alerta.mozo_asignado = mozoAsignado.id;

      if (mozoAsignado.alertas_activas === 0) {
        alerta.estado = 'en_atencion';
        mozoAsignado.alertas_activas += 1;
        database.mozos.actualizar(mozoAsignado.id, { alertas_activas: mozoAsignado.alertas_activas });
      }

      // ✅ Persistir alerta en SQLite
      database.alertas.crear(alerta);

      // ✅ Notificar mozo y admin por WebSocket
      const alertaEnriquecida = enrichAlertaConMozo(alerta);
      notificarMozo(mozoAsignado.id, 'nueva_alerta', alertaEnriquecida);
      io.emit('nueva_alerta', alertaEnriquecida);

      console.log(`🧹 Alerta de limpieza creada para Mesa ${mesa.numero} → ${mozoAsignado.nombre}`);
      return;
    }
  }

  const mozoDisponible = encontrarMozoDisponible(mesa.id, mesa.zona_id);

  if (mozoDisponible) {
    alerta.mozo_asignado = mozoDisponible.id;

    if (mozoDisponible.alertas_activas === 0) {
      alerta.estado = 'en_atencion';
      mozoDisponible.alertas_activas += 1;
      database.mozos.actualizar(mozoDisponible.id, { alertas_activas: mozoDisponible.alertas_activas });
    }

    // ✅ Persistir alerta en SQLite
    database.alertas.crear(alerta);

    // ✅ Notificar mozo y admin por WebSocket
    const alertaEnriquecida = enrichAlertaConMozo(alerta);
    notificarMozo(mozoDisponible.id, 'nueva_alerta', alertaEnriquecida);
    io.emit('nueva_alerta', alertaEnriquecida);

    console.log(`🧹 Alerta de limpieza creada para Mesa ${mesa.numero} → ${mozoDisponible.nombre}`);
  } else {
    // ✅ Persistir alerta sin mozo asignado
    database.alertas.crear(alerta);
    io.emit('nueva_alerta', enrichAlertaConMozo(alerta));

    console.log(`⚠️ Alerta de limpieza creada para Mesa ${mesa.numero} pero no hay mozos disponibles`);
  }
}

// =====================================================
// ENDPOINTS DE ZONAS
// =====================================================

app.post('/api/zonas', (req, res) => {
  const { nombre, descripcion, modo, max_alertas_cola } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre es obligatorio' });
  }

  try {
    const zona = database.zonas.crear(
      nombre, 
      descripcion || '', 
      modo || 'libre', 
      max_alertas_cola || 5
    );

    // Notificar admins
    notificarAdmins('zona_creada', zona);

    res.status(201).json(zona);
  } catch (error) {
    console.error('Error al crear zona:', error);

    if (error.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'Ya existe una zona con ese nombre' });
    }

    res.status(500).json({ error: 'Error al crear zona' });
  }
});

app.get('/api/zonas', (req, res) => {
  try {
    const zonas = database.zonas.obtenerTodas();
    res.json(zonas);
  } catch (error) {
    console.error('Error al obtener zonas:', error);
    res.status(500).json({ error: 'Error al obtener zonas' });
  }
});

app.get('/api/zonas/:id', (req, res) => {
  try {
    const zonaId = parseInt(req.params.id);
    const zona = database.zonas.obtenerPorId(zonaId);

    if (!zona) {
      return res.status(404).json({ error: 'Zona no encontrada' });
    }

    // Obtener mesas y mozos desde los índices
    const mesasEnZona = Array.from(indices.mesasPorId.values()).filter(m => m.zona_id === zonaId);
    const mozosEnZona = Array.from(indices.mozosPorId.values()).filter(m => m.zona_id === zonaId);

    res.json({
      ...zona,
      total_mesas: mesasEnZona.length,
      total_mozos: mozosEnZona.length,
      mesas: mesasEnZona,
      mozos: mozosEnZona
    });
  } catch (error) {
    console.error('Error al obtener zona:', error);
    res.status(500).json({ error: 'Error al obtener zona' });
  }
});

app.put('/api/zonas/:id', (req, res) => {
  try {
    const zonaId = parseInt(req.params.id);
    const zona = database.zonas.obtenerPorId(zonaId);

    if (!zona) {
      return res.status(404).json({ error: 'Zona no encontrada' });
    }

    const { nombre, descripcion, modo, max_alertas_cola } = req.body;

    if (!nombre) {
      return res.status(400).json({ error: 'El nombre es obligatorio' });
    }

    // Actualizar todos los campos
    const stmt = database.db.prepare(`
      UPDATE zonas 
      SET nombre = ?, 
          descripcion = ?, 
          modo = ?, 
          max_alertas_cola = ?
      WHERE id = ?
    `);

    stmt.run(
      nombre,
      descripcion || zona.descripcion || '',
      modo || zona.modo || 'libre',
      max_alertas_cola !== undefined ? max_alertas_cola : (zona.max_alertas_cola || 5),
      zonaId
    );

    // Obtener zona actualizada
    const zonaActualizada = database.zonas.obtenerPorId(zonaId);

    // Reconstruir índices para que se actualice en memoria
    reconstruirIndices();

    // Si cambió el modo, ajustar asignaciones
    if (modo && modo !== zona.modo) {
      if (modo === 'asignacion_automatica') {
        asignarMesasAutomaticamente(zonaId);
      } else if (modo === 'libre') {
        // Liberar mesas de la zona
        const mesasDeZona = Array.from(indices.mesasPorId.values()).filter(m => m.zona_id === zonaId);
        mesasDeZona.forEach(mesa => {
          mesa.mozo_asignado_id = null;
          // Persistir en SQLite
          database.mesas.actualizar(mesa.id, { mozo_asignado_id: null });
        });

        // Limpiar asignaciones de mozos de la zona
        const mozosDeZona = Array.from(indices.mozosPorId.values()).filter(m => m.zona_id === zonaId);
        mozosDeZona.forEach(mozo => {
          mozo.mesas_asignadas = [];
          // Persistir en SQLite
          database.mozos.actualizar(mozo.id, { mesas_asignadas: [] });
        });
      }
    }

    // Notificar admins
    notificarAdmins('zona_actualizada', zonaActualizada);

    res.json(zonaActualizada);
  } catch (error) {
    console.error('Error al actualizar zona:', error);
    res.status(500).json({ error: 'Error al actualizar zona' });
  }
});

app.delete('/api/zonas/:id', (req, res) => {
  try {
    const zonaId = parseInt(req.params.id);

    // Verificar que la zona existe
    const zona = database.zonas.obtenerPorId(zonaId);
    if (!zona) {
      return res.status(404).json({ error: 'Zona no encontrada' });
    }

    // Verificar que no tenga mesas
    const mesasEnZona = Array.from(indices.mesasPorId.values()).filter(m => m.zona_id === zonaId);
    if (mesasEnZona.length > 0) {
      return res.status(400).json({ 
        error: 'No se puede eliminar la zona porque tiene mesas asignadas',
        mesas_asignadas: mesasEnZona.length
      });
    }

    // Verificar que no tenga mozos
    const mozosEnZona = Array.from(indices.mozosPorId.values()).filter(m => m.zona_id === zonaId);
    if (mozosEnZona.length > 0) {
      return res.status(400).json({ 
        error: 'No se puede eliminar la zona porque tiene mozos asignados',
        mozos_asignados: mozosEnZona.length
      });
    }

    // Eliminar zona de SQLite
    database.zonas.eliminar(zonaId);

    // Reconstruir índices
    reconstruirIndices();

    // Notificar admins
    notificarAdmins('zona_eliminada', { id: zonaId });

    res.json({ mensaje: 'Zona eliminada correctamente' });
  } catch (error) {
    console.error('Error al eliminar zona:', error);
    res.status(500).json({ error: 'Error al eliminar zona' });
  }
});

// =====================================================
// ENDPOINTS DE MESAS
// =====================================================

app.get("/api/mesa/:codigo", (req, res) => {
  const mesa = Array.from(indices.mesasPorId.values()).find(
    m => m.codigo === req.params.codigo.toUpperCase() && m.activa === true
  );

  if (!mesa) return res.status(404).json({ error: "Mesa no encontrada" });

  // ✅ MIGRADO A SQLite
  const sesion = database.sesiones.obtenerActivaPorMesa(mesa.id);

  // ✅ NUEVO: Ocultar sesiones creadas por Anfitrión para los clientes
  let sesionParaCliente = null;

  if (sesion && sesion.creada_por !== 'anfitrion') {
    // Solo mostrar sesiones de clientes reales
    sesionParaCliente = {
      id: sesion.sesion_id,
      sesion_id: sesion.sesion_id,
      mesa_id: sesion.mesa_id,
      nombre_comensal_principal: sesion.nombre_comensal_principal,
      comensales_incorporados: sesion.comensales_incorporados || [],
      estado: sesion.estado,
      creada_en: sesion.created_at || sesion.creada_en,
      cerrada_en: sesion.closed_at || sesion.cerrada_en,
      creada_por: sesion.creada_por || null
    };
  }
  // Si es sesión de Anfitrión, devolver null (como si no hubiera sesión)

  res.json({
    mesa_id: mesa.id,
    numero: mesa.numero,
    codigo: mesa.codigo,
    zona: mesa.zona,
    zona_id: mesa.zona_id,
    timestamp: new Date(),
    sesion_activa: sesionParaCliente
  });
});

app.post('/api/mesas', (req, res) => {
  const { numero, capacidad, zona_id } = req.body;

  if (!numero) {
    return res.status(400).json({ error: 'El número de mesa es obligatorio' });
  }

  try {
    // Verificar que la zona existe
    if (zona_id) {
      const zona = database.zonas.obtenerPorId(zona_id);
      if (!zona) {
        return res.status(400).json({ error: 'La zona especificada no existe' });
      }
    }

    // Obtener cantidad actual de mesas para generar IDs
    const mesasActuales = database.mesas.obtenerTodas();
    const mesa_id = `mesa-${mesasActuales.length + 1}`;
    const codigo = `M${String(mesasActuales.length + 1).padStart(3, '0')}`;

    const nuevaMesa = database.mesas.crear(
      mesa_id,
      codigo,
      numero,
      zona_id || null,
      capacidad || 4
    );

    // Agregar zona_nombre para compatibilidad
    if (zona_id) {
      const zona = database.zonas.obtenerPorId(zona_id);
      nuevaMesa.zona = zona ? zona.nombre : '';
    }

    // Reconstruir índices
    reconstruirIndices();

    console.log(`\n➕ Mesa ${nuevaMesa.numero} creada`);
    console.log(`   Zona: ${nuevaMesa.zona_id}`);
    console.log(`   Activa: ${nuevaMesa.activa}`);

    // Si la mesa está en una zona con asignación automática, asignar mozo
    if (nuevaMesa.zona_id) {
      const zona = database.zonas.obtenerPorId(nuevaMesa.zona_id);
      console.log(`   Modo zona: ${zona ? zona.modo : 'zona no encontrada'}`);

      if (zona && zona.modo === 'asignacion_automatica') {
        asignarMesasAutomaticamente(nuevaMesa.zona_id);
      }
    }

    // Notificar admins y módulos
    notificarAdmins('mesa_creada', nuevaMesa);
    notificarTodos('mesas_actualizadas', {});

    res.status(201).json(nuevaMesa);
  } catch (error) {
    console.error('Error al crear mesa:', error);
    res.status(500).json({ error: 'Error al crear mesa' });
  }
});

app.put('/api/mesas/:id', (req, res) => {
  try {
    const mesa_id = req.params.id;
    const mesaActual = database.mesas.obtenerPorId(mesa_id);

    if (!mesaActual) {
      return res.status(404).json({ error: 'Mesa no encontrada' });
    }

    const { numero, zona_id, capacidad } = req.body;

    // Verificar que la zona existe si se está cambiando
    if (zona_id !== undefined && zona_id !== mesaActual.zona_id) {
      if (zona_id !== null) {
        const zona = database.zonas.obtenerPorId(zona_id);
        if (!zona) {
          return res.status(400).json({ error: 'La zona especificada no existe' });
        }
      }
    }

    // Actualizar mesa en SQLite
    const datosActualizar = {};
    if (numero !== undefined) datosActualizar.numero = numero;
    if (capacidad !== undefined) datosActualizar.capacidad = capacidad;
    if (zona_id !== undefined) datosActualizar.zona_id = zona_id;

    database.mesas.actualizar(mesa_id, datosActualizar);

    // Obtener mesa actualizada
    const mesaActualizada = database.mesas.obtenerPorId(mesa_id);

    // Formatear para respuesta
    const mesaFormateada = formatearMesa(mesaActualizada);

    // Reconstruir índices
    reconstruirIndices();

    // Notificar cambios
    notificarAdmins('mesa_actualizada', mesaFormateada);
    notificarTodos('mesas_actualizadas', {});

    res.json(mesaFormateada);
  } catch (error) {
    console.error('Error al actualizar mesa:', error);
    res.status(500).json({ error: 'Error al actualizar mesa' });
  }
});

app.put('/api/mesas/:id/activar', (req, res) => {
  try {
    const mesa_id = req.params.id;
    const mesaActual = database.mesas.obtenerPorId(mesa_id);

    if (!mesaActual) {
      return res.status(404).json({ error: 'Mesa no encontrada' });
    }

    // Actualizar estado en SQLite
    database.db.prepare('UPDATE mesas SET activa = 1 WHERE mesa_id = ?').run(mesa_id);

    // Obtener mesa actualizada
    const mesaActualizada = database.mesas.obtenerPorId(mesa_id);

    // Reconstruir índices
    reconstruirIndices();

    console.log(`\n🔓 Mesa ${mesaActualizada.numero} activada`);
    console.log(`   Zona: ${mesaActualizada.zona_id}`);
    console.log(`   Activa: ${mesaActualizada.activa === 1}`);

    // Si la mesa está en una zona con asignación automática, reasignar
    if (mesaActualizada.zona_id) {
      const zona = database.zonas.obtenerPorId(mesaActualizada.zona_id);
      console.log(`   Modo zona: ${zona ? zona.modo : 'zona no encontrada'}`);

      if (zona && zona.modo === 'asignacion_automatica') {
        asignarMesasAutomaticamente(mesaActualizada.zona_id);
      }
    }

    // Formatear para respuesta
    const mesaFormateada = formatearMesa(mesaActualizada);

    notificarTodos('mesas_actualizadas', {});

    res.json(mesaFormateada);
  } catch (error) {
    console.error('Error al activar mesa:', error);
    res.status(500).json({ error: 'Error al activar mesa' });
  }
});

app.put('/api/mesas/:id/desactivar', (req, res) => {
  try {
    const mesa_id = req.params.id;
    const mesaActual = database.mesas.obtenerPorId(mesa_id);

    if (!mesaActual) {
      return res.status(404).json({ error: 'Mesa no encontrada' });
    }

    // ✅ MIGRADO A SQLite: Verificar si hay sesión activa
    const sesionActiva = database.sesiones.obtenerActivaPorMesa(mesa_id);
    if (sesionActiva) {
      return res.status(400).json({ 
        error: 'No se puede desactivar la mesa porque tiene una sesión activa',
        sesion_id: sesionActiva.sesion_id
      });
    }

    const zona_id_guardada = mesaActual.zona_id;

    // Actualizar estado en SQLite
    database.db.prepare('UPDATE mesas SET activa = 0 WHERE mesa_id = ?').run(mesa_id);

    // Reconstruir índices
    reconstruirIndices();

    // Formatear para respuesta
    const mesaActualizada = database.mesas.obtenerPorId(mesa_id);
    const mesaFormateada = formatearMesa(mesaActualizada);

    notificarTodos('mesas_actualizadas', {});

    // Si la mesa estaba en una zona con asignación automática, reasignar
    if (zona_id_guardada) {
      const zona = database.zonas.obtenerPorId(zona_id_guardada);
      if (zona && zona.modo === 'asignacion_automatica') {
        asignarMesasAutomaticamente(zona_id_guardada);
      }
    }

    res.json(mesaFormateada);
  } catch (error) {
    console.error('Error al desactivar mesa:', error);
    res.status(500).json({ error: 'Error al desactivar mesa' });
  }
});

app.delete('/api/mesas/:id', (req, res) => {
  try {
    const mesa_id = req.params.id;
    const mesaActual = database.mesas.obtenerPorId(mesa_id);

    if (!mesaActual) {
      return res.status(404).json({ error: 'Mesa no encontrada' });
    }

    // ✅ MIGRADO A SQLite: Verificar si hay sesión activa
    const sesionActiva = database.sesiones.obtenerActivaPorMesa(mesa_id);
    if (sesionActiva) {
      return res.status(400).json({ 
        error: 'No se puede eliminar la mesa porque tiene una sesión activa',
        sesion_id: sesionActiva.sesion_id
      });
    }

    // Eliminar de SQLite
    database.mesas.eliminar(mesa_id);

    // Reconstruir índices
    reconstruirIndices();

    notificarTodos('mesas_actualizadas', {});

    res.json({ mensaje: 'Mesa eliminada' });
  } catch (error) {
    console.error('Error al eliminar mesa:', error);
    res.status(500).json({ error: 'Error al eliminar mesa' });
  }
});

app.get('/api/mesas', (req, res) => {
  try {
    const mesas = database.mesas.obtenerTodas();

    // Convertir formato SQLite a formato esperado por el frontend
    const mesasFormateadas = mesas.map(m => ({
      id: m.mesa_id,
      codigo: m.codigo,
      numero: m.numero,
      capacidad: m.capacidad,
      zona: m.zona_nombre || '',
      zona_id: m.zona_id,
      estado: m.estado,
      activa: m.activa === 1,
      mozo_asignado_id: m.mozo_asignado_id
    }));

    res.json(mesasFormateadas);
  } catch (error) {
    console.error('Error al obtener mesas:', error);
    res.status(500).json({ error: 'Error al obtener mesas' });
  }
});

// =====================================================
// ENDPOINTS DE MOZOS
// =====================================================

app.post('/api/mozos', (req, res) => {
  const { nombre, zona_id } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre es obligatorio' });
  }

  try {
    // Verificar que la zona existe
    if (zona_id) {
      const zona = database.zonas.obtenerPorId(zona_id);
      if (!zona) {
        return res.status(400).json({ error: 'La zona especificada no existe' });
      }
    }

    // Obtener cantidad actual de mozos para generar ID
    const mozosActuales = database.mozos.obtenerTodos();
    const mozo_id = `mozo-${mozosActuales.length + 1}`;

    const nuevoMozo = database.mozos.crear(
      mozo_id,
      nombre,
      zona_id || null
    );

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('mozo_creado', nuevoMozo);
    io.emit('mozos_actualizados', { mozo_id: nuevoMozo.mozo_id, accion: 'crear' });

    res.status(201).json(nuevoMozo);
  } catch (error) {
    console.error('Error al crear mozo:', error);
    res.status(500).json({ error: 'Error al crear mozo' });
  }
});

app.put('/api/mozos/:id', (req, res) => {
  try {
    const mozo_id = req.params.id;
    const mozoActual = database.mozos.obtenerPorId(mozo_id);

    if (!mozoActual) {
      return res.status(404).json({ error: 'Mozo no encontrado' });
    }

    const { nombre, zona_id } = req.body;

    // Verificar que la zona existe
    if (zona_id !== undefined && zona_id !== mozoActual.zona_id) {
      if (zona_id !== null) {
        const zona = database.zonas.obtenerPorId(zona_id);
        if (!zona) {
          return res.status(400).json({ error: 'La zona especificada no existe' });
        }
      }
    }

    // Actualizar mozo en SQLite
    const datosActualizar = {};
    if (nombre !== undefined) datosActualizar.nombre = nombre;
    if (zona_id !== undefined) datosActualizar.zona_id = zona_id;

    database.mozos.actualizar(mozo_id, datosActualizar);

    // Obtener mozo actualizado
    const mozoActualizado = database.mozos.obtenerPorId(mozo_id);

    // Formatear respuesta
    const mozoFormateado = formatearMozo(mozoActualizado);

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('mozo_actualizado', mozoFormateado);
    io.emit('mozos_actualizados', { mozo_id: mozo_id, accion: 'editar' });

    res.json(mozoFormateado);
  } catch (error) {
    console.error('Error al actualizar mozo:', error);
    res.status(500).json({ error: 'Error al actualizar mozo' });
  }
});

app.put('/api/mozos/:id/activar', (req, res) => {
  try {
    const mozo_id = req.params.id;
    const mozoActual = database.mozos.obtenerPorId(mozo_id);

    if (!mozoActual) {
      return res.status(404).json({ error: 'Mozo no encontrado' });
    }

    // Actualizar en SQLite
    database.mozos.actualizar(mozo_id, { activo: true });

    // Obtener mozo actualizado
    const mozoActualizado = database.mozos.obtenerPorId(mozo_id);

    // Si está en zona con asignación automática, limpiar mesas asignadas
    if (mozoActualizado.zona_id) {
      const zona = database.zonas.obtenerPorId(mozoActualizado.zona_id);
      if (zona && zona.modo === 'asignacion_automatica') {
        database.mozos.actualizar(mozo_id, { mesas_asignadas: [] });
        console.log(`✅ Mozo ${mozoActualizado.nombre} activado en zona ${zona.nombre} con 0 mesas asignadas`);
      }
    }

    // Formatear respuesta
    const mozoFormateado = formatearMozo(mozoActualizado);

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('mozo_actualizado', mozoFormateado);
    io.emit('mozos_actualizados', { mozo_id: mozo_id, accion: 'activar' });

    res.json(mozoFormateado);
  } catch (error) {
    console.error('Error al activar mozo:', error);
    res.status(500).json({ error: 'Error al activar mozo' });
  }
});

app.put('/api/mozos/:id/desactivar', (req, res) => {
  try {
    const mozo_id = req.params.id;
    const mozoActual = database.mozos.obtenerPorId(mozo_id);

    if (!mozoActual) {
      return res.status(404).json({ error: 'Mozo no encontrado' });
    }

    const zona_id_guardada = mozoActual.zona_id;

    // Logging para debug
    const alertasAntesDeDesactivar = state.alertas.filter(a => 
      a.mozo_asignado === mozo_id && 
      (a.estado === 'en_atencion' || a.estado === 'aceptada' || a.estado === 'pendiente')
    ).length;

    const zona = zona_id_guardada ? database.zonas.obtenerPorId(zona_id_guardada) : null;

    console.log(`\n🔴 DESACTIVANDO MOZO: ${mozoActual.nombre}`);
    console.log(`   Alertas a redistribuir: ${alertasAntesDeDesactivar}`);
    console.log(`   Zona: ${zona ? zona.nombre : 'Sin zona'}`);

    // Actualizar en SQLite
    database.mozos.actualizar(mozo_id, { 
      activo: false,
      alertas_activas: 0,
      mesas_asignadas: []
    });

    // Obtener del índice para redistribuir
    const mozoIndice = indices.mozosPorId.get(mozo_id);
    if (mozoIndice) {
      mozoIndice.activo = false;
      mozoIndice.alertas_activas = 0;
      mozoIndice.mesas_asignadas = [];
    }

    redistribuirAlertasDeMozo(mozo_id);
    redistribuirMesasDeMozo(mozo_id);

    console.log(`✅ Mozo ${mozoActual.nombre} desactivado completamente\n`);

    // Formatear respuesta - crear objeto manualmente porque necesitamos valores forzados
    const mozoFormateado = {
      id: mozo_id,
      nombre: mozoActual.nombre,
      estado: mozoActual.estado,
      activo: false,
      zona_id: mozoActual.zona_id,
      zona_nombre: null,
      mesa_actual: null,
      alertas_activas: 0,
      cola: [],
      mesas_asignadas: [],
      reasignaciones_realizadas: mozoActual.reasignaciones_realizadas || 0
    };

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('mozo_actualizado', mozoFormateado);
    io.emit('mozos_actualizados', { mozo_id: mozo_id, accion: 'desactivar' });

    // Si estaba en zona con asignación automática, reasignar mesas
    if (zona_id_guardada) {
      const zona = database.zonas.obtenerPorId(zona_id_guardada);
      if (zona && zona.modo === 'asignacion_automatica') {
        asignarMesasAutomaticamente(zona_id_guardada);
      }
    }

    res.json({ 
      mozo: mozoFormateado,
      mensaje: 'Mozo desactivado y recursos redistribuidos'
    });
  } catch (error) {
    console.error('Error al desactivar mozo:', error);
    res.status(500).json({ error: 'Error al desactivar mozo' });
  }
});

app.delete('/api/mozos/:id', (req, res) => {
  try {
    const mozo_id = req.params.id;
    const mozoActual = database.mozos.obtenerPorId(mozo_id);

    if (!mozoActual) {
      return res.status(404).json({ error: 'Mozo no encontrado' });
    }

    // Verificar si tiene alertas activas
    const alertasActivas = state.alertas.filter(a => 
      a.mozo_asignado === mozo_id && 
      (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
    );

    if (alertasActivas.length > 0) {
      return res.status(400).json({ 
        error: 'No se puede eliminar el mozo porque tiene alertas activas',
        alertas_activas: alertasActivas.length
      });
    }

    // Eliminar de SQLite
    database.mozos.eliminar(mozo_id);

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('mozo_eliminado', { id: mozo_id });
    io.emit('mozos_actualizados', { mozo_id: mozo_id, accion: 'eliminar' });

    res.json({ mensaje: 'Mozo eliminado' });
  } catch (error) {
    console.error('Error al eliminar mozo:', error);
    res.status(500).json({ error: 'Error al eliminar mozo' });
  }
});

app.get("/api/mozos", (req, res) => {
  try {
    const mozos = database.mozos.obtenerTodos();

    // Convertir formato SQLite a formato esperado
    const mozosFormateados = mozos.map(m => ({
      id: m.mozo_id,
      nombre: m.nombre,
      estado: m.estado,
      activo: m.activo === 1,
      zona_id: m.zona_id,
      mesa_actual: null,
      alertas_activas: m.alertas_activas || 0,
      cola: [],
      mesas_asignadas: JSON.parse(m.mesas_asignadas || '[]'),
      reasignaciones_realizadas: m.reasignaciones_realizadas || 0
    }));

    res.json(mozosFormateados);
  } catch (error) {
    console.error('Error al obtener mozos:', error);
    res.status(500).json({ error: 'Error al obtener mozos' });
  }
});

// =====================================================
// ENDPOINTS DE SESIONES
// =====================================================

app.post('/api/sesiones/crear', (req, res) => {
  const { mesa_id, nombre_comensal } = req.body;

  if (!mesa_id || !nombre_comensal) {
    return res.status(400).json({ error: 'Faltan datos' });
  }

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  // ✅ MIGRADO A SQLite
  const sesionAnterior = database.sesiones.obtenerActivaPorMesa(mesa_id);

  // ✅ NUEVO: Si hay sesión de anfitrión, el cliente toma posesión en lugar de crear nueva
  if (sesionAnterior && sesionAnterior.creada_por === 'anfitrion') {
    console.log(`🎩➡️👤 Cliente "${nombre_comensal}" tomando posesión de sesión de anfitrión`);

    // Actualizar la sesión existente con los datos del cliente
    database.sesiones.actualizarTitular(sesionAnterior.sesion_id, nombre_comensal);
    database.sesiones.actualizarCreadaPor(sesionAnterior.sesion_id, 'cliente');

    // Obtener la sesión actualizada
    const sesionActualizada = database.sesiones.obtenerPorId(sesionAnterior.sesion_id);

    const sesionFormateada = formatearSesion(sesionActualizada);
    sesionFormateada.estado = 'activa';
    sesionFormateada.creada_en = sesionActualizada.created_at || new Date();
    sesionFormateada.cerrada_en = null;

    // Notificar
    notificarAdmins('sesion_actualizada', sesionFormateada);
    notificarTodos('mesas_actualizadas', {});

    console.log(`✅ Cliente "${nombre_comensal}" ahora es dueño de la sesión ${sesionAnterior.sesion_id}`);

    return res.status(201).json(sesionFormateada);
  }
  
  if (sesionAnterior) {
    // Cerrar sesión anterior en SQLite
    database.sesiones.cerrar(sesionAnterior.sesion_id);

    const alertasAntiguas = state.alertas.filter(a => a.sesion_id === sesionAnterior.sesion_id && a.estado !== 'atendida');

    alertasAntiguas.forEach(a => {
      const estabaActiva = (a.estado === 'en_atencion' || a.estado === 'aceptada');
      a.estado = 'cancelada';

      if (estabaActiva && a.mozo_asignado) {
        const mozo = indices.mozosPorId.get(a.mozo_asignado);
        if (mozo) {
          mozo.alertas_activas = Math.max(0, mozo.alertas_activas - 1);
          // Persistir en SQLite
          database.mozos.actualizar(mozo.id, { alertas_activas: mozo.alertas_activas });
        }
      }

      // Notificar mozo de cancelación
      if (a.mozo_asignado) {
        notificarMozo(a.mozo_asignado, 'alerta_cancelada', { alerta_id: a.id });
      }
    });

    // ✅ NUEVO: Solo crear alerta de limpieza si NO fue creada por anfitrión
    if (sesionAnterior.creada_por !== 'anfitrion') {
      crearAlertaLimpieza(mesa_id, sesionAnterior.sesion_id);
    } else {
      console.log(`🎩 Sesión de Anfitrión reemplazada por cliente, sin alerta de limpieza`);
    }
  }

  // ✅ MIGRADO A SQLite: Crear nueva sesión
  const sesion_id = uuidv4();
  const sesion = database.sesiones.crear(sesion_id, mesa_id, nombre_comensal);

  // ✅ DEBUG: Ver qué fecha se guardó
  console.log('🕐 Sesión creada:', {
    sesion_id: sesion.sesion_id,
    created_at: sesion.created_at,
    fecha_servidor: new Date().toISOString()
  });

  // Agregar campos adicionales para compatibilidad con el frontend
  const sesionFormateada = formatearSesion(sesion);
  sesionFormateada.estado = 'activa';
  sesionFormateada.creada_en = sesion.created_at || new Date();
  sesionFormateada.cerrada_en = null;

  // Actualizar estado de mesa
  mesa.estado = "ocupada";
  database.mesas.actualizar(mesa_id, { estado: "ocupada" });
  reconstruirIndices();

  // ✅ Intentar rebalancear mesas si hay desequilibrio
  reasignarMesaPorSesionNueva(mesa_id);

  // Notificar admins y módulos
  notificarAdmins('sesion_creada', sesionFormateada);
  notificarTodos('mesas_actualizadas', {});

  // ✅ NUEVO: Notificar a TODOS los clientes que se creó una sesión (para sincronización)
  notificarTodos('sesion_creada', sesionFormateada);

  res.status(201).json(sesionFormateada);
});

app.post('/api/sesiones/:id/incorporar', (req, res) => {
  const { nombre_comensal } = req.body;

  // ✅ MIGRADO A SQLite
  const sesion = database.sesiones.obtenerPorId(req.params.id);
  if (!sesion || sesion.estado !== 'activa') {
    return res.status(404).json({ error: 'Sesión no encontrada' });
  }

  const nombreFinal = nombre_comensal && nombre_comensal.trim() 
    ? nombre_comensal.trim() 
    : `Comensal ${sesion.comensales_incorporados.length + 2}`;

  // Agregar comensal con ID
  const nuevoComensal = {
    id: uuidv4(),
    nombre: nombreFinal
  };

  sesion.comensales_incorporados.push(nuevoComensal);

  // Actualizar en SQLite
    database.sesiones.actualizarComensales(sesion.sesion_id, sesion.comensales_incorporados);

    // Formatear respuesta con compatibilidad
    const sesionFormateada = formatearSesion(sesion);

    // ✅ AGREGAR ESTAS 2 LÍNEAS:
    notificarAdmins('sesion_actualizada', sesionFormateada);
    notificarTodos('comensal_incorporado', sesionFormateada);

    res.json(sesionFormateada);
  });

app.post('/api/sesiones/:id/cerrar', (req, res) => {
  const { comensal_nombre } = req.body;

  // ✅ MIGRADO A SQLite
  const sesion = database.sesiones.obtenerPorId(req.params.id);
  if (!sesion) return res.status(404).json({ error: 'Sesión no encontrada' });

  const esTitular = !comensal_nombre || comensal_nombre === sesion.nombre_comensal_principal;

  if (esTitular) {
    if (sesion.comensales_incorporados.length > 0) {
      const nuevoTitular = sesion.comensales_incorporados.shift();

      // Actualizar titular en SQLite
      database.sesiones.actualizarTitular(sesion.sesion_id, nuevoTitular.nombre);

      // Actualizar comensales en SQLite
      database.sesiones.actualizarComensales(sesion.sesion_id, sesion.comensales_incorporados);

      // Actualizar objeto local para respuesta
      sesion.nombre_comensal_principal = nuevoTitular.nombre;

      // Formatear respuesta
      const sesionFormateada = formatearSesion(sesion);

      res.json({ 
        sesion: sesionFormateada, 
        mensaje: 'Has salido de la mesa',
        nuevo_titular: nuevoTitular.nombre,
        notificacion: `${nuevoTitular.nombre} es ahora responsable de la mesa`,
        cambio_titular: true
      });
    } else {
      // ✅ Cerrar sesión en SQLite
      database.sesiones.cerrar(sesion.sesion_id);

      // Actualizar estado de mesa
      const mesa = indices.mesasPorId.get(sesion.mesa_id);
      if (mesa) {
        mesa.estado = "disponible";
        database.mesas.actualizar(mesa.id, { estado: "disponible" });
        reconstruirIndices();
      }

      // IMPORTANTE: Usar sesion.sesion_id en lugar de sesion.id
      const alertas = state.alertas.filter(a => a.sesion_id === sesion.sesion_id && a.estado !== 'atendida');
      alertas.forEach(a => {
        a.estado = 'cancelada';
        if (a.mozo_asignado) {
          const mozo = indices.mozosPorId.get(a.mozo_asignado);
          if (mozo && (a.estado === 'en_atencion' || a.estado === 'aceptada')) {
            mozo.alertas_activas = Math.max(0, mozo.alertas_activas - 1);
            // Persistir en SQLite
            database.mozos.actualizar(mozo.id, { alertas_activas: mozo.alertas_activas });
          }
          notificarMozo(a.mozo_asignado, 'alerta_cancelada', { alerta_id: a.id });
        }
      });

      // ✅ NUEVO: Crear alerta de limpieza al cerrar sesión naturalmente
      if (sesion.creada_por !== 'anfitrion') {
        crearAlertaLimpieza(sesion.mesa_id, sesion.sesion_id);
      }

      // Notificar actualización de mesas
      notificarTodos('mesas_actualizadas', {});

      // Formatear respuesta
      const sesionFormateada = formatearSesion(sesion);
      sesionFormateada.estado = 'cerrada';
      sesionFormateada.cerrada_en = new Date();

      res.json({ 
        sesion: sesionFormateada, 
        mensaje: 'Sesión cerrada completamente',
        cierre_completo: true
      });
    }
  } else {
    const index = sesion.comensales_incorporados.findIndex(c => c.nombre === comensal_nombre);

    if (index !== -1) {
      sesion.comensales_incorporados.splice(index, 1);

      // Actualizar comensales en SQLite
      database.sesiones.actualizarComensales(sesion.sesion_id, sesion.comensales_incorporados);

      // Formatear respuesta
      const sesionFormateada = formatearSesion(sesion);

      res.json({ 
        sesion: sesionFormateada, 
        mensaje: 'Has salido de la mesa',
        titular_actual: sesion.nombre_comensal_principal,
        cambio_titular: false
      });
    } else {
      res.status(400).json({ error: 'Comensal no encontrado' });
    }
  }
});

app.get('/api/sesiones', (req, res) => {
  // ✅ MIGRADO A SQLite
  const sesionesActivas = database.sesiones.obtenerActivas();

  // Agregar campo 'id' para compatibilidad con frontend
  const sesionesFormateadas = sesionesActivas.map(s => ({
    ...s,
    id: s.sesion_id // Alias para compatibilidad
  }));

  res.json(sesionesFormateadas);
});

// =====================================================
// ENDPOINTS DE ALERTAS
// =====================================================

app.post('/api/alertas', (req, res) => {
  const { mesa_id, sesion_id, tipo, prioridad = 'normal' } = req.body;
  if (!mesa_id || !tipo) return res.status(400).json({ error: 'Faltan datos' });

  // Verificar alertas recientes (ahora desde SQLite)
  const alertaReciente = database.alertas.obtenerRecientePorMesa(mesa_id, 5);

  console.log('🔍 Verificación de alerta reciente para mesa', mesa_id);
  console.log('   Resultado:', alertaReciente ? `Encontrada: ${alertaReciente.id} (estado: ${alertaReciente.estado})` : 'Ninguna');

  if (alertaReciente) {
    // Si es una alerta de cuenta, verificar si hay pago parcial pendiente
    let permitirNuevaAlertaCuenta = false;
    if ((tipo === 'cuenta' || tipo === 'pedir_cuenta') && sesion_id) {
      try {
        const precuenta = database.pedidos.obtenerPrecuenta(sesion_id);
        // Permitir nueva alerta si hay items pendientes de cobro
        if (precuenta.totalPendiente > 0 && precuenta.totalCobrado > 0) {
          permitirNuevaAlertaCuenta = true;
        }
      } catch (e) {
        console.error('Error al verificar pago parcial:', e);
      }
    }

    if (!permitirNuevaAlertaCuenta) {
      const ahora = new Date();
      const tiempoTranscurrido = Math.floor((ahora - new Date(alertaReciente.creada_en)) / 1000);
      const minutos = Math.floor(tiempoTranscurrido / 60);
      const segundos = tiempoTranscurrido % 60;
      const cincoMinutos = 5 * 60 * 1000;

      return res.status(429).json({ 
        error: 'alerta_reciente',
        mensaje: `Un companero de tu mesa ya llamo al mozo hace ${minutos}:${String(segundos).padStart(2, '0')}`,
        tiempo_transcurrido: tiempoTranscurrido,
        tiempo_restante: Math.ceil((cincoMinutos - (ahora - new Date(alertaReciente.creada_en))) / 1000)
      });
    }
  }

  const alerta = {
    id: uuidv4(),
    mesa_id,
    sesion_id,
    tipo,
    prioridad,
    estado: 'pendiente',
    creada_en: new Date(),
    aceptada_en: null,
    resuelta_en: null,
    mozo_asignado: null,
    reasignaciones: 0,
    historial_mozos: [],
    alerta_admin: false,
    critica: false
  };

  // ✅ Agregar a memoria primero
  state.alertas.push(alerta);

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) {
    // Si no hay mesa, guardar sin mozo
    database.alertas.crear(alerta);
    return res.status(201).json(alerta);
  }

  // ✅ Asignar mozo (esto modifica alerta.mozo_asignado y alerta.estado)
  const mozo = asignarMozoAAlerta(alerta, mesa_id, mesa.zona_id);

  // ✅ AHORA guardar en SQLite con el mozo ya asignado
  database.alertas.crear(alerta);

  if (mozo) {
    // Notificar mozo
    notificarMozo(mozo.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

    // Notificar cliente con estado actualizado
    notificarCliente(mesa_id, 'alerta_creada', enrichAlertaConMozo(alerta));

    // Notificar admins
    notificarAdmins('alerta_creada', enrichAlertaConMozo(alerta));
  }

  res.status(201).json(enrichAlertaConMozo(alerta));
});

app.get("/api/alertas", (req, res) => {
  let filtradas = state.alertas;

  if (req.query.mozo_id) {
    filtradas = filtradas.filter(a => a.mozo_asignado === req.query.mozo_id);
  }

  if (req.query.estado) {
    filtradas = filtradas.filter(a => a.estado === req.query.estado);
  }

  // Limitar resultados por defecto
  const limit = parseInt(req.query.limit) || 100;
  const offset = parseInt(req.query.offset) || 0;

  const paginadas = filtradas.slice(offset, offset + limit);

  // ✅ Enriquecer alertas con info del mozo
  const enriquecidas = paginadas.map(a => enrichAlertaConMozo(a));

  res.json(enriquecidas);
});

app.get("/api/alertas/mesa/:mesa_id", (req, res) => {
  const { mesa_id } = req.params;

  const alertasDeMesa = state.alertas.filter(a => 
    a.mesa_id === mesa_id && 
    a.estado !== 'cancelada'
  );

  const alertasEnriquecidas = alertasDeMesa.map(enrichAlertaConMozo);

  res.json(alertasEnriquecidas);
});

app.put("/api/alertas/:id/aceptar", (req, res) => {
  const alerta = state.alertas.find(a => a.id === req.params.id);
  if (!alerta) return res.status(404).json({ error: "Alerta no encontrada" });

  // Actualizar en memoria
  alerta.aceptada_en = new Date();
  alerta.estado = "aceptada";

  // ✅ NUEVO: Actualizar en SQLite
  database.alertas.actualizar(alerta.id, {
    aceptada_en: alerta.aceptada_en,
    estado: 'aceptada'
  });

  // Enriquecer y enviar
  const alertaEnriquecida = enrichAlertaConMozo(alerta);

  // Notificar cliente
  notificarCliente(alerta.mesa_id, 'alerta_actualizada', alertaEnriquecida);

  // Notificar admins
  notificarAdmins('alerta_actualizada', alertaEnriquecida);

  console.log(`✅ Alerta ${alerta.id} aceptada y guardada en SQLite`);

  res.json(alertaEnriquecida);
});

app.put('/api/alertas/:id/atendido', (req, res) => {
  const alerta = state.alertas.find(a => a.id === req.params.id);
  if (!alerta) return res.status(404).json({ error: 'Alerta no encontrada' });

  // Actualizar en memoria
  alerta.resuelta_en = new Date();
  alerta.estado = 'atendida';

  // ✅ NUEVO: Actualizar en SQLite
  database.alertas.actualizar(alerta.id, {
    resuelta_en: alerta.resuelta_en,
    estado: 'atendida'
  });

  console.log(`✅ Alerta ${alerta.id} marcada como ATENDIDA en BD y memoria`);

  if (alerta.mozo_asignado) {
    const mozo = indices.mozosPorId.get(alerta.mozo_asignado);
    if (mozo) {
      mozo.alertas_activas = Math.max(0, mozo.alertas_activas - 1);

      // Persistir en SQLite
      database.mozos.actualizar(mozo.id, { alertas_activas: mozo.alertas_activas });

      const siguienteAlerta = state.alertas.find(a => 
        a.mozo_asignado === mozo.id && a.estado === 'pendiente'
      );

      if (siguienteAlerta) {
        siguienteAlerta.estado = 'en_atencion';
        mozo.alertas_activas += 1;

        // ✅ NUEVO: Persistir cambios de siguiente alerta
        database.alertas.actualizar(siguienteAlerta.id, { estado: 'en_atencion' });

        // Persistir en SQLite
        database.mozos.actualizar(mozo.id, { alertas_activas: mozo.alertas_activas });

        // Notificar mozo de nueva alerta activa
        notificarMozo(mozo.id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));

        // Notificar cliente de la siguiente alerta
        notificarCliente(siguienteAlerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));

        console.log(`✅ Siguiente alerta activada para ${mozo.nombre}: Mesa ${indices.mesasPorId.get(siguienteAlerta.mesa_id)?.numero || '?'}`);
      }
    }
  }

  // Notificar cliente que alerta fue atendida
  notificarCliente(alerta.mesa_id, 'alerta_atendida', { alerta_id: alerta.id });

  // Notificar admins
  notificarAdmins('alerta_actualizada', enrichAlertaConMozo(alerta));

  console.log(`✅ Alerta ${alerta.id} atendida y guardada en SQLite`);

  res.json(enrichAlertaConMozo(alerta));
});

app.put('/api/alertas/:id/reasignar', (req, res) => {
  const alerta = state.alertas.find(a => a.id === req.params.id);
  if (!alerta) return res.status(404).json({ error: 'Alerta no encontrada' });

  const mozoActual = indices.mozosPorId.get(alerta.mozo_asignado);
  if (!mozoActual) return res.status(404).json({ error: 'Mozo actual no encontrado' });

  // ✅ NUEVO: Solo permitir reasignar alertas del sistema o módulos
  const tiposReasignables = ['limpieza', 'modulo_listo', 'cuenta', 'comprobante_listo'];
  const esAlertaDelSistema = alerta.automatica === true || tiposReasignables.includes(alerta.tipo);

  if (!esAlertaDelSistema) {
    return res.status(400).json({ 
      error: 'Esta alerta no puede ser reasignada',
      mensaje: 'Solo las alertas generadas por el sistema o módulos pueden reasignarse'
    });
  }

  // ✅ Validar que la alerta no haya sido reasignada antes
  if (alerta.reasignaciones && alerta.reasignaciones >= 1) {
    return res.status(400).json({ 
      error: 'Límite de reasignaciones alcanzado',
      mensaje: 'Esta alerta ya fue reasignada una vez y no puede reasignarse nuevamente'
    });
  }

  // ✅ Validar que el mozo no haya excedido su límite de reasignaciones
  if (mozoActual.reasignaciones_realizadas >= 2) {
    return res.status(400).json({ 
      error: 'Límite de reasignaciones alcanzado',
      mensaje: 'Ya has reasignado 2 alertas. No puedes reasignar más alertas.'
    });
  }

  const mesa = indices.mesasPorId.get(alerta.mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  // ✅ USAR función específica para reasignación (solo mozos libres/casi libres)
  const nuevoMozo = encontrarMozoParaReasignacion(mesa.id, mesa.zona_id, mozoActual.id);

  // Si el nuevo mozo es el mismo que el actual, no hay a quién reasignar
  if (!nuevoMozo || nuevoMozo.id === mozoActual.id) {
    return res.status(400).json({ 
      error: 'No hay mozos disponibles',
      mensaje: 'No hay otros mozos activos para reasignar esta alerta'
    });
  }

  console.log(`\n🔄 REASIGNACIÓN MANUAL:`);
  console.log(`   Mesa ${mesa.numero}: ${mozoActual.nombre} → ${nuevoMozo.nombre}`);
  console.log(`   Estado alerta: ${alerta.estado}`);

  // ✅ CRÍTICO: Actualizar contador del mozo actual
  const estabaActiva = (alerta.estado === 'en_atencion' || alerta.estado === 'aceptada');

  if (estabaActiva && mozoActual.alertas_activas > 0) {
    mozoActual.alertas_activas -= 1;
    // Persistir en SQLite
    database.mozos.actualizar(mozoActual.id, { alertas_activas: mozoActual.alertas_activas });
    console.log(`   ${mozoActual.nombre}: alertas_activas ${mozoActual.alertas_activas + 1} → ${mozoActual.alertas_activas}`);
  }

  // ✅ Incrementar contador de reasignaciones del mozo
  mozoActual.reasignaciones_realizadas = (mozoActual.reasignaciones_realizadas || 0) + 1;
  // Persistir en SQLite
  database.mozos.actualizar(mozoActual.id, { reasignaciones_realizadas: mozoActual.reasignaciones_realizadas });

  // ✅ Reasignar alerta al nuevo mozo
  alerta.mozo_asignado = nuevoMozo.id;
  alerta.aceptada_en = null;

  if (nuevoMozo.alertas_activas === 0) {
    alerta.estado = 'en_atencion';
    nuevoMozo.alertas_activas = 1;
    // Persistir en SQLite
    database.mozos.actualizar(nuevoMozo.id, { alertas_activas: 1 });
    console.log(`   ${nuevoMozo.nombre}: alerta pasa a EN_ATENCION (libre)`);
  } else {
    alerta.estado = 'pendiente';
    console.log(`   ${nuevoMozo.nombre}: alerta pasa a PENDIENTE (ocupado)`);
  }

  // ✅ Incrementar contador de reasignaciones de la alerta
  alerta.reasignaciones = (alerta.reasignaciones || 0) + 1;

  // ✅ NUEVO: Actualizar alerta reasignada en SQLite
  database.alertas.actualizar(alerta.id, {
    mozo_asignado: nuevoMozo.id,
    aceptada_en: null,
    estado: alerta.estado,
    reasignaciones: alerta.reasignaciones
  });

  // ✅ CRÍTICO: Activar siguiente alerta del mozo que reasignó
  if (mozoActual.alertas_activas === 0) {
    const siguienteAlerta = state.alertas.find(a => 
      a.mozo_asignado === mozoActual.id && 
      a.estado === 'pendiente'
    );

    if (siguienteAlerta) {
      siguienteAlerta.estado = 'en_atencion';
      mozoActual.alertas_activas = 1;

      // ✅ NUEVO: Persistir cambios de siguiente alerta
      database.alertas.actualizar(siguienteAlerta.id, { estado: 'en_atencion' });

      // Persistir en SQLite
      database.mozos.actualizar(mozoActual.id, { alertas_activas: 1 });

      console.log(`   ✅ Siguiente alerta activada para ${mozoActual.nombre}: Mesa ${indices.mesasPorId.get(siguienteAlerta.mesa_id)?.numero || '?'}`);

      // Notificar mozo de nueva alerta activa
      notificarMozo(mozoActual.id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));

      // Notificar cliente de la siguiente alerta
      notificarCliente(siguienteAlerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));
    }
  }

  // ✅ NUEVO: Enviar lista COMPLETA de alertas a ambos mozos
  const alertasMozoActual = state.alertas.filter(a => 
    a.mozo_asignado === mozoActual.id && 
    (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
  ).map(enrichAlertaConMozo);

  const alertasNuevoMozo = state.alertas.filter(a => 
    a.mozo_asignado === nuevoMozo.id && 
    (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
  ).map(enrichAlertaConMozo);

  // Notificar mozo anterior con su lista actualizada
  notificarMozo(mozoActual.id, 'alertas_actualizadas', alertasMozoActual);

  // Notificar nuevo mozo con su lista actualizada
  notificarMozo(nuevoMozo.id, 'alertas_actualizadas', alertasNuevoMozo);

  // Notificar cliente del cambio
  notificarCliente(alerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(alerta));

  // ✅ NUEVO: Notificar admins con TODAS las alertas actualizadas
  notificarAdmins('alerta_reasignada', enrichAlertaConMozo(alerta));
  notificarAdmins('alertas_actualizadas', {});

  console.log(`   Mozo ${mozoActual.nombre}: ${mozoActual.reasignaciones_realizadas}/2 reasignaciones usadas`);
  console.log(`   Alerta: ${alerta.reasignaciones}/1 reasignaciones`);
  console.log(`✅ Reasignación guardada en SQLite\n`);

  res.json({ 
    alerta: enrichAlertaConMozo(alerta),
    nuevo_mozo: nuevoMozo.nombre,
    reasignaciones_restantes: 2 - mozoActual.reasignaciones_realizadas,
    alertas_mozo_actual: alertasMozoActual.length,
    alertas_nuevo_mozo: alertasNuevoMozo.length
  });
});

// =====================================================
// CANCELAR ALERTA (CLIENTE)
// =====================================================

app.put('/api/alertas/:id/cancelar-cliente', (req, res) => {
  const { sesion_id } = req.body;
  const alerta = state.alertas.find(a => a.id === req.params.id);
  
  if (!alerta) {
    return res.status(404).json({ error: 'Alerta no encontrada' });
  }

  // Verificar que la alerta pertenece a la sesión del cliente (seguridad)
  if (alerta.sesion_id !== sesion_id) {
    return res.status(403).json({ error: 'No autorizado para cancelar esta alerta' });
  }

  // Verificar que la alerta aún puede ser cancelada
  if (alerta.estado === 'atendida' || alerta.estado === 'cancelada') {
    return res.status(400).json({ error: 'Esta alerta ya fue procesada' });
  }

  console.log(`\n❌ ALERTA CANCELADA POR CLIENTE:`);
  console.log(`   Alerta: ${alerta.id}`);
  console.log(`   Mesa: ${indices.mesasPorId.get(alerta.mesa_id)?.numero || '?'}`);
  console.log(`   Estado anterior: ${alerta.estado}`);

  const mozoAsignado = indices.mozosPorId.get(alerta.mozo_asignado);
  const estadoAnterior = alerta.estado;

  // Actualizar estado de la alerta
  alerta.estado = 'cancelada';
  alerta.cancelada_en = new Date();
  alerta.cancelada_por = 'cliente';

  // Persistir en SQLite
  database.alertas.actualizar(alerta.id, {
    estado: 'cancelada',
    cancelada_en: alerta.cancelada_en
  });

  // Actualizar contador del mozo si la alerta estaba activa
  if (mozoAsignado && (estadoAnterior === 'en_atencion' || estadoAnterior === 'aceptada')) {
    if (mozoAsignado.alertas_activas > 0) {
      mozoAsignado.alertas_activas -= 1;
      database.mozos.actualizar(mozoAsignado.id, { alertas_activas: mozoAsignado.alertas_activas });
      console.log(`   Mozo ${mozoAsignado.nombre}: alertas_activas ${mozoAsignado.alertas_activas + 1} → ${mozoAsignado.alertas_activas}`);
    }

    // Activar siguiente alerta pendiente del mozo
    if (mozoAsignado.alertas_activas === 0) {
      const siguienteAlerta = state.alertas.find(a => 
        a.mozo_asignado === mozoAsignado.id && 
        a.estado === 'pendiente'
      );

      if (siguienteAlerta) {
        siguienteAlerta.estado = 'en_atencion';
        mozoAsignado.alertas_activas = 1;
        database.alertas.actualizar(siguienteAlerta.id, { estado: 'en_atencion' });
        database.mozos.actualizar(mozoAsignado.id, { alertas_activas: 1 });
        
        console.log(`   ✅ Siguiente alerta activada: Mesa ${indices.mesasPorId.get(siguienteAlerta.mesa_id)?.numero || '?'}`);

        notificarMozo(mozoAsignado.id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));
        notificarCliente(siguienteAlerta.mesa_id, 'alerta_actualizada', enrichAlertaConMozo(siguienteAlerta));
      }
    }
  }

  // Notificar al mozo que la alerta fue cancelada
  if (mozoAsignado) {
    const alertasMozo = state.alertas.filter(a => 
      a.mozo_asignado === mozoAsignado.id && 
      (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
    ).map(enrichAlertaConMozo);

    notificarMozo(mozoAsignado.id, 'alerta_cancelada', { 
      alerta_id: alerta.id,
      mesa_numero: indices.mesasPorId.get(alerta.mesa_id)?.numero || '?'
    });
    notificarMozo(mozoAsignado.id, 'alertas_actualizadas', alertasMozo);
  }

  // Notificar al cliente
  notificarCliente(alerta.mesa_id, 'alerta_cancelada', { alerta_id: alerta.id });

  // Notificar admins
  notificarAdmins('alerta_cancelada', enrichAlertaConMozo(alerta));

  console.log(`✅ Alerta cancelada y guardada en SQLite\n`);

  res.json({ 
    success: true, 
    mensaje: 'Solicitud cancelada correctamente' 
  });
});

// =====================================================
// ENDPOINTS DE CATEGORÍAS
// =====================================================

// Obtener todas las categorías
app.get('/api/categorias', (req, res) => {
  try {
    const todasCategorias = database.categorias.obtenerTodas();
    res.json(todasCategorias);
  } catch (error) {
    console.error('Error al obtener categorías:', error);
    res.status(500).json({ error: 'Error al obtener categorías' });
  }
});

// Obtener categoría por ID
app.get('/api/categorias/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const categoria = database.categorias.obtenerPorId(id);

    if (!categoria) {
      return res.status(404).json({ error: 'Categoría no encontrada' });
    }

    res.json(categoria);
  } catch (error) {
    console.error('Error al obtener categoría:', error);
    res.status(500).json({ error: 'Error al obtener categoría' });
  }
});

// Crear categoría
app.post('/api/categorias', (req, res) => {
  const { nombre, orden } = req.body;

  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ error: 'El nombre es obligatorio' });
  }

  try {
    // Verificar si ya existe
    const existentes = database.categorias.obtenerTodas();
    const yaExiste = existentes.find(c => c.nombre.toLowerCase() === nombre.trim().toLowerCase());

    if (yaExiste) {
      return res.status(400).json({ error: 'Ya existe una categoría con ese nombre' });
    }

    const categoria = database.categorias.crear(nombre.trim(), orden || 0);

    console.log(`📁 Categoría creada: ${categoria.nombre}`);

    notificarAdmins('categoria_creada', categoria);

    res.status(201).json(categoria);
  } catch (error) {
    console.error('Error al crear categoría:', error);
    res.status(500).json({ error: 'Error al crear categoría' });
  }
});

// Actualizar categoría
app.put('/api/categorias/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const categoriaActual = database.categorias.obtenerPorId(id);

    if (!categoriaActual) {
      return res.status(404).json({ error: 'Categoría no encontrada' });
    }

    const { nombre, orden, activa } = req.body;

    // Verificar nombre duplicado si se está cambiando
    if (nombre && nombre.trim().toLowerCase() !== categoriaActual.nombre.toLowerCase()) {
      const existentes = database.categorias.obtenerTodas();
      const yaExiste = existentes.find(c => 
        c.id !== id && c.nombre.toLowerCase() === nombre.trim().toLowerCase()
      );

      if (yaExiste) {
        return res.status(400).json({ error: 'Ya existe una categoría con ese nombre' });
      }
    }

    const datosActualizar = {};
    if (nombre !== undefined) datosActualizar.nombre = nombre.trim();
    if (orden !== undefined) datosActualizar.orden = orden;
    if (activa !== undefined) datosActualizar.activa = activa;

    const categoriaActualizada = database.categorias.actualizar(id, datosActualizar);

    console.log(`📁 Categoría actualizada: ${categoriaActualizada.nombre}`);

    notificarAdmins('categoria_actualizada', categoriaActualizada);

    res.json(categoriaActualizada);
  } catch (error) {
    console.error('Error al actualizar categoría:', error);
    res.status(500).json({ error: 'Error al actualizar categoría' });
  }
});

// Eliminar categoría
app.delete('/api/categorias/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const categoria = database.categorias.obtenerPorId(id);

    if (!categoria) {
      return res.status(404).json({ error: 'Categoría no encontrada' });
    }

    // Verificar si tiene productos
    const cantidadProductos = database.categorias.contarProductos(id);
    if (cantidadProductos > 0) {
      return res.status(400).json({ 
        error: 'No se puede eliminar la categoría porque tiene productos asignados',
        productos_asignados: cantidadProductos
      });
    }

    database.categorias.eliminar(id);

    console.log(`🗑️ Categoría eliminada: ${categoria.nombre}`);

    notificarAdmins('categoria_eliminada', { id });

    res.json({ mensaje: 'Categoría eliminada correctamente' });
  } catch (error) {
    console.error('Error al eliminar categoría:', error);
    res.status(500).json({ error: 'Error al eliminar categoría' });
  }
});

// =====================================================
// ENDPOINTS DE PRODUCTOS
// =====================================================

// Listar productos (con variantes incluidas)
// Listar productos (con variantes incluidas)
app.get('/api/productos', (req, res) => {
  try {
    const { categoria_id, activos } = req.query;
    let productos;

    if (categoria_id) {
      productos = activos === 'true' 
        ? database.productos.obtenerActivosPorCategoria(parseInt(categoria_id))
        : database.productos.obtenerPorCategoria(parseInt(categoria_id));
    } else {
      productos = activos === 'true'
        ? database.productos.obtenerActivos()
        : database.productos.obtenerTodos();
    }

    // Agregar variantes a cada producto (síncrono)
    const productosConVariantes = productos.map(p => ({
      ...p,
      variantes: database.variantes.obtenerPorProducto(p.id)
    }));

    res.json(productosConVariantes);
  } catch (error) {
    console.error('Error al obtener productos:', error);
    res.status(500).json({ error: 'Error al obtener productos' });
  }
});

// Buscar productos
app.get('/api/productos/buscar', (req, res) => {
  try {
    const { q } = req.query;

    if (!q || q.trim().length < 2) {
      return res.status(400).json({ error: 'El término de búsqueda debe tener al menos 2 caracteres' });
    }

    const resultados = database.productos.buscar(q.trim());
    res.json(resultados);
  } catch (error) {
    console.error('Error al buscar productos:', error);
    res.status(500).json({ error: 'Error al buscar productos' });
  }
});

// Obtener producto por ID
app.get('/api/productos/:id', (req, res) => {
  try {
    const producto = database.productos.obtenerPorId(req.params.id);

    if (!producto) {
      return res.status(404).json({ error: 'Producto no encontrado' });
    }

    res.json(producto);
  } catch (error) {
    console.error('Error al obtener producto:', error);
    res.status(500).json({ error: 'Error al obtener producto' });
  }
});

// Crear producto
app.post('/api/productos', (req, res) => {
  const { categoria_id, nombre, descripcion, precio, destino, orden } = req.body;

  // Validaciones
  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ error: 'El nombre es obligatorio' });
  }

  if (precio === undefined || precio === null || isNaN(precio) || precio < 0) {
    return res.status(400).json({ error: 'El precio debe ser un número válido mayor o igual a 0' });
  }

  if (destino && !['cocina', 'bar', 'directo'].includes(destino)) {
    return res.status(400).json({ error: 'El destino debe ser: cocina, bar o directo' });
  }

  // Verificar que la categoría existe si se proporciona
  if (categoria_id) {
    const categoria = database.categorias.obtenerPorId(categoria_id);
    if (!categoria) {
      return res.status(400).json({ error: 'La categoría especificada no existe' });
    }
  }

  try {
    const producto_id = `prod-${Date.now()}`;

    const producto = database.productos.crear(
      producto_id,
      categoria_id || null,
      nombre.trim(),
      descripcion || '',
      parseFloat(precio),
      destino || 'cocina',
      orden || 0
    );

    // Obtener producto completo con nombre de categoría
    const productoCompleto = database.productos.obtenerPorId(producto_id);

    console.log(`🍽️ Producto creado: ${productoCompleto.nombre} - S/${productoCompleto.precio}`);

    notificarAdmins('producto_creado', productoCompleto);

    res.status(201).json(productoCompleto);
  } catch (error) {
    console.error('Error al crear producto:', error);
    res.status(500).json({ error: 'Error al crear producto' });
  }
});

// Actualizar producto
app.put('/api/productos/:id', (req, res) => {
  try {
    const producto_id = req.params.id;
    const productoActual = database.productos.obtenerPorId(producto_id);

    if (!productoActual) {
      return res.status(404).json({ error: 'Producto no encontrado' });
    }

    const { categoria_id, nombre, descripcion, precio, destino, activo, orden } = req.body;

    // Validaciones
    if (precio !== undefined && (isNaN(precio) || precio < 0)) {
      return res.status(400).json({ error: 'El precio debe ser un número válido mayor o igual a 0' });
    }

    if (destino && !['cocina', 'bar', 'directo'].includes(destino)) {
      return res.status(400).json({ error: 'El destino debe ser: cocina, bar o directo' });
    }

    // Verificar que la categoría existe si se está cambiando
    if (categoria_id !== undefined && categoria_id !== null) {
      const categoria = database.categorias.obtenerPorId(categoria_id);
      if (!categoria) {
        return res.status(400).json({ error: 'La categoría especificada no existe' });
      }
    }

    const datosActualizar = {};
    if (categoria_id !== undefined) datosActualizar.categoria_id = categoria_id;
    if (nombre !== undefined) datosActualizar.nombre = nombre.trim();
    if (descripcion !== undefined) datosActualizar.descripcion = descripcion;
    if (precio !== undefined) datosActualizar.precio = parseFloat(precio);
    if (destino !== undefined) datosActualizar.destino = destino;
    if (activo !== undefined) datosActualizar.activo = activo;
    if (orden !== undefined) datosActualizar.orden = orden;

    const productoActualizado = database.productos.actualizar(producto_id, datosActualizar);

    console.log(`🍽️ Producto actualizado: ${productoActualizado.nombre}`);

    notificarAdmins('producto_actualizado', productoActualizado);

    res.json(productoActualizado);
  } catch (error) {
    console.error('Error al actualizar producto:', error);
    res.status(500).json({ error: 'Error al actualizar producto' });
  }
});

// Eliminar producto
app.delete('/api/productos/:id', (req, res) => {
  try {
    const producto_id = req.params.id;
    const producto = database.productos.obtenerPorId(producto_id);

    if (!producto) {
      return res.status(404).json({ error: 'Producto no encontrado' });
    }

    database.productos.eliminar(producto_id);

    console.log(`🗑️ Producto eliminado: ${producto.nombre}`);

    notificarAdmins('producto_eliminado', { id: producto_id });

    res.json({ mensaje: 'Producto eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar producto:', error);
    res.status(500).json({ error: 'Error al eliminar producto' });
  }
});

// =====================================================
// VARIANTES DE PRODUCTO
// =====================================================

// Obtener variantes de un producto
app.get('/api/productos/:id/variantes', (req, res) => {
  try {
    const variantes = database.variantes.obtenerPorProducto(req.params.id);
    res.json(variantes);
  } catch (error) {
    console.error('Error al obtener variantes:', error);
    res.status(500).json({ error: 'Error al obtener variantes' });
  }
});

// Crear variante para un producto
app.post('/api/productos/:id/variantes', (req, res) => {
  try {
    const producto_id = req.params.id;
    const { nombre, precio, orden } = req.body;

    // Validaciones
    if (!nombre || nombre.trim() === '') {
      return res.status(400).json({ error: 'El nombre es obligatorio' });
    }

    if (precio === undefined || isNaN(precio) || precio < 0) {
      return res.status(400).json({ error: 'El precio debe ser un número válido' });
    }

    // Verificar que el producto existe
    const producto = database.productos.obtenerPorId(producto_id);
    if (!producto) {
      return res.status(404).json({ error: 'Producto no encontrado' });
    }

    const variante = database.variantes.crear(
      producto_id,
      nombre.trim(),
      parseFloat(precio),
      orden || 0
    );

    console.log(`✅ Variante creada: ${nombre} para producto ${producto.nombre}`);

    res.status(201).json(variante);
  } catch (error) {
    console.error('Error al crear variante:', error);
    res.status(500).json({ error: 'Error al crear variante' });
  }
});

// Actualizar variante
app.put('/api/variantes/:id', (req, res) => {
  try {
    const variante_id = parseInt(req.params.id);
    const { nombre, precio, orden, activa } = req.body;

    // Verificar que existe
    const varianteActual = database.variantes.obtenerPorId(variante_id);
    if (!varianteActual) {
      return res.status(404).json({ error: 'Variante no encontrada' });
    }

    // Validaciones
    if (nombre !== undefined && nombre.trim() === '') {
      return res.status(400).json({ error: 'El nombre no puede estar vacío' });
    }

    if (precio !== undefined && (isNaN(precio) || precio < 0)) {
      return res.status(400).json({ error: 'El precio debe ser un número válido' });
    }

    const datos = {};
    if (nombre !== undefined) datos.nombre = nombre.trim();
    if (precio !== undefined) datos.precio = parseFloat(precio);
    if (orden !== undefined) datos.orden = orden;
    if (activa !== undefined) datos.activa = activa;

    const varianteActualizada = database.variantes.actualizar(variante_id, datos);
    console.log(`✅ Variante actualizada: ${varianteActualizada.nombre}`);

    res.json(varianteActualizada);
  } catch (error) {
    console.error('Error al actualizar variante:', error);
    res.status(500).json({ error: 'Error al actualizar variante' });
  }
});

// Eliminar variante
app.delete('/api/variantes/:id', (req, res) => {
  try {
    const variante_id = parseInt(req.params.id);
    const variante = database.variantes.obtenerPorId(variante_id);

    if (!variante) {
      return res.status(404).json({ error: 'Variante no encontrada' });
    }

    database.variantes.eliminar(variante_id);
    console.log(`✅ Variante eliminada: ${variante.nombre}`);

    res.json({ mensaje: 'Variante eliminada correctamente' });
  } catch (error) {
    console.error('Error al eliminar variante:', error);
    res.status(500).json({ error: 'Error al eliminar variante' });
  }
});

// =====================================================
// ENDPOINTS DE PEDIDOS
// =====================================================

// Crear pedido completo (separa automáticamente por destino)
// Soporta pedidos de mesa (con sesión) y para llevar (sin mesa/sesión)
app.post('/api/pedidos', (req, res) => {
  try {
    const { mesa_id, sesion_id, mozo_id, origen, items, tipo } = req.body;

    // Determinar tipo de pedido
    const tipoPedido = tipo || 'mesa';

    // Validaciones según tipo
    if (tipoPedido === 'mesa') {
      if (!mesa_id) {
        return res.status(400).json({ error: 'mesa_id es obligatorio para pedidos de mesa' });
      }
      if (!sesion_id) {
        return res.status(400).json({ error: 'sesion_id es obligatorio para pedidos de mesa' });
      }
    }

    if (!origen) {
      return res.status(400).json({ error: 'origen es obligatorio' });
    }
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items debe ser un array con al menos un elemento' });
    }

    // Agrupar items por destino
    const itemsPorDestino = {};
    for (const item of items) {
      const producto = database.productos.obtenerPorId(item.producto_id);
      if (!producto) {
        return res.status(400).json({ error: `Producto ${item.producto_id} no encontrado` });
      }

      const destino = producto.destino || 'cocina';
      if (!itemsPorDestino[destino]) {
        itemsPorDestino[destino] = [];
      }

      itemsPorDestino[destino].push({
        ...item,
        precio_unitario: item.variante_id 
          ? database.variantes.obtenerPorId(item.variante_id)?.precio || producto.precio
          : producto.precio
      });
    }

    // Crear un pedido por cada destino
    const pedidosCreados = [];
    for (const [destino, itemsDestino] of Object.entries(itemsPorDestino)) {
      const pedido = database.pedidos.crear(
        mesa_id || null,        // null para pedidos para llevar
        sesion_id || null,      // null para pedidos para llevar
        mozo_id || null,
        destino,
        origen,
        tipoPedido              // 'mesa' o 'para_llevar'
      );

      // Agregar items al pedido
      const itemsCreados = database.pedidoItems.crearMultiples(pedido.id, itemsDestino);

      pedidosCreados.push({
        ...pedido,
        items: itemsCreados
      });

      // Notificar al módulo correspondiente vía WebSocket
      io.emit('nuevo_pedido', {
        pedido_id: pedido.id,
        destino_modulo: destino,
        mesa_id: mesa_id || null,
        mesa_numero: pedido.mesa_numero || 'Para llevar',
        items: itemsCreados.length,
        mozo_nombre: pedido.mozo_nombre,
        tipo: tipoPedido
      });

      console.log(`✅ Pedido #${pedido.id} creado (${tipoPedido}) para ${destino}${mesa_id ? ` - Mesa ${pedido.mesa_numero}` : ' - Para llevar'}`);
    }

    // Eliminar borrador si existe y es pedido de mesa
    if (mesa_id) {
      database.pedidosBorrador.eliminarPorMesa(mesa_id);
    }

    res.status(201).json({
      mensaje: 'Pedido(s) creado(s) correctamente',
      pedidos: pedidosCreados,
      tipo: tipoPedido
    });
  } catch (error) {
    console.error('Error al crear pedido:', error);
    res.status(500).json({ error: 'Error al crear pedido' });
  }
});

// Obtener todos los pedidos (admin)
app.get('/api/pedidos', (req, res) => {
  try {
    const { limite } = req.query;
    const pedidos = database.pedidos.obtenerTodos(limite ? parseInt(limite) : 100);

    // Agregar items a cada pedido
    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedido por ID
app.get('/api/pedidos/:id', (req, res) => {
  try {
    const pedido = database.pedidos.obtenerPorId(parseInt(req.params.id));
    if (!pedido) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    pedido.items = database.pedidoItems.obtenerPorPedido(pedido.id);
    res.json(pedido);
  } catch (error) {
    console.error('Error al obtener pedido:', error);
    res.status(500).json({ error: 'Error al obtener pedido' });
  }
});

// Obtener pedidos por sesión
app.get('/api/pedidos/sesion/:sesion_id', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerPorSesion(req.params.sesion_id);

    // Agregar items a cada pedido
    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos por sesión:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedidos por mesa (sesión activa)
app.get('/api/pedidos/mesa/:mesa_id', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerPorMesa(req.params.mesa_id);

    // Agregar items a cada pedido
    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos por mesa:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedidos por destino (para módulos cocina/bar)
app.get('/api/pedidos/destino/:destino', (req, res) => {
  try {
    const { estado } = req.query;
    const pedidos = database.pedidos.obtenerPorDestino(req.params.destino, estado || null);

    // Agregar items a cada pedido
    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos por destino:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedidos pendientes por destino (para módulos)
app.get('/api/pedidos/destino/:destino/pendientes', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerPendientesPorDestino(req.params.destino);

    // Agregar items a cada pedido
    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos pendientes:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedidos en preparación por destino
app.get('/api/pedidos/destino/:destino/en_preparacion', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerPorDestino(req.params.destino, 'en_preparacion');

    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos en preparación:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Obtener pedidos listos por destino
app.get('/api/pedidos/destino/:destino/listos', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerPorDestino(req.params.destino, 'listo');

    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
      } catch (error) {
        console.error('Error al obtener pedidos listos:', error);
        res.status(500).json({ error: 'Error al obtener pedidos' });
      }
    });

    // Obtener historial de pedidos entregados por destino
    app.get('/api/pedidos/destino/:destino/historial', (req, res) => {
      try {
        const limite = parseInt(req.query.limite) || 50;
        const pedidos = database.pedidos.obtenerHistorialPorDestino(req.params.destino, limite);

        const pedidosConItems = pedidos.map(pedido => ({
          ...pedido,
          items: database.pedidoItems.obtenerPorPedido(pedido.id)
        }));

        res.json(pedidosConItems);
      } catch (error) {
        console.error('Error al obtener historial:', error);
        res.status(500).json({ error: 'Error al obtener historial' });
      }
    });

// =====================================================
// ENDPOINTS PARA MOZO - MIS PEDIDOS
// =====================================================

// Obtener pedidos activos de un mozo
app.get('/api/mozos/:mozo_id/pedidos-activos', (req, res) => {
  try {
    const mozo = database.mozos.obtenerPorId(req.params.mozo_id);
    if (!mozo) {
      return res.status(404).json({ error: 'Mozo no encontrado' });
    }

    const pedidos = database.pedidos.obtenerActivosPorMozo(mozo.id);

    const pedidosConItems = pedidos.map(pedido => ({
      ...pedido,
      items: database.pedidoItems.obtenerPorPedido(pedido.id)
    }));

    res.json(pedidosConItems);
  } catch (error) {
    console.error('Error al obtener pedidos del mozo:', error);
    res.status(500).json({ error: 'Error al obtener pedidos' });
  }
});

// Marcar pedido como urgente
app.put('/api/pedidos/:id/urgente', (req, res) => {
  try {
    const { motivo } = req.body;
    const pedidoId = parseInt(req.params.id);

    const pedidoActual = database.pedidos.obtenerPorId(pedidoId);
    if (!pedidoActual) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    // Solo se puede marcar urgente si está pendiente o en preparación
    if (!['pendiente', 'en_preparacion'].includes(pedidoActual.estado)) {
      return res.status(400).json({ error: 'Solo se pueden marcar como urgente pedidos pendientes o en preparación' });
    }

    const pedidoActualizado = database.pedidos.marcarUrgente(pedidoId, motivo || 'Cliente reclamó por demora');

    // Notificar a cocina/bar vía WebSocket
    io.emit('pedido_urgente', {
      pedido_id: pedidoActualizado.id,
      mesa_id: pedidoActualizado.mesa_id,
      sesion_id: pedidoActualizado.sesion_id,
      mesa_numero: pedidoActualizado.mesa_numero,
      destino_modulo: pedidoActualizado.destino_modulo,
      motivo: pedidoActualizado.motivo_urgente,
      mozo_nombre: pedidoActualizado.mozo_nombre,
      timestamp: Date.now()
    });

    console.log(`⚡ Pedido #${pedidoId} marcado como URGENTE`);

    res.json(pedidoActualizado);
  } catch (error) {
    console.error('Error al marcar pedido urgente:', error);
    res.status(500).json({ error: 'Error al marcar pedido urgente' });
  }
});

// Quitar marca de urgente
app.delete('/api/pedidos/:id/urgente', (req, res) => {
  try {
    const pedidoId = parseInt(req.params.id);

    const pedidoActual = database.pedidos.obtenerPorId(pedidoId);
    if (!pedidoActual) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    const pedidoActualizado = database.pedidos.quitarUrgente(pedidoId);

    io.emit('pedido_actualizado', {
      pedido_id: pedidoActualizado.id,
      mesa_id: pedidoActualizado.mesa_id,
      destino_modulo: pedidoActualizado.destino_modulo,
      estado: pedidoActualizado.estado,
      urgente: 0
    });

    console.log(`✓ Pedido #${pedidoId} ya no es urgente`);

    res.json(pedidoActualizado);
  } catch (error) {
    console.error('Error al quitar urgencia:', error);
    res.status(500).json({ error: 'Error al quitar urgencia' });
  }
});

// Cancelar pedido
app.put('/api/pedidos/:id/cancelar', (req, res) => {
  try {
    const { motivo, mozo_id } = req.body;
    const pedidoId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'El motivo de cancelación es requerido' });
    }

    const pedidoActual = database.pedidos.obtenerPorId(pedidoId);
    if (!pedidoActual) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }
    
    if (pedidoActual.cancelado === 1) {
      return res.status(400).json({ error: 'Este pedido ya fue cancelado' });
    }

    let canceladoPorId = null;
    if (mozo_id) {
      const mozo = database.mozos.obtenerPorId(mozo_id);
      if (mozo) canceladoPorId = mozo.id;
    }

    const pedidoCancelado = database.pedidos.cancelar(pedidoId, motivo, canceladoPorId);

    io.emit('pedido_cancelado', {
      pedido_id: pedidoCancelado.id,
      mesa_id: pedidoCancelado.mesa_id,
      sesion_id: pedidoCancelado.sesion_id,
      mesa_numero: pedidoCancelado.mesa_numero,
      destino_modulo: pedidoCancelado.destino_modulo,
      motivo: motivo,
      estado_anterior: pedidoActual.estado,
      mozo_nombre: pedidoCancelado.mozo_nombre,
      timestamp: Date.now()
    });

    console.log(`❌ Pedido #${pedidoId} CANCELADO - Motivo: ${motivo}`);
    res.json(pedidoCancelado);
  } catch (error) {
    console.error('Error al cancelar pedido:', error);
    res.status(500).json({ error: 'Error al cancelar pedido' });
  }
});

// Marcar pedido como cortesía
app.put('/api/pedidos/:id/cortesia', (req, res) => {
  try {
    const { motivo } = req.body;
    const pedidoId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'El motivo de la cortesía es requerido' });
    }

    const pedidoActual = database.pedidos.obtenerPorId(pedidoId);
    if (!pedidoActual) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    const pedidoActualizado = database.pedidos.marcarCortesia(pedidoId, motivo);

    io.emit('pedido_cortesia', {
      pedido_id: pedidoActualizado.id,
      mesa_id: pedidoActualizado.mesa_id,
      sesion_id: pedidoActualizado.sesion_id,
      mesa_numero: pedidoActualizado.mesa_numero,
      destino_modulo: pedidoActualizado.destino_modulo,
      es_cortesia: 1,
      motivo_cortesia: motivo,
      timestamp: Date.now()
    });

    console.log(`🎁 Pedido #${pedidoId} marcado como CORTESÍA - Motivo: ${motivo}`);
    res.json(pedidoActualizado);
  } catch (error) {
    console.error('Error al marcar cortesía:', error);
    res.status(500).json({ error: 'Error al marcar cortesía' });
  }
});

// Actualizar estado del pedido
app.put('/api/pedidos/:id/estado', (req, res) => {
  try {
    const { estado } = req.body;
    const estadosValidos = ['pendiente', 'en_preparacion', 'listo', 'entregado'];

    if (!estado || !estadosValidos.includes(estado)) {
      return res.status(400).json({ 
        error: 'Estado inválido', 
        estados_validos: estadosValidos 
      });
    }

    const pedidoActual = database.pedidos.obtenerPorId(parseInt(req.params.id));
    if (!pedidoActual) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    // ✅ Actualizar estado del pedido
    const pedidoActualizado = database.pedidos.actualizarEstado(parseInt(req.params.id), estado);

    // ✅ NUEVO: También actualizar TODOS los items del pedido al mismo estado
    const itemsActualizados = database.pedidoItems.actualizarEstadoTodos(pedidoActualizado.id, estado);
    console.log(`📦 ${itemsActualizados} items actualizados a: ${estado}`);

    // Obtener items actualizados
    pedidoActualizado.items = database.pedidoItems.obtenerPorPedido(pedidoActualizado.id);

    // Notificar cambio de estado vía WebSocket
    io.emit('pedido_actualizado', {
      pedido_id: pedidoActualizado.id,
      mesa_id: pedidoActualizado.mesa_id,
      sesion_id: pedidoActualizado.sesion_id,
      destino_modulo: pedidoActualizado.destino_modulo,
      estado: estado,
      mesa_numero: pedidoActualizado.mesa_numero,
      timestamp: Date.now()
    });

    // Si el pedido está listo, notificar al mozo
    if (estado === 'listo' && pedidoActualizado.mozo_id) {
      io.emit('pedido_listo', {
        pedido_id: pedidoActualizado.id,
        mesa_id: pedidoActualizado.mesa_id,
        mesa_numero: pedidoActualizado.mesa_numero,
        destino_modulo: pedidoActualizado.destino_modulo,
        mozo_id: pedidoActualizado.mozo_uuid // Usar el UUID del mozo
      });
    }

    console.log(`✅ Pedido #${pedidoActualizado.id} actualizado a: ${estado}`);

    res.json(pedidoActualizado);
  } catch (error) {
    console.error('Error al actualizar estado del pedido:', error);
    res.status(500).json({ error: 'Error al actualizar pedido' });
  }
});

// Actualizar estado de un item individual
app.put('/api/pedido-items/:id/estado', (req, res) => {
  try {
    const { estado } = req.body;
    const itemId = parseInt(req.params.id);
    const estadosValidos = ['pendiente', 'en_preparacion', 'listo', 'entregado'];

    if (!estado || !estadosValidos.includes(estado)) {
      return res.status(400).json({ 
        error: 'Estado inválido', 
        estados_validos: estadosValidos 
      });
    }

    const itemActual = database.pedidoItems.obtenerPorId(itemId);
    if (!itemActual) {
      return res.status(404).json({ error: 'Item no encontrado' });
    }

    const itemActualizado = database.pedidoItems.actualizarEstado(itemId, estado);

    // Obtener info del pedido
    const pedido = database.pedidos.obtenerPorId(itemActual.pedido_id);
    console.log('📦 Pedido para evento:', pedido);

    // Contar estados de items
    const conteoEstados = database.pedidoItems.contarPorEstado(itemActual.pedido_id);

    // Notificar cambio vía WebSocket
    io.emit('item_actualizado', {
      item_id: itemId,
      pedido_id: itemActual.pedido_id,
      estado: estado,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      mesa_numero: pedido?.mesa_numero,
      destino_modulo: pedido?.destino_modulo,
      conteo_estados: conteoEstados,
      timestamp: Date.now()
    });

    // Si todos los items están listos, actualizar el pedido a "listo"
    if (database.pedidoItems.todosTienenEstado(itemActual.pedido_id, 'listo')) {
      database.pedidos.actualizarEstado(itemActual.pedido_id, 'listo');

      io.emit('pedido_actualizado', {
        pedido_id: itemActual.pedido_id,
        estado: 'listo',
        mesa_id: pedido?.mesa_id,
        sesion_id: pedido?.sesion_id,
        mesa_numero: pedido?.mesa_numero,
        destino_modulo: pedido?.destino_modulo,
        timestamp: Date.now()
      });

      // Notificar al mozo
      if (pedido?.mozo_id) {
        io.emit('pedido_listo', {
          pedido_id: itemActual.pedido_id,
          mesa_id: pedido.mesa_id,
          mesa_numero: pedido.mesa_numero,
          destino_modulo: pedido.destino_modulo,
          mozo_id: pedido.mozo_uuid // Usar el UUID del mozo
        });
      }
    }

    // Si todos los items están entregados, actualizar el pedido a "entregado"
    if (database.pedidoItems.todosTienenEstado(itemActual.pedido_id, 'entregado')) {
      database.pedidos.actualizarEstado(itemActual.pedido_id, 'entregado');

      io.emit('pedido_actualizado', {
        pedido_id: itemActual.pedido_id,
        estado: 'entregado',
        mesa_id: pedido?.mesa_id,
        sesion_id: pedido?.sesion_id,
        mesa_numero: pedido?.mesa_numero,
        destino_modulo: pedido?.destino_modulo,
        timestamp: Date.now()
      });
    }

    console.log(`✅ Item #${itemId} actualizado a: ${estado}`);

    res.json({
      item: itemActualizado,
      conteo_estados: conteoEstados
    });
  } catch (error) {
    console.error('Error al actualizar estado del item:', error);
    res.status(500).json({ error: 'Error al actualizar item' });
  }
});

// Devolver item para rectificación
app.put('/api/pedido-items/:id/devolver', (req, res) => {
  try {
    const { motivo, correccion } = req.body;
    const itemId = parseInt(req.params.id);

    if (!motivo || !correccion) {
      return res.status(400).json({ 
        error: 'Se requiere motivo y corrección necesaria' 
      });
    }

    const itemActual = database.pedidoItems.obtenerPorId(itemId);
    if (!itemActual) {
      return res.status(404).json({ error: 'Item no encontrado' });
    }

    // Solo se puede devolver si está entregado o listo
    if (!['entregado', 'listo'].includes(itemActual.estado)) {
      return res.status(400).json({ 
        error: 'Solo se pueden devolver items entregados o listos' 
      });
    }

    // Marcar como devuelto (esto también lo pone en estado 'pendiente')
    const itemDevuelto = database.pedidoItems.marcarDevuelto(itemId, motivo, correccion);

    // Obtener info del pedido para el evento
    const pedido = database.pedidos.obtenerPorId(itemActual.pedido_id);

    // IMPORTANTE: Si el pedido estaba en 'listo' o 'entregado', volverlo a 'pendiente'
    // para que cocina lo vea de nuevo en su lista
    if (pedido && ['listo', 'entregado'].includes(pedido.estado)) {
      database.pedidos.actualizarEstado(pedido.id, 'pendiente');
      console.log(`📋 Pedido #${pedido.id} vuelto a estado PENDIENTE por devolución`);
    }

    // Emitir evento de devolución (urgente para cocina)
    io.emit('item_devuelto', {
      item_id: itemId,
      pedido_id: itemActual.pedido_id,
      producto_nombre: itemDevuelto.producto_nombre,
      variante_nombre: itemDevuelto.variante_nombre,
      cantidad: itemDevuelto.cantidad,
      motivo: motivo,
      correccion: correccion,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      mesa_numero: pedido?.mesa_numero,
      destino_modulo: pedido?.destino_modulo,
      veces_devuelto: itemDevuelto.veces_devuelto,
      timestamp: Date.now()
    });

    // También actualizar la precuenta del cliente
    io.emit('pedido_actualizado', {
      pedido_id: itemActual.pedido_id,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      mesa_numero: pedido?.mesa_numero,
      destino_modulo: pedido?.destino_modulo,
      timestamp: Date.now()
    });

    // Emitir nuevo_pedido para que cocina recargue su lista de pedidos
    io.emit('nuevo_pedido', {
      pedido_id: itemActual.pedido_id,
      destino_modulo: pedido?.destino_modulo,
      es_devolucion: true,
      timestamp: Date.now()
    });

    console.log(`🔄 Item #${itemId} DEVUELTO - Motivo: ${motivo}`);
    console.log(`   Corrección: ${correccion}`);

    res.json(itemDevuelto);
  } catch (error) {
    console.error('Error al devolver item:', error);
    res.status(500).json({ error: 'Error al devolver item' });
  }
});

// Marcar item individual como cortesía
app.put('/api/pedido-items/:id/cortesia', (req, res) => {
  try {
    const { motivo } = req.body;
    const itemId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'El motivo de la cortesía es requerido' });
    }

    const itemActual = database.pedidoItems.obtenerPorId(itemId);
    if (!itemActual) {
      return res.status(404).json({ error: 'Item no encontrado' });
    }

    if (itemActual.es_cortesia === 1) {
      return res.status(400).json({ error: 'Este item ya es cortesía' });
    }

    if (itemActual.cobrado === 1) {
      return res.status(400).json({ error: 'No se puede marcar como cortesía un item ya cobrado' });
    }

    const itemActualizado = database.pedidoItems.marcarCortesia(itemId, motivo);

    // Obtener info del pedido para el evento
    const pedido = database.pedidos.obtenerPorId(itemActual.pedido_id);

    io.emit('item_cortesia', {
      item_id: itemId,
      pedido_id: itemActual.pedido_id,
      producto_nombre: itemActualizado.producto_nombre,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      mesa_numero: pedido?.mesa_numero,
      motivo: motivo,
      timestamp: Date.now()
    });

    // También actualizar la precuenta del cliente
    io.emit('pedido_actualizado', {
      pedido_id: itemActual.pedido_id,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      timestamp: Date.now()
    });

    console.log(`🎁 Item #${itemId} (${itemActualizado.producto_nombre}) marcado como CORTESÍA - Motivo: ${motivo}`);
    res.json(itemActualizado);
  } catch (error) {
    console.error('Error al marcar item como cortesía:', error);
    res.status(500).json({ error: 'Error al marcar cortesía' });
  }
});

// Cancelar item individual
app.put('/api/pedido-items/:id/cancelar', (req, res) => {
  try {
    const { motivo } = req.body;
    const itemId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'El motivo de cancelación es requerido' });
    }

    const itemActual = database.pedidoItems.obtenerPorId(itemId);
    if (!itemActual) {
      return res.status(404).json({ error: 'Item no encontrado' });
    }

    if (itemActual.cancelado === 1) {
      return res.status(400).json({ error: 'Este item ya fue cancelado' });
    }

    if (itemActual.cobrado === 1) {
      return res.status(400).json({ error: 'No se puede cancelar un item ya cobrado' });
    }

    const itemCancelado = database.pedidoItems.cancelar(itemId, motivo);

    // Obtener info del pedido para el evento
    const pedido = database.pedidos.obtenerPorId(itemActual.pedido_id);

    io.emit('item_cancelado', {
      item_id: itemId,
      pedido_id: itemActual.pedido_id,
      producto_nombre: itemCancelado.producto_nombre,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      mesa_numero: pedido?.mesa_numero,
      motivo: motivo,
      timestamp: Date.now()
    });

    // También actualizar la precuenta del cliente
    io.emit('pedido_actualizado', {
      pedido_id: itemActual.pedido_id,
      mesa_id: pedido?.mesa_id,
      sesion_id: pedido?.sesion_id,
      timestamp: Date.now()
    });

    console.log(`❌ Item #${itemId} (${itemCancelado.producto_nombre}) CANCELADO - Motivo: ${motivo}`);
    res.json(itemCancelado);
  } catch (error) {
    console.error('Error al cancelar item:', error);
    res.status(500).json({ error: 'Error al cancelar item' });
  }
});

// Devolver TODO el pedido para rectificación
app.put('/api/pedidos/:id/devolver-todo', (req, res) => {
  try {
    const { motivo, correccion } = req.body;
    const pedidoId = parseInt(req.params.id);

    if (!motivo || !correccion) {
      return res.status(400).json({ 
        error: 'Se requiere motivo y corrección necesaria' 
      });
    }

    const pedido = database.pedidos.obtenerPorId(pedidoId);
    if (!pedido) {
      return res.status(404).json({ error: 'Pedido no encontrado' });
    }

    // Solo se puede devolver si está listo o entregado
    if (!['listo', 'entregado'].includes(pedido.estado)) {
      return res.status(400).json({ 
        error: 'Solo se pueden devolver pedidos listos o entregados' 
      });
    }

    // Obtener todos los items del pedido
    const items = database.pedidoItems.obtenerPorPedido(pedidoId);

    // Devolver cada item que esté listo o entregado
    let itemsDevueltos = 0;
    for (const item of items) {
      if (['listo', 'entregado'].includes(item.estado) && item.devuelto !== 1) {
        database.pedidoItems.marcarDevuelto(item.id, motivo, correccion);
        itemsDevueltos++;
      }
    }

    // Volver el pedido a estado pendiente
    database.pedidos.actualizarEstado(pedidoId, 'pendiente');

    // Emitir evento de devolución
    io.emit('pedido_devuelto', {
      pedido_id: pedidoId,
      mesa_id: pedido.mesa_id,
      sesion_id: pedido.sesion_id,
      mesa_numero: pedido.mesa_numero,
      destino_modulo: pedido.destino_modulo,
      motivo: motivo,
      correccion: correccion,
      items_devueltos: itemsDevueltos,
      timestamp: Date.now()
    });

    // También emitir nuevo_pedido para que cocina lo vea
    io.emit('nuevo_pedido', {
      pedido_id: pedidoId,
      destino_modulo: pedido.destino_modulo,
      es_devolucion: true,
      timestamp: Date.now()
    });

    // Actualizar precuenta del cliente
    io.emit('pedido_actualizado', {
      pedido_id: pedidoId,
      mesa_id: pedido.mesa_id,
      sesion_id: pedido.sesion_id,
      timestamp: Date.now()
    });

    console.log(`🔄 Pedido #${pedidoId} DEVUELTO COMPLETO - ${itemsDevueltos} items - Motivo: ${motivo}`);

    res.json({ 
      success: true, 
      pedido_id: pedidoId,
      items_devueltos: itemsDevueltos,
      mensaje: `Pedido devuelto a cocina con ${itemsDevueltos} items`
    });
  } catch (error) {
    console.error('Error al devolver pedido:', error);
    res.status(500).json({ error: 'Error al devolver pedido' });
  }
});

// =====================================================
// ENDPOINTS DE COBROS
// =====================================================

// Crear cobro (mozo o caja)
app.post('/api/cobros', (req, res) => {
  console.log('📥 POST /api/cobros - Body recibido:', JSON.stringify(req.body, null, 2));

  try {
    const { 
      sesion_id, 
      pedido_id, // Para pedidos "para llevar" sin sesión
      mesa_id,
      items, // Array de { pedido_item_id, cantidad, precio_unitario }
      monto,
      propina,
      metodo_pago,
      tipo_comprobante,
      cliente_documento,
      cliente_nombre,
      cliente_direccion,
      cobrado_por,
      cobrado_en // 'mesa' o 'caja'
    } = req.body;

    console.log('📋 Datos extraídos:', { sesion_id, pedido_id, mesa_id, monto, metodo_pago, tipo_comprobante, items_count: items?.length });

    // Validaciones - debe tener sesion_id O pedido_id
    if (!sesion_id && !pedido_id) {
      return res.status(400).json({ error: 'sesion_id o pedido_id es requerido' });
    }
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items es requerido y debe ser un array con al menos un item' });
    }
    if (!monto || monto <= 0) {
      return res.status(400).json({ error: 'monto debe ser mayor a 0' });
    }
    if (!metodo_pago) {
      return res.status(400).json({ error: 'metodo_pago es requerido' });
    }
    if (!tipo_comprobante) {
      return res.status(400).json({ error: 'tipo_comprobante es requerido' });
    }

    // Validar tipo de comprobante y datos requeridos
    const tiposValidos = ['boleta', 'boleta_dni', 'factura'];
    if (!tiposValidos.includes(tipo_comprobante)) {
      return res.status(400).json({ error: 'tipo_comprobante inválido' });
    }

    if (tipo_comprobante === 'boleta_dni' && !cliente_documento) {
      return res.status(400).json({ error: 'DNI es requerido para boleta con DNI' });
    }

    if (tipo_comprobante === 'factura') {
      if (!cliente_documento) {
        return res.status(400).json({ error: 'RUC es requerido para factura' });
      }
      if (!cliente_nombre) {
        return res.status(400).json({ error: 'Razón social es requerida para factura' });
      }
      if (!cliente_direccion) {
        return res.status(400).json({ error: 'Dirección es requerida para factura' });
      }
    }

    // Crear el cobro
    const cobro = database.cobros.crear({
      sesion_id: sesion_id || null,
      pedido_id: pedido_id || null,
      mesa_id: mesa_id || null,
      monto,
      propina: propina || 0,
      metodo_pago,
      tipo_comprobante,
      cliente_documento: cliente_documento || null,
      cliente_nombre: cliente_nombre || null,
      cliente_direccion: cliente_direccion || null,
      cobrado_por: cobrado_por || null,
      cobrado_en: cobrado_en || 'mesa'
    });

    // Agregar los items al cobro
    for (const item of items) {
      database.cobroItems.agregar(
        cobro.id,
        item.pedido_item_id,
        item.cantidad,
        item.precio_unitario
      );
    }

    // Obtener cobro completo con items
    const cobroCompleto = database.cobros.obtenerPorId(cobro.id);
    cobroCompleto.items = database.cobroItems.obtenerPorCobro(cobro.id);

    // Emitir evento WebSocket para caja
    io.emit('cobro_registrado', {
      cobro_id: cobro.id,
      sesion_id,
      mesa_id,
      mesa_numero: cobroCompleto.mesa_numero,
      monto,
      propina: propina || 0,
      metodo_pago,
      tipo_comprobante,
      cliente_documento,
      cliente_nombre,
      mozo_nombre: cobroCompleto.mozo_nombre,
      cobrado_en: cobrado_en || 'mesa',
      timestamp: Date.now()
    });

    // ✅ NUEVO: Notificar específicamente al cliente de la mesa
    if (mesa_id) {
      notificarCliente(mesa_id, 'cobro_registrado', {
        cobro_id: cobro.id,
        sesion_id,
        mesa_id,
        monto,
        timestamp: Date.now()
      });
    }

    // Si el cobro fue en caja, notificar al mozo de la mesa
    if (cobrado_en === 'caja' && mesa_id) {
      io.emit('mesa_pagada_caja', {
        cobro_id: cobro.id,
        mesa_id,
        mesa_numero: cobroCompleto.mesa_numero,
        monto,
        propina: propina || 0,
        timestamp: Date.now()
      });
    }

    console.log(`💰 Cobro #${cobro.id} registrado - Mesa ${cobroCompleto.mesa_numero || 'P/LL'} - S/${monto}`);

    res.json(cobroCompleto);
  } catch (error) {
    console.error('❌ Error al crear cobro:', error);
    console.error('Stack:', error.stack);
    res.status(500).json({ error: 'Error al crear cobro: ' + error.message });
  }
});

// Obtener cobros pendientes de comprobante (para caja)
app.get('/api/cobros/pendientes-comprobante', (req, res) => {
  try {
    const cobros = database.cobros.obtenerPendientesComprobante();

    // Agregar items a cada cobro
    const cobrosConItems = cobros.map(cobro => ({
      ...cobro,
      items: database.cobroItems.obtenerPorCobro(cobro.id)
    }));

    res.json(cobrosConItems);
  } catch (error) {
    console.error('Error al obtener cobros pendientes:', error);
    res.status(500).json({ error: 'Error al obtener cobros pendientes' });
  }
});

// Obtener mesas con consumo pendiente (para caja)
app.get('/api/mesas/con-consumo', (req, res) => {
  try {
    const mesas = database.mesas.obtenerConConsumoPendiente();
    res.json(mesas);
  } catch (error) {
    console.error('Error al obtener mesas con consumo:', error);
    res.status(500).json({ error: 'Error al obtener mesas con consumo' });
  }
});

// Obtener items pendientes de cobro de una sesión
app.get('/api/sesiones/:sesion_id/items-pendientes-cobro', (req, res) => {
  try {
    const items = database.pedidoItems.obtenerPendientesCobro(req.params.sesion_id);
    res.json(items);
  } catch (error) {
    console.error('Error al obtener items pendientes:', error);
    res.status(500).json({ error: 'Error al obtener items pendientes' });
  }
});

// Obtener pedidos "para llevar" pendientes de cobro
app.get('/api/pedidos/para-llevar/pendientes', (req, res) => {
  try {
    const pedidos = database.pedidos.obtenerParaLlevarPendientes();
    res.json(pedidos);
  } catch (error) {
    console.error('Error al obtener pedidos para llevar:', error);
    res.status(500).json({ error: 'Error al obtener pedidos para llevar' });
  }
});

// Obtener items de un pedido específico para cobrar
app.get('/api/pedidos/:pedido_id/items-pendientes-cobro', (req, res) => {
  try {
    const pedidoId = parseInt(req.params.pedido_id);
    const stmt = database.db.prepare(`
      SELECT pi.id, pi.pedido_id, pi.producto_id, pi.variante_id, 
              pi.cantidad, pi.precio_unitario, pi.nota, pi.estado,
              pi.cobrado, pi.cobro_id,
              pr.nombre as producto_nombre, 
              v.nombre as variante_nombre,
              p.es_cortesia
      FROM pedido_items pi
      JOIN pedidos p ON pi.pedido_id = p.id
      LEFT JOIN productos pr ON pi.producto_id = pr.id
      LEFT JOIN variantes_producto v ON pi.variante_id = v.id
      WHERE pi.pedido_id = ? 
        AND (pi.cobrado = 0 OR pi.cobrado IS NULL)
        AND (p.cancelado = 0 OR p.cancelado IS NULL)
        AND (p.es_cortesia = 0 OR p.es_cortesia IS NULL)
        AND (pi.cancelado = 0 OR pi.cancelado IS NULL)
        AND (pi.es_cortesia = 0 OR pi.es_cortesia IS NULL)
      ORDER BY pi.id
    `);
    const items = stmt.all(pedidoId);
    res.json(items);
  } catch (error) {
    console.error('Error al obtener items del pedido:', error);
    res.status(500).json({ error: 'Error al obtener items del pedido' });
  }
});

// Obtener cobros de una sesión
app.get('/api/sesiones/:sesion_id/cobros', (req, res) => {
  try {
    const cobros = database.cobros.obtenerPorSesion(req.params.sesion_id);

    // Agregar items y comprobante a cada cobro
    const cobrosCompletos = cobros.map(cobro => ({
      ...cobro,
      items: database.cobroItems.obtenerPorCobro(cobro.id),
      comprobante: database.comprobantes.obtenerPorCobro(cobro.id)
    }));

    res.json(cobrosCompletos);
  } catch (error) {
    console.error('Error al obtener cobros de sesión:', error);
    res.status(500).json({ error: 'Error al obtener cobros' });
  }
});

// Emitir comprobante (caja)
app.post('/api/comprobantes', (req, res) => {
  try {
    const { 
      cobro_id, 
      serie,
      emitido_por 
    } = req.body;

    if (!cobro_id) {
      return res.status(400).json({ error: 'cobro_id es requerido' });
    }

    // Obtener el cobro
    const cobro = database.cobros.obtenerPorId(cobro_id);
    if (!cobro) {
      return res.status(404).json({ error: 'Cobro no encontrado' });
    }

    if (cobro.estado === 'completado') {
      return res.status(400).json({ error: 'Este cobro ya tiene comprobante emitido' });
    }

    // Obtener siguiente número
    const serieComprobante = serie || (cobro.tipo_comprobante === 'factura' ? 'F001' : 'B001');
    const numero = database.comprobantes.obtenerSiguienteNumero(cobro.tipo_comprobante, serieComprobante);

    // Crear comprobante
    const comprobante = database.comprobantes.crear({
      cobro_id,
      tipo: cobro.tipo_comprobante,
      serie: serieComprobante,
      numero,
      cliente_documento: cobro.cliente_documento,
      cliente_nombre: cobro.cliente_nombre,
      cliente_direccion: cobro.cliente_direccion,
      monto_total: cobro.monto + cobro.propina,
      emitido_por: emitido_por || null
    });

    // Emitir evento WebSocket para mozo
    io.emit('comprobante_listo', {
      comprobante_id: comprobante.id,
      cobro_id,
      mesa_id: cobro.mesa_id,
      mesa_numero: cobro.mesa_numero,
      tipo: comprobante.tipo,
      serie: comprobante.serie,
      numero: comprobante.numero,
      monto_total: comprobante.monto_total,
      mozo_id: cobro.cobrado_por,
      timestamp: Date.now()
    });

    // ✅ NUEVO: Notificar específicamente al cliente de la mesa
    if (cobro.mesa_id) {
      notificarCliente(cobro.mesa_id, 'comprobante_listo', {
        comprobante_id: comprobante.id,
        cobro_id,
        mesa_id: cobro.mesa_id,
        timestamp: Date.now()
      });
    }

    // Crear alerta de comprobante listo para el mozo
    if (cobro.cobrado_por && cobro.mesa_id) {
      const mesa = indices.mesasPorId.get(cobro.mesa_id);
      const alertaComprobante = {
        id: `alerta-comprobante-${comprobante.id}-${Date.now()}`,
        mesa_id: cobro.mesa_id,
        sesion_id: cobro.sesion_id,
        tipo: 'comprobante_listo',
        prioridad: 'alta',
        estado: 'en_atencion',
        mozo_asignado: cobro.cobrado_por,
        zona_asignada: mesa ? mesa.zona_id : null,
        creada_en: new Date().toISOString(),
        automatica: true,
        reasignaciones: 0,
        comprobante_id: comprobante.id,
        notas: `Comprobante ${comprobante.serie}-${comprobante.numero} listo para entregar`
      };

      database.alertas.crear(alertaComprobante);

      // Notificar al mozo
      io.emit('nueva_alerta', {
        ...alertaComprobante,
        mesa_numero: mesa ? mesa.numero : null
      });

      console.log(`📢 Alerta de comprobante listo creada para mozo ${cobro.cobrado_por}`);
    }

    console.log(`🧾 Comprobante ${serieComprobante}-${numero} emitido para cobro #${cobro_id}`);

    // ✅ NUEVO: Notificar al admin que los ingresos se actualizaron
    io.emit('ingreso_registrado', {
      monto: comprobante.monto_total,
      comprobante_id: comprobante.id,
      tipo: comprobante.tipo,
      timestamp: Date.now()
    });

    res.json(comprobante);
  } catch (error) {
    console.error('Error al emitir comprobante:', error);
    res.status(500).json({ error: 'Error al emitir comprobante' });
  }
});

// Marcar comprobante como entregado (desde panel de mozo)
app.put('/api/comprobantes/:id/entregado', (req, res) => {
  try {
    const comprobanteId = parseInt(req.params.id);
    const { mozo_id } = req.body || {};

    console.log('Buscando alerta para comprobante ' + comprobanteId);
    console.log('Total alertas en state: ' + state.alertas.length);

    // 1. Obtener info del comprobante antes de marcarlo
    const comprobanteInfo = database.comprobantes.obtenerPorId(comprobanteId);
    if (!comprobanteInfo) {
      return res.status(404).json({ error: 'Comprobante no encontrado' });
    }

    // 2. Marcar comprobante como entregado en la BD
    const comprobanteActualizado = database.comprobantes.marcarEntregado(comprobanteId, mozo_id);
    console.log('✅ Comprobante ' + comprobanteId + ' marcado como entregado en BD');

    // 3. Buscar y marcar la alerta asociada como atendida
    console.log('🔍 Buscando alerta de comprobante en memoria...');
    console.log('   Total alertas en state:', state.alertas.length);
    console.log('   Buscando patrón: alerta-comprobante-' + comprobanteId + '-');

    // Mostrar todas las alertas de tipo comprobante_listo
    const alertasComprobante = state.alertas.filter(a => a.tipo === 'comprobante_listo');
    console.log('   Alertas tipo comprobante_listo:', alertasComprobante.map(a => ({ id: a.id, estado: a.estado })));

    const alertaComprobante = state.alertas.find(a => 
      a.tipo === 'comprobante_listo' && 
      a.id && a.id.indexOf('alerta-comprobante-' + comprobanteId + '-') === 0
    );

    console.log('Alerta encontrada:', alertaComprobante ? alertaComprobante.id : 'ninguna');

    if (alertaComprobante) {
      alertaComprobante.estado = 'atendida';
      alertaComprobante.atendida_en = new Date().toISOString();

      // ✅ CORREGIDO: Pasar solo los campos necesarios a actualizar
      database.alertas.actualizar(alertaComprobante.id, {
        estado: 'atendida',
        resuelta_en: new Date()
      });

      // Notificar por WebSocket general
      io.emit('alerta_atendida', { alerta_id: alertaComprobante.id });

      console.log('✅ Alerta ' + alertaComprobante.id + ' marcada como atendida en memoria y BD');
    } else {
      console.log('⚠️ No se encontró alerta en memoria para comprobante ' + comprobanteId);

      // ✅ NUEVO: Buscar y actualizar directamente en la BD aunque no esté en memoria
      const alertaEnBD = state.alertas.find(a => 
        a.id && a.id.includes('comprobante') && a.id.includes(comprobanteId.toString())
      );

      if (!alertaEnBD) {
        console.log('   Intentando buscar por patrón más flexible...');
        // Buscar en la BD directamente
        try {
          const db = database.db;
          const alertaBD = db.prepare(`
            SELECT * FROM alertas 
            WHERE tipo = 'comprobante_listo' 
            AND alerta_id LIKE '%comprobante-${comprobanteId}-%'
            AND estado NOT IN ('atendida', 'cancelada')
          `).get();

          if (alertaBD) {
            console.log('   Encontrada en BD:', alertaBD.alerta_id);
            database.alertas.actualizar(alertaBD.alerta_id, {
              estado: 'atendida',
              resuelta_en: new Date()
            });
            io.emit('alerta_atendida', { alerta_id: alertaBD.alerta_id });
            console.log('✅ Alerta actualizada directamente en BD');
          }
        } catch (e) {
          console.error('Error buscando alerta en BD:', e);
        }
      }
    }

    // 4. Notificar específicamente al cliente de esa mesa
    if (comprobanteInfo.mesa_id) {
      notificarCliente(comprobanteInfo.mesa_id, 'comprobante_entregado', {
        comprobante_id: comprobanteId,
        sesion_id: comprobanteInfo.sesion_id,
        mesa_id: comprobanteInfo.mesa_id,
        entregado_at: comprobanteActualizado.entregado_at
      });
      console.log('📤 Notificación comprobante_entregado enviada a mesa ' + comprobanteInfo.mesa_id);
    }

    console.log('Comprobante ' + comprobanteId + ' marcado como entregado');

    res.json({ success: true, mensaje: 'Comprobante entregado', comprobante: comprobanteActualizado });
  } catch (error) {
    console.error('Error al marcar comprobante entregado:', error);
    res.status(500).json({ error: 'Error al procesar' });
  }
});

// Anular comprobante (REQUIERE AUTORIZACIÓN PIN)
app.put('/api/comprobantes/:id/anular', (req, res) => {
  try {
    const { motivo, ejecutado_por } = req.body;
    const comprobanteId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'Motivo de anulación es requerido' });
    }

    const comprobante = database.comprobantes.obtenerPorId(comprobanteId);
    if (!comprobante) {
      return res.status(404).json({ error: 'Comprobante no encontrado' });
    }

    if (comprobante.estado === 'anulado') {
      return res.status(400).json({ error: 'Este comprobante ya está anulado' });
    }

    // Anular el comprobante
    const comprobanteAnulado = database.comprobantes.anular(comprobanteId, motivo);

    // Si es factura, generar nota de crédito
    let notaCredito = null;
    if (comprobante.tipo === 'factura') {
      notaCredito = database.notasCredito.crear({
        comprobante_id: comprobanteId,
        serie: 'NC01',
        motivo: motivo,
        monto: comprobante.monto_total,
        emitido_por: ejecutado_por || null
      });
      console.log(`📄 Nota de Crédito ${notaCredito.serie}-${notaCredito.numero} generada`);
    }

    // Registrar en historial
    database.historialComprobantes.registrar({
      comprobante_id: comprobanteId,
      tipo_operacion: 'ANULACION',
      monto_original: comprobante.monto_total,
      monto_nuevo: null,
      motivo: motivo,
      nota_credito_id: notaCredito?.id || null,
      nuevo_comprobante_id: null,
      ejecutado_por: ejecutado_por || null,
      autorizado_por: 'admin'
    });

    console.log(`❌ Comprobante #${comprobanteId} ANULADO - Motivo: ${motivo}`);

    // Emitir evento WebSocket para actualizar interfaces
    io.emit('comprobante_anulado', {
      comprobante_id: comprobanteId,
      motivo: motivo,
      nota_credito: notaCredito
    });

    res.json({ 
      comprobante: comprobanteAnulado, 
      nota_credito: notaCredito 
    });
  } catch (error) {
    console.error('Error al anular comprobante:', error);
    res.status(500).json({ error: 'Error al anular comprobante' });
  }
});

// Modificar monto de comprobante (REQUIERE AUTORIZACIÓN PIN)
app.put('/api/comprobantes/:id/modificar', (req, res) => {
  try {
    const { nuevo_monto, motivo, ejecutado_por } = req.body;
    const comprobanteId = parseInt(req.params.id);

    if (!motivo) {
      return res.status(400).json({ error: 'Motivo es requerido' });
    }

    if (nuevo_monto === undefined || nuevo_monto < 0) {
      return res.status(400).json({ error: 'Nuevo monto inválido' });
    }

    const comprobanteOriginal = database.comprobantes.obtenerPorId(comprobanteId);
    if (!comprobanteOriginal) {
      return res.status(404).json({ error: 'Comprobante no encontrado' });
    }

    if (comprobanteOriginal.estado === 'anulado') {
      return res.status(400).json({ error: 'No se puede modificar un comprobante anulado' });
    }

    if (nuevo_monto === comprobanteOriginal.monto_total) {
      return res.status(400).json({ error: 'El nuevo monto es igual al actual' });
    }

    // 1. Anular comprobante original
    database.comprobantes.anular(comprobanteId, `Modificación: ${motivo}`);

    // 2. Si es factura, generar nota de crédito
    let notaCredito = null;
    if (comprobanteOriginal.tipo === 'factura') {
      notaCredito = database.notasCredito.crear({
        comprobante_id: comprobanteId,
        serie: 'NC01',
        motivo: `Modificación de monto: ${motivo}`,
        monto: comprobanteOriginal.monto_total,
        emitido_por: ejecutado_por || null
      });
    }

    // 3. Crear nuevo comprobante con el monto modificado
    const serieNueva = comprobanteOriginal.serie;
    const numeroNuevo = database.comprobantes.obtenerSiguienteNumero(
      comprobanteOriginal.tipo, 
      serieNueva
    );

    const nuevoComprobante = database.comprobantes.crear({
      cobro_id: comprobanteOriginal.cobro_id,
      tipo: comprobanteOriginal.tipo,
      serie: serieNueva,
      numero: numeroNuevo,
      cliente_documento: comprobanteOriginal.cliente_documento,
      cliente_nombre: comprobanteOriginal.cliente_nombre,
      cliente_direccion: comprobanteOriginal.cliente_direccion,
      monto_total: nuevo_monto,
      emitido_por: ejecutado_por || null
    });

    // 4. Registrar en historial
    database.historialComprobantes.registrar({
      comprobante_id: comprobanteId,
      tipo_operacion: 'MODIFICACION',
      monto_original: comprobanteOriginal.monto_total,
      monto_nuevo: nuevo_monto,
      motivo: motivo,
      nota_credito_id: notaCredito?.id || null,
      nuevo_comprobante_id: nuevoComprobante.id,
      ejecutado_por: ejecutado_por || null,
      autorizado_por: 'admin'
    });

    console.log(`✏️ Comprobante #${comprobanteId} MODIFICADO - ${comprobanteOriginal.monto_total} → ${nuevo_monto}`);

    // Emitir evento WebSocket
    io.emit('comprobante_modificado', {
      comprobante_original_id: comprobanteId,
      nuevo_comprobante_id: nuevoComprobante.id,
      monto_anterior: comprobanteOriginal.monto_total,
      monto_nuevo: nuevo_monto,
      nota_credito: notaCredito
    });

    res.json({
      comprobante_original: database.comprobantes.obtenerPorId(comprobanteId),
      nuevo_comprobante: nuevoComprobante,
      nota_credito: notaCredito,
      diferencia: nuevo_monto - comprobanteOriginal.monto_total
    });
  } catch (error) {
    console.error('Error al modificar comprobante:', error);
    res.status(500).json({ error: 'Error al modificar comprobante' });
  }
});

// =======================================================
// ENDPOINTS DE SEGURIDAD (PIN ADMIN)
// =======================================================

// Verificar PIN de admin
app.post('/api/seguridad/verificar-pin', (req, res) => {
  try {
    const { pin } = req.body;

    if (!pin) {
      return res.status(400).json({ error: 'PIN es requerido' });
    }

    // Verificar si está bloqueado
    const estadoBloqueo = database.configuracionSeguridad.estaBloqueado();
    if (estadoBloqueo.bloqueado) {
      return res.status(423).json({ 
        error: 'Sistema bloqueado por intentos fallidos',
        bloqueado: true,
        segundos_restantes: estadoBloqueo.segundos_restantes
      });
    }

    // Verificar PIN
    const pinValido = database.configuracionSeguridad.verificarPin(pin);

    if (pinValido) {
      // Resetear intentos fallidos
      database.configuracionSeguridad.resetearIntentosFallidos();
      console.log('🔓 PIN verificado correctamente');
      return res.json({ valido: true });
    } else {
      // Incrementar intentos fallidos
      const intentos = database.configuracionSeguridad.incrementarIntentosFallidos();
      console.log(`⚠️ PIN incorrecto - Intento ${intentos}/3`);

      if (intentos >= 3) {
        // Bloquear por 15 minutos
        const bloqueadoHasta = database.configuracionSeguridad.bloquearSistema(15);
        console.log(`🔒 Sistema BLOQUEADO hasta ${bloqueadoHasta}`);

        // Emitir alerta al admin
        io.emit('sistema_bloqueado', {
          motivo: 'Demasiados intentos de PIN fallidos',
          bloqueado_hasta: bloqueadoHasta,
          intentos: intentos
        });

        return res.status(423).json({
          error: 'Demasiados intentos fallidos. Sistema bloqueado por 15 minutos.',
          bloqueado: true,
          segundos_restantes: 15 * 60
        });
      }

      return res.status(401).json({ 
        valido: false, 
        intentos_restantes: 3 - intentos,
        mensaje: `PIN incorrecto. ${3 - intentos} intento(s) restante(s).`
      });
    }
  } catch (error) {
    console.error('Error al verificar PIN:', error);
    res.status(500).json({ error: 'Error al verificar PIN' });
  }
});

// Verificar estado de bloqueo
app.get('/api/seguridad/estado-bloqueo', (req, res) => {
  try {
    const estado = database.configuracionSeguridad.estaBloqueado();
    res.json(estado);
  } catch (error) {
    console.error('Error al verificar estado de bloqueo:', error);
    res.status(500).json({ error: 'Error al verificar estado' });
  }
});

// Cambiar PIN de admin (requiere PIN actual)
app.put('/api/seguridad/cambiar-pin', (req, res) => {
  try {
    const { pin_actual, pin_nuevo } = req.body;

    if (!pin_actual || !pin_nuevo) {
      return res.status(400).json({ error: 'PIN actual y nuevo son requeridos' });
    }

    if (pin_nuevo.length !== 4 || !/^\d{4}$/.test(pin_nuevo)) {
      return res.status(400).json({ error: 'El nuevo PIN debe ser de 4 dígitos' });
    }

    // Verificar PIN actual
    if (!database.configuracionSeguridad.verificarPin(pin_actual)) {
      return res.status(401).json({ error: 'PIN actual incorrecto' });
    }

    // Cambiar PIN
    database.configuracionSeguridad.cambiarPinAdmin(pin_nuevo);
    console.log('🔐 PIN de administrador cambiado exitosamente');

    res.json({ mensaje: 'PIN cambiado exitosamente' });
  } catch (error) {
    console.error('Error al cambiar PIN:', error);
    res.status(500).json({ error: 'Error al cambiar PIN' });
  }
});

// Desbloquear sistema (solo con PIN correcto)
app.post('/api/seguridad/desbloquear', (req, res) => {
  try {
    const { pin } = req.body;

    if (!database.configuracionSeguridad.verificarPin(pin)) {
      return res.status(401).json({ error: 'PIN incorrecto' });
    }

    database.configuracionSeguridad.desbloquear();
    console.log('🔓 Sistema desbloqueado manualmente');

    io.emit('sistema_desbloqueado', {
      mensaje: 'Sistema desbloqueado por administrador'
    });

    res.json({ mensaje: 'Sistema desbloqueado' });
  } catch (error) {
    console.error('Error al desbloquear:', error);
    res.status(500).json({ error: 'Error al desbloquear' });
  }
});

// =======================================================
// ENDPOINTS DE HISTORIAL DE COMPROBANTES
// =======================================================

// Obtener historial de modificaciones/anulaciones
app.get('/api/historial-comprobantes', (req, res) => {
  try {
    const { limite, fecha_desde, fecha_hasta } = req.query;

    let historial;
    if (fecha_desde && fecha_hasta) {
      historial = database.historialComprobantes.obtenerPorFechas(fecha_desde, fecha_hasta);
    } else {
      historial = database.historialComprobantes.obtenerTodos(parseInt(limite) || 100);
    }

    res.json(historial);
  } catch (error) {
    console.error('Error al obtener historial:', error);
    res.status(500).json({ error: 'Error al obtener historial' });
  }
});

// Obtener notas de crédito
app.get('/api/notas-credito', (req, res) => {
  try {
    const { limite } = req.query;
    const notas = database.notasCredito.obtenerTodas(parseInt(limite) || 50);
    res.json(notas);
  } catch (error) {
    console.error('Error al obtener notas de crédito:', error);
    res.status(500).json({ error: 'Error al obtener notas de crédito' });
  }
});

// Obtener comprobantes emitidos (para historial en caja)
app.get('/api/comprobantes/emitidos', (req, res) => {
  try {
    const { limite } = req.query;
    const comprobantes = database.comprobantes.obtenerEmitidos(parseInt(limite) || 50);
    res.json(comprobantes);
  } catch (error) {
    console.error('Error al obtener comprobantes emitidos:', error);
    res.status(500).json({ error: 'Error al obtener comprobantes' });
  }
});

// Obtener resumen de cuenta de una sesión (para precuenta)
app.get('/api/sesiones/:sesion_id/resumen-cuenta', (req, res) => {
  try {
    const sesion_id = req.params.sesion_id;

    // Items pendientes de cobro
    const itemsPendientes = database.pedidoItems.obtenerPendientesCobro(sesion_id);

    // Calcular totales
    let totalPendiente = 0;
    let totalCortesias = 0;

    itemsPendientes.forEach(item => {
      if (item.es_cortesia === 1) {
        totalCortesias += item.cantidad * item.precio_unitario;
      } else {
        totalPendiente += item.cantidad * item.precio_unitario;
      }
    });

    // Cobros realizados
    const cobrosRealizados = database.cobros.obtenerTotalCobradoPorSesion(sesion_id);

    res.json({
      items_pendientes: itemsPendientes,
      total_pendiente: totalPendiente,
      total_cortesias: totalCortesias,
      total_cobrado: cobrosRealizados.total_cobrado,
      total_propinas: cobrosRealizados.total_propinas,
      total_consumo: totalPendiente + cobrosRealizados.total_cobrado + totalCortesias
    });
  } catch (error) {
    console.error('Error al obtener resumen de cuenta:', error);
    res.status(500).json({ error: 'Error al obtener resumen de cuenta' });
  }
});

// Obtener estadísticas de pedidos para un módulo
app.get('/api/pedidos/destino/:destino/stats', (req, res) => {
  try {
    const destino = req.params.destino;

    const pendientes = database.pedidos.obtenerPorDestino(destino, 'pendiente');
    const enPreparacion = database.pedidos.obtenerPorDestino(destino, 'en_preparacion');
    const listos = database.pedidos.obtenerPorDestino(destino, 'listo');

    res.json({
      pendientes: pendientes.length,
      en_preparacion: enPreparacion.length,
      listos: listos.length,
      total_activos: pendientes.length + enPreparacion.length + listos.length
    });
  } catch (error) {
    console.error('Error al obtener estadísticas:', error);
    res.status(500).json({ error: 'Error al obtener estadísticas' });
  }
});

// =====================================================
// ENDPOINTS DE BORRADORES
// =====================================================

// Guardar borrador
app.post('/api/borradores', (req, res) => {
  try {
    const { mesa_id, mozo_id, items } = req.body;

    if (!mesa_id) {
      return res.status(400).json({ error: 'mesa_id es obligatorio' });
    }
    if (!items || !Array.isArray(items)) {
      return res.status(400).json({ error: 'items debe ser un array' });
    }

    const borrador = database.pedidosBorrador.guardar(mesa_id, mozo_id || null, items);
    console.log(`📝 Borrador guardado para mesa ${mesa_id}`);

    res.json(borrador);
  } catch (error) {
    console.error('Error al guardar borrador:', error);
    res.status(500).json({ error: 'Error al guardar borrador' });
  }
});

// Obtener borrador por mesa
app.get('/api/borradores/mesa/:mesa_id', (req, res) => {
  try {
    const { mozo_id } = req.query;

    let borrador;
    if (mozo_id) {
      borrador = database.pedidosBorrador.obtener(req.params.mesa_id, parseInt(mozo_id));
    } else {
      borrador = database.pedidosBorrador.obtenerPorMesa(req.params.mesa_id);
    }

    if (!borrador) {
      return res.json(null);
    }

    res.json(borrador);
  } catch (error) {
    console.error('Error al obtener borrador:', error);
    res.status(500).json({ error: 'Error al obtener borrador' });
  }
});

// Eliminar borrador por ID
app.delete('/api/borradores/:id', (req, res) => {
  try {
    database.pedidosBorrador.eliminar(parseInt(req.params.id));
    res.json({ mensaje: 'Borrador eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar borrador:', error);
    res.status(500).json({ error: 'Error al eliminar borrador' });
  }
});

// Eliminar borrador por mesa
app.delete('/api/borradores/mesa/:mesa_id', (req, res) => {
  try {
    database.pedidosBorrador.eliminarPorMesa(req.params.mesa_id);
    res.json({ mensaje: 'Borrador eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar borrador:', error);
    res.status(500).json({ error: 'Error al eliminar borrador' });
  }
});

// =====================================================
// ENDPOINTS DE ENCUESTAS
// =====================================================

app.post("/api/encuestas", (req, res) => {
  try {
    const encuesta_id = uuidv4();
    const encuesta = database.encuestas.crear(
      encuesta_id,
      req.body.mesa_id,
      req.body.sesion_id || null,
      req.body.calificacion_atencion,
      req.body.calificacion_platos,
      req.body.comentarios || ''
    );

    // Notificar admins de nueva encuesta
    notificarAdmins('encuesta_recibida', encuesta);

    res.status(201).json(encuesta);
  } catch (error) {
    console.error('Error al crear encuesta:', error);
    res.status(500).json({ error: 'Error al guardar la encuesta' });
  }
});

app.get('/api/encuestas', (req, res) => {
  try {
    const encuestas = database.encuestas.obtenerTodas();
    res.json(encuestas);
  } catch (error) {
    console.error('Error al obtener encuestas:', error);
    res.status(500).json({ error: 'Error al obtener encuestas' });
  }
});

// =====================================================
// ENDPOINTS DE MÉTRICAS
// =====================================================

app.get("/api/metricas", (req, res) => {
  const totalAlertas = state.alertas.length;
  const alertasAtendidas = state.alertas.filter(a => a.estado === "atendida").length;
  const alertasPendientes = state.alertas.filter(a => a.estado === "pendiente").length;

  const tiemposRespuesta = state.alertas
    .filter(a => a.aceptada_en && a.creada_en)
    .map(a => (new Date(a.aceptada_en) - new Date(a.creada_en)) / 1000);

  const tiempoPromedioSeg = tiemposRespuesta.length > 0
    ? Math.round(tiemposRespuesta.reduce((a, b) => a + b) / tiemposRespuesta.length)
    : 0;

  const promediosEncuestas = database.encuestas.obtenerPromedios();
  const satisfaccionAtencion = promediosEncuestas.satisfaccion_atencion;
  const satisfaccionPlatos = promediosEncuestas.satisfaccion_platos;

  const mesasOcupadas = Array.from(indices.mesasPorId.values()).filter(m => m.estado === 'ocupada').length;

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const encuestasHoy = database.encuestas.contarHoy();

  const ahora = new Date();
  const alertasCriticas = state.alertas.filter(a => 
    (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada') &&
    (ahora - new Date(a.creada_en)) >= (10 * 60 * 1000)
  ).length;

  // ✅ MIGRADO A SQLite: Rotación de mesas
  // Obtener todas las sesiones (activas y cerradas) del día de hoy
  const todasSesiones = db.prepare(`
    SELECT * FROM sesiones 
    WHERE DATE(created_at) = DATE('now')
  `).all();

  const sesionesHoy = todasSesiones.length;

  const mesasActivasTotal = Array.from(indices.mesasPorId.values()).filter(m => m.activa).length;

  const rotacionMesas = mesasActivasTotal > 0 
    ? parseFloat((sesionesHoy / mesasActivasTotal).toFixed(1)) 
    : 0;

  // ✅ NUEVO: % Eficiencia
  const eficienciaAtencion = totalAlertas > 0 
    ? Math.round((alertasAtendidas / totalAlertas) * 100) 
    : 0;

  // ✅ CORREGIDO: Ingresos = suma de comprobantes emitidos hoy por caja
  const ingresosTotales = db.prepare(`
    SELECT COALESCE(SUM(monto_total), 0) as total 
    FROM comprobantes 
    WHERE DATE(emitido_at) = DATE('now')
      AND estado = 'emitido'
  `).get().total || 0;

  res.json({
    total_alertas: totalAlertas,
    alertas_atendidas: alertasAtendidas,
    alertas_pendientes: alertasPendientes,
    tiempo_promedio_respuesta_seg: tiempoPromedioSeg,
    satisfaccion_atencion: satisfaccionAtencion,
    satisfaccion_platos: satisfaccionPlatos,
    total_encuestas: promediosEncuestas.total_encuestas,
    mozos_activos: Array.from(indices.mozosPorId.values()).filter(m => m.activo === true).length,
    mesas_ocupadas: mesasOcupadas,
    encuestas_hoy: encuestasHoy,
    alertas_criticas: alertasCriticas,
    rotacion_mesas: rotacionMesas,
    eficiencia_atencion: eficienciaAtencion,
    ingresos_totales: ingresosTotales
  });
});

// =====================================================
// ENDPOINTS DE MÓDULOS
// =====================================================

app.post('/api/modulos', (req, res) => {
  let { tipo_modulo, nombre, icono, color } = req.body;

  try {
    // Obtener módulos existentes de SQLite
    const modulosExistentes = database.modulos.obtenerTodos();

    // ✅ Validación para módulos especiales
    if (tipo_modulo === 'caja') {
      const cajaExiste = modulosExistentes.find(m => m.tipo === 'caja');
      if (cajaExiste) {
        return res.status(400).json({ 
          error: 'Ya existe un módulo de Caja. Puedes activarlo o eliminarlo antes de crear uno nuevo.' 
        });
      }

      // Forzar valores predefinidos
      nombre = 'Caja';
      icono = '💵';
      color = '#10b981';
    } else if (tipo_modulo === 'anfitrion') {
      const anfitrionExiste = modulosExistentes.find(m => m.tipo === 'anfitrion');
      if (anfitrionExiste) {
        return res.status(400).json({ 
          error: 'Ya existe un módulo de Anfitrión. Puedes activarlo o eliminarlo antes de crear uno nuevo.' 
        });
      }

      // Forzar valores predefinidos
      nombre = 'Anfitrión';
      icono = '🎩';
      color = '#6366f1';
    } else {
      // Módulo personalizado: validar que tenga nombre
      if (!nombre) {
        return res.status(400).json({ error: 'El nombre es obligatorio' });
      }

      const moduloExistente = modulosExistentes.find(m => m.nombre.toLowerCase() === nombre.toLowerCase());
      if (moduloExistente) {
        return res.status(400).json({ error: 'Ya existe un módulo con ese nombre' });
      }
    }

    // Crear módulo en SQLite
    const modulo_id = tipo_modulo || `modulo-${Date.now()}`;
    const modulo = database.modulos.crear(
      modulo_id,
      nombre,
      icono || '📦',
      tipo_modulo || 'personalizado',
      color || '#667eea',
      0, // orden
      '' // descripcion
    );

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('modulo_creado', modulo);

    res.status(201).json(modulo);
  } catch (error) {
    console.error('Error al crear módulo:', error);
    res.status(500).json({ error: 'Error al crear módulo' });
  }
});

app.get('/api/modulos', (req, res) => {
  try {
    const modulos = database.modulos.obtenerTodos();
    res.json(modulos);
  } catch (error) {
    console.error('Error al obtener módulos:', error);
    res.status(500).json({ error: 'Error al obtener módulos' });
  }
});

app.get('/api/modulos/:id', (req, res) => {
  try {
    const modulo = database.modulos.obtenerPorId(req.params.id);
    if (!modulo) return res.status(404).json({ error: 'Módulo no encontrado' });
    res.json(modulo);
  } catch (error) {
    console.error('Error al obtener módulo:', error);
    res.status(500).json({ error: 'Error al obtener módulo' });
  }
});

app.put('/api/modulos/:id', (req, res) => {
  try {
    const modulo_id = req.params.id;
    const moduloActual = database.modulos.obtenerPorId(modulo_id);

    if (!moduloActual) {
      return res.status(404).json({ error: 'Módulo no encontrado' });
    }

    const { nombre, icono, color, activo } = req.body;

    // Actualizar en SQLite
    const datosActualizar = {};
    if (nombre !== undefined) datosActualizar.nombre = nombre;
    if (icono !== undefined) datosActualizar.icono = icono;
    if (color !== undefined) datosActualizar.color = color;
    if (activo !== undefined) datosActualizar.activo = activo; // ✅ Ya no necesitamos conversión

    const moduloActualizado = database.modulos.actualizar(modulo_id, datosActualizar);

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('modulo_actualizado', moduloActualizado);

    res.json(moduloActualizado);
  } catch (error) {
    console.error('Error al actualizar módulo:', error);
    res.status(500).json({ error: 'Error al actualizar módulo', detalle: error.message });
  }
});

app.delete('/api/modulos/:id', (req, res) => {
  try {
    const modulo_id = req.params.id;
    const moduloActual = database.modulos.obtenerPorId(modulo_id);

    if (!moduloActual) {
      return res.status(404).json({ error: 'Módulo no encontrado' });
    }

    // Eliminar de SQLite
    database.modulos.eliminar(modulo_id);

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('modulo_eliminado', { id: modulo_id });

    res.json({ mensaje: 'Módulo eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar módulo:', error);
    res.status(500).json({ error: 'Error al eliminar módulo' });
  }
});

// =====================================================
// ENDPOINTS ADICIONALES DE MÓDULOS (activar/desactivar)
// =====================================================

app.post('/api/modulos/:id/activar', (req, res) => {
  try {
    const modulo_id = req.params.id;

    console.log('✅ POST /api/modulos/:id/activar');
    console.log('   modulo_id:', modulo_id);

    const moduloActual = database.modulos.obtenerPorId(modulo_id);

    if (!moduloActual) {
      return res.status(404).json({ error: 'Módulo no encontrado' });
    }

    // Activar módulo
    const moduloActualizado = database.modulos.actualizar(modulo_id, { activo: true });

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('modulo_actualizado', moduloActualizado);

    res.json(moduloActualizado);
  } catch (error) {
    console.error('Error al activar módulo:', error);
    res.status(500).json({ error: 'Error al activar módulo', detalle: error.message });
  }
});

app.post('/api/modulos/:id/desactivar', (req, res) => {
  try {
    const modulo_id = req.params.id;

    console.log('🔴 POST /api/modulos/:id/desactivar');
    console.log('   modulo_id:', modulo_id);

    const moduloActual = database.modulos.obtenerPorId(modulo_id);

    if (!moduloActual) {
      return res.status(404).json({ error: 'Módulo no encontrado' });
    }

    // Desactivar módulo
    const moduloActualizado = database.modulos.actualizar(modulo_id, { activo: false });

    // Reconstruir índices
    reconstruirIndices();

    notificarAdmins('modulo_actualizado', moduloActualizado);

    res.json(moduloActualizado);
  } catch (error) {
    console.error('Error al desactivar módulo:', error);
    res.status(500).json({ error: 'Error al desactivar módulo', detalle: error.message });
  }
});

app.post('/api/modulos/:id/alerta-lista', (req, res) => {
  const { mesa_id } = req.body;

  const modulo = database.modulos.obtenerPorId(req.params.id);
  if (!modulo) return res.status(404).json({ error: 'Módulo no encontrado' });

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  // ✅ MIGRADO A SQLite: Buscar sesión pero permitir continuar sin ella
  const sesion = database.sesiones.obtenerActivaPorMesa(mesa_id);
  const sesion_id = sesion ? sesion.sesion_id : null;

  const alerta = {
    id: uuidv4(),
    mesa_id,
    sesion_id: sesion_id,  // ✅ Puede ser null
    tipo: 'modulo_listo',
    modulo_id: modulo.id,
    modulo_nombre: modulo.nombre,
    modulo_icono: modulo.icono,
    modulo_color: modulo.color,
    prioridad: 'normal',
    estado: 'pendiente',
    creada_en: new Date(),
    aceptada_en: null,
    resuelta_en: null,
    mozo_asignado: null
  };

  // ✅ Agregar a memoria primero
  state.alertas.push(alerta);

  const mozo = asignarMozoAAlerta(alerta, mesa_id, mesa.zona_id);

  // ✅ AHORA guardar en SQLite con el mozo ya asignado
  database.alertas.crear(alerta);

  if (mozo) {
    notificarMozo(mozo.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

    // ✅ CAMBIO: Solo notificar cliente si hay sesión activa
    if (sesion_id) {
      notificarCliente(mesa_id, 'alerta_creada', enrichAlertaConMozo(alerta));
    }

    notificarAdmins('alerta_creada', enrichAlertaConMozo(alerta));

    const zona = indices.zonasPorId.get(mesa.zona_id);
    if (zona && zona.modo === 'asignacion_automatica') {
      notificarAdmins('mesas_actualizadas', {
        zona_id: zona.id
      });
    }

    console.log(`✅ Alerta de ${modulo.nombre} creada para Mesa ${mesa.numero} → ${mozo.nombre}${!sesion_id ? ' (sin sesión activa)' : ''}`);
  } else {
    console.log(`⚠️ Alerta de ${modulo.nombre} creada para Mesa ${mesa.numero} pero no hay mozos disponibles`);
  }

  res.status(201).json(enrichAlertaConMozo(alerta));
});

// =====================================================
// ENDPOINT DE CAJA
// =====================================================

app.post('/api/caja/solicitar-cuenta', (req, res) => {
  const { mesa_id, monto_cuenta } = req.body;

  if (!mesa_id || !monto_cuenta) {
    return res.status(400).json({ error: 'Faltan datos obligatorios' });
  }

  if (monto_cuenta <= 0) {
    return res.status(400).json({ error: 'El monto debe ser mayor a 0' });
  }

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  // ✅ MIGRADO A SQLite
  const sesion = database.sesiones.obtenerActivaPorMesa(mesa_id);
  if (!sesion) {
    return res.status(400).json({ error: 'No hay sesión activa en esta mesa' });
  }

  // Guardar monto en la sesión (SQLite)
  db.prepare(`
    UPDATE sesiones 
    SET monto_cuenta = ?
    WHERE sesion_id = ?
  `).run(parseFloat(monto_cuenta), sesion.sesion_id);

  // Crear alerta tipo "cuenta"
  const alerta = {
    id: uuidv4(),
    mesa_id,
    sesion_id: sesion.sesion_id,
    tipo: 'cuenta',
    monto: parseFloat(monto_cuenta),
    prioridad: 'normal',
    estado: 'pendiente',
    creada_en: new Date(),
    aceptada_en: null,
    resuelta_en: null,
    mozo_asignado: null
  };

  // ✅ Agregar a memoria primero
  state.alertas.push(alerta);

  const mozo = asignarMozoAAlerta(alerta, mesa_id, mesa.zona_id);

  // ✅ AHORA guardar en SQLite con el mozo ya asignado
  database.alertas.crear(alerta);

  if (mozo) {
    // Notificar mozo
    notificarMozo(mozo.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

    // Notificar cliente
    notificarCliente(mesa_id, 'alerta_creada', enrichAlertaConMozo(alerta));

    // Notificar admins
    notificarAdmins('alerta_creada', enrichAlertaConMozo(alerta));

    console.log(`💰 Cuenta solicitada: Mesa ${mesa.numero} - $${monto_cuenta} → ${mozo.nombre}`);
  } else {
    console.log(`⚠️ Cuenta solicitada: Mesa ${mesa.numero} - $${monto_cuenta} pero no hay mozos disponibles`);
  }

  res.status(201).json({
    alerta: enrichAlertaConMozo(alerta),
    sesion: {
      id: sesion.sesion_id,
      sesion_id: sesion.sesion_id,
      monto_cuenta: parseFloat(monto_cuenta),
      cuenta_solicitada_en: new Date()
    }
  });
});

// ✅ NUEVO: Solicitar cuenta sin sesión (cliente presencial)
app.post('/api/caja/solicitar-cuenta-sin-sesion', (req, res) => {
  const { mesa_id, monto_cuenta } = req.body;

  if (!mesa_id || !monto_cuenta) {
    return res.status(400).json({ error: 'Faltan datos obligatorios' });
  }

  if (monto_cuenta <= 0) {
    return res.status(400).json({ error: 'El monto debe ser mayor a 0' });
  }

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  if (!mesa.activa) {
    return res.status(400).json({ error: 'La mesa no está activa' });
  }

  // Crear alerta de cuenta SIN sesión
  const alerta = {
    id: uuidv4(),
    mesa_id,
    sesion_id: null, // ← Sin sesión
    tipo: 'cuenta',
    monto: parseFloat(monto_cuenta),
    prioridad: 'normal',
    estado: 'pendiente',
    creada_en: new Date(),
    aceptada_en: null,
    resuelta_en: null,
    mozo_asignado: null, // ← Se asignará automáticamente
    cliente_presencial: true // ← Marcar que es cliente presencial
  };

  // ✅ Agregar a memoria primero
  state.alertas.push(alerta);

  // ✅ USAR LA FUNCIÓN EXISTENTE para asignar mozo inteligentemente
  const mozo = asignarMozoAAlerta(alerta, mesa_id, mesa.zona_id);

  // ✅ AHORA guardar en SQLite con el mozo ya asignado (si se asignó)
  if (mozo) {
    database.alertas.crear(alerta);
  }

  if (!mozo) {
    // Si no hay mozos disponibles, eliminar la alerta
    const index = state.alertas.findIndex(a => a.id === alerta.id);
    if (index !== -1) state.alertas.splice(index, 1);

    return res.status(400).json({ 
      error: 'No hay mozos disponibles en este momento',
      sugerencia: 'Por favor, active mozos o intente más tarde'
    });
  }

  // Notificar mozo
  notificarMozo(mozo.id, 'nueva_alerta', enrichAlertaConMozo(alerta));

  // Notificar admins
  notificarAdmins('alerta_creada', enrichAlertaConMozo(alerta));

  console.log(`💰 Cuenta sin sesión: Mesa ${mesa.numero} - $${monto_cuenta} → ${mozo.nombre} (cliente presencial)`);

  res.status(201).json({
    alerta: enrichAlertaConMozo(alerta),
    mozo_asignado: mozo.nombre,
    mensaje: 'Cuenta registrada y mozo notificado'
  });
});

// =====================================================
// ENDPOINTS DE ANFITRIÓN
// =====================================================

app.post('/api/anfitrion/iniciar-sesion', (req, res) => {
  const { mesa_id } = req.body;

  if (!mesa_id) {
    return res.status(400).json({ error: 'Falta el ID de la mesa' });
  }

  const mesa = indices.mesasPorId.get(mesa_id);
  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });

  if (!mesa.activa) {
    return res.status(400).json({ error: 'La mesa no está activa' });
  }

  // ✅ MIGRADO A SQLite: Verificar si hay sesión anterior
  const sesionAnterior = database.sesiones.obtenerActivaPorMesa(mesa_id);

  if (sesionAnterior) {
    // Cerrar sesión anterior SIN crear alerta de limpieza
    database.sesiones.cerrar(sesionAnterior.sesion_id);

    // Cancelar alertas de la sesión anterior
    const alertasAntiguas = state.alertas.filter(a => 
      a.sesion_id === sesionAnterior.sesion_id && 
      a.estado !== 'atendida'
    );

    alertasAntiguas.forEach(a => {
      const estabaActiva = (a.estado === 'en_atencion' || a.estado === 'aceptada');
      a.estado = 'cancelada';

      if (estabaActiva && a.mozo_asignado) {
        const mozo = indices.mozosPorId.get(a.mozo_asignado);
        if (mozo) {
          mozo.alertas_activas = Math.max(0, mozo.alertas_activas - 1);
          // Persistir en SQLite
          database.mozos.actualizar(mozo.id, { alertas_activas: mozo.alertas_activas });
        }
      }

      if (a.mozo_asignado) {
        notificarMozo(a.mozo_asignado, 'alerta_cancelada', { alerta_id: a.id });
      }
    });

    console.log(`🎩 Sesión anterior cerrada (Anfitrión): Mesa ${mesa.numero}`);
  }

  // ✅ MIGRADO A SQLite: Crear nueva sesión de anfitrión
  const sesion_id = uuidv4();
  const sesion = database.sesiones.crear(sesion_id, mesa_id, "Anfitrión");

  // Marcar como sesión de anfitrión
  database.sesiones.actualizarCreadaPor(sesion_id, "anfitrion");

  // Agregar campos para compatibilidad
  sesion.id = sesion.sesion_id;
  sesion.comensales_incorporados = [];
  sesion.estado = "activa";
  sesion.creada_en = new Date();
  sesion.cerrada_en = null;
  sesion.creada_por = "anfitrion";

  // Actualizar estado de mesa
    mesa.estado = "ocupada";
    database.mesas.actualizar(mesa_id, { estado: "ocupada" });
    reconstruirIndices();

    // Formatear respuesta (ANTES de usar)
    const sesionFormateada = formatearSesion(sesion);
    sesionFormateada.estado = 'activa';
    sesionFormateada.creada_en = sesion.created_at || new Date();
    sesionFormateada.cerrada_en = null;
    sesionFormateada.creada_por = 'anfitrion';

    // Notificar admins y módulos (DESPUÉS de declarar sesionFormateada)
    notificarAdmins('sesion_creada', sesionFormateada);
    notificarTodos('mesas_actualizadas', {});

    console.log(`🎩 Sesión iniciada por Anfitrión: Mesa ${mesa.numero}`);

    res.status(201).json(sesionFormateada);
  });

// =====================================================
// ENDPOINTS DE PRECUENTA (CLIENTE)
// =====================================================

// Obtener precuenta de una sesion
app.get('/api/cliente/precuenta/:sesion_id', (req, res) => {
  const { sesion_id } = req.params;

  if (!sesion_id) {
    return res.status(400).json({ error: 'Falta el ID de sesion' });
  }

  try {
    // Verificar que la sesion existe y esta activa
    const sesion = database.sesiones.obtenerPorId(sesion_id);
    if (!sesion) {
      return res.status(404).json({ error: 'Sesion no encontrada' });
    }

    // Obtener precuenta
    const precuenta = database.pedidos.obtenerPrecuenta(sesion_id);

    // Agregar info de la mesa
    const mesa = database.mesas.obtenerPorId(sesion.mesa_id);

    // Buscar alerta de cuenta pendiente o en atencion
    const alertaCuenta = state.alertas.find(a => 
      a.sesion_id === sesion_id && 
      (a.tipo === 'cuenta' || a.tipo === 'pedir_cuenta') &&
      (a.estado === 'pendiente' || a.estado === 'en_atencion' || a.estado === 'aceptada')
    );

    // Determinar estado del proceso de pago
    let estadoPago = 'sin_solicitar';

    // Primero verificar si hay cobros previos
    let ultimoCobroCompletado = false;
    if (precuenta.cobros && precuenta.cobros.length > 0) {
      const ultimoCobro = precuenta.cobros[precuenta.cobros.length - 1];
      if (ultimoCobro.comprobante_id) {
        estadoPago = 'comprobante_listo';
        ultimoCobroCompletado = true;
      } else if (ultimoCobro.cobro_estado === 'pendiente_comprobante') {
        estadoPago = 'comprobante_en_preparacion';
      }
    }

    // Si hay una alerta de cuenta ACTIVA, esta tiene prioridad
    // (significa que el cliente pidió cuenta nuevamente, probablemente para pagar el resto)
    if (alertaCuenta) {
      if (alertaCuenta.estado === 'aceptada') {
        estadoPago = 'mozo_procesando';
      } else {
        estadoPago = 'cuenta_solicitada';
      }
    }

    res.json({
      ...precuenta,
      mesa_numero: mesa ? mesa.numero : null,
      mesa_id: sesion.mesa_id,
      sesion_id: sesion_id,
      sesion_estado: sesion.estado,
      estadoPago,
      alertaCuenta: alertaCuenta ? {
        id: alertaCuenta.id,
        estado: alertaCuenta.estado,
        creada_en: alertaCuenta.creada_en
      } : null
    });

  } catch (error) {
    console.error('Error al obtener precuenta:', error);
    res.status(500).json({ error: 'Error al obtener precuenta' });
  }
});

// =====================================================
// INICIAR SERVIDOR
// =====================================================

const PORT = process.env.PORT || 5000;

// ✅ PASO 1: Inicializar base de datos
database.initDatabase();
console.log('✅ Base de datos SQLite inicializada');

// ✅ PASO 2: Reconstruir índices (ANTES de cargar alertas)
reconstruirIndices();
console.log('✅ Índices reconstruidos');
console.log(`   Mozos en índice: ${indices.mozosPorId.size}`);
console.log(`   Mesas en índice: ${indices.mesasPorId.size}`);

// ✅ PASO 3: Cargar alertas (DESPUÉS de tener los índices listos)
try {
  const alertasActivas = database.alertas.obtenerActivas();
  state.alertas = alertasActivas;

  // ✅ TEST: Verificar enriquecimiento
  if (alertasActivas.length > 0) {
    console.log(`\n🧪 TEST DE ENRIQUECIMIENTO:`);
    const primeraAlerta = alertasActivas[0];

    console.log(`\n1️⃣ Alerta ORIGINAL desde SQLite:`);
    console.log(`   ID: ${primeraAlerta.id}`);
    console.log(`   Mesa ID: ${primeraAlerta.mesa_id}`);
    console.log(`   Mesa número: ${primeraAlerta.mesa_numero}`);
    console.log(`   Mozo asignado: ${primeraAlerta.mozo_asignado}`);
    console.log(`   Estado: ${primeraAlerta.estado}`);
    console.log(`   Tipo fecha creada_en: ${typeof primeraAlerta.creada_en}`);
    console.log(`   Fecha creada_en: ${primeraAlerta.creada_en}`);

    console.log(`\n2️⃣ Buscando mozo en índice:`);
    console.log(`   ¿Mozo existe en índice? ${indices.mozosPorId.has(primeraAlerta.mozo_asignado)}`);
    const mozoEncontrado = indices.mozosPorId.get(primeraAlerta.mozo_asignado);
    if (mozoEncontrado) {
      console.log(`   Mozo encontrado: ${mozoEncontrado.nombre}`);
      console.log(`   Zona del mozo: ${mozoEncontrado.zona_id}`);
    } else {
      console.log(`   ❌ MOZO NO ENCONTRADO`);
      console.log(`   Mozos disponibles en índice:`);
      Array.from(indices.mozosPorId.entries()).forEach(([id, mozo]) => {
        console.log(`      - ${id}: ${mozo.nombre}`);
      });
    }

    console.log(`\n3️⃣ Enriqueciendo alerta con enrichAlertaConMozo():`);
    const alertaEnriquecida = enrichAlertaConMozo(primeraAlerta);
    console.log(`   ID: ${alertaEnriquecida.id}`);
    console.log(`   Mesa número: ${alertaEnriquecida.mesa_numero}`);
    console.log(`   Mozo asignado: ${alertaEnriquecida.mozo_asignado}`);
    console.log(`   Mozo nombre: ${alertaEnriquecida.mozo_nombre}`);
    console.log(`   Mozo zona: ${alertaEnriquecida.mozo_zona_id}`);

    if (!alertaEnriquecida.mozo_nombre) {
      console.log(`\n   ❌ ERROR: mozo_nombre es NULL después de enriquecer`);
    } else {
      console.log(`\n   ✅ Alerta enriquecida correctamente`);
    }
  }

  console.log(`\n✅ ${alertasActivas.length} alertas activas cargadas desde SQLite`);

  // ✅ DEBUG: Mostrar detalles de las alertas cargadas
  if (alertasActivas.length > 0) {
    console.log(`\n📋 ALERTAS CARGADAS:`);
    alertasActivas.forEach((a, i) => {
      console.log(`   ${i + 1}. ID: ${a.id}`);
      console.log(`      Mesa: ${a.mesa_id} (número: ${a.mesa_numero || 'N/A'})`);
      console.log(`      Tipo: ${a.tipo}`);
      console.log(`      Estado: ${a.estado}`);
      console.log(`      Mozo asignado: ${a.mozo_asignado || 'sin asignar'}`);

      // ✅ Verificar si el mozo existe en el índice
      if (a.mozo_asignado) {
        const mozoEnIndice = indices.mozosPorId.get(a.mozo_asignado);
        console.log(`      Mozo en índice: ${mozoEnIndice ? `✅ ${mozoEnIndice.nombre}` : '❌ NO ENCONTRADO'}`);
      }
      console.log('');
    });
  }

  // ✅ Notificar a mozos conectados (cuando se conecten)
  if (alertasActivas.length > 0) {
    setTimeout(() => {
      const alertasPorMozo = {};
      alertasActivas.forEach(alerta => {
        if (alerta.mozo_asignado) {
          if (!alertasPorMozo[alerta.mozo_asignado]) {
            alertasPorMozo[alerta.mozo_asignado] = [];
          }
          alertasPorMozo[alerta.mozo_asignado].push(alerta);
        }
      });

      console.log(`📢 ${Object.keys(alertasPorMozo).length} mozos tienen alertas pendientes`);
    }, 1000);
  }
} catch (error) {
  console.error('⚠️ Error al cargar alertas:', error);
  state.alertas = [];
}

// ✅ PASO 4: Iniciar servidor
server.listen(PORT, () => {
  console.log(`\n🚀 Servidor corriendo en puerto ${PORT}`);
  console.log(`📡 WebSocket habilitado en ws://localhost:${PORT}`);
});