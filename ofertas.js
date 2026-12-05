const {
    formatearFechaCercana,
    hoyEnZona,
    sumarDias,
    claveDiaSemana
} = require('./tiempo');
const estiloMod = require('./estilo');
const disponibilidad = require('./disponibilidad');

function pideLoMasPronto(texto) {
    const t = String(texto || '');
    if (/\b(hoy|mañana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|\d{1,2}\s+de\s+|\d{4}-\d{2}-\d{2})\b/i.test(t)) {
        return false;
    }
    return /\b(lo m[aá]s pronto|lo antes|cuanto antes|la m[aá]s cercana|primera que (tenga|haya|puedas)|lo que (tengan|haya))\b/i
        .test(t);
}

function formatearOfertaSlots({ empresa, slots, trabajadores, servicio, fecha, userName, prefijo }) {
    const multiProfesional = (trabajadores || []).length > 1;
    const zona = empresa?.zona_horaria || 'America/Bogota';
    const ofrecidos = slots.slice(0, 3);
    const lista = ofrecidos
        .map(s => (multiProfesional ? `• ${s.hora} con ${s.trabajador_nombre}` : `• ${s.hora}`))
        .join('\n');

    const fechaTexto = formatearFechaCercana(fecha, zona);
    const encabezado = estiloMod.aperturaOferta(servicio.nombre, fechaTexto);
    const nombreBit = estiloMod.sufijoPedirNombre(userName);
    const cabeza = prefijo ? `${prefijo}\n` : '';
    return `${cabeza}${encabezado}\n${lista}\n\n¿Te aparto alguno?${nombreBit}`;
}

const DIAS = { dom: 'domingo', lun: 'lunes', mar: 'martes', mie: 'miércoles', jue: 'jueves', vie: 'viernes', sab: 'sábado' };

/**
 * "hoy sábado", "mañana domingo", "el lunes"... Siempre con el nombre del
 * día: si el cliente está en otra zona horaria (o escribe pasada la
 * medianoche), "mañana" solo no basta para entenderse.
 */
function etiquetaDia(fecha, zona) {
    const hoy = hoyEnZona(zona);
    const nombre = DIAS[claveDiaSemana(fecha)] || '';
    if (fecha === hoy) return `hoy ${nombre}`;
    if (fecha === sumarDias(hoy, 1)) return `mañana ${nombre}`;
    const cercana = formatearFechaCercana(fecha, zona);
    return cercana.startsWith('el ') ? cercana : `el ${nombre} ${cercana}`;
}

function capitalizar(t) {
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

function listaHoras(horas) {
    if (horas.length <= 1) return horas.join('');
    return `${horas.slice(0, -1).join(', ')} o ${horas[horas.length - 1]}`;
}

/**
 * ¿El negocio abre ese día? Cerrado = ningún profesional (ni la empresa)
 * tiene horario ese día de la semana. Si abre pero no hay horas, está lleno.
 */
async function diaCerrado(empresa, fecha) {
    const trabajadores = await disponibilidad.obtenerTrabajadores(empresa.id, false);
    if (!trabajadores.length) return disponibilidad.ventanasDelDia({}, empresa, fecha).length === 0;
    return trabajadores.every(t => disponibilidad.ventanasDelDia(t, empresa, fecha).length === 0);
}

/**
 * El día pedido no tiene cupo: dice POR QUÉ (cerrado o lleno) y ofrece lo
 * más cercano. Si el cliente insiste en el mismo día, lo reconoce en vez
 * de repetir el mismo mensaje.
 */
function formatearOfertaDiaLleno({ empresa, fechaPedida, siguiente, userName, cerrado = false, servicio = null, insiste = false }) {
    const zona = empresa?.zona_horaria || 'America/Bogota';
    const pedida = etiquetaDia(fechaPedida, zona);
    const horas = listaHoras(siguiente.slots.slice(0, 3).map(s => s.hora));
    const nombreBit = estiloMod.sufijoPedirNombre(userName);
    const paraServicio = servicio?.nombre ? ` para ${servicio.nombre}` : '';

    let motivo;
    if (insiste) {
        motivo = cerrado
            ? `Entiendo que lo necesitas para ${pedida}, pero ese día no abrimos.`
            : `Entiendo que lo necesitas para ${pedida}, pero ese día ya no quedan turnos${paraServicio}.`;
    } else {
        motivo = cerrado
            ? `${capitalizar(pedida)} no abrimos.`
            : `${capitalizar(pedida)} ya no me quedan turnos${paraServicio}.`;
    }
    const saludo = userName && !insiste ? `${userName}, ` : '';
    if (saludo) motivo = saludo + motivo.charAt(0).toLowerCase() + motivo.slice(1);

    return `${motivo} Lo más cercano es ${etiquetaDia(siguiente.fecha, zona)}: ${horas}. ¿Te aparto alguna?${nombreBit}`;
}

/** Frase clave del motivo ("mañana domingo no abrimos"), en minúsculas. */
function motivoCorto({ empresa, fechaPedida, cerrado }) {
    const pedida = etiquetaDia(fechaPedida, empresa?.zona_horaria || 'America/Bogota');
    return (cerrado ? `${pedida} no abrimos` : `${pedida} ya no me quedan turnos`).toLowerCase();
}

const SALUDO_RE = /^\s*(hola|holi|buenas noches|buenas tardes|buenos d[ií]as|buen d[ií]a|buenas)\b/i;
const PIDE_AGENDA_AJENA_RE = /\bagenda (del|de la|de los|que tiene)\b|\bnombres de\b|\bqui[eé]n(es)? (tiene|tienen|est[aá]n?|va|van) (agendad|cita|turno|a las)/i;

/**
 * Cortesía para respuestas armadas por código (no por el modelo):
 * devuelve el saludo y, si piden la agenda o nombres de otros clientes,
 * explica que eso no se comparte.
 */
function anteponerCortesia(textoCliente, respuesta, { saludar = true } = {}) {
    if (!respuesta) return respuesta;
    const t = String(textoCliente || '');
    let previo = '';
    if (saludar && SALUDO_RE.test(t) && !/^\s*(¡?hola|buen)/i.test(respuesta)) {
        const momento = t.match(/\b(buenas noches|buenas tardes|buenos d[ií]as|buen d[ií]a)\b/i);
        previo += momento ? `¡Hola, ${momento[1].toLowerCase()}! ` : '¡Hola! ';
    }
    if (PIDE_AGENDA_AJENA_RE.test(t) && !/privacidad|no puedo compartir/i.test(respuesta)) {
        previo += 'Por privacidad no puedo compartir la agenda ni los nombres de otros clientes. ';
    }
    return previo + respuesta;
}

/** Busca hacia atrás (hasta hoy, máx. 3 días) el día con cupo más cercano. */
async function buscarAntes({ config, servicio, fechaPedida, hoy }) {
    for (let i = 1; i <= 3; i++) {
        const dia = sumarDias(fechaPedida, -i);
        if (dia < hoy) break;
        const r = await disponibilidad.obtenerSlots({
            empresa: config.empresa,
            servicios: config.servicios,
            fecha: dia,
            duracionMinutos: servicio?.duracion_minutos || 60,
            servicioId: servicio?.id || null
        });
        if (r.slots && r.slots.length) return { fecha: dia, slots: r.slots, trabajadores: r.trabajadores, distancia: i };
    }
    return null;
}

function distanciaDias(desde, hasta) {
    return Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86400000);
}

async function ofrecerProntoOAlterna({ config, servicio, fechaPedida, userName, respuestasRecientes = [] }) {
    const zona = config.empresa.zona_horaria || 'America/Bogota';
    const hoy = hoyEnZona(zona);
    const desde = fechaPedida && fechaPedida >= hoy ? fechaPedida : hoy;

    let hallado = await disponibilidad.buscarPrimerDiaConSlots({
        empresa: config.empresa,
        servicios: config.servicios,
        servicio,
        desdeFecha: desde,
        maxDias: 14
    });

    // El día pedido no tiene cupo: también se mira hacia atrás (hasta hoy)
    // y se ofrece el día más cercano. Ej.: pidió "mañana domingo" (cerrado)
    // y hoy sábado todavía hay horas → se ofrece hoy, no el lunes.
    if (fechaPedida && fechaPedida > hoy && hallado.fecha !== fechaPedida) {
        const antes = await buscarAntes({ config, servicio, fechaPedida, hoy });
        const distDespues = hallado.fecha ? distanciaDias(fechaPedida, hallado.fecha) : Infinity;
        if (antes && antes.distancia <= distDespues) hallado = antes;
    }

    if ((!hallado.fecha || !hallado.slots.length) && desde !== hoy) {
        hallado = await disponibilidad.buscarPrimerDiaConSlots({
            empresa: config.empresa,
            servicios: config.servicios,
            servicio,
            desdeFecha: hoy,
            maxDias: 14
        });
    }

    if (!hallado.fecha || !hallado.slots.length) {
        return { respuesta: 'No encontré horarios libres en los próximos días.', pending: null };
    }

    const primerSlot = hallado.slots[0];
    const diaAlterno = Boolean(fechaPedida && hallado.fecha !== fechaPedida);

    let respuesta;
    if (diaAlterno) {
        const datos = {
            empresa: config.empresa,
            fechaPedida: fechaPedida || hoy,
            siguiente: hallado,
            userName,
            cerrado: await diaCerrado(config.empresa, fechaPedida || hoy),
            servicio
        };
        respuesta = formatearOfertaDiaLleno(datos);
        // Si ya le dijimos lo mismo de ese día hace poco, el cliente está
        // insistiendo: reconocerlo en vez de repetir el mismo mensaje.
        const yaDicho = motivoCorto({ empresa: config.empresa, fechaPedida: datos.fechaPedida, cerrado: datos.cerrado });
        if ((respuestasRecientes || []).some(m => String(m || '').toLowerCase().includes(yaDicho))) {
            respuesta = formatearOfertaDiaLleno({ ...datos, insiste: true });
        }
    } else {
        respuesta = formatearOfertaSlots({
            empresa: config.empresa,
            slots: hallado.slots,
            trabajadores: hallado.trabajadores,
            servicio,
            fecha: hallado.fecha,
            userName
        });
    }

    return {
        respuesta,
        pending: {
            empresaId: config.empresa.id,
            servicio,
            fecha: hallado.fecha,
            hora: primerSlot.hora,
            trabajadorId: primerSlot.trabajador_id,
            slots: hallado.slots.slice(0, 3).map(s => `${s.trabajador_id}|${s.hora}`),
            modoOferta: 'lista'
        }
    };
}

module.exports = {
    pideLoMasPronto,
    formatearOfertaSlots,
    formatearOfertaDiaLleno,
    ofrecerProntoOAlterna,
    etiquetaDia,
    anteponerCortesia
};
