// ============================================================
// Configuración del modelo de lenguaje (LLM), en un solo lugar.
//
// El agente (bot.js, agenteDueno.js) y los evals llaman a
// `crearClienteLLM().chat.completions.create({...})` con mensajes, tools y
// tool_choice en formato OpenAI. Aquí se elige el proveedor y, si es Claude,
// se traduce esa petición a la API de Mensajes de Anthropic con el SDK
// oficial (@anthropic-ai/sdk) y la respuesta vuelve al mismo formato. Así
// cambiar de proveedor no toca el resto del código, y los evals dicen si el
// modelo nuevo rinde igual.
//
// Variables de entorno:
//   LLM_PROVEEDOR   'claude' | 'gemini' | 'groq': el proveedor POR DEFECTO.
//                   Si se omite: claude si hay ANTHROPIC_API_KEY, si no gemini
//                   si hay GEMINI_API_KEY, si no groq.
//   GEMINI_API_KEY  clave de Gemini (aistudio.google.com). Se usa por su API
//                   compatible con OpenAI.
//   LLM_MODELO_GEMINI  modelo de Gemini (default gemini-3-flash-preview).
//
// Interruptor por empresa (sin redesplegar): el superadmin elige en el panel
// (Empresas → Modelo de IA) y se guarda en empresas.politicas.llm_proveedor.
// proveedorDe(empresa) lo respeta si hay clave para ese proveedor; si no,
// usa el de por defecto.
//   ANTHROPIC_API_KEY  clave de Claude.
//   GROQ_API_KEY    clave de Groq (chat si LLM_PROVEEDOR=groq, y SIEMPRE para
//                   transcribir notas de voz con Whisper: Claude no transcribe).
//   LLM_MODELO      modelo de chat. Por defecto claude-haiku-5-5 (Claude) u
//                   openai/gpt-oss-120b (Groq).
//   LLM_ESFUERZO    solo Claude: low | medium | high (default low: respuestas
//                   cortas y rápidas para WhatsApp).
//   LLM_RESPALDO    proveedor de respaldo si el principal falla (sin saldo,
//                   límite, caída, sin red). Default 'groq'; 'ninguno' lo apaga.
//                   Si la falla es de saldo o de clave, el principal se salta
//                   15 minutos y luego se reintenta solo.
// ============================================================

const PROVEEDOR = (process.env.LLM_PROVEEDOR
    || (process.env.ANTHROPIC_API_KEY ? 'claude' : process.env.GEMINI_API_KEY ? 'gemini' : 'groq')).trim().toLowerCase();

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

const MODELOS_POR_DEFECTO = {
    claude: 'claude-haiku-5-5',
    gemini: process.env.LLM_MODELO_GEMINI || 'gemini-3-flash-preview',
    groq: 'openai/gpt-oss-120b'
};

const MODELO = process.env.LLM_MODELO || MODELOS_POR_DEFECTO[PROVEEDOR] || MODELOS_POR_DEFECTO.groq;

const ESFUERZO = (process.env.LLM_ESFUERZO || 'low').trim().toLowerCase();

const PROVEEDORES = ['claude', 'gemini', 'groq'];

const VARIABLE_CLAVE = { claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY' };

function apiKeyDe(proveedor = PROVEEDOR) {
    const propia = process.env[VARIABLE_CLAVE[proveedor]];
    const generica = proveedor === PROVEEDOR ? process.env.LLM_API_KEY : '';
    return (propia || generica || '').trim();
}

function apiKeyLLM() {
    return apiKeyDe(PROVEEDOR);
}

/** Modelo de cada proveedor. LLM_MODELO solo aplica al proveedor por defecto. */
function modeloDe(proveedor = PROVEEDOR) {
    if (process.env.LLM_MODELO && proveedor === PROVEEDOR) return process.env.LLM_MODELO;
    return MODELOS_POR_DEFECTO[proveedor] || MODELOS_POR_DEFECTO.groq;
}

/** Proveedores con clave configurada en este servidor. */
function disponibles() {
    return PROVEEDORES.filter(p => apiKeyDe(p));
}

/**
 * Proveedor para una empresa: el que eligió el superadmin en el panel
 * (politicas.llm_proveedor) si hay clave para él; si no, el de por defecto.
 */
function proveedorDe(empresa) {
    const elegido = String(empresa?.politicas?.llm_proveedor || '').trim().toLowerCase();
    if (PROVEEDORES.includes(elegido) && apiKeyDe(elegido)) return elegido;
    if (elegido && PROVEEDORES.includes(elegido)) {
        console.warn(`⚠️  ${empresa?.nombre || 'Empresa'} pide ${elegido} pero falta su clave; se usa ${PROVEEDOR}.`);
    }
    return PROVEEDOR;
}

/** Clave para transcribir notas de voz (Groq Whisper), sea cual sea el LLM de chat. */
function apiKeyTranscripcion() {
    const clave = process.env.GROQ_API_KEY || (PROVEEDOR === 'groq' ? process.env.LLM_API_KEY : '');
    return (clave || '').trim();
}

// ── Traducción OpenAI → Claude ─────────────────────────────────

function textoDe(contenido) {
    if (typeof contenido === 'string') return contenido;
    if (Array.isArray(contenido)) return contenido.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
    return contenido == null ? '' : String(contenido);
}

/**
 * Los mensajes 'system' van al campo `system`. La conversación debe empezar
 * y terminar con el usuario (Claude no acepta prefill del asistente).
 */
function mensajesParaClaude(mensajes = []) {
    const system = mensajes.filter(m => m.role === 'system').map(m => textoDe(m.content)).join('\n\n');
    const conversacion = mensajes
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: textoDe(m.content) }))
        .filter(m => m.content.trim());
    if (!conversacion.length || conversacion[0].role !== 'user') {
        conversacion.unshift({ role: 'user', content: '(Inicio de la conversación.)' });
    }
    if (conversacion[conversacion.length - 1].role !== 'user') {
        conversacion.push({ role: 'user', content: '(Continúa.)' });
    }
    return { system, messages: conversacion };
}

function toolsParaClaude(tools) {
    if (!Array.isArray(tools) || !tools.length) return undefined;
    return tools.map(t => ({
        name: t.function.name,
        description: t.function.description || '',
        input_schema: t.function.parameters || { type: 'object', properties: {} }
    }));
}

function peticionParaClaude(params) {
    const { system, messages } = mensajesParaClaude(params.messages);
    const peticion = {
        model: params.model || MODELO,
        // El pensamiento cuenta para max_tokens: dejar margen.
        max_tokens: params.max_tokens || 2048,
        messages,
        output_config: { effort: ESFUERZO }
    };
    if (system) peticion.system = system;
    const tools = toolsParaClaude(params.tools);
    if (tools) {
        peticion.tools = tools;
        // El agente ejecuta una sola tool por mensaje.
        peticion.tool_choice = params.tool_choice === 'none'
            ? { type: 'none' }
            : { type: 'auto', disable_parallel_tool_use: true };
    }
    // temperature / top_p: Claude Haiku 5.5 los rechaza (400); no se envían.
    return peticion;
}

/** Respuesta de Claude → forma OpenAI que espera el resto del código. */
function respuestaComoOpenAI(r) {
    const bloques = Array.isArray(r?.content) ? r.content : [];
    // Si Claude se negó (stop_reason 'refusal'), no se ejecuta ninguna tool.
    const usarTools = r?.stop_reason !== 'refusal';
    const toolCalls = usarTools
        ? bloques.filter(b => b.type === 'tool_use').map(b => ({
            id: b.id,
            type: 'function',
            function: { name: b.name, arguments: JSON.stringify(b.input || {}) }
        }))
        : [];
    const texto = bloques.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    const entrada = r?.usage?.input_tokens || 0;
    const salida = r?.usage?.output_tokens || 0;
    return {
        model: r?.model,
        choices: [{
            index: 0,
            finish_reason: r?.stop_reason || null,
            message: { role: 'assistant', content: texto, tool_calls: toolCalls.length ? toolCalls : undefined }
        }],
        usage: { prompt_tokens: entrada, completion_tokens: salida, total_tokens: entrada + salida }
    };
}

function crearClienteClaude(opciones = {}) {
    const AnthropicSdk = require('@anthropic-ai/sdk');
    const Anthropic = AnthropicSdk.default || AnthropicSdk;
    const cliente = new Anthropic({ apiKey: apiKeyDe('claude') || undefined, ...opciones });
    return {
        chat: {
            completions: {
                async create(params) {
                    const r = await cliente.messages.create(peticionParaClaude(params));
                    return respuestaComoOpenAI(r);
                }
            }
        }
    };
}

/** Cliente de chat. `opciones` se pasa al SDK (ej. maxRetries). */
function crearClienteLLM(opciones = {}, proveedor = PROVEEDOR) {
    if (proveedor === 'claude') return crearClienteClaude(opciones);
    if (proveedor === 'gemini') {
        // API de Gemini compatible con OpenAI: misma forma de petición y respuesta.
        const OpenAISdk = require('openai');
        const OpenAI = OpenAISdk.default || OpenAISdk.OpenAI || OpenAISdk;
        return new OpenAI({ apiKey: apiKeyDe('gemini'), baseURL: GEMINI_BASE_URL, ...opciones });
    }
    const Groq = require('groq-sdk');
    return new Groq({ apiKey: apiKeyDe('groq'), ...opciones });
}

// ── Respaldo automático ────────────────────────────────────────

const PAUSA_SIN_SALDO_MS = 15 * 60 * 1000;
const pausados = new Map(); // proveedor -> ms hasta el que no se usa
const clientesBase = new Map();

function clienteBase(proveedor) {
    if (!clientesBase.has(proveedor)) clientesBase.set(proveedor, crearClienteLLM({}, proveedor));
    return clientesBase.get(proveedor);
}

/** Proveedor de respaldo para `proveedor`, o null si no hay (o está apagado). */
function respaldoPara(proveedor) {
    const r = (process.env.LLM_RESPALDO || 'groq').trim().toLowerCase();
    if (r === 'ninguno' || r === proveedor || !PROVEEDORES.includes(r) || !apiKeyDe(r)) return null;
    return r;
}

/** Sin saldo / sin cupo / clave inválida: no tiene sentido reintentar enseguida. */
function esFaltaDeSaldo(error) {
    const status = error?.status;
    const texto = String(error?.message || '') + ' ' + JSON.stringify(error?.error || '');
    return [401, 402, 403].includes(status)
        || /credit balance|billing|insufficient|quota|spend(ing)? limit|payment/i.test(texto);
}

function estadoRespaldo() {
    const ahora = Date.now();
    return [...pausados.entries()]
        .filter(([, hasta]) => hasta > ahora)
        .map(([proveedor, hasta]) => ({ proveedor, hasta: new Date(hasta).toISOString(), respaldo: respaldoPara(proveedor) }));
}

/**
 * Cliente del proveedor con respaldo: si el principal falla, el mismo mensaje
 * lo responde el respaldo (con su propio modelo). Así un cliente nunca recibe
 * "problemas técnicos" porque se acabó el saldo de Claude.
 */
function clienteDe(proveedor = PROVEEDOR) {
    const principal = clienteBase(proveedor);
    return {
        chat: {
            completions: {
                async create(params) {
                    const respaldo = respaldoPara(proveedor);
                    const usarRespaldo = () => clienteBase(respaldo).chat.completions
                        .create({ ...params, model: modeloDe(respaldo) });

                    if (respaldo && (pausados.get(proveedor) || 0) > Date.now()) return usarRespaldo();
                    try {
                        return await principal.chat.completions.create(params);
                    } catch (error) {
                        if (!respaldo) throw error;
                        const motivo = error?.status || error?.code || 'sin conexión';
                        if (esFaltaDeSaldo(error)) {
                            pausados.set(proveedor, Date.now() + PAUSA_SIN_SALDO_MS);
                            console.error(`🚨 ${proveedor} sin saldo o con la clave inválida (${motivo}). ` +
                                `Responde ${respaldo} los próximos 15 min. Revisa los créditos.`);
                        } else {
                            console.warn(`⚠️  ${proveedor} falló (${motivo}); este mensaje lo responde ${respaldo}.`);
                        }
                        return usarRespaldo();
                    }
                }
            }
        }
    };
}

module.exports = {
    PROVEEDOR,
    PROVEEDORES,
    MODELO,
    apiKeyLLM,
    apiKeyDe,
    modeloDe,
    disponibles,
    proveedorDe,
    clienteDe,
    respaldoPara,
    esFaltaDeSaldo,
    estadoRespaldo,
    // Para los tests: permite poner clientes falsos.
    _clientesBase: clientesBase,
    _pausados: pausados,
    apiKeyTranscripcion,
    crearClienteLLM,
    // Expuestas para los tests unitarios.
    mensajesParaClaude,
    peticionParaClaude,
    respuestaComoOpenAI
};
