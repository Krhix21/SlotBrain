// ============================================================
// Configuración compartida del modelo de lenguaje.
//
// Vive aparte para que producción (bot.js) y los evals (evals/) usen
// exactamente el mismo modelo: si cambia aquí, cambia en los dos.
// ============================================================

const MODELO = process.env.LLM_MODELO || 'openai/gpt-oss-120b';

module.exports = { MODELO };
