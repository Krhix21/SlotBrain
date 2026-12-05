// ============================================================
// Agenda propia (sin Google Calendar): la disponibilidad sale de
// `citas` + `bloqueos`. Estos casos cubren los dos huecos que había:
//   1. Una cita que empieza ANTES del horario pedido y se le cruza
//      (10:00-11:00 vs. 10:30) no se veía al confirmar o mover.
//   2. Las citas 'agendada' (las del panel pueden quedar así) no ocupaban.
// ============================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { instalarSupabaseFalso } = require('./fakeSupabase');
const fake = instalarSupabaseFalso();

const disponibilidad = require('../../disponibilidad');
const agenda = require('../../agenda');
const { zonedToUtc } = require('../../tiempo');

const ZONA = 'America/Bogota';
const FECHA = '2030-03-05'; // martes, en el futuro
const empresa = { id: 'emp-1', nombre: 'Barbería', zona_horaria: ZONA };
const trabajador = { id: 'trab-1', nombre: 'Juan', empresa_id: 'emp-1', activo: true, orden: 0 };

function cita(hora, estado, extra = {}) {
    return {
        id: `cita-${hora}`,
        empresa_id: empresa.id,
        trabajador_id: trabajador.id,
        fecha: FECHA,
        hora,
        duracion_minutos: 60,
        inicio_utc: zonedToUtc(FECHA, hora, ZONA).toISOString(),
        estado,
        ...extra
    };
}

function reiniciar(citas = []) {
    fake.reiniciar({ trabajadores: [trabajador], citas, bloqueos: [] });
}

test('una cita en curso bloquea un horario que empieza a mitad de ella', async () => {
    reiniciar([cita('10:00', 'confirmada')]);
    const r = await disponibilidad.confirmarSlot({ empresa, trabajador, fecha: FECHA, hora: '10:30', duracionMinutos: 60 });
    assert.equal(r.libre, false);
});

test('justo al terminar la cita, el horario está libre', async () => {
    reiniciar([cita('10:00', 'confirmada')]);
    const r = await disponibilidad.confirmarSlot({ empresa, trabajador, fecha: FECHA, hora: '11:00', duracionMinutos: 60 });
    assert.equal(r.libre, true);
});

test("una cita 'agendada' (del panel) también ocupa", async () => {
    reiniciar([cita('15:00', 'agendada')]);
    const r = await disponibilidad.confirmarSlot({ empresa, trabajador, fecha: FECHA, hora: '15:00', duracionMinutos: 60 });
    assert.equal(r.libre, false);
});

test('una cita cancelada no ocupa', async () => {
    reiniciar([cita('15:00', 'cancelada')]);
    const r = await disponibilidad.confirmarSlot({ empresa, trabajador, fecha: FECHA, hora: '15:00', duracionMinutos: 60 });
    assert.equal(r.libre, true);
});

test('los slots del día excluyen la hora ocupada', async () => {
    reiniciar([cita('10:00', 'confirmada')]);
    const { slots } = await disponibilidad.slotsDeTrabajador({ trabajador, empresa, fecha: FECHA, duracionMinutos: 60 });
    const horas = slots.map(s => s.hora);
    assert.ok(!horas.includes('10:00'));
    assert.ok(!horas.includes('10:30'));
    assert.ok(horas.includes('11:00'));
});

test('agendar guarda la cita solo en la base, sin evento externo', async () => {
    reiniciar([]);
    const r = await agenda.agendarCita({
        empresa, trabajador,
        servicio: { id: 's1', nombre: 'Corte', duracion_minutos: 30 },
        fecha: FECHA, hora: '09:00', telefonoCliente: '573001112233', nombreCliente: 'Ana'
    });
    assert.equal(r.exitoso, true);
    assert.equal(fake.db.citas.length, 1);
    assert.equal(fake.db.citas[0].estado, 'confirmada');
    assert.ok(!('evento_google_id' in fake.db.citas[0]));
});

test('mover una cita a media hora después no choca consigo misma', async () => {
    const original = cita('10:00', 'confirmada', { telefono_cliente: '573001112233' });
    reiniciar([original]);
    const r = await agenda.modificarCita({ empresa, trabajador, cita: original, nuevaFecha: FECHA, nuevaHora: '10:30' });
    assert.equal(r.exitoso, true);
});

test('mover una cita encima de otra se rechaza', async () => {
    const mia = cita('09:00', 'confirmada', { telefono_cliente: '573001112233' });
    const otra = cita('12:00', 'confirmada', { id: 'otra', telefono_cliente: '573009998877' });
    reiniciar([mia, otra]);
    const r = await agenda.modificarCita({ empresa, trabajador, cita: mia, nuevaFecha: FECHA, nuevaHora: '12:30' });
    assert.equal(r.exitoso, false);
});
