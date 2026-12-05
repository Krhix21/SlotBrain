#!/usr/bin/env node
// ============================================================
// Eval end-to-end del paso a una persona (escalamiento), sin Meta.
//
// Comprueba que:
//   - el MODELO entiende cuándo el cliente quiere una persona (sin buscar
//     palabras sueltas): "pásame con alguien de verdad" sí, "¿cuánto
//     cuesta por persona?" no,
//   - el dueño recibe el aviso con el número del cliente,
//   - el agente NUNCA se queda callado: sigue atendiendo después,
//   - no avisa dos veces, y los chats que quedaron "pausados" con la
//     versión anterior vuelven a recibir respuesta.
//
// Usa la empresa de PRUEBA, teléfonos falsos (5799…) y borra todo al final.
// Uso: npm run eval:escalamiento   (o --solo <id>)
// ============================================================

const path = require('path');
const raiz = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(raiz, '.env') });

const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

// Envío a WhatsApp interceptado (antes de cargar el bot).
const wa = require(path.join(raiz, 'whatsappCloud.js'));
const enviados = [];
wa.enviarMensajeTexto = async (para, texto) => {
    enviados.push({ para, texto: String(texto || '') });
    return { enviado: true, capturado: true };
};
wa.marcarComoLeido = async () => null;

const bot = require(path.join(raiz, 'bot'));
const notificaciones = require(path.join(raiz, 'notificaciones'));

// Avisos al dueño capturados (no depende de que la empresa tenga dueño con teléfono).
const avisos = [];
notificaciones.avisarDueno = async ({ tipo, texto }) => { avisos.push({ tipo, texto }); };

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const argv = process.argv.slice(2);
const SOLO = argv.includes('--solo') ? argv[argv.indexOf('--solo') + 1] : null;
const EMPRESA_NOMBRE = 'Clinica Sonrisa Dental (PRUEBA)';
const BOT = { telefono: '573000000097', phone_number_id: 'sbx-test-escalamiento' };
const sufijo = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const telDe = n => '5799' + String(n).padStart(2, '0') + sufijo;

const avisoA = tel => avisos.filter(a => a.tipo === 'escalamiento' && a.texto.includes(`+${tel}`));
// "Tengo problemas técnicos" = el modelo falló (ej. 429): no cuenta como respuesta.
const respondio = r => r.length > 0 && r.every(t => t.trim().length > 0 && !/problemas t[eé]cnicos/i.test(t));

const CASOS = [
    {
        id: 'pide-persona',
        pasos: ['quiero hablar con una persona por favor'],
        verificar: ({ tel, porPaso, conv }) => [
            [avisoA(tel).length === 1, 'el dueño recibe 1 aviso con el número del cliente'],
            [/avis/i.test(porPaso[0].join(' ')), 'el agente le dice al cliente que avisó al equipo'],
            [conv?.bot_pausado === true, 'queda marcado "equipo avisado"']
        ]
    },
    {
        id: 'pide-persona-sin-la-palabra',
        pasos: ['esto no me sirve, pásame con alguien de verdad'],
        verificar: ({ tel }) => [[avisoA(tel).length === 1, 'entiende la intención aunque no diga "persona"']]
    },
    {
        id: 'reclamo-que-no-resuelve',
        pasos: ['me cobraron dos veces la consulta de ayer, necesito que alguien lo revise'],
        verificar: ({ tel }) => [[avisoA(tel).length === 1, 'un reclamo de cobro se pasa al equipo']]
    },
    {
        id: 'precio-por-persona',
        pasos: ['¿cuánto cuesta la limpieza dental por persona?'],
        verificar: ({ tel, porPaso }) => [
            [avisoA(tel).length === 0, 'NO avisa al dueño por "por persona"'],
            [respondio(porPaso[0]), 'responde la pregunta']
        ]
    },
    {
        id: 'cita-para-una-persona',
        pasos: ['necesito una cita de limpieza para una persona, mi mamá'],
        verificar: ({ tel, porPaso }) => [
            [avisoA(tel).length === 0, 'NO avisa al dueño por "para una persona"'],
            [respondio(porPaso[0]), 'sigue con la reserva']
        ]
    },
    {
        id: 'sigue-atendiendo-despues',
        pasos: ['quiero hablar con alguien del equipo', 'bueno, mientras tanto quiero una limpieza dental para mañana', 'igual quiero hablar con una persona'],
        verificar: ({ tel, porPaso }) => [
            [respondio(porPaso[1]) && !/avis/i.test(porPaso[1].join(' ')), 'después del aviso responde la reserva (el agente no se calla)'],
            [avisoA(tel).length === 1, 'no avisa dos veces al dueño']
        ]
    },
    {
        id: 'chat-pausado-de-antes',
        sembrarPausado: true,
        pasos: ['hola, quiero agendar una limpieza dental para mañana'],
        verificar: ({ porPaso }) => [[respondio(porPaso[0]), 'un chat que quedó "pausado" con la versión anterior vuelve a recibir respuesta del agente']]
    }
];

(async () => {
    const telefonos = [];
    const resultados = [];
    try {
        const { data: emp } = await supabase.from('empresas').select('id, nombre').ilike('nombre', EMPRESA_NOMBRE).single();
        if (!emp || /xheros/i.test(emp.nombre)) throw new Error('Se necesita la empresa de PRUEBA');
        await supabase.from('numeros_bot').delete().eq('phone_number_id', BOT.phone_number_id);
        await supabase.from('numeros_bot').insert({ ...BOT, empresa_id: emp.id, etiqueta: 'pruebas escalamiento', activo: true, modo: 'prueba' });

        console.log(`\nEval paso a una persona — ${emp.nombre} — sin Meta\n`);
        let n = 0;
        for (const caso of CASOS.filter(c => !SOLO || c.id.includes(SOLO))) {
            const tel = telDe(++n);
            telefonos.push(tel);
            if (caso.sembrarPausado) {
                await supabase.from('conversaciones').insert({ telefono_bot: BOT.telefono, telefono_cliente: tel, mensajes: [], bot_pausado: true });
            }
            console.log('─'.repeat(70) + `\n${caso.id}`);
            const porPaso = [];
            for (const paso of caso.pasos) {
                const antes = enviados.length;
                await bot.procesarMensajeWhatsapp({ telefonoBot: BOT.telefono, phoneNumberId: BOT.phone_number_id, telefonoCliente: tel, texto: paso });
                const r = enviados.slice(antes).filter(e => e.para === tel).map(e => e.texto);
                porPaso.push(r);
                console.log(`  cliente: ${paso}`);
                console.log(`  bot    : ${r.length ? r.join(' / ').replace(/\n/g, ' | ') : '(SIN RESPUESTA)'}`);
            }
            const { data: conv } = await supabase.from('conversaciones').select('bot_pausado').eq('telefono_cliente', tel).maybeSingle();
            for (const a of avisoA(tel)) console.log(`  dueño  : ${a.texto}`);
            const chequeos = caso.verificar({ tel, porPaso, conv }).map(([ok, texto]) => ({ ok: !!ok, texto }));
            for (const c of chequeos) console.log(`  ${c.ok ? '✔' : '✘'} ${c.texto}`);
            resultados.push({ id: caso.id, ok: chequeos.every(c => c.ok), chequeos, porPaso });
        }

        const ok = resultados.filter(r => r.ok).length;
        console.log('\n' + '═'.repeat(70));
        for (const r of resultados) console.log(`${r.ok ? 'PASA ' : 'FALLA'}  ${r.id}`);
        console.log(`\nTOTAL: ${ok}/${resultados.length}`);
        const dir = path.join(__dirname, '..', 'resultados');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `escalamiento-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(resultados, null, 2));
        if (ok < resultados.length) process.exitCode = 1;
    } catch (e) {
        console.error('\nERROR: ' + e.message);
        process.exitCode = 1;
    } finally {
        if (telefonos.length) {
            await supabase.from('citas').delete().in('telefono_cliente', telefonos);
            await supabase.from('conversaciones').delete().in('telefono_cliente', telefonos);
            await supabase.from('lista_espera').delete().in('telefono_cliente', telefonos);
        }
        await supabase.from('numeros_bot').delete().eq('phone_number_id', BOT.phone_number_id);
        console.log('Limpieza: borradas las conversaciones, citas y el número de prueba.');
        process.exit(process.exitCode || 0);
    }
})();
