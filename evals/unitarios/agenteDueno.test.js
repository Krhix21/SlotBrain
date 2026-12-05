// ============================================================
// Tests del modo dueño/staff/trabajador (agenteDueno.js).
//
// NO llaman al modelo: prueban las reglas que el CÓDIGO garantiza
// pase lo que pase con el LLM. Si el modelo se equivoca o lo engañan,
// estas reglas son la última línea de defensa:
//   - un trabajador solo ve y bloquea SU agenda,
//   - lo masivo o de día completo pide confirmación antes de escribir,
//   - una confirmación vieja (más de 10 min) ya no ejecuta nada,
//   - cada cambio queda en auditoria_agente.
//
// Correr: npm test  (corre todo evals/unitarios)
// ============================================================

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { instalarSupabaseFalso } = require('./fakeSupabase');
const falso = instalarSupabaseFalso();
const agente = require('../../agenteDueno');

const EMPRESA = { id: 'emp-1', nombre: 'Barbería Demo', zona_horaria: 'America/Bogota' };
const OTRA_EMPRESA = 'emp-2';
const FECHA = '2030-03-15';

const PROPIETARIO = { tipo: 'propietario', telefono: '573000000001' };
const CARLOS = { tipo: 'trabajador', trabajadorId: 't-carlos', telefono: '573000000002' };

function cita(id, trabajadorId, hora, nombre, extra = {}) {
    return {
        id, empresa_id: EMPRESA.id, trabajador_id: trabajadorId, fecha: FECHA, hora,
        nombre_cliente: nombre, nombre_servicio: 'Corte', estado: 'agendada', ...extra
    };
}

beforeEach(() => {
    falso.reiniciar({
        trabajadores: [
            { id: 't-carlos', empresa_id: EMPRESA.id, nombre: 'Carlos', activo: true, orden: 1 },
            { id: 't-luis', empresa_id: EMPRESA.id, nombre: 'Luis', activo: true, orden: 2 }
        ],
        citas: [
            cita('c1', 't-carlos', '09:00', 'Ana López'),
            cita('c2', 't-carlos', '11:00', 'Pedro Ruiz'),
            cita('c3', 't-luis', '10:00', 'María Gómez'),
            // De otra empresa: nunca debe aparecer.
            cita('c4', 't-otro', '12:00', 'Cliente Ajeno', { empresa_id: OTRA_EMPRESA })
        ],
        bloqueos: [],
        auditoria_agente: []
    });
});

const conv = () => ({ mensajes: [], pendingOwnerAction: null });
const correr = (nombre, args, rol = PROPIETARIO, c = conv()) =>
    agente.procesarToolDueno({ nombre, args, empresa: EMPRESA, rol, conv: c });

// ── Ver agenda ───────────────────────────────────────────────

test('propietario ve todas las citas de su empresa y ninguna de otra', async () => {
    const r = await correr('ver_agenda', { fecha: FECHA });
    assert.ok(r.exitoso);
    assert.match(r.mensaje, /Ana López/);
    assert.match(r.mensaje, /María Gómez/);
    assert.doesNotMatch(r.mensaje, /Cliente Ajeno/);
});

test('trabajador solo ve SU agenda', async () => {
    const r = await correr('ver_agenda', { fecha: FECHA }, CARLOS);
    assert.match(r.mensaje, /Ana López/);
    assert.doesNotMatch(r.mensaje, /María Gómez/, 'Carlos no debe ver citas de Luis');
});

test('trabajador no puede espiar la agenda de otro pidiéndola por nombre', async () => {
    const r = await correr('ver_agenda', { fecha: FECHA, profesional: 'Luis' }, CARLOS);
    assert.doesNotMatch(r.mensaje, /María Gómez/);
});

test('fecha que el modelo no convirtió a ISO ("el viernes") se rechaza, no se inventa', async () => {
    const r = await correr('ver_agenda', { fecha: 'el viernes' });
    assert.equal(r.exitoso, false);
});

// ── Marcar estado ────────────────────────────────────────────

test('marcar UNA cita como completada se aplica directo y queda auditado', async () => {
    const r = await correr('marcar_estado_cita', { estado: 'completada', fecha: FECHA, hora: '09:00' });
    assert.ok(r.exitoso);
    assert.equal(falso.db.citas.find(c => c.id === 'c1').estado, 'completada');
    assert.equal(falso.db.auditoria_agente.length, 1);
    assert.equal(falso.db.auditoria_agente[0].accion, 'marcar_estado_cita');
});

test('estado inventado por el modelo se rechaza sin escribir', async () => {
    const r = await correr('marcar_estado_cita', { estado: 'borrada', fecha: FECHA, hora: '09:00' });
    assert.equal(r.exitoso, false);
    assert.equal(falso.db.citas.find(c => c.id === 'c1').estado, 'agendada');
});

test('cancelar TODO el día pide confirmación y NO cancela nada todavía', async () => {
    const c = conv();
    const r = await correr('marcar_estado_cita', { estado: 'cancelada', fecha: FECHA, todo_el_dia: true }, PROPIETARIO, c);
    assert.match(r.mensaje, /Confirmas/i);
    assert.ok(c.pendingOwnerAction, 'debe quedar una acción pendiente');
    assert.equal(c.pendingOwnerAction.citaIds.length, 3);
    assert.ok(falso.db.citas.every(x => x.estado === 'agendada'), 'nada cambia antes del SÍ');
});

test('marcar varias citas a la vez (sin hora) pide confirmación', async () => {
    const c = conv();
    await correr('marcar_estado_cita', { estado: 'confirmada', fecha: FECHA }, PROPIETARIO, c);
    assert.ok(c.pendingOwnerAction);
    assert.ok(falso.db.citas.every(x => x.estado === 'agendada'));
});

test('al confirmar SÍ se aplica exactamente lo que se mostró', async () => {
    const c = conv();
    await correr('marcar_estado_cita', { estado: 'confirmada', fecha: FECHA }, PROPIETARIO, c);
    const r = await agente.confirmarPendingOwner({ empresa: EMPRESA, rol: PROPIETARIO, conv: c });
    assert.ok(r.exitoso);
    const confirmadas = falso.db.citas.filter(x => x.estado === 'confirmada').map(x => x.id).sort();
    assert.deepEqual(confirmadas, ['c1', 'c2', 'c3']);
    assert.equal(c.pendingOwnerAction, null);
});

test('una confirmación de hace más de 10 minutos caduca y no ejecuta nada', async () => {
    const c = conv();
    await correr('marcar_estado_cita', { estado: 'confirmada', fecha: FECHA }, PROPIETARIO, c);
    c.pendingOwnerAction.creadoEn -= 11 * 60 * 1000;
    assert.equal(agente.leerPendingOwner(c), null);
    const r = await agente.confirmarPendingOwner({ empresa: EMPRESA, rol: PROPIETARIO, conv: c });
    assert.equal(r.exitoso, false);
    assert.ok(falso.db.citas.every(x => x.estado === 'agendada'));
});

test('trabajador que cancela "todo el día" solo afecta SUS citas', async () => {
    const c = conv();
    await correr('marcar_estado_cita', { estado: 'cancelada', fecha: FECHA, todo_el_dia: true }, CARLOS, c);
    assert.deepEqual(c.pendingOwnerAction.citaIds.sort(), ['c1', 'c2']);
});

// ── Bloqueos ─────────────────────────────────────────────────

test('bloqueo de día completo pide confirmación antes de insertar', async () => {
    const c = conv();
    const r = await correr('crear_bloqueo', { fecha: FECHA, profesional: 'Luis' }, PROPIETARIO, c);
    assert.match(r.mensaje, /Confirmas/i);
    assert.equal(falso.db.bloqueos.length, 0);
    await agente.confirmarPendingOwner({ empresa: EMPRESA, rol: PROPIETARIO, conv: c });
    assert.equal(falso.db.bloqueos.length, 1);
    assert.equal(falso.db.bloqueos[0].trabajador_id, 't-luis');
});

test('bloqueo por horas se crea directo y queda auditado', async () => {
    const r = await correr('crear_bloqueo', { fecha: FECHA, hora_inicio: '2pm', hora_fin: '16:00', profesional: 'Luis' });
    assert.ok(r.exitoso, r.mensaje);
    assert.equal(falso.db.bloqueos[0].hora_inicio, '14:00');
    assert.equal(falso.db.auditoria_agente.length, 1);
});

test('trabajador no puede bloquear la agenda de otro: se bloquea la suya', async () => {
    await correr('crear_bloqueo', { fecha: FECHA, hora_inicio: '08:00', hora_fin: '10:00', profesional: 'Luis' }, CARLOS);
    assert.equal(falso.db.bloqueos[0].trabajador_id, 't-carlos');
});

test('propietario con varios profesionales debe decir a quién bloquear', async () => {
    const r = await correr('crear_bloqueo', { fecha: FECHA, hora_inicio: '08:00', hora_fin: '10:00' });
    assert.equal(r.exitoso, false);
    assert.equal(falso.db.bloqueos.length, 0);
});

// ── Buscar cliente ───────────────────────────────────────────

test('buscar cliente por nombre no devuelve clientes de otra empresa', async () => {
    const r = await correr('buscar_cliente_agenda', { nombre: 'cliente' });
    assert.doesNotMatch(r.mensaje, /Ajeno/);
});

test('tool desconocida no hace nada', async () => {
    const r = await correr('borrar_todo', {});
    assert.equal(r.exitoso, false);
});
