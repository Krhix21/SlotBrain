// ============================================================
// Tests de sinConfirmar.js (citas sin confirmar → liberar turno).
// Sin modelo y con Supabase falso en memoria. Correr: npm test
// ============================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { instalarSupabaseFalso } = require('./fakeSupabase');
const falso = instalarSupabaseFalso();
const sinConfirmar = require('../../sinConfirmar');
const agente = require('../../agenteDueno');

const MIN = 60 * 1000;
const AHORA = Date.parse('2030-03-04T14:00:00Z');
const EMPRESA = { id: 'emp-1', nombre: 'Demo', zona_horaria: 'America/Bogota', politicas: {} };

function cita(extra = {}) {
    return {
        id: 'c1',
        estado: 'agendada',
        inicio_utc: new Date(AHORA + 60 * MIN).toISOString(),
        notificaciones: { cliente_2h: { estado: 'enviado', ts: new Date(AHORA - 50 * MIN).toISOString() } },
        ...extra
    };
}

const decide = (c, empresa = EMPRESA) => sinConfirmar.debeAvisar(c, empresa, AHORA);

// ── Cuándo avisar ────────────────────────────────────────────

test('avisa: recordatorio enviado hace 50 min, sin respuesta, faltan 60 min', () => {
    assert.equal(decide(cita()).avisar, true);
});

test('no avisa si el cliente ya respondió', () => {
    const c = cita();
    c.notificaciones.respuesta_cliente = { valor: 'si' };
    assert.equal(decide(c).avisar, false);
});

test('no avisa si la cita ya está confirmada', () => {
    assert.equal(decide(cita({ estado: 'confirmada' })).avisar, false);
});

test('no avisa dos veces', () => {
    const c = cita();
    c.notificaciones.sin_confirmar = { estado: 'avisado' };
    assert.equal(decide(c).avisar, false);
});

test('no avisa si el recordatorio no llegó al cliente', () => {
    const c = cita({ notificaciones: { cliente_2h: { estado: 'fallido', ts: new Date(AHORA - 50 * MIN).toISOString() } } });
    assert.equal(decide(c).avisar, false);
});

test('espera 45 min tras el recordatorio antes de avisar', () => {
    const c = cita({ notificaciones: { cliente_2h: { estado: 'enviado', ts: new Date(AHORA - 20 * MIN).toISOString() } } });
    assert.equal(decide(c).avisar, false);
});

test('no avisa si faltan menos de 30 min (ya no da tiempo de reofrecer)', () => {
    assert.equal(decide(cita({ inicio_utc: new Date(AHORA + 20 * MIN).toISOString() })).avisar, false);
});

test('respeta las políticas de la empresa (desactivado y tiempos propios)', () => {
    assert.equal(decide(cita(), { ...EMPRESA, politicas: { sin_confirmar_activo: false } }).avisar, false);
    assert.equal(decide(cita(), { ...EMPRESA, politicas: { sin_confirmar_espera_min: 60 } }).avisar, false);
    const rec3h = cita({ notificaciones: { cliente_3h: { estado: 'enviado', ts: new Date(AHORA - 50 * MIN).toISOString() } } });
    assert.equal(decide(rec3h, { ...EMPRESA, politicas: { recordatorio_cliente_horas: 3 } }).avisar, true);
});

// ── La pregunta vale hasta la hora de la cita ────────────────

test('la acción pendiente con expiraEn no caduca a los 10 minutos', () => {
    const conv = { pendingOwnerAction: { tipo: sinConfirmar.TIPO_PENDING, creadoEn: Date.now() - 30 * MIN, expiraEn: Date.now() + 30 * MIN } };
    assert.ok(agente.leerPendingOwner(conv));
});

test('la acción pendiente caduca al llegar la hora de la cita', () => {
    const conv = { pendingOwnerAction: { tipo: sinConfirmar.TIPO_PENDING, creadoEn: Date.now() - 90 * MIN, expiraEn: Date.now() - 1 } };
    assert.equal(agente.leerPendingOwner(conv), null);
});

// ── Liberar: casos en que NO se cancela ──────────────────────

test('un profesional no puede liberar una cita de otro', async () => {
    falso.reiniciar({ citas: [{ id: 'c9', trabajador_id: 't-luis', estado: 'agendada', nombre_cliente: 'Ana' }] });
    const r = await sinConfirmar.liberar({ empresa: EMPRESA, rol: { tipo: 'trabajador', trabajadorId: 't-carlos' }, citaId: 'c9' });
    assert.equal(r.exitoso, false);
    assert.equal(falso.db.citas[0].estado, 'agendada');
});

test('si el cliente confirmó mientras tanto, no se libera', async () => {
    falso.reiniciar({ citas: [{ id: 'c9', trabajador_id: 't-carlos', estado: 'confirmada', nombre_cliente: 'Ana' }] });
    const r = await sinConfirmar.liberar({ empresa: EMPRESA, rol: { tipo: 'trabajador', trabajadorId: 't-carlos' }, citaId: 'c9' });
    assert.match(r.mensaje, /ya confirmó/);
    assert.equal(falso.db.citas[0].estado, 'confirmada');
});

test('responder NO deja la cita igual y registra la decisión', async () => {
    falso.reiniciar({ citas: [{ id: 'c9', estado: 'agendada', notificaciones: {} }] });
    const conv = { pendingOwnerAction: { tipo: sinConfirmar.TIPO_PENDING, citaId: 'c9', creadoEn: Date.now(), expiraEn: Date.now() + 60 * MIN } };
    const r = await agente.rechazarPendingOwner({ conv });
    assert.match(r.mensaje, /mantengo/);
    assert.equal(conv.pendingOwnerAction, null);
    assert.equal(falso.db.citas[0].estado, 'agendada');
    assert.equal(falso.db.citas[0].notificaciones.sin_confirmar.decision, 'mantenida');
});
