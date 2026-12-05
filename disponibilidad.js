// ============================================================
// Motor de disponibilidad.
//
// Responde: "¿quién está libre, para qué servicio, en qué fecha?"
//
// Agenda propia, sin calendario externo. Para cada trabajador activo:
//   1. Se toma su horario (el propio, o el de la empresa si no tiene)
//   2. Se generan slots de N minutos dentro de ese horario
//   3. Se restan sus citas vigentes de la tabla `citas`
//   4. Se restan los bloqueos de la tabla `bloqueos`
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const {
    HORARIO_POR_DEFECTO,
    ZONA_POR_DEFECTO,
    minutosDesdeHora,
    horaDesdeMinutos,
    claveDiaSemana,
    zonedToUtc,
    esFechaValida,
    ahoraMs,
    hoyEnZona,
    sumarDias
} = require('./tiempo');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const MAX_SLOTS_POR_TRABAJADOR = 24;

// Estados que ocupan la agenda (las mismas que agenda.js trata como vigentes).
// La cita creada a mano en el panel puede quedar 'agendada': también ocupa.
const ESTADOS_QUE_OCUPAN = ['agendada', 'confirmada'];

// Para ver citas que EMPIEZAN antes del rango consultado pero se cruzan con
// él (cita 10:00-11:00 vs. slot 10:30), la consulta arranca este margen antes.
// Ningún servicio dura más de un día.
const MARGEN_CITAS_PREVIAS_MS = 24 * 60 * 60 * 1000;

/** Trabajadores activos de una empresa. */
async function obtenerTrabajadores(empresaId) {
    let consulta = supabase
        .from('trabajadores')
        .select('id, nombre, empresa_id, horario, slot_minutos, orden, activo')
        .eq('empresa_id', empresaId)
        .eq('activo', true)
        .order('orden');

    const { data, error } = await consulta;

    if (error) {
        console.error('Error cargando trabajadores:', error.message);
        return [];
    }

    return data || [];
}

/**
 * Servicios que puede hacer un trabajador.
 * Si no hay filas en `servicios_trabajadores`, puede hacer todos.
 */
async function serviciosDe(trabajadorId, servicios) {
    const { data, error } = await supabase
        .from('servicios_trabajadores')
        .select('servicio_id')
        .eq('trabajador_id', trabajadorId);

    if (error) {
        console.error('Error consultando servicios del trabajador:', error.message);
        return servicios;
    }

    if (!data || data.length === 0) return servicios;

    const permitidos = new Set(data.map(f => f.servicio_id));
    return servicios.filter(s => permitidos.has(s.id));
}

/** Mapa trabajador_id -> servicios que puede hacer. */
async function mapaServiciosPorTrabajador(trabajadores, servicios) {
    const { data, error } = await supabase
        .from('servicios_trabajadores')
        .select('trabajador_id, servicio_id');

    if (error) {
        console.error('Error consultando servicios_trabajadores:', error.message);
        return new Map();
    }

    // Agrupamos las asignaciones por trabajador.
    const asignados = new Map();
    for (const fila of data || []) {
        if (!asignados.has(fila.trabajador_id)) asignados.set(fila.trabajador_id, []);
        asignados.get(fila.trabajador_id).push(fila.servicio_id);
    }

    // La regla es POR profesional, no global: un trabajador sin filas suyas
    // ofrece todos los servicios, aunque otros trabajadores sí tengan
    // filas. Antes se vaciaba la lista de todos y solo se rellenaba la de
    // los que aparecían en la tabla, así que un profesional sin asignación
    // quedaba con cero servicios en cuanto cualquier otro tenga alguno.
    const porTrabajador = new Map();
    for (const t of trabajadores) {
        const ids = asignados.get(t.id);
        if (!ids || ids.length === 0) {
            porTrabajador.set(t.id, servicios);
        } else {
            const permitidos = new Set(ids);
            porTrabajador.set(t.id, servicios.filter(s => permitidos.has(s.id)));
        }
    }

    return porTrabajador;
}

/** Excepciones registradas para un trabajador en una fecha. */
async function obtenerBloqueos(trabajadorId, fecha) {
    const { data, error } = await supabase
        .from('bloqueos')
        .select('fecha, hora_inicio, hora_fin, motivo')
        .eq('trabajador_id', trabajadorId)
        .eq('fecha', fecha);

    if (error) {
        console.error('Error cargando bloqueos:', error.message);
        return [];
    }
    return data || [];
}

/** Bloqueos convertidos a intervalos absolutos (ms) dentro de la zona. */
function intervalosDeBloqueo(bloqueos, fecha, zona) {
    return bloqueos.map(b => {
        if (!b.hora_inicio) {
            const inicio = zonedToUtc(fecha, '00:00', zona).getTime();
            const fin = zonedToUtc(fecha, '23:59', zona).getTime() + 60000;
            return { inicio, fin, motivo: b.motivo };
        }

        const horaFin = b.hora_fin || '23:59';
        const mismoDia = minutosDesdeHora(b.hora_inicio) < minutosDesdeHora(horaFin);
        const diaFin = mismoDia ? fecha : sumarDia(fecha);

        return {
            inicio: zonedToUtc(fecha, b.hora_inicio, zona).getTime(),
            fin: zonedToUtc(diaFin, horaFin, zona).getTime() + 60000,
            motivo: b.motivo
        };
    });
}

function sumarDia(fechaISO) {
    const [a, m, d] = fechaISO.split('-').map(Number);
    const f = new Date(Date.UTC(a, m - 1, d, 12));
    f.setUTCDate(f.getUTCDate() + 1);
    return f.toISOString().slice(0, 10);
}

/**
 * Bloques ocupados de un trabajador: sus citas vigentes en `citas`.
 * Trae también las que empezaron antes de `desdeIso` y siguen en curso;
 * `solapa` descarta después las que no se cruzan.
 */
async function ocupadoDeTrabajador(trabajador, desdeIso, hastaIso) {
    const desdeConMargen = new Date(new Date(desdeIso).getTime() - MARGEN_CITAS_PREVIAS_MS).toISOString();

    const { data, error } = await supabase
        .from('citas')
        .select('inicio_utc, duracion_minutos')
        .eq('trabajador_id', trabajador.id)
        .in('estado', ESTADOS_QUE_OCUPAN)
        .gte('inicio_utc', desdeConMargen)
        .lt('inicio_utc', hastaIso);

    if (error) {
        console.error('Error consultando citas para disponibilidad:', error.message);
        // Estado desconocido: mejor bloquear que prometer horas que no verificamos.
        return { bloques: [], inaccesible: true };
    }

    return {
        bloques: (data || []).map(c => {
            const inicio = new Date(c.inicio_utc).getTime();
            return {
                inicio,
                fin: inicio + (c.duracion_minutos || 60) * 60 * 1000
            };
        }),
        inaccesible: false
    };
}

function solapa(inicioMs, finMs, bloques) {
    return bloques.some(b => inicioMs < b.fin && finMs > b.inicio);
}

/** Ventanas (["09:00","18:00"]) que aplican a un trabajador en una fecha. */
function ventanasDelDia(trabajador, empresa, fecha) {
    const horario = (trabajador.horario && Object.keys(trabajador.horario).length)
        ? trabajador.horario
        : (empresa.horario && Object.keys(empresa.horario).length)
            ? empresa.horario
            : HORARIO_POR_DEFECTO;

    const dia = claveDiaSemana(fecha);
    return Array.isArray(horario[dia]) ? horario[dia] : [];
}

function pasoDeSlots(trabajador, empresa) {
    const paso = trabajador.slot_minutos || empresa.slot_minutos || 30;
    return paso >= 5 && paso <= 240 ? paso : 30;
}

/**
 * Slots libres de un trabajador concreto para una fecha.
 * @returns {Promise<{slots:Array, inaccesible:boolean}>}
 */
async function slotsDeTrabajador({ trabajador, empresa, fecha, duracionMinutos, incluirPasados = false }) {
    const zona = empresa.zona_horaria || ZONA_POR_DEFECTO;
    const ventanas = ventanasDelDia(trabajador, empresa, fecha);

    // Día sin horario (ej. domingos cerrados): mismo formato que el resto
    // de las salidas. Devolver un array pelado aquí rompía a obtenerSlots
    // ("Cannot read properties of undefined (reading 'length')") y el
    // cliente recibía "problemas técnicos" cada vez que preguntaba por un
    // día cerrado. `sinHorario` deja distinguir cerrado de lleno.
    if (ventanas.length === 0) return { slots: [], inaccesible: false, sinHorario: true };

    const paso = pasoDeSlots(trabajador, empresa);
    const ahora = ahoraMs();

    const [ocupado, bloqueos] = await Promise.all([
        ocupadoDeTrabajador(
            trabajador,
            zonedToUtc(fecha, '00:00', zona).toISOString(),
            zonedToUtc(fecha, '23:59', zona).toISOString()
        ),
        obtenerBloqueos(trabajador.id, fecha)
    ]);

    // La agenda no se pudo leer: no prometemos horas que no pudimos
    // verificar. El motivo sube para no reportarlo como "día sin horas".
    if (ocupado.inaccesible) return { slots: [], inaccesible: true };

    const bloqueados = intervalosDeBloqueo(bloqueos, fecha, zona);
    const ocupados = [...ocupado.bloques, ...bloqueados];

    const slots = [];

    for (const [ventanaIni, ventanaFin] of ventanas) {
        const desde = minutosDesdeHora(ventanaIni);
        const hasta = minutosDesdeHora(ventanaFin);

        for (let m = desde; m + duracionMinutos <= hasta; m += paso) {
            if (slots.length >= MAX_SLOTS_POR_TRABAJADOR) break;

            const hora = horaDesdeMinutos(m);
            const inicioMs = zonedToUtc(fecha, hora, zona).getTime();
            const finMs = zonedToUtc(fecha, horaDesdeMinutos(m + duracionMinutos), zona).getTime();

            if (!incluirPasados && inicioMs <= ahora) continue;
            if (solapa(inicioMs, finMs, ocupados)) continue;

            slots.push({
                hora,
                trabajador_id: trabajador.id,
                trabajador_nombre: trabajador.nombre || 'el profesional'
            });
        }
    }

    return { slots, inaccesible: false };
}

/**
 * Slots libres de TODOS los trabajadores de la empresa.
 *
 * @param {object} params
 * @param {object} params.empresa        - fila de `empresas`
 * @param {Array}  params.servicios      - servicios activos de la empresa
 * @param {string} params.fecha          - "YYYY-MM-DD"
 * @param {number} params.duracionMinutos
 * @param {string} [params.servicioId]   - filtra por quien pueda hacer ese servicio
 * @param {string} [params.trabajadorId] - limita a un trabajador
 * @returns {Promise<{slots:Array, trabajadores:Array, motivo:string|null}>}
 */
async function obtenerSlots({ empresa, servicios = [], fecha, duracionMinutos = 60, servicioId = null, trabajadorId = null, incluirPasados = false }) {
    if (!empresa || !esFechaValida(fecha)) {
        return { slots: [], trabajadores: [], motivo: 'Fecha inválida' };
    }

    let candidatos = await obtenerTrabajadores(empresa.id);

    if (trabajadorId) {
        candidatos = candidatos.filter(t => t.id === trabajadorId);
    }

    if (candidatos.length === 0) {
        return {
            slots: [],
            trabajadores: [],
            motivo: trabajadorId
                ? 'Ese profesional no está disponible.'
                : 'No hay profesionales activos en este negocio.'
        };
    }

    // Solo considerar trabajadores que puedan hacer este servicio.
    let serviciosPorTrabajador = new Map(candidatos.map(t => [t.id, servicios]));

    if (servicioId) {
        serviciosPorTrabajador = await mapaServiciosPorTrabajador(candidatos, servicios);
        candidatos = candidatos.filter(t => (serviciosPorTrabajador.get(t.id) || []).length > 0);

        if (candidatos.length === 0) {
            return { slots: [], trabajadores: [], motivo: 'Ningún profesional ofrece ese servicio.' };
        }
    }

    const resultados = await Promise.all(
        candidatos.map(async trabajador => {
            const { slots, inaccesible } = await slotsDeTrabajador({
                trabajador,
                empresa,
                fecha,
                duracionMinutos,
                incluirPasados
            });
            return { trabajador, slots, inaccesible };
        })
    );

    const slots = resultados.flatMap(r => r.slots).sort((a, b) => a.hora.localeCompare(b.hora));
    const trabajadores = resultados
        .filter(r => r.slots.length > 0)
        .map(r => ({
            id: r.trabajador.id,
            nombre: r.trabajador.nombre || 'el profesional',
            slots: r.slots.map(s => s.hora)
        }));

    // Una agenda ilegible (error de base) y un día lleno se ven igual desde
    // afuera, pero no son lo mismo: sin este motivo el bot respondería
    // "no hay horas libres" y el problema real solo aparecería en el log.
    const inaccesibles = resultados.filter(r => r.inaccesible);

    // Día cerrado (nadie tiene horario ese día) ≠ día lleno: como recepcionista,
    // se dice "ese día no atendemos", no "se llenó".
    const todosSinHorario = resultados.length > 0 && resultados.every(r => r.sinHorario);

    const motivo = (slots.length === 0 && inaccesibles.length > 0)
        ? `No pude leer la agenda de ${inaccesibles.map(r => r.trabajador.nombre || 'el profesional').join(', ')}.`
        : (slots.length === 0 && todosSinHorario)
            ? 'Ese día no atendemos.'
            : null;

    return { slots, trabajadores, motivo };
}

/**
 * Confirma que un slot sigue libre en el momento de usarlo.
 *
 * Se usa tanto al agendar como al mover una cita, y por eso acepta
 * `ignorarIntervalo`: al mover, la cita que se está moviendo
 * ocupa el rango viejo y aparecería como conflicto consigo mismo. Solo se
 * descarta el bloque que *contiene* el rango viejo (o sea, la propia cita);
 * un tercero que haya metido algo dentro de ese rango sigue contando como
 * conflicto.
 *
 * @param {{ignorarIntervalo?:{inicioMs:number,finMs:number}|null}} [opciones]
 */
async function confirmarSlot({ empresa, trabajador, fecha, hora, duracionMinutos = 60, ignorarIntervalo = null }) {
    const zona = empresa.zona_horaria || ZONA_POR_DEFECTO;

    const inicioMs = zonedToUtc(fecha, hora, zona).getTime();
    const finMs = zonedToUtc(fecha, horaDesdeMinutos(minutosDesdeHora(hora) + duracionMinutos), zona).getTime();

    if (inicioMs <= ahoraMs()) {
        return { libre: false, motivo: 'ese horario ya pasó' };
    }

    const ventanas = ventanasDelDia(trabajador, empresa, fecha);
    const dentroDeHorario = ventanas.some(([ini, fin]) => {
        const m = minutosDesdeHora(hora);
        return m >= minutosDesdeHora(ini) && m + duracionMinutos <= minutosDesdeHora(fin);
    });

    if (!dentroDeHorario) {
        return { libre: false, motivo: 'está fuera del horario de atención' };
    }

    const [ocupado, bloqueos] = await Promise.all([
        ocupadoDeTrabajador(
            trabajador,
            new Date(inicioMs).toISOString(),
            new Date(finMs).toISOString()
        ),
        obtenerBloqueos(trabajador.id, fecha)
    ]);

    if (ocupado.inaccesible) {
        return {
            libre: false,
            motivo: 'no pude verificar la agenda'
        };
    }

    const bloqueados = intervalosDeBloqueo(bloqueos, fecha, zona);

    // Tolerancia de 1 minuto: la cita se guardó con la misma zona, pero
    // el redondeo de la zona horaria puede moverla unos segundos.
    const TOLERANCIA_MS = 60 * 1000;
    let relevantes = ocupado.bloques;
    if (ignorarIntervalo) {
        relevantes = ocupado.bloques.filter(b =>
            !(b.inicio <= ignorarIntervalo.inicioMs + TOLERANCIA_MS
              && b.fin >= ignorarIntervalo.finMs - TOLERANCIA_MS)
        );
    }

    if (solapa(inicioMs, finMs, [...relevantes, ...bloqueados])) {
        return { libre: false, motivo: 'alguien más lo acaba de tomar' };
    }

    return { libre: true, motivo: null };
}

async function buscarPrimerDiaConSlots({ empresa, servicios = [], servicio = null, desdeFecha = null, saltar = null, maxDias = 14 }) {
    const zona = empresa?.zona_horaria || ZONA_POR_DEFECTO;
    let fecha = desdeFecha || hoyEnZona(zona);
    if (!esFechaValida(fecha)) fecha = hoyEnZona(zona);
    const duracion = servicio?.duracion_minutos || 60;
    const servicioId = servicio?.id || null;

    for (let i = 0; i < maxDias; i++) {
        const dia = sumarDias(fecha, i);
        if (saltar && dia === saltar) continue;
        const r = await obtenerSlots({
            empresa,
            servicios,
            fecha: dia,
            duracionMinutos: duracion,
            servicioId
        });
        if (r.slots && r.slots.length > 0) {
            return { fecha: dia, slots: r.slots, trabajadores: r.trabajadores, motivo: null };
        }
    }
    return { fecha: null, slots: [], trabajadores: [], motivo: 'No encontré horarios libres en los próximos días.' };
}

module.exports = {
    obtenerTrabajadores,
    obtenerSlots,
    slotsDeTrabajador,
    confirmarSlot,
    serviciosDe,
    ventanasDelDia,
    buscarPrimerDiaConSlots
};
