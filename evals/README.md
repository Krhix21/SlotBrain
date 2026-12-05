# evals/ — todas las pruebas del agente

Ninguna prueba pasa por Meta. Las de conversación llaman directo a
`procesarMensajeWhatsapp` (la función del webhook) e interceptan el envío a
WhatsApp.

| Carpeta | Qué prueba | Usa el LLM | Base de datos | Comando |
|---|---|---|---|---|
| `unitarios/` | Reglas del código: permisos del trabajador, confirmaciones, auditoría, escapes XSS, errores de Meta, límite de login | No | Falsa, en memoria | `npm test` |
| `modelo-dueno/` | ¿El modelo elige la tool y los argumentos correctos en modo dueño? 20 casos | Sí | No | `npm run eval:modelo-dueno -- --repetir 3` |
| `conversacion/cliente.js` | Conversaciones completas de clientes (agendar, mover, cancelar, lista de espera) + juez de naturalidad | Sí | Real, empresa de PRUEBA (limpia al final) | `npm run eval:conversacion-cliente -- --sin-juez` |
| `conversacion/dueno.js` | Conversaciones completas del dueño y trabajador, verificando la base: doble confirmación, contexto, permisos, citas sin confirmar (aviso al profesional → liberar → lista de espera) | Sí | Real, empresa de PRUEBA (limpia al final) | `npm run eval:conversacion-dueno` |
| `conversacion/escalamiento.js` | Paso a una persona: el modelo entiende la intención (sí "pásame con alguien", no "precio por persona"), aviso al dueño con el número, el agente no se calla, sin doble aviso | Sí | Real, empresa de PRUEBA (limpia al final) | `npm run eval:escalamiento` |
| `servidor/login-e2e.js` | Bloqueo tras 5 logins fallidos contra el servidor | No | Real | servidor corriendo + `npm run eval:login-e2e -- <puerto>` |

Los resultados se guardan en `evals/resultados/` (ignorado por git).

## Cuándo correr cuál

- **Cambiaste código** → `npm test` (segundos, gratis).
- **Cambiaste un prompt, una tool o el modelo** → `eval:modelo-dueno` antes y
  después, y comparas el porcentaje. Para otro modelo:
  `LLM_MODELO=llama-3.3-70b-versatile npm run eval:modelo-dueno`.
- **Antes de subir a producción** → las dos de `conversacion/`.

## Seguridad de las pruebas con base real

- Solo usan la empresa "Clinica Sonrisa Dental (PRUEBA)" y rechazan Xheros.
- Fuerzan `GOOGLE_CALENDAR_ON=false`: nada llega a un Google Calendar.
- Usan teléfonos falsos (`5797…`, `5798…`, `5799…`) y números de WhatsApp de prueba inertes.
- `conversacion/dueno.js` usa un reloj simulado en 2030 para no chocar con
  citas reales, y borra dueño, profesionales, citas, bloqueos, auditoría y
  conversaciones de prueba al terminar (`--dejar` para depurar).

## Agregar un caso

- **Modelo:** copia un caso en `modelo-dueno/casos.js`.
- **Conversación de dueño:** copia un escenario en `conversacion/dueno.js`
  (pasos + `verificar` que mira la base).
- **Conversación de cliente:** `conversacion/escenarios-ajuste.js` o
  `escenarios-validacion.js`.

Los mejores casos salen de conversaciones reales que salieron mal.
