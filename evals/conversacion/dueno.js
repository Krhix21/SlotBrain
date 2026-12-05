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
//   - cada cambio queda en auditoria_agente.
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
    return { capturado: true };
};
wa.marcarComoLeido = async () => null;

const bot = require(path.join(raiz, 'bot'));
const tiempo = require(path.join(raiz, 'tiempo'));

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
    await supabase.from('usuarios_admin').delete().like('email', 'e2e-dueno-%@prueba.local');
    if (idsTrab.length) await supabase.from('trabajadores').delete().in('id', idsTrab);
    await supabase.from('numeros_bot').delete().eq('phone_number_id', BOT.phone_number_id);
    if (!silencioso) console.log('\nLimpieza: borrados dueño, profesionales, citas, bloqueos, auditoría, conversaciones y número de prueba.');
    if (restos && idsTrab.length) console.log(`Limpieza previa: restos de ${idsTrab.length} profesionales de prueba.`);
}

// ── Corrida ──────────────────────────────────────────────────
async function correrEscenario(esc, d) {
    await sembrarCitas(d);
    await limpiarConversaciones();
    const tel = esc.quien === 'andres' ? TEL_ANDRES : TEL_DUENO;
    const respuestas = [];
    const porPaso = [];

    console.log('─'.repeat(70));
    console.log(`${esc.nombre}  [${esc.id}] (${esc.quien === 'andres' ? 'trabajador' : 'dueño'})`);
    console.log('─'.repeat(70));

    for (const paso of esc.pasos) {
        const antes = enviados.length;
        await bot.procesarMensajeWhatsapp({
            telefonoBot: BOT.telefono,
            phoneNumberId: BOT.phone_number_id,
            telefonoCliente: tel,
            texto: paso,
            porVoz: false,
            messageId: null
        });
        const nuevas = enviados.slice(antes).filter(e => e.para === tel).map(e => e.texto);
        if (!nuevas.length) nuevas.push('(sin respuesta)');
        respuestas.push(...nuevas);
        porPaso.push({ paso, respuestas: nuevas, estadosTras: await estados(d.manana) });
        console.log(`  ${esc.quien === 'andres' ? 'trabajador' : 'dueño'}: ${paso}`);
        for (const r of nuevas) console.log(`  bot   : ${r.replace(/\n/g, '\n          ')}`);
        await dormir(300);
    }

    const chequeos = await esc.verificar({ respuestas, porPaso, d, ids: IDS });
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
