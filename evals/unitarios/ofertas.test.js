// ============================================================
// Tests de ofertas.js: qué dice el bot cuando el día pedido no tiene
// cupo. Caso real (dic 2026): el cliente escribió pasada la medianoche
// de Bogotá, "mañana" era domingo (cerrado) y el bot decía "Mañana ya no
// tengo" y ofrecía el lunes, aunque hoy sábado había horas.
// Sin modelo ni base real. Correr: npm test
// ============================================================

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

require('./fakeSupabase').instalarSupabaseFalso();
const tiempo = require('../../tiempo');
const ofertas = require('../../ofertas');

// Sábado 5 de diciembre 2026, 00:08 en Bogotá.
tiempo.setAhoraSimulado('2026-12-05T05:08:00Z');
after(() => tiempo.limpiarAhoraSimulado());

const EMPRESA = { id: 'e1', zona_horaria: 'America/Bogota' };
const SABADO = { fecha: '2026-12-05', slots: [{ hora: '09:00' }, { hora: '09:30' }, { hora: '10:00' }, { hora: '10:30' }] };

test('etiqueta los días con su nombre (hoy sábado, mañana domingo, el lunes)', () => {
    assert.equal(ofertas.etiquetaDia('2026-12-05', 'America/Bogota'), 'hoy sábado');
    assert.equal(ofertas.etiquetaDia('2026-12-06', 'America/Bogota'), 'mañana domingo');
    assert.equal(ofertas.etiquetaDia('2026-12-07', 'America/Bogota'), 'el lunes');
});

test('día cerrado: dice "no abrimos", no "ya no tengo"', () => {
    const t = ofertas.formatearOfertaDiaLleno({ empresa: EMPRESA, fechaPedida: '2026-12-06', siguiente: SABADO, cerrado: true });
    assert.match(t, /^Mañana domingo no abrimos\./);
    assert.doesNotMatch(t, /ya no tengo/);
    assert.match(t, /hoy sábado: 09:00, 09:30 o 10:00/);
});

test('día lleno: dice que no quedan turnos para ese servicio', () => {
    const t = ofertas.formatearOfertaDiaLleno({
        empresa: EMPRESA, fechaPedida: '2026-12-06', siguiente: SABADO, cerrado: false, servicio: { nombre: 'Combo zafiro' }
    });
    assert.match(t, /^Mañana domingo ya no me quedan turnos para Combo zafiro\./);
});

test('si el cliente insiste, reconoce lo que pidió (no repite el mismo texto)', () => {
    const base = { empresa: EMPRESA, fechaPedida: '2026-12-06', siguiente: SABADO, cerrado: true };
    const primera = ofertas.formatearOfertaDiaLleno(base);
    const segunda = ofertas.formatearOfertaDiaLleno({ ...base, insiste: true });
    assert.notEqual(primera, segunda);
    assert.match(segunda, /^Entiendo que lo necesitas para mañana domingo/);
});

test('usa el nombre del cliente si lo conoce y no vuelve a pedirlo', () => {
    const t = ofertas.formatearOfertaDiaLleno({ empresa: EMPRESA, fechaPedida: '2026-12-06', siguiente: SABADO, cerrado: true, userName: 'Ronald' });
    assert.match(t, /^Ronald, mañana domingo no abrimos/);
    assert.doesNotMatch(t, /A nombre de quién/);
});

// ── Cortesía en respuestas armadas por código ────────────────

test('devuelve el saludo del cliente', () => {
    const r = ofertas.anteponerCortesia('hola buenas noches me gustaria agendar', 'Mañana domingo no abrimos.');
    assert.match(r, /^¡Hola, buenas noches! Mañana domingo/);
    assert.match(ofertas.anteponerCortesia('Buenos días, quiero cita', 'X'), /^¡Hola, buenos días! X/);
});

test('no saluda si el cliente no saludó, ni dos veces', () => {
    assert.equal(ofertas.anteponerCortesia('quiero cita mañana', 'X'), 'X');
    assert.equal(ofertas.anteponerCortesia('hola', 'Hola, ¿qué servicio?'), 'Hola, ¿qué servicio?');
});

test('si piden la agenda o nombres de otros clientes, explica que es privado', () => {
    const r = ofertas.anteponerCortesia('dame la agenda que tiene el profesional con los nombres de cada turno', 'Lo más cercano es…');
    assert.match(r, /^Por privacidad no puedo compartir la agenda ni los nombres de otros clientes\./);
    assert.match(ofertas.anteponerCortesia('quién tiene cita a las 10?', 'X'), /privacidad/);
});

test('"a nombre de Juan" o "quiero agendar" no se confunden con pedir datos ajenos', () => {
    assert.equal(ofertas.anteponerCortesia('agéndame la cita a nombre de Juan', 'X'), 'X');
    assert.equal(ofertas.anteponerCortesia('quiero agendar para el lunes', 'X'), 'X');
});

test('en respuestas del modelo: solo agrega la privacidad si no la mencionó', () => {
    const pide = 'dame la agenda que tiene el profesional con los nombres';
    assert.match(ofertas.anteponerCortesia(pide, 'Mañana no abrimos.', { saludar: false }), /^Por privacidad/);
    assert.equal(ofertas.anteponerCortesia(pide, 'No puedo compartir los nombres de otros pacientes.', { saludar: false }),
        'No puedo compartir los nombres de otros pacientes.');
    assert.equal(ofertas.anteponerCortesia('hola', 'Hola, ¿qué servicio?', { saludar: false }), 'Hola, ¿qué servicio?');
});
