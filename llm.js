// ============================================================
// Configuración del modelo de lenguaje (LLM), en un solo lugar.
//
// Producción (bot.js, voz.js) y los evals usan lo que se define aquí.
// Para cambiar de proveedor en el futuro se cambia SOLO este archivo:
// `crearClienteLLM` debe devolver un objeto con
// `chat.completions.create(...)` (formato OpenAI).
//
// Variables de entorno:
//   LLM_API_KEY  clave del proveedor (si falta, se usa GROQ_API_KEY)
//   LLM_MODELO   modelo de chat (por defecto openai/gpt-oss-120b)
// ============================================================

const Groq = require('groq-sdk');

const MODELO = process.env.LLM_MODELO || 'openai/gpt-oss-120b';

function apiKeyLLM() {
    return (process.env.LLM_API_KEY || process.env.GROQ_API_KEY || '').trim();
}

/** Cliente de chat del proveedor actual. `opciones` se pasa tal cual (ej. maxRetries). */
function crearClienteLLM(opciones = {}) {
    return new Groq({ apiKey: apiKeyLLM(), ...opciones });
}

module.exports = { MODELO, apiKeyLLM, crearClienteLLM };
