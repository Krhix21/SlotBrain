// ============================================================
// Indicador "escribiendo..." de WhatsApp (typing_indicator).
// Sin red: fetch y timers simulados. Correr: npm test
// ============================================================

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

require('./fakeSupabase').instalarSupabaseFalso();
process.env.META_TOKENS_JSON = JSON.stringify({ 'pnid-1': 'token-prueba' });
const whatsapp = require('../../whatsappCloud');
const bot = require('../../bot');

function capturarFetch() {
    const cuerpos = [];
    const original = global.fetch;
    global.fetch = async (_url, opciones) => {
        cuerpos.push(JSON.parse(opciones.body));
        return { json: async () => ({ success: true }) };
    };
    return { cuerpos, restaurar: () => { global.fetch = original; } };
}

test('marcar como leído sin indicador (igual que antes)', async () => {
    const f = capturarFetch();
    try {
        await whatsapp.marcarComoLeido('wamid.1', 'pnid-1');
        assert.deepEqual(f.cuerpos[0], { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.1' });
    } finally { f.restaurar(); }
});

test('con mostrarEscribiendo agrega typing_indicator { type: "text" }', async () => {
    const f = capturarFetch();
    try {
        await whatsapp.marcarComoLeido('wamid.1', 'pnid-1', true);
        assert.deepEqual(f.cuerpos[0].typing_indicator, { type: 'text' });
        assert.equal(f.cuerpos[0].status, 'read');
    } finally { f.restaurar(); }
});

test('mientras el modelo piensa, "escribiendo..." se renueva cada 20 s y se detiene al terminar', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const original = whatsapp.marcarComoLeido;
    const llamadas = [];
    whatsapp.marcarComoLeido = async (...args) => { llamadas.push(args); };
    try {
        let terminar;
        const tarea = new Promise(r => { terminar = r; });
        const pendiente = bot.conEscribiendo({ messageId: 'wamid.9', phoneNumberId: 'pnid-1' }, () => tarea);
        assert.equal(llamadas.length, 1, 'se muestra al empezar');
        assert.deepEqual(llamadas[0], ['wamid.9', 'pnid-1', true]);
        mock.timers.tick(20000);
        mock.timers.tick(20000);
        assert.equal(llamadas.length, 3, 'se renueva cada 20 s');
        terminar('respuesta');
        assert.equal(await pendiente, 'respuesta');
        mock.timers.tick(60000);
        assert.equal(llamadas.length, 3, 'deja de renovarse al terminar');
    } finally {
        whatsapp.marcarComoLeido = original;
        mock.timers.reset();
    }
});

test('si falla la tarea, igual deja de renovar; sin messageId no hace nada', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const original = whatsapp.marcarComoLeido;
    const llamadas = [];
    whatsapp.marcarComoLeido = async (...args) => { llamadas.push(args); };
    try {
        await assert.rejects(bot.conEscribiendo({ messageId: 'w', phoneNumberId: 'p' }, async () => { throw new Error('429'); }), /429/);
        mock.timers.tick(60000);
        assert.equal(llamadas.length, 1);
        assert.equal(await bot.conEscribiendo({ messageId: null }, async () => 'ok'), 'ok');
        assert.equal(llamadas.length, 1, 'sin messageId (evals/pruebas) no llama a Meta');
    } finally {
        whatsapp.marcarComoLeido = original;
        mock.timers.reset();
    }
});
