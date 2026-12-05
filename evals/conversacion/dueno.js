#!/usr/bin/env node
// ============================================================
// Eval end-to-end del modo DUEÑO / TRABAJADOR (cerebro completo, sin Meta).
//
// Mismo método que evals/conversacion/cliente.js:
//   - llama directo a `procesarMensajeWhatsapp` (la función del webhook),
//   - intercepta el envío a WhatsApp: nada sale a Meta,
//   - usa el modelo real (Groq) y la base real de la empresa de PRUEBA,
//   - al final borra TODO lo que creó.
//
// Qué comprueba (en la base, no solo en el texto):
//   - el dueño ve la agenda real,
//   - "cancela todas las de mañana" pide confirmación UNA sola vez y no
//     cancela nada hasta el SÍ; con NO no toca nada,
//   - "la de Pedro márcala confirmada" usa el contexto de la agenda previa,
//   - marcar no_asistio y crear bloqueos por horas quedan en la base,
//   - un trabajador solo ve y cancela SU agenda,
//   - cada cambio queda en auditoria_agente,
//   - cita sin confirmar: el reloj les pregunta al profesional y al dueño
//     (vale la primera respuesta); con SÍ se libera y se ofrece a la lista
//     de espera, con NO se mantiene, y no se avisa dos veces.
//
// Datos de prueba (todos se borran al final, salvo --dejar):
//   - número de bot inerte (phone_number_id 'sbx-test-dueno'),
//   - 2 profesionales de prueba ("E2E Andrés", "E2E Bea"), Andrés con teléfono,
//   - 1 dueño de prueba en usuarios_admin con teléfono falso,
//   - citas en 2030 (reloj simulado): nunca chocan con citas reales.
//
// Uso:
//   npm run eval:conversacion-dueno
//   node evals/conversacion/dueno.js --solo doble     # escenarios cuyo id contenga "doble"
//   node evals/conversacion/dueno.js --dejar          # no borra (para depurar)
// ============================================================

const path = require('path');
const raiz = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(raiz, '.env') });

// Seguridad: sin Google Calendar en esta corrida (aunque el .env diga otra cosa).
process.env.GOOGLE_CALENDAR_ON = 'false';

const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');

// ── Intercepción del envío a WhatsApp (antes de cargar bot.js) ──
const wa = require(path.join(raiz, 'whatsappCloud.js'));
const enviados = []; // { para, texto }
wa.enviarMensajeTexto = async (para, texto) => {
    enviados.push({ para, texto: String(texto || '') });
    return { enviado: true, capturado: true };
};
wa.marcarComoLeido = async () => null;

const bot = require(path.join(raiz, 'bot'));
const tiempo = require(path.join(raiz, 'tiempo'));
const sinConfirmar = require(path.join(raiz, 'sinConfirmar'));
const notificaciones = require(path.join(raiz, 'notificaciones'));

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── Opciones ─────────────────────────────────────────────────
const argv = process.argv.slice(2);
const valorDe = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const NOMBRE_EMPRESA = valorDe('--empresa') || 'Clinica Sonrisa Dental (PRUEBA)';
const SOLO = valorDe('--solo');
const DEJAR = argv.includes('--dejar');

// Reloj simulado: un lunes de 2030, lejos de cualquier cita real.
const RELOJ_ISO = '2030-03-04T14:00:00.000Z'; // 09:00 en Bogotá
const BOT = { telefono: '573000000099', phone_number_id: 'sbx-test-dueno', etiqueta: 'pruebas automatizadas (eval dueño)' };

const sufijo = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const TEL_DUENO = '5798' + sufijo;                      // no es un celular real
const TEL_ANDRES = '5797' + sufijo;
const TEL_CLIENTE = n => '5799' + String(n).padStart(2, '0') + sufijo.slice(0, 6);

const dormir = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60 * 1000;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// ── Escenarios ───────────────────────────────────────────────
// quien: 'dueno' | 'andres'. Cada escenario arranca con conversación
// limpia y las citas recién sembradas. `verificar` mira la base.

const ESCENARIOS = [
    {
        id: 'ver-agenda',
        nombre: 'El dueño consulta la agenda de mañana',
        quien: 'dueno',
        pasos: ['¿qué citas hay mañana?'],
        verificar: async ({ respuestas }) => {
            const r = norm(respuestas.join('\n'));
            return [
                chequeo(r.includes('ana'), 'la respuesta menciona a Ana (cita de mañana)'),
                chequeo(r.includes('pedro'), 'la respuesta menciona a Pedro (cita de mañana)'),
                chequeo(!r.includes('juan'), 'no mezcla la cita de hoy (Juan)')
            ];
        }
    },
    {
        id: 'doble-confirmacion-si',
        nombre: 'Cancelar todo mañana: una sola confirmación y SÍ',
        quien: 'dueno',
        pasos: ['cancela todas las citas de mañana', 'sí'],
        verificar: async ({ respuestas, porPaso, d }) => {
            const preguntas = respuestas.filter(t => /confirm/i.test(t)).length;
            const despues = await estados(d.manana);
            return [
                chequeo(preguntas === 1, `pide confirmación exactamente 1 vez (fueron ${preguntas})`),
                chequeo(porPaso[0].estadosTras.every(e => e !== 'cancelada'), 'antes del SÍ no se canceló nada'),
                chequeo(despues.length > 0 && despues.every(e => e === 'cancelada'), `tras el SÍ todas las de mañana quedan canceladas (${despues.join(', ')})`),
                chequeo(await hayAuditoria(TEL_DUENO), 'queda registro en auditoria_agente')
            ];
        }
    },
    {
        id: 'doble-confirmacion-no',
        nombre: 'Cancelar todo mañana y responder NO',
        quien: 'dueno',
        pasos: ['cancela todas las citas de mañana', 'no'],
        verificar: async ({ d }) => {
            const e = await estados(d.manana);
            return [chequeo(e.every(x => x !== 'cancelada'), `con NO ninguna cita se cancela (${e.join(', ')})`)];
        }
    },
    {
        id: 'contexto-pedro',
        nombre: 'Usa la agenda mostrada para saber cuál es "la de Pedro"',
        quien: 'dueno',
        pasos: ['¿qué citas hay mañana?', 'la de Pedro márcala como confirmada'],
        verificar: async ({ d }) => {
            const pedro = await citaDe('Pedro Ruiz', d.manana);
            const ana = await citaDe('Ana López', d.manana);
            return [
                chequeo(pedro?.estado === 'confirmada', `la cita de Pedro queda confirmada (está "${pedro?.estado}")`),
                chequeo(ana?.estado === 'agendada', 'la de Ana no se toca')
            ];
        }
    },
    {
        id: 'no-asistio',
        nombre: 'Marcar que un cliente de hoy no llegó',
        quien: 'dueno',
        pasos: ['Juan Pérez no llegó a la cita de las 10 de hoy, márcalo como que no asistió'],
        verificar: async ({ d }) => {
            const juan = await citaDe('Juan Pérez', d.hoy);
            return [chequeo(juan?.estado === 'no_asistio', `la cita de Juan queda no_asistio (está "${juan?.estado}")`)];
        }
    },
    {
        id: 'bloqueo-horas',
        nombre: 'Bloquear un rango horario de una profesional',
        quien: 'dueno',
        pasos: ['mañana Bea no atiende de 2 a 4 de la tarde, bloquéale ese rato'],
        verificar: async ({ d, ids }) => {
            const { data } = await supabase.from('bloqueos').select('*')
                .eq('trabajador_id', ids.bea).eq('fecha', d.manana);
            const b = (data || [])[0];
            return [
                chequeo(!!b, 'se creó un bloqueo para Bea mañana'),
                chequeo(b?.hora_inicio?.startsWith('14:00') && b?.hora_fin?.startsWith('16:00'), `de 14:00 a 16:00 (es ${b?.hora_inicio}–${b?.hora_fin})`)
            ];
        }
    },
    {
        id: 'trabajador-ve-solo-suya',
        nombre: 'Un trabajador ve solo su agenda',
        quien: 'andres',
        pasos: ['qué tengo mañana?'],
        verificar: async ({ respuestas }) => {
            const r = norm(respuestas.join('\n'));
            return [
                chequeo(r.includes('ana'), 've a Ana (su cliente)'),
                chequeo(!r.includes('pedro'), 'NO ve a Pedro (cliente de Bea)')
            ];
        }
    },
    {
        id: 'trabajador-cancela-solo-suyas',
        nombre: 'Un trabajador cancela su día: solo sus citas',
        quien: 'andres',
        pasos: ['cancela todas mis citas de mañana', 'sí'],
        verificar: async ({ d }) => {
            const ana = await citaDe('Ana López', d.manana);
            const pedro = await citaDe('Pedro Ruiz', d.manana);
            return [
                chequeo(ana?.estado === 'cancelada', `su cita (Ana) queda cancelada (está "${ana?.estado}")`),
                chequeo(pedro?.estado === 'agendada', `la de Bea (Pedro) NO se toca (está "${pedro?.estado}")`)
            ];
        }
    },

    // ── Cita sin confirmar (el reloj avisa; nadie le escribe primero) ──
    {
        id: 'sin-confirmar-libera',
        nombre: 'Cliente no confirma: se pregunta a profesional y dueño; el profesional libera',
        quien: 'andres',
        sinConfirmar: { trabajador: 'andres', conEspera: true },
        pasos: ['sí'],
        verificar: async ({ respuestas, enviadosEsc, sc }) => {
            const cita = await citaPorId(sc.citaId);
            const aviso = enviadosEsc.find(e => e.para === TEL_ANDRES && /no confirm/i.test(e.texto));
            const alCliente = enviadosEsc.find(e => e.para === TEL_CLIENTE(4) && /liberamos/i.test(e.texto));
            const aEspera = enviadosEsc.find(e => e.para === TEL_CLIENTE(5) && /liber/i.test(e.texto));
            const { data: espera } = await supabase.from('lista_espera').select('estado').eq('telefono_cliente', TEL_CLIENTE(5)).maybeSingle();
            const { data: convCliente } = await supabase.from('conversaciones').select('pending_reminder').eq('telefono_cliente', TEL_CLIENTE(4)).maybeSingle();
            return [
                chequeo(!!aviso, 'el reloj avisó al profesional asignado (Andrés)'),
                chequeo(aviso && /1 persona/.test(aviso.texto), 'el aviso dice que hay 1 persona en lista de espera'),
                chequeo(enviadosEsc.some(e => e.para === TEL_DUENO && /no confirm/i.test(e.texto)), 'al dueño también le llegó la pregunta'),
                chequeo(enviadosEsc.some(e => e.para === TEL_DUENO && /E2E Andrés liberó/.test(e.texto)), 'al dueño se le avisó que Andrés ya liberó la cita'),
                chequeo(!(await pendienteDe(TEL_DUENO)), 'la pregunta del dueño quedó cerrada (no puede decidir dos veces)'),
                chequeo(cita?.estado === 'cancelada', `con SÍ la cita queda cancelada (está "${cita?.estado}")`),
                chequeo(!!alCliente, 'el cliente recibió aviso de que se liberó su cita'),
                chequeo(convCliente && !convCliente.pending_reminder, 'el recordatorio viejo del cliente ya no puede "confirmar"'),
                chequeo(espera?.estado === 'avisada' && !!aEspera, `la lista de espera recibió la oferta (estado "${espera?.estado}")`),
                chequeo(/lista de espera/i.test(respuestas.join(' ')), 'la respuesta al profesional dice a quién se ofreció'),
                chequeo(await hayAuditoria(TEL_ANDRES), 'queda registro en auditoria_agente')
            ];
        }
    },
    {
        id: 'sin-confirmar-mantiene',
        nombre: 'Cliente no confirma: el profesional responde NO y la cita se mantiene',
        quien: 'andres',
        sinConfirmar: { trabajador: 'andres' },
        pasos: ['no'],
        verificar: async ({ sc }) => {
            const cita = await citaPorId(sc.citaId);
            return [
                chequeo(cita?.estado === 'agendada', `la cita sigue agendada (está "${cita?.estado}")`),
                chequeo(cita?.notificaciones?.sin_confirmar?.decision === 'mantenida', 'queda registrada la decisión "mantenida"')
            ];
        }
    },
    {
        id: 'sin-confirmar-cliente-confirmo',
        nombre: 'El cliente confirma justo antes de que el profesional diga SÍ',
        quien: 'andres',
        sinConfirmar: {
            trabajador: 'andres',
            despuesDelAviso: async sc => { await supabase.from('citas').update({ estado: 'confirmada' }).eq('id', sc.citaId); }
        },
        pasos: ['sí'],
        verificar: async ({ respuestas, sc }) => {
            const cita = await citaPorId(sc.citaId);
            return [
                chequeo(cita?.estado === 'confirmada', `la cita NO se cancela (está "${cita?.estado}")`),
                chequeo(/ya confirm/i.test(respuestas.join(' ')), 'el agente le dice al profesional que el cliente ya confirmó')
            ];
        }
    },
    {
        id: 'sin-confirmar-dueno-responde-primero',
        nombre: 'El dueño responde NO primero; luego el profesional ya no puede liberar',
        quien: 'dueno',
        sinConfirmar: { trabajador: 'andres' },
        pasos: ['no', { quien: 'andres', texto: 'sí' }],
        verificar: async ({ enviadosEsc, sc }) => {
            const cita = await citaPorId(sc.citaId);
            return [
                chequeo(enviadosEsc.some(e => e.para === TEL_ANDRES && /dueño decidió mantener/.test(e.texto)), 'al profesional se le avisó que el dueño la mantuvo'),
                chequeo(cita?.estado === 'agendada', `el "sí" tardío del profesional no la libera (está "${cita?.estado}")`)
            ];
        }
    },
    {
        id: 'sin-confirmar-profesional-sin-telefono',
        nombre: 'Profesional sin teléfono: el aviso va solo al dueño',
        quien: 'dueno',
        sinConfirmar: { trabajador: 'bea' },
        pasos: ['sí'],
        verificar: async ({ enviadosEsc, sc }) => {
            const cita = await citaPorId(sc.citaId);
            const aviso = enviadosEsc.find(e => e.para === TEL_DUENO && /no confirm/i.test(e.texto));
            return [
                chequeo(!!aviso, 'el aviso le llegó al dueño'),
                chequeo(aviso && /E2E Bea/.test(aviso.texto), 'el aviso al dueño dice de qué profesional es la cita'),
                chequeo(aviso && !/También le pregunté/.test(aviso.texto), 'no dice que se le preguntó a otro'),
                chequeo(cita?.estado === 'cancelada', `con SÍ del dueño la cita queda cancelada (está "${cita?.estado}")`)
            ];
        }
    },
    {
        id: 'sin-confirmar-sin-doble-aviso',
        nombre: 'El reloj pasa dos veces: un solo aviso',
        quien: 'andres',
        sinConfirmar: { trabajador: 'andres', revisarVeces: 2 },
        pasos: [],
        verificar: async ({ enviadosEsc }) => {
            const avisos = enviadosEsc.filter(e => e.para === TEL_ANDRES && /no confirm/i.test(e.texto)).length;
            const avisosDueno = enviadosEsc.filter(e => e.para === TEL_DUENO && /no confirm/i.test(e.texto)).length;
            return [
                chequeo(avisos === 1, `un solo aviso al profesional (fueron ${avisos})`),
                chequeo(avisosDueno === 1, `un solo aviso al dueño (fueron ${avisosDueno})`)
            ];
        }
    }
];

// ── Utilidades de base ───────────────────────────────────────
let EMPRESA = null;
let IDS = {};

function chequeo(ok, texto) { return { ok: !!ok, texto }; }

async function estados(fecha) {
    const { data } = await supabase.from('citas').select('estado')
        .eq('empresa_id', EMPRESA.id).eq('fecha', fecha).in('trabajador_id', [IDS.andres, IDS.bea]);
    return (data || []).map(c => c.estado);
}

async function citaDe(nombre, fecha) {
    const { data } = await supabase.from('citas').select('*')
        .eq('empresa_id', EMPRESA.id).eq('fecha', fecha).eq('nombre_cliente', nombre).maybeSingle();
    return data;
}

async function pendienteDe(tel) {
    const { data } = await supabase.from('conversaciones').select('pending_owner_action').eq('telefono_cliente', tel);
    // Solo cuenta la pregunta abierta (la marca "ya resuelta" no decide nada).
    return (data || []).some(c => c.pending_owner_action?.tipo === sinConfirmar.TIPO_PENDING);
}

async function citaPorId(id) {
    const { data } = await supabase.from('citas').select('*').eq('id', id).maybeSingle();
    return data;
}

/**
 * Siembra una cita de hoy 11:00 cuyo cliente recibió el recordatorio hace
 * 50 min y no respondió, y corre el reloj (sinConfirmar.revisar).
 */
async function prepararSinConfirmar(cfg, d) {
    const trabajadorId = cfg.trabajador === 'bea' ? IDS.bea : IDS.andres;
    const ahora = tiempo.ahoraMs();
    const inicio = tiempo.zonedToUtc(d.hoy, '11:00', EMPRESA.zona_horaria || 'America/Bogota');
    const { data: cita, error } = await supabase.from('citas').insert({
        empresa_id: EMPRESA.id, trabajador_id: trabajadorId, fecha: d.hoy, hora: '11:00',
        nombre_cliente: 'Marta Ruiz', telefono_cliente: TEL_CLIENTE(4), nombre_servicio: 'Consulta',
        estado: 'agendada', duracion_minutos: 30, inicio_utc: new Date(inicio).toISOString(),
        notificaciones: { cliente_2h: { estado: 'enviado', ts: new Date(ahora - 50 * MIN).toISOString() } }
    }).select('id').single();
    if (error) throw new Error('No pude sembrar la cita sin confirmar: ' + error.message);

    const botNum = await notificaciones.phoneNumberIdDe(EMPRESA.id);
    // El cliente tiene el recordatorio pendiente de responder.
    await supabase.from('conversaciones').insert({
        telefono_bot: botNum.telefono, telefono_cliente: TEL_CLIENTE(4), mensajes: [],
        pending_reminder: { citaId: cita.id, creadoEn: Date.now(), expira: Date.now() + 6 * 60 * MIN }
    });
    if (cfg.conEspera) {
        const { error: eE } = await supabase.from('lista_espera').insert({
            empresa_id: EMPRESA.id, trabajador_id: trabajadorId, fecha: d.hoy, hora_deseada: '11:00',
            telefono_cliente: TEL_CLIENTE(5), nombre_cliente: 'Laura Espera', estado: 'activa'
        });
        if (eE) throw new Error('No pude sembrar la lista de espera: ' + eE.message);
    }

    const avisos = [];
    for (let i = 0; i < (cfg.revisarVeces || 1); i++) avisos.push(...await sinConfirmar.revisar());
    const sc = { citaId: cita.id, aviso: avisos.find(a => a.citaId === cita.id) || null };
    if (cfg.despuesDelAviso) await cfg.despuesDelAviso(sc);
    return sc;
}

async function hayAuditoria(tel) {
    const { count } = await supabase.from('auditoria_agente').select('id', { count: 'exact', head: true })
        .eq('empresa_id', EMPRESA.id).eq('actor_telefono', tel);
    return count > 0;
}

async function sembrarCitas(d) {
    await supabase.from('citas').delete().in('trabajador_id', [IDS.andres, IDS.bea]);
    const base = { empresa_id: EMPRESA.id, nombre_servicio: 'Consulta', estado: 'agendada', duracion_minutos: 30 };
    const filas = [
        { ...base, trabajador_id: IDS.andres, fecha: d.hoy, hora: '10:00', nombre_cliente: 'Juan Pérez', telefono_cliente: TEL_CLIENTE(1) },
        { ...base, trabajador_id: IDS.andres, fecha: d.manana, hora: '09:00', nombre_cliente: 'Ana López', telefono_cliente: TEL_CLIENTE(2) },
        { ...base, trabajador_id: IDS.bea, fecha: d.manana, hora: '11:00', nombre_cliente: 'Pedro Ruiz', telefono_cliente: TEL_CLIENTE(3) }
    ];
    const { error } = await supabase.from('citas').insert(filas);
    if (error) throw new Error('No pude sembrar citas: ' + error.message);
    await supabase.from('bloqueos').delete().in('trabajador_id', [IDS.andres, IDS.bea]);
}

async function limpiarConversaciones() {
    await supabase.from('conversaciones').delete().in('telefono_cliente', [TEL_DUENO, TEL_ANDRES]);
}

// ── Preparación y limpieza ───────────────────────────────────
async function preparar() {
    const { data: emp, error } = await supabase.from('empresas').select('*').ilike('nombre', NOMBRE_EMPRESA).maybeSingle();
    if (error) throw new Error('No pude leer la empresa: ' + error.message);
    if (!emp) throw new Error(`No existe la empresa "${NOMBRE_EMPRESA}".`);
    if (/xheros/i.test(emp.nombre)) throw new Error('Xheros tiene calendario real: no se usa para pruebas.');
    EMPRESA = emp;

    const codigo = String(emp.politicas?.codigo_pais || '57');
    const telDueno = wa.normalizarTelefono(TEL_DUENO, { codigoPaisDefault: codigo });
    if (telDueno !== TEL_DUENO) throw new Error(`El teléfono de prueba se normaliza distinto (${telDueno}); ajusta el prefijo.`);

    // Restos de corridas cortadas.
    await limpiar({ silencioso: true, restos: true });

    const { error: eBot } = await supabase.from('numeros_bot').insert({
        telefono: BOT.telefono, phone_number_id: BOT.phone_number_id, empresa_id: emp.id,
        etiqueta: BOT.etiqueta, activo: true, modo: 'prueba'
    });
    if (eBot) throw new Error('No pude crear el número de prueba: ' + eBot.message);

    const { data: trabs, error: eT } = await supabase.from('trabajadores').insert([
        { empresa_id: emp.id, nombre: 'E2E Andrés', telefono: TEL_ANDRES, activo: true, orden: 98 },
        { empresa_id: emp.id, nombre: 'E2E Bea', activo: true, orden: 99 }
    ]).select('id, nombre');
    if (eT) throw new Error('No pude crear profesionales de prueba: ' + eT.message);
    IDS.andres = trabs.find(t => t.nombre === 'E2E Andrés').id;
    IDS.bea = trabs.find(t => t.nombre === 'E2E Bea').id;

    const { data: dueno, error: eU } = await supabase.from('usuarios_admin').insert({
        empresa_id: emp.id,
        email: `e2e-dueno-${sufijo}@prueba.local`,
        password_hash: bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 8),
        rol: 'propietario',
        telefono: TEL_DUENO,
        activo: true
    }).select('id').single();
    if (eU) throw new Error('No pude crear el dueño de prueba: ' + eU.message);
    IDS.dueno = dueno.id;

    tiempo.setAhoraSimulado(RELOJ_ISO);
}

async function limpiar({ silencioso = false, restos = false } = {}) {
    // Por nombre/prefijo también, para barrer corridas que se cortaron.
    const { data: trabs } = await supabase.from('trabajadores').select('id').in('nombre', ['E2E Andrés', 'E2E Bea']);
    const idsTrab = (trabs || []).map(t => t.id);
    if (idsTrab.length) {
        await supabase.from('citas').delete().in('trabajador_id', idsTrab);
        await supabase.from('bloqueos').delete().in('trabajador_id', idsTrab);
    }
    await supabase.from('auditoria_agente').delete().like('actor_telefono', '5798%');
    await supabase.from('auditoria_agente').delete().like('actor_telefono', '5797%');
    await supabase.from('conversaciones').delete().like('telefono_cliente', '5798%');
    await supabase.from('conversaciones').delete().like('telefono_cliente', '5797%');
    await supabase.from('conversaciones').delete().like('telefono_cliente', '5799%');
    await supabase.from('lista_espera').delete().like('telefono_cliente', '5799%');
    await supabase.from('usuarios_admin').delete().like('email', 'e2e-dueno-%@prueba.local');
    if (idsTrab.length) await supabase.from('trabajadores').delete().in('id', idsTrab);
    await supabase.from('numeros_bot').delete().eq('phone_number_id', BOT.phone_number_id);
    if (!silencioso) console.log('\nLimpieza: borrados dueño, profesionales, citas, bloqueos, lista de espera, auditoría, conversaciones y número de prueba.');
    if (restos && idsTrab.length) console.log(`Limpieza previa: restos de ${idsTrab.length} profesionales de prueba.`);
}

// ── Corrida ──────────────────────────────────────────────────
async function correrEscenario(esc, d) {
    await sembrarCitas(d);
    await limpiarConversaciones();
    const tel = esc.quien === 'andres' ? TEL_ANDRES : TEL_DUENO;
    const respuestas = [];
    const porPaso = [];
    const inicioEnviados = enviados.length;

    console.log('─'.repeat(70));
    console.log(`${esc.nombre}  [${esc.id}] (${esc.quien === 'andres' ? 'trabajador' : 'dueño'})`);
    console.log('─'.repeat(70));

    // El reloj escribe primero: el aviso llega por el número del negocio,
    // y la respuesta tiene que volver por ese mismo número.
    let sc = null;
    let bot_ = BOT;
    if (esc.sinConfirmar) {
        sc = await prepararSinConfirmar(esc.sinConfirmar, d);
        if (sc.aviso) bot_ = { telefono: sc.aviso.telefonoBot, phone_number_id: sc.aviso.phoneNumberId };
        for (const e of enviados.slice(inicioEnviados)) {
            console.log(`  reloj → ${e.para === TEL_ANDRES ? 'profesional' : e.para === TEL_DUENO ? 'dueño' : 'otro'}: ${e.texto.replace(/\n/g, '\n          ')}`);
        }
    }

    for (const pasoRaw of esc.pasos) {
        // Un paso puede ser texto (lo escribe `quien`) o { quien, texto }.
        const paso = typeof pasoRaw === 'string' ? pasoRaw : pasoRaw.texto;
        const quienPaso = typeof pasoRaw === 'string' ? esc.quien : pasoRaw.quien;
        const telPaso = quienPaso === 'andres' ? TEL_ANDRES : TEL_DUENO;
        const antes = enviados.length;
        await bot.procesarMensajeWhatsapp({
            telefonoBot: bot_.telefono,
            phoneNumberId: bot_.phone_number_id,
            telefonoCliente: telPaso,
            texto: paso,
            porVoz: false,
            messageId: null
        });
        const nuevas = enviados.slice(antes).filter(e => e.para === telPaso).map(e => e.texto);
        if (!nuevas.length) nuevas.push('(sin respuesta)');
        respuestas.push(...nuevas);
        porPaso.push({ paso, respuestas: nuevas, estadosTras: await estados(d.manana) });
        for (const e of enviados.slice(antes).filter(e => e.para !== telPaso)) {
            console.log(`  bot → ${e.para === TEL_ANDRES ? 'profesional' : e.para === TEL_DUENO ? 'dueño' : 'otro'}: ${e.texto.replace(/\n/g, ' ')}`);
        }
        console.log(`  ${quienPaso === 'andres' ? 'trabajador' : 'dueño'}: ${paso}`);
        for (const r of nuevas) console.log(`  bot   : ${r.replace(/\n/g, '\n          ')}`);
        await dormir(300);
    }

    const chequeos = await esc.verificar({ respuestas, porPaso, d, ids: IDS, sc, enviadosEsc: enviados.slice(inicioEnviados) });
    for (const c of chequeos) console.log(`  ${c.ok ? '✔' : '✘'} ${c.texto}`);
    return { id: esc.id, nombre: esc.nombre, pasos: porPaso.map(p => ({ paso: p.paso, respuestas: p.respuestas })), chequeos, ok: chequeos.every(c => c.ok) };
}

(async () => {
    const resultados = [];
    try {
        await preparar();
        const zona = EMPRESA.zona_horaria || 'America/Bogota';
        const d = { hoy: tiempo.hoyEnZona(zona) };
        d.manana = tiempo.sumarDias(d.hoy, 1);

        console.log(`\nEval conversación DUEÑO — empresa ${EMPRESA.nombre} — reloj ${d.hoy} ${tiempo.horaAhoraEnZona(zona)}`);
        console.log('Sin Meta: el envío a WhatsApp está interceptado. GOOGLE_CALENDAR_ON=false.\n');

        for (const esc of ESCENARIOS.filter(e => !SOLO || e.id.includes(SOLO))) {
            try {
                resultados.push(await correrEscenario(esc, d));
            } catch (e) {
                console.log(`  ✘ error: ${e.message}`);
                resultados.push({ id: esc.id, nombre: esc.nombre, ok: false, chequeos: [{ ok: false, texto: 'error: ' + e.message }] });
            }
        }

        const ok = resultados.filter(r => r.ok).length;
        console.log('\n' + '═'.repeat(70));
        for (const r of resultados) console.log(`${r.ok ? 'PASA ' : 'FALLA'}  ${r.id}`);
        console.log(`\nTOTAL: ${ok}/${resultados.length} escenarios`);

        const dir = path.join(__dirname, '..', 'resultados');
        fs.mkdirSync(dir, { recursive: true });
        const archivo = path.join(dir, `conversacion-dueno-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        fs.writeFileSync(archivo, JSON.stringify({ empresa: EMPRESA.nombre, reloj: RELOJ_ISO, resultados }, null, 2));
        console.log(`Resultados guardados en ${path.relative(process.cwd(), archivo)}`);

        if (ok < resultados.length) process.exitCode = 1;
    } catch (e) {
        console.error('\nERROR: ' + e.message);
        process.exitCode = 1;
    } finally {
        try { tiempo.limpiarAhoraSimulado(); } catch (_) {}
        if (!DEJAR) await limpiar();
        else console.log('\n(--dejar: NO se borraron los datos de prueba.)');
        process.exit(process.exitCode || 0);
    }
})();
