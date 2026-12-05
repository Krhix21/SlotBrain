// ============================================================
// Tests del adaptador de llm.js (formato OpenAI ↔ API de Claude).
// Sin red: solo se prueba la traducción. Correr: npm test
// ============================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.LLM_PROVEEDOR = 'claude';
const llm = require('../../llm');

const TOOL = {
    type: 'function',
    function: {
        name: 'ver_slots',
        description: 'Horarios libres',
        parameters: { type: 'object', properties: { fecha: { type: 'string' } }, required: ['fecha'] }
    }
};

test('por defecto usa Claude Haiku 5.5 (el más económico)', () => {
    if (!process.env.LLM_MODELO) assert.equal(llm.MODELO, 'claude-haiku-5-5');
});

test('el system va aparte y la conversación empieza y termina con el usuario', () => {
    const { system, messages } = llm.mensajesParaClaude([
        { role: 'system', content: 'Eres el agente.' },
        { role: 'assistant', content: '¡Hola! ¿En qué te ayudo?' },
        { role: 'user', content: 'quiero una cita' }
    ]);
    assert.equal(system, 'Eres el agente.');
    assert.equal(messages[0].role, 'user');
    assert.equal(messages[messages.length - 1].role, 'user');
    assert.ok(!messages.some(m => m.role === 'system'));
});

test('no termina en el asistente (Claude no acepta prefill)', () => {
    const { messages } = llm.mensajesParaClaude([
        { role: 'user', content: 'hola' },
        { role: 'assistant', content: 'hola, ¿qué servicio?' }
    ]);
    assert.equal(messages[messages.length - 1].role, 'user');
});

test('tools: parameters → input_schema; una tool por mensaje; sin temperature', () => {
    const p = llm.peticionParaClaude({
        model: 'claude-haiku-5-5', temperature: 0.5, tool_choice: 'auto', tools: [TOOL],
        messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'hola' }]
    });
    assert.deepEqual(p.tools[0], {
        name: 'ver_slots', description: 'Horarios libres',
        input_schema: { type: 'object', properties: { fecha: { type: 'string' } }, required: ['fecha'] }
    });
    assert.deepEqual(p.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
    assert.equal(p.temperature, undefined);
    assert.equal(p.system, 'S');
    assert.ok(p.max_tokens >= 1024, 'deja margen para el pensamiento');
    assert.ok(p.output_config.effort);
});

test('respuesta con tool_use → tool_calls con argumentos en JSON', () => {
    const r = llm.respuestaComoOpenAI({
        model: 'claude-haiku-5-5',
        stop_reason: 'tool_use',
        content: [
            { type: 'thinking', thinking: '', signature: 'x' },
            { type: 'tool_use', id: 'tu_1', name: 'ver_slots', input: { fecha: '2026-12-06' } }
        ],
        usage: { input_tokens: 100, output_tokens: 20 }
    });
    const tc = r.choices[0].message.tool_calls[0];
    assert.equal(tc.function.name, 'ver_slots');
    assert.deepEqual(JSON.parse(tc.function.arguments), { fecha: '2026-12-06' });
    assert.equal(r.usage.total_tokens, 120);
});

test('respuesta de texto: lee los bloques por tipo (puede empezar con thinking)', () => {
    const r = llm.respuestaComoOpenAI({
        stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: '¡Hola! ¿Qué servicio?' }],
        usage: { input_tokens: 1, output_tokens: 1 }
    });
    assert.equal(r.choices[0].message.content, '¡Hola! ¿Qué servicio?');
    assert.equal(r.choices[0].message.tool_calls, undefined);
});

test('si Claude se niega (refusal) no se ejecuta ninguna tool', () => {
    const r = llm.respuestaComoOpenAI({
        stop_reason: 'refusal',
        content: [{ type: 'tool_use', id: 't', name: 'cancelar_cita', input: {} }],
        usage: {}
    });
    assert.equal(r.choices[0].message.tool_calls, undefined);
});

// ── Interruptor por empresa (panel → politicas.llm_proveedor) ──

test('la empresa puede elegir groq o claude si hay clave', () => {
    const antes = { a: process.env.ANTHROPIC_API_KEY, g: process.env.GROQ_API_KEY };
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.GROQ_API_KEY = 'gsk-test';
    try {
        assert.equal(llm.proveedorDe({ politicas: { llm_proveedor: 'groq' } }), 'groq');
        assert.equal(llm.proveedorDe({ politicas: { llm_proveedor: 'claude' } }), 'claude');
        assert.equal(llm.proveedorDe({ politicas: {} }), llm.PROVEEDOR, 'sin elección: el de por defecto');
        assert.equal(llm.proveedorDe({ politicas: { llm_proveedor: 'otro' } }), llm.PROVEEDOR, 'valor raro: el de por defecto');
        assert.deepEqual(llm.disponibles().sort(), ['claude', 'groq']);
    } finally {
        process.env.ANTHROPIC_API_KEY = antes.a ?? '';
        process.env.GROQ_API_KEY = antes.g ?? '';
    }
});

test('si falta la clave del proveedor elegido, usa el de por defecto (no se cae)', () => {
    const antes = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = '';
    try {
        assert.equal(llm.proveedorDe({ nombre: 'X', politicas: { llm_proveedor: 'groq' } }), llm.PROVEEDOR);
    } finally {
        process.env.GROQ_API_KEY = antes ?? '';
    }
});

test('cada proveedor usa su modelo', () => {
    if (!process.env.LLM_MODELO) {
        assert.equal(llm.modeloDe('claude'), 'claude-haiku-5-5');
        assert.equal(llm.modeloDe('groq'), 'openai/gpt-oss-120b');
    }
});

test('gemini es una opción más del interruptor', () => {
    const antes = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'g-test';
    try {
        assert.equal(llm.proveedorDe({ politicas: { llm_proveedor: 'gemini' } }), 'gemini');
        assert.ok(llm.modeloDe('gemini').startsWith('gemini'));
        const c = llm.clienteDe('gemini');
        assert.equal(typeof c.chat.completions.create, 'function');
    } finally {
        process.env.GEMINI_API_KEY = antes ?? '';
    }
});
