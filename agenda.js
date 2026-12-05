// ============================================================
// Agenda propia: las citas viven en la tabla `citas` de Supabase.
//
// Cada cita pertenece a un TRABAJADOR. La disponibilidad sale del horario
// configurado menos las citas vigentes y los bloqueos del panel (ver
// disponibilidad.js). No hay calendario externo.
//
// Las fechas se manejan con la zona horaria IANA de la empresa
// (ver tiempo.js), no con offsets fijos.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { confirmarSlot } = require('./disponibilidad');
const {
    ZONA_POR_DEFECTO,
    zonedToUtc,
    esFechaValida,
    normalizarHora
} = require('./tiempo');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const ESTADOS_VIGENTES = ['agendada', 'confirmada'];

function zonaDe(empresa) {
    return empresa?.zona_horaria || ZONA_POR_DEFECTO;
}

function nombreDeTrabajador(trabajador, empresa) {
    const quien = trabajador?.nombre;
    if (quien) return quien;
    return 'el profesional';
}

function validacion(fecha, hora) {
    if (!esFechaValida(fecha)) return 'La fecha no se entendió bien.';
    if (!normalizarHora(hora)) return 'La hora no se entendió bien.';
    return null;
}

/**
 * Registra la cita en `citas`.
 * SIEMPRE re-verifica disponibilidad en el instante: entre que el bot
 * ofreció el slot y el cliente confirmó, alguien más pudo tomarlo.
 *
 * @returns {Promise<{exitoso:boolean, mensaje:string, cita?:object}>}
 */
async function agendarCita({ empresa, trabajador, servicio, fecha, hora, telefonoCliente, nombreCliente, bsuid = null }) {
    const problema = validacion(fecha, hora);
    if (problema) return { exitoso: false, mensaje: problema };

    hora = normalizarHora(hora);

    const zona = zonaDe(empresa);
    const duracionMinutos = servicio?.duracion_minutos || 60;

    const verificacion = await confirmarSlot({ empresa, trabajador, fecha, hora, duracionMinutos });

    if (!verificacion.libre) {
        console.log(`⚠️  Slot rechazado (${fecha} ${hora}, ${nombreDeTrabajador(trabajador, empresa)}): ${verificacion.motivo}`);
        return {
            exitoso: false,
            mensaje: `Ese horario ${verificacion.motivo}.`
        };
    }

    const inicio = zonedToUtc(fecha, hora, zona);

    const { data: cita, error: errorCita } = await supabase
        .from('citas')
        .insert({
            empresa_id: empresa.id,
            trabajador_id: trabajador.id,
            nombre_cliente: nombreCliente || telefonoCliente || bsuid || 'cliente',
            telefono_cliente: telefonoCliente || null,
            bsuid: bsuid || null,
            servicio_id: servicio?.id || null,
            nombre_servicio: servicio?.nombre || 'Servicio',
            fecha,
            hora,
            duracion_minutos: duracionMinutos,
            inicio_utc: inicio.toISOString(),
            estado: 'confirmada',
            canal: 'whatsapp'
        })
        .select()
        .single();

    if (errorCita) {
        console.error('❌ La cita no se guardó en Supabase:', errorCita.message);
        return { exitoso: false, mensaje: 'Hubo un problema técnico al guardar la cita.' };
    }

    // Lista de espera: el hueco que se acaba de ocupar deja de estar en oferta.
    try {
        const listaEspera = require('./listaEspera');
        await listaEspera.cerrarOfertasDeHueco({
            empresaId: empresa.id,
            trabajadorId: trabajador.id,
            fecha,
            hora,
            telefonoCliente: telefonoCliente || null
        });
    } catch (error) {
        console.warn('⚠️  Lista de espera (cierre):', error.message);
    }

    return {
        exitoso: true,
        mensaje: `Cita confirmada para el ${fecha} a las ${hora}.`,
        cita
    };
}

/**
 * Busca la cita vigente de un cliente en una fecha y hora concretas.
 * Se busca por teléfono/BSUID, no por nombre: dos clientes homónimos
 * no se confunden.
 */
async function buscarCita({ empresa, telefonoCliente, fecha, hora, bsuid = null }) {
    let consulta = supabase
        .from('citas')
        .select('*')
        .eq('empresa_id', empresa.id)
        .in('estado', ESTADOS_VIGENTES);

    if (telefonoCliente) consulta = consulta.eq('telefono_cliente', telefonoCliente);
    else if (bsuid) consulta = consulta.eq('bsuid', bsuid);
    else return null;

    if (fecha) consulta = consulta.eq('fecha', fecha);
    if (hora) consulta = consulta.eq('hora', hora);

    const { data, error } = await consulta
        .order('creado_en', { ascending: false })
        .limit(1);

    if (error) {
        console.error('Error buscando la cita:', error.message);
        return null;
    }
    return (data && data[0]) || null;
}

/** Cita vigente más próxima del cliente, para "cancélala" sin dar la fecha. */
async function citaVigente({ empresa, telefonoCliente, bsuid = null }) {
    let consulta = supabase
        .from('citas')
        .select('*')
        .eq('empresa_id', empresa.id)
        .in('estado', ESTADOS_VIGENTES);

    if (telefonoCliente) consulta = consulta.eq('telefono_cliente', telefonoCliente);
    else if (bsuid) consulta = consulta.eq('bsuid', bsuid);
    else return null;

    const { data, error } = await consulta.order('fecha', { ascending: true }).limit(1);

    if (error) {
        console.error('Error buscando cita vigente:', error.message);
        return null;
    }
    return (data && data[0]) || null;
}

/**
 * Cancela una cita: la marca como cancelada en `citas`.
 * @returns {Promise<{exitoso:boolean, mensaje:string, cita?:object}>}
 */
async function cancelarCita({ empresa, trabajador, cita, canceladoPor = 'cliente', motivo = null }) {
    if (!cita) {
        return { exitoso: false, mensaje: 'No encontré ninguna cita tuya para cancelar.' };
    }

    const { error } = await supabase
        .from('citas')
        .update({
            estado: 'cancelada',
            cancelado_por: canceladoPor,
            motivo_cancelacion: motivo
        })
        .eq('id', cita.id);

    if (error) {
        console.error('❌ No se pudo cancelar la cita en Supabase:', error.message);
        return { exitoso: false, mensaje: 'No pude cancelar la cita. Inténtalo de nuevo en un momento.' };
    }

    console.log(`🗑️  Cita cancelada: ${cita.fecha} ${cita.hora} (${nombreDeTrabajador(trabajador, empresa)})`);

    // Lista de espera: este hueco quedó libre, se le ofrece al primero.
    try {
        const listaEspera = require('./listaEspera');
        await listaEspera.revisarLiberacion({
            empresa,
            trabajador,
            fecha: cita.fecha,
            hora: cita.hora,
            telefonoExcluido: cita.telefono_cliente || null
        });
    } catch (error) {
        console.warn('⚠️  Lista de espera (liberación):', error.message);
    }

    return {
        exitoso: true,
        mensaje: `Cita del ${cita.fecha} a las ${cita.hora} cancelada.`,
        cita
    };
}

/**
 * Mueve una cita. Verifica que el nuevo horario esté libre antes de tocar nada.
 * @returns {Promise<{exitoso:boolean, mensaje:string, cita?:object}>}
 */
async function modificarCita({ empresa, trabajador, cita, nuevaFecha, nuevaHora }) {
    if (!cita) {
        return { exitoso: false, mensaje: 'No encontré ninguna cita tuya para mover.' };
    }

    nuevaHora = normalizarHora(nuevaHora);

    const problema = validacion(nuevaFecha, nuevaHora);
    if (problema) return { exitoso: false, mensaje: problema };

    // Si la hora no cambió, no hay nada que hacer.
    if (nuevaFecha === cita.fecha && nuevaHora === cita.hora) {
        return { exitoso: false, mensaje: 'Esa es la misma hora que ya tienes.' };
    }

    const zona = zonaDe(empresa);
    const duracionMinutos = cita.duracion_minutos || 60;

    const inicioNuevo = zonedToUtc(nuevaFecha, nuevaHora, zona);
    const inicioViejo = zonedToUtc(cita.fecha, cita.hora, zona);
    const finViejo = new Date(inicioViejo.getTime() + duracionMinutos * 60 * 1000);

    // Mismas comprobaciones que al agendar (¿ya pasó? ¿dentro del horario?
    // ¿choca con otra cita o un bloqueo?), ignorando el rango que ocupa
    // esta misma cita.
    const comprobacion = await confirmarSlot({
        empresa,
        trabajador,
        fecha: nuevaFecha,
        hora: nuevaHora,
        duracionMinutos,
        ignorarIntervalo: { inicioMs: inicioViejo.getTime(), finMs: finViejo.getTime() }
    });

    if (!comprobacion.libre) {
        return {
            exitoso: false,
            mensaje: `No pude mover la cita a esa hora porque ${comprobacion.motivo}.`
        };
    }

    const { data: actualizada, error } = await supabase
        .from('citas')
        .update({
            fecha: nuevaFecha,
            hora: nuevaHora,
            inicio_utc: inicioNuevo.toISOString()
        })
        .eq('id', cita.id)
        .select()
        .single();

    if (error) {
        console.error('❌ No se pudo mover la cita en Supabase:', error.message);
        return { exitoso: false, mensaje: 'No pude mover la cita. Inténtalo de nuevo.' };
    }

    console.log(`↪️  Cita movida: ${cita.fecha} ${cita.hora} → ${nuevaFecha} ${nuevaHora}`);

    // Lista de espera: el hueco viejo quedó libre, se le ofrece al primero.
    try {
        const listaEspera = require('./listaEspera');
        await listaEspera.revisarLiberacion({
            empresa,
            trabajador,
            fecha: cita.fecha,
            hora: cita.hora,
            telefonoExcluido: cita.telefono_cliente || null
        });
    } catch (error) {
        console.warn('⚠️  Lista de espera (liberación):', error.message);
    }

    return {
        exitoso: true,
        mensaje: `Cita movida al ${nuevaFecha} a las ${nuevaHora}.`,
        cita: actualizada || cita
    };
}

module.exports = {
    agendarCita,
    cancelarCita,
    modificarCita,
    buscarCita,
    citaVigente,
    ESTADOS_VIGENTES
};
