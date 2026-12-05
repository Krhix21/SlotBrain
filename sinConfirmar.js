// ============================================================
// Citas sin confirmar → liberar el turno para la lista de espera.
//
// Si el cliente recibió el recordatorio y no respondió SÍ/NO a tiempo,
// el scheduler (notificaciones.js) le avisa al PROFESIONAL asignado
// (o al propietario si el profesional no tiene teléfono):
//
//   "Ana no confirmó su cita de hoy a las 15:00. Hay 1 persona en lista
//    de espera. ¿Libero el turno? SÍ / NO"
//
// Con SÍ: se cancela la cita, se avisa al cliente, y el hueco pasa
// solo a la lista de espera (calendar.cancelarCita → revisarLiberacion).
// Con NO: la cita sigue igual. Si el cliente confirma antes, no se
// libera nada.
//
// Políticas por empresa (empresas.politicas):
//   sin_confirmar_activo      (default true)
//   sin_confirmar_espera_min  minutos tras el recordatorio sin respuesta (45)
//   sin_confirmar_minimo_min  no avisar si falta menos que esto para la cita (30)
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const wa = require('./whatsappCloud');
const tiempo = require('./tiempo');
const conversaciones = require('./conversaciones');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const TIPO_PENDING = 'liberar_cita_sin_confirmar';
const CLAVE = 'sin_confirmar';

function politicasSinConfirmar(empresa) {
    const p = (empresa && typeof empresa.politicas === 'object' && empresa.politicas) || {};
    const num = (v, def) => (Number(v) > 0 ? Number(v) : def);
    return {
        activo: p.sin_confirmar_activo !== false,
        esperaMin: num(p.sin_confirmar_espera_min, 45),
        minimoMin: num(p.sin_confirmar_minimo_min, 30),
        recordatorioClienteHoras: Number(p.recordatorio_cliente_horas) >= 0 && p.recordatorio_cliente_horas != null
            ? Number(p.recordatorio_cliente_horas) : 2
    };
}

/**
 * Decide si hay que avisar por esta cita. Pura (sin base ni red) para
 * poder probarla en los tests unitarios.
 */
function debeAvisar(cita, empresa, ahoraMs) {
    const pol = politicasSinConfirmar(empresa);
    if (!pol.activo) return { avisar: false, motivo: 'desactivado en la empresa' };
    if (cita.estado && cita.estado !== 'agendada') return { avisar: false, motivo: `estado ${cita.estado}` };

    const notif = cita.notificaciones || {};
    if (notif[CLAVE]) return { avisar: false, motivo: 'ya se avisó' };
    if (notif.respuesta_cliente) return { avisar: false, motivo: 'el cliente ya respondió' };

    const recordatorio = notif[`cliente_${pol.recordatorioClienteHoras}h`];
    if (!recordatorio || recordatorio.estado !== 'enviado' || !recordatorio.ts) {
        return { avisar: false, motivo: 'el cliente no recibió recordatorio' };
    }

    const desdeRecordatorio = ahoraMs - Date.parse(recordatorio.ts);
    if (desdeRecordatorio < pol.esperaMin * 60 * 1000) return { avisar: false, motivo: 'aún en espera de respuesta' };

    const faltan = Date.parse(cita.inicio_utc) - ahoraMs;
    if (faltan < pol.minimoMin * 60 * 1000) return { avisar: false, motivo: 'muy cerca de la cita' };

    return { avisar: true, motivo: 'sin confirmar' };
}

async function citasCandidatas(ahoraMs) {
    const { data, error } = await supabase
        .from('citas')
        .select(`
            id, empresa_id, trabajador_id, nombre_cliente, telefono_cliente, bsuid,
            nombre_servicio, fecha, hora, inicio_utc, estado, notificaciones,
            trabajadores (id, nombre, telefono),
            empresas (id, nombre, zona_horaria, politicas)
        `)
        .eq('estado', 'agendada')
        .gt('inicio_utc', new Date(ahoraMs).toISOString())
        .lt('inicio_utc', new Date(ahoraMs + 24 * 60 * 60 * 1000).toISOString());
    if (error) {
        console.error('❌ Citas sin confirmar (consulta):', error.message);
        return [];
    }
    return data || [];
}

async function registrar(citaId, valor) {
    const { data } = await supabase.from('citas').select('notificaciones').eq('id', citaId).maybeSingle();
    const actuales = (data && data.notificaciones) || {};
    actuales[CLAVE] = { ...(actuales[CLAVE] || {}), ...valor };
    await supabase.from('citas').update({ notificaciones: actuales }).eq('id', citaId);
}

function horaDeDb(hora) {
    return String(hora || '').slice(0, 5);
}

async function personasEnEspera({ empresaId, trabajadorId, fecha, hora }) {
    const { data } = await supabase
        .from('lista_espera')
        .select('trabajador_id, hora_deseada')
        .eq('empresa_id', empresaId)
        .eq('fecha', fecha)
        .eq('estado', 'activa');
    return (data || []).filter(r =>
        horaDeDb(r.hora_deseada) === horaDeDb(hora)
        && (!r.trabajador_id || r.trabajador_id === trabajadorId)
    ).length;
}

/** Profesional asignado; si no tiene teléfono, el propietario. */
async function destinatario(cita) {
    if (cita.trabajadores?.telefono) {
        return { telefono: cita.trabajadores.telefono, quien: 'profesional' };
    }
    const notificaciones = require('./notificaciones');
    const dueno = await notificaciones.destinoDueno(cita.empresa_id);
    return dueno ? { telefono: dueno, quien: 'propietario' } : null;
}

function textoAviso({ cita, quien, enEspera }) {
    const zona = cita.empresas?.zona_horaria || tiempo.ZONA_POR_DEFECTO;
    const cuando = `${tiempo.formatearFechaCercana(cita.fecha, zona)} a las ${horaDeDb(cita.hora)}`;
    const con = quien === 'propietario' && cita.trabajadores?.nombre ? ` con ${cita.trabajadores.nombre}` : '';
    const espera = enEspera > 0
        ? `Hay ${enEspera} persona(s) en lista de espera para esa hora: si la liberas, se le ofrece al primero.`
        : 'No hay nadie en lista de espera para esa hora, pero el turno quedará libre para otros clientes.';
    return `⚠️ ${cita.nombre_cliente || 'El cliente'} no confirmó su cita de ${cita.nombre_servicio || 'servicio'} ` +
        `${cuando}${con}.\n${espera}\n¿Libero el turno? Responde SÍ para cancelarla o NO para mantenerla.`;
}

/** Avisa por una cita. Devuelve info del aviso o null si no se envió. */
async function avisar(cita, ahoraMs) {
    const dest = await destinatario(cita);
    if (!dest) {
        await registrar(cita.id, { estado: 'fallido', motivo: 'ni el profesional ni el propietario tienen teléfono', ts: new Date(ahoraMs).toISOString() });
        return null;
    }

    const notificaciones = require('./notificaciones');
    const botNum = await notificaciones.phoneNumberIdDe(cita.empresa_id);
    if (!botNum?.phone_number_id || !botNum?.telefono) return null;

    // No pisar otra acción que la persona tenga pendiente de responder:
    // se reintenta en el siguiente ciclo.
    const agenteDueno = require('./agenteDueno');
    const conv = await conversaciones.cargar(botNum.telefono, dest.telefono);
    if (agenteDueno.leerPendingOwner(conv)) return null;

    const enEspera = await personasEnEspera({
        empresaId: cita.empresa_id, trabajadorId: cita.trabajador_id, fecha: cita.fecha, hora: cita.hora
    });
    const texto = textoAviso({ cita, quien: dest.quien, enEspera });

    const intento = await wa.enviarMensajeTexto(dest.telefono, texto, botNum.phone_number_id, { diagnostico: true });
    if (!intento?.enviado && !intento?.capturado) {
        await registrar(cita.id, {
            estado: 'fallido',
            motivo: intento?.error ? `[${intento.error.tipo}] ${intento.error.motivo}` : 'el aviso no salió',
            ts: new Date(ahoraMs).toISOString()
        });
        return null;
    }

    conv.pendingOwnerAction = {
        tipo: TIPO_PENDING,
        citaId: cita.id,
        creadoEn: Date.now(),
        // Vale hasta la hora de la cita (no los 10 min de las otras acciones).
        expiraEn: Date.parse(cita.inicio_utc),
        resumen: `liberar la cita sin confirmar de ${cita.nombre_cliente} (${cita.fecha} ${horaDeDb(cita.hora)})`
    };
    conversaciones.agregarMensaje(conv, 'assistant', texto);
    await conversaciones.guardar(botNum.telefono, dest.telefono, conv);

    await registrar(cita.id, { estado: 'avisado', a: dest.quien, ts: new Date(ahoraMs).toISOString() });
    console.log(`⚠️  Cita sin confirmar ${cita.id}: aviso al ${dest.quien}.`);
    return { citaId: cita.id, para: dest.telefono, quien: dest.quien, telefonoBot: botNum.telefono, phoneNumberId: botNum.phone_number_id };
}

/** Ciclo del scheduler. Devuelve los avisos enviados. */
async function revisar() {
    const ahoraMs = tiempo.ahoraMs();
    const avisos = [];
    for (const cita of await citasCandidatas(ahoraMs)) {
        if (!debeAvisar(cita, cita.empresas, ahoraMs).avisar) continue;
        try {
            const aviso = await avisar(cita, ahoraMs);
            if (aviso) avisos.push(aviso);
        } catch (e) {
            console.error(`❌ Cita sin confirmar ${cita.id}:`, e.message);
        }
    }
    return avisos;
}

/** Respuesta SÍ: libera la cita. Lo llama agenteDueno.confirmarPendingOwner. */
async function liberar({ empresa, rol, citaId }) {
    const { data: cita } = await supabase.from('citas').select('*').eq('id', citaId).maybeSingle();
    if (!cita) return { exitoso: false, mensaje: 'No encontré esa cita.' };

    if (rol?.tipo === 'trabajador' && rol.trabajadorId && cita.trabajador_id !== rol.trabajadorId) {
        return { exitoso: false, mensaje: 'Esa cita no es de tu agenda.' };
    }
    if (cita.estado === 'confirmada') {
        return { exitoso: true, mensaje: `Buenas noticias: ${cita.nombre_cliente} ya confirmó. La cita sigue en pie.` };
    }
    if (cita.estado !== 'agendada') {
        return { exitoso: false, mensaje: 'Esa cita ya no está vigente.' };
    }
    if (cita.inicio_utc && Date.parse(cita.inicio_utc) <= tiempo.ahoraMs()) {
        return { exitoso: false, mensaje: 'Esa cita ya empezó; no la libero.' };
    }

    const disponibilidad = require('./disponibilidad');
    const calendar = require('./calendar');
    const trabajador = (await disponibilidad.obtenerTrabajadores(empresa.id, false))
        .find(t => t.id === cita.trabajador_id) || null;

    const r = await calendar.cancelarCita({
        empresa, trabajador, cita,
        canceladoPor: rol?.tipo || 'sistema',
        motivo: 'no confirmó a tiempo'
    });
    if (!r.exitoso) return { exitoso: false, mensaje: r.mensaje || 'No pude liberar la cita.' };

    await registrar(cita.id, { decision: 'liberada', decisionTs: new Date(tiempo.ahoraMs()).toISOString() });

    // El recordatorio viejo ya no aplica: un "sí" tardío no debe "confirmar".
    if (cita.telefono_cliente) {
        await supabase.from('conversaciones')
            .update({ pending_reminder: null })
            .eq('telefono_cliente', cita.telefono_cliente)
            .eq('pending_reminder->>citaId', cita.id);
    }

    // Aviso al cliente (best-effort).
    const destinoCliente = cita.telefono_cliente || cita.bsuid;
    if (destinoCliente) {
        try {
            const notificaciones = require('./notificaciones');
            const botNum = await notificaciones.phoneNumberIdDe(empresa.id);
            const zona = empresa.zona_horaria || tiempo.ZONA_POR_DEFECTO;
            await wa.enviarMensajeTexto(
                destinoCliente,
                `Hola ${cita.nombre_cliente || ''} 👋 Como no recibimos tu confirmación, liberamos tu cita de ` +
                `${cita.nombre_servicio || 'servicio'} ${tiempo.formatearFechaCercana(cita.fecha, zona)} a las ${horaDeDb(cita.hora)}. ` +
                'Si aún quieres venir, escríbenos y te buscamos otro horario.',
                botNum?.phone_number_id,
                { diagnostico: true }
            );
        } catch (e) {
            console.warn('⚠️  Aviso al cliente (cita liberada):', e.message);
        }
    }

    const agenteDueno = require('./agenteDueno');
    await agenteDueno.registrarAuditoria({
        empresaId: empresa.id,
        rol,
        accion: TIPO_PENDING,
        detalle: { fecha: cita.fecha, hora: horaDeDb(cita.hora), cliente: cita.nombre_cliente },
        citaId: cita.id
    });

    const { data: ofertas } = await supabase
        .from('lista_espera')
        .select('nombre_cliente, hora_deseada, trabajador_id')
        .eq('empresa_id', empresa.id)
        .eq('fecha', cita.fecha)
        .eq('estado', 'avisada');
    const ofrecida = (ofertas || []).find(o =>
        horaDeDb(o.hora_deseada) === horaDeDb(cita.hora)
        && (!o.trabajador_id || o.trabajador_id === cita.trabajador_id));

    return {
        exitoso: true,
        mensaje: `Listo, liberé la cita de ${cita.nombre_cliente} (${horaDeDb(cita.hora)}) y le avisé.` +
            (ofrecida
                ? ` El turno se le ofreció a ${ofrecida.nombre_cliente || 'la primera persona'} de la lista de espera.`
                : ' No había nadie en lista de espera para esa hora: el turno quedó libre.')
    };
}

/** Respuesta NO: la cita se mantiene. */
async function mantener({ citaId }) {
    await registrar(citaId, { decision: 'mantenida', decisionTs: new Date(tiempo.ahoraMs()).toISOString() });
    return { exitoso: true, mensaje: 'Ok, mantengo la cita como está.' };
}

module.exports = { TIPO_PENDING, politicasSinConfirmar, debeAvisar, revisar, liberar, mantener };
