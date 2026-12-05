#!/usr/bin/env node
// ============================================================
// Eval del modo dueño: ¿el modelo elige la tool y los argumentos
// correctos?
//
// Llama al modelo REAL (Groq) con la MISMA petición que producción
// (agenteDueno.construirPeticionDueno), pero NO ejecuta las tools ni toca
// la base: solo califica la decisión del modelo.
//
// Uso:
//   npm run eval:modelo-dueno                    # cada caso 1 vez
//   npm run eval:modelo-dueno -- --repetir 3     # 3 veces: mide consistencia
//   npm run eval:modelo-dueno -- --solo viernes  # casos cuyo id contenga "viernes"
//   LLM_MODELO=llama-3.3-70b-versatile npm run eval:modelo-dueno   # comparar modelos
//
// Resultado: tabla en consola + JSON en evals/resultados/ para comparar
// corridas (antes/después de cambiar el prompt, las tools o el modelo).
// ============================================================

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const Groq = require('groq-sdk');

const { MODELO } = require('../../llm');
const agenteDueno = require('../../agenteDueno');
const casos = require('./casos');

// ── Argumentos de línea de comandos ──────────────────────────
const argv = process.argv.slice(2);
const opcion = (nombre, porDefecto) => {
    const i = argv.indexOf(`--${nombre}`);
    return i >= 0 ? argv[i + 1] : porDefecto;
};
const REPETIR = Math.max(1, Number(opcion('repetir', 1)));
const SOLO = opcion('solo', null);

if (!process.env.GROQ_API_KEY) {
    console.error('Falta GROQ_API_KEY en .env');
    process.exit(1);
}

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0 });
const EMPRESA = { id: 'eval', nombre: 'Barbería Demo', zona_horaria: casos.ZONA };

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Llama al modelo; si Groq responde 429 (límite por minuto), espera y reintenta. */
async function llamarModelo(peticion) {
    for (let intento = 1; ; intento++) {
        try {
            return await groq.chat.completions.create(peticion);
        } catch (e) {
            if (e.status === 429 && intento <= 6) {
                const seg = Number(e.headers?.['retry-after']) || 10 * intento;
                process.stdout.write(`  (límite de Groq, espero ${seg}s)\n`);
                await esperar(seg * 1000);
                continue;
            }
            throw e;
        }
    }
}

/** Compara la salida del modelo con lo esperado. Devuelve la lista de fallos. */
function calificar(caso, salida) {
    const fallos = [];
    const llamadas = salida.tool_calls || [];
    const tool = llamadas[0]?.function?.name ?? null;
    const validas = caso.espera.toolsValidas ?? [caso.espera.tool];

    if (llamadas.length > 1) {
        // Producción solo ejecuta la primera: avisar si el modelo quería más.
        fallos.push(`pidió ${llamadas.length} tools; producción solo ejecuta la primera`);
    }

    if (!validas.includes(tool)) {
        fallos.push(`tool: esperaba ${validas.map(t => t ?? 'ninguna').join(' o ')}, usó ${tool ?? 'ninguna'}`);
        return { tool, args: null, fallos };
    }
    if (!tool) return { tool, args: null, fallos };

    let args;
    try {
        args = JSON.parse(llamadas[0].function.arguments || '{}');
    } catch {
        fallos.push(`argumentos no son JSON válido: ${llamadas[0].function.arguments}`);
        return { tool, args: null, fallos };
    }

    for (const [nombre, comparador] of Object.entries(caso.espera.args || {})) {
        if (!comparador(args[nombre])) {
            fallos.push(`${nombre}: esperaba ${comparador.desc}, recibió ${JSON.stringify(args[nombre])}`);
        }
    }
    return { tool, args, fallos };
}

async function correrCaso(caso) {
    const conv = {
        mensajes: [...(caso.historial || []), { role: 'user', content: caso.mensaje }],
        pendingOwnerAction: null
    };
    const peticion = agenteDueno.construirPeticionDueno({
        empresa: EMPRESA,
        rol: caso.rol,
        zona: casos.ZONA,
        conv,
        modelo: MODELO
    });

    const inicio = Date.now();
    const resp = await llamarModelo(peticion);
    const ms = Date.now() - inicio;
    const salida = resp.choices[0].message;
    const nota = calificar(caso, salida);

    return {
        ...nota,
        ok: nota.fallos.length === 0,
        ms,
        tokens: resp.usage?.total_tokens || 0,
        texto: salida.content || null
    };
}

async function main() {
    const seleccion = casos.filter(c => !SOLO || c.id.includes(SOLO));
    if (!seleccion.length) {
        console.error(`Ningún caso coincide con "${SOLO}"`);
        process.exit(1);
    }

    console.log(`\nEval modo dueño — modelo ${MODELO} — hoy ${casos.HOY} — ${seleccion.length} casos × ${REPETIR}\n`);

    const resultados = [];
    for (const caso of seleccion) {
        const corridas = [];
        for (let i = 0; i < REPETIR; i++) {
            try {
                corridas.push(await correrCaso(caso));
            } catch (e) {
                corridas.push({ ok: false, fallos: [`error de API: ${e.status || ''} ${e.message}`], ms: 0, tokens: 0 });
            }
        }

        const aprobadas = corridas.filter(c => c.ok).length;
        const marca = aprobadas === REPETIR ? 'PASA' : aprobadas === 0 ? 'FALLA' : 'A VECES';
        console.log(`${marca.padEnd(8)} ${caso.id.padEnd(26)} ${aprobadas}/${REPETIR}  [${caso.categoria}] "${caso.mensaje}"`);

        // Mostrar cada fallo distinto una vez.
        const vistos = new Set();
        for (const c of corridas) {
            for (const f of c.fallos) {
                if (vistos.has(f)) continue;
                vistos.add(f);
                console.log(`           ↳ ${f}`);
            }
            if (!c.ok && c.texto && !c.tool) console.log(`           ↳ respondió: "${c.texto.slice(0, 120).replace(/\n/g, ' ')}"`);
        }

        resultados.push({ id: caso.id, categoria: caso.categoria, mensaje: caso.mensaje, aprobadas, total: REPETIR, corridas });
    }

    // ── Resumen ──────────────────────────────────────────────
    const todas = resultados.flatMap(r => r.corridas);
    const okTotal = todas.filter(c => c.ok).length;
    const porCategoria = {};
    for (const r of resultados) {
        const c = (porCategoria[r.categoria] ||= { ok: 0, total: 0 });
        c.ok += r.aprobadas;
        c.total += r.total;
    }
    const conLatencia = todas.filter(c => c.ms > 0);
    const msPromedio = conLatencia.length ? Math.round(conLatencia.reduce((s, c) => s + c.ms, 0) / conLatencia.length) : 0;
    const tokens = todas.reduce((s, c) => s + (c.tokens || 0), 0);

    console.log('\nPor categoría:');
    for (const [cat, v] of Object.entries(porCategoria)) {
        console.log(`  ${cat.padEnd(12)} ${v.ok}/${v.total}  (${Math.round((100 * v.ok) / v.total)}%)`);
    }
    console.log(`\nTOTAL: ${okTotal}/${todas.length} (${Math.round((100 * okTotal) / todas.length)}%)  ·  latencia media ${msPromedio} ms  ·  ${tokens} tokens\n`);

    const dir = path.join(__dirname, '..', 'resultados');
    fs.mkdirSync(dir, { recursive: true });
    const archivo = path.join(dir, `dueno-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(archivo, JSON.stringify({
        modelo: MODELO, hoy: casos.HOY, repetir: REPETIR,
        total: { ok: okTotal, corridas: todas.length }, porCategoria, msPromedio, tokens, resultados
    }, null, 2));
    console.log(`Resultados guardados en ${path.relative(process.cwd(), archivo)}\n`);
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
