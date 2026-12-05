# SlotBrain

**Agente de IA que gestiona la agenda de un negocio por WhatsApp.**
Agenda, mueve, cancela y recuerda citas hablando con los clientes, y además
ayuda al dueño y a su equipo a operar el día desde el mismo número.

Multi-empresa y multi-profesional desde un solo despliegue · Meta WhatsApp
Cloud API · cualquier LLM (configurable en `llm.js`) · Supabase · agenda propia (sin calendario externo).

---

## Qué hace

**Para los clientes**
- 🗓️ **Agenda, mueve y cancela citas** conversando en lenguaje natural: solo
  ofrece horas realmente libres y nunca inventa servicios ni precios.
- 🔔 **Recordatorios con confirmación:** el cliente responde SÍ (queda
  confirmada) o NO (el agente ofrece reagendar).
- ⏳ **Lista de espera:** si la hora que quiere está ocupada y se libera, el
  primero de la lista recibe la oferta por WhatsApp con una ventana corta.
- 🕒 **Citas sin confirmar:** si el cliente no responde al recordatorio, el agente
  les pregunta al **profesional asignado y al dueño** si libera el turno; vale la
  primera respuesta y al otro se le avisa lo decidido. Con SÍ, la cita se
  cancela, se avisa al cliente y el hueco se ofrece a la lista de espera.
- 🎙️ **Notas de voz:** entiende audios (transcripción con Whisper) y responde con la voz
  clonada del negocio (Qwen3-TTS en Modal).
- ✍️ **"Escribiendo...":** mientras el agente piensa la respuesta, el cliente ve
  "escribiendo..." en WhatsApp (se renueva si la respuesta tarda).
- 🧠 **Memoria:** recuerda el nombre del cliente, su último servicio y su último profesional.
- 🙋 **Paso a una persona:** el modelo entiende cuándo el cliente quiere hablar
  con alguien o tiene un reclamo; avisa al dueño con el número del cliente para
  que lo contacte, y el agente **sigue atendiendo** (nunca deja el chat en silencio).

**Para el dueño y el equipo** (escriben al mismo número del negocio)
- Ver la agenda del día, marcar citas como confirmadas, completadas, no
  asistió o canceladas, crear bloqueos y buscar clientes.
- Lo masivo o destructivo (cancelar un día, bloquear un día completo) siempre
  pide **confirmación SÍ/NO** antes de ejecutarse, y todo queda en auditoría.
- Un profesional solo ve y opera **su propia** agenda.
- Resumen matutino de la agenda para el propietario.

**Para cada negocio**
- Panel web multi-empresa con usuarios por rol (superadmin, propietario, staff).
- Estilo de conversación por negocio (tú/usted, tono, emojis) y terminología
  del nicho (barbero, doctora, especialista…).
- Su propio número de WhatsApp, zona horaria, horarios, servicios y profesionales.

## Arquitectura

```
                 ┌──────────── Meta WhatsApp Cloud API ────────────┐
Cliente / Dueño ─┤  texto o nota de voz                            │
                 └──────────────────┬──────────────────────────────┘
                                    ▼
                    server.js  ·  firma + deduplicación del webhook
                                    ▼
             numeros.js  →  ¿qué empresa es dueña de este número?
                                    ▼
                roles.js  →  ¿quién escribe? cliente · dueño · staff · profesional
                     ┌──────────────┴───────────────┐
                     ▼                              ▼
            bot.js (modo cliente)          agenteDueno.js (modo dueño)
            ver_slots · agendar            ver_agenda · marcar_estado
            cancelar · modificar           crear_bloqueo · buscar_cliente
            lista de espera                rellenar_hueco
                     └──────────────┬───────────────┘
                                    ▼
         disponibilidad.js · agenda.js · Supabase (agenda propia)
```

El **número de WhatsApp identifica a la empresa**, no al profesional: un
mismo número atiende a varios profesionales y un mismo despliegue atiende a
varias empresas.

### Flujo de una reserva

1. El cliente pide un servicio y una fecha.
2. El modelo llama a `ver_slots`, que combina el horario del profesional (o el
   de la empresa), la duración del servicio, las citas existentes y los
   `bloqueos`. Todo vive en Supabase: no hay calendario externo.
3. El agente ofrece horas reales y guarda la propuesta (caduca en 30 min).
4. Con el "sí" del cliente **se vuelve a verificar la disponibilidad** antes de
   escribir la cita: otra persona pudo tomar esa hora entre tanto.

## Inicio rápido

**Requisitos:** Node 18+ (probado en 22), un proyecto de Supabase y una clave
de un proveedor de LLM. Para producción, además una app de Meta con WhatsApp.

```bash
npm install
cp .env.example .env     # llénalo (ver tabla abajo)
npm start                # http://localhost:3000
```

Panel: `http://localhost:3000/admin.html` · Salud: `/health`

### Primeros pasos en el panel

1. **Empresas:** crea el negocio con su zona horaria.
2. **Números:** registra el número de WhatsApp (con código de país, sin `+`)
   y su `phone_number_id` de Meta.
3. **Profesionales:** crea al menos uno.
4. **Servicios:** crea los servicios con precio y duración.

### Usuarios del panel

Al arrancar con la tabla `usuarios_admin` vacía, se crea el superadmin con
`ADMIN_USER` / `ADMIN_PASSWORD`. El resto se crea así:

```bash
npm run crear-usuario -- dueno@negocio.com Clave123 --propietario "Mi Negocio"
npm run crear-usuario -- staff@negocio.com Clave123 --staff "Mi Negocio"
npm run crear-usuario -- yo@correo.com Clave123 --superadmin
```

Para usar el **modo dueño** por WhatsApp, registra en el panel el teléfono del
propietario o staff (o el del profesional en su ficha).

## Configuración

### Modelo de lenguaje

El agente usa **Claude Haiku 5.5** (`claude-haiku-5-5`): el modelo más
económico de Claude ($0,10 / $0,50 por millón de tokens de entrada / salida),
rápido y bueno usando herramientas. Todo se configura en `llm.js`, que habla con
la API de Claude mediante el SDK oficial (`@anthropic-ai/sdk`); el agente y los
evals no cambian si se cambia de proveedor (`LLM_PROVEEDOR=groq` vuelve a
Groq). Las notas de voz se siguen transcribiendo con Groq Whisper, porque
Claude no transcribe audio.

**Interruptor Claude / Gemini / Groq sin redesplegar:** en el panel, el
superadmin abre **Empresas → editar → "Modelo de IA del agente"** y elige
*Claude Haiku 5.5*, *Gemini Flash*, *Groq* o *Por defecto del servidor*. Se aplica desde el siguiente mensaje de
esa empresa. Si el proveedor elegido no tiene clave en el servidor, el agente
usa el de por defecto (no se cae).

**Respaldo automático:** si Claude falla (sin saldo, límite, caída o sin red),
ese mismo mensaje lo responde Groq y el cliente no nota nada. Si la falla es
por saldo o por la clave, Claude se salta 15 minutos y luego se reintenta solo;
el panel lo muestra en "Modelo de IA del agente". `LLM_RESPALDO=ninguno` lo apaga.

**Sin cobros de más:** la API de Claude es prepago. Con **Auto reload apagado**
(Console → Settings → Billing) nunca cobra más de los créditos cargados; al
agotarse, responde Groq. Recomendado además un límite de gasto en el workspace.

### Variables de entorno

| Variable | Para qué |
|---|---|
| `ANTHROPIC_API_KEY` | Clave de Claude (modelo de lenguaje del agente) |
| `LLM_PROVEEDOR` | *(opcional)* `claude` o `groq`. Por defecto `claude` si hay `ANTHROPIC_API_KEY` |
| `LLM_MODELO` | *(opcional)* Por defecto `claude-haiku-5-5` |
| `LLM_ESFUERZO` | *(opcional, Claude)* `low` / `medium` / `high`. Por defecto `low` |
| `GEMINI_API_KEY` | *(opcional)* Gemini como modelo del agente (nivel gratis con límites) |
| `LLM_MODELO_GEMINI` | *(opcional)* Por defecto `gemini-3-flash-preview` |
| `GROQ_API_KEY` | Transcripción de notas de voz (Whisper) |
| `SUPABASE_URL` / `SUPABASE_KEY` | Base de datos |
| `META_VERIFY_TOKEN` | Lo eliges tú; debe coincidir con el de Meta |
| `META_APP_SECRET` | Verifica la firma de cada webhook |
| `META_PHONE_NUMBER_ID` / `META_WHATSAPP_TOKEN` | Número principal y su token |
| `META_TOKENS_JSON` | `{"<phone_number_id>": "<token>"}` para varios números |
| `APP_ENCRYPTION_KEY` | Cifra (AES-256-GCM) los tokens de Meta guardados por número |
| `MODAL_VOICE_URL` | Endpoint de la voz clonada. Vacío = responde los audios por texto |
| `PORT` | Puerto del servidor (3000 por defecto) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | Solo para crear el superadmin inicial |

Genera los secretos con:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Meta (WhatsApp)

1. App de Meta → WhatsApp → API Setup: ahí están el `Phone Number ID` y el token.
2. Webhooks → Callback URL: `https://tu-dominio.com/webhook/whatsapp`.
3. Suscríbete al campo **messages** con el mismo `META_VERIFY_TOKEN` del `.env`.

### Base de datos

En el SQL Editor de Supabase ejecuta `supabase-schema.sql` y después los
archivos `supabase-migracion-*.sql` en orden numérico. Se pueden volver a
ejecutar sin romper nada.

### Citas sin confirmar

Se configura por empresa en `empresas.politicas`:

| Clave | Por defecto | Qué hace |
|---|---|---|
| `sin_confirmar_activo` | `true` | Activa o desactiva el aviso |
| `sin_confirmar_espera_min` | `45` | Minutos sin respuesta al recordatorio antes de avisar |
| `sin_confirmar_minimo_min` | `30` | No avisa si falta menos que esto para la cita |

El aviso usa el recordatorio al cliente (`recordatorio_cliente_horas`, 2 h por
defecto). La pregunta vale hasta la hora de la cita; si el cliente confirma
antes, no se libera nada.

### Zona horaria

Todo se calcula con la zona IANA de cada empresa (`America/Bogota`,
`America/Mexico_City`, `Europe/Madrid`…), con horario de verano incluido.
En `citas`, `fecha` y `hora` son la hora local que ve el cliente e
`inicio_utc` es el instante real.

## Pruebas y evals

Ninguna prueba pasa por Meta: las conversaciones entran directo por la
función del webhook y el envío a WhatsApp se intercepta. Todo vive en
[`evals/`](evals/README.md).

```bash
npm test                                    # reglas del código, sin red (segundos)
npm run eval:modelo-dueno -- --repetir 3    # ¿el modelo elige bien tool y datos?
npm run eval:conversacion-dueno             # conversación completa del dueño, verificando la base
npm run eval:conversacion-cliente -- --sin-juez   # conversaciones completas de clientes
```

Las de conversación usan solo la empresa de PRUEBA y teléfonos falsos, y
borran sus datos al terminar.

## Seguridad

- Firma del webhook verificada con `timingSafeEqual`, y deduplicación para no
  procesar dos veces el mismo mensaje.
- Panel con login por usuario y rol; toda la API filtrada por empresa (salvo
  superadmin). Límite de 5 intentos fallidos → bloqueo de 15 minutos.
- Los `PUT` del panel aceptan solo campos de una lista blanca.
- Tokens de Meta cifrados y nunca expuestos por la API.
- Modo dueño: confirmación para acciones masivas, permisos por rol y registro
  en `auditoria_agente`.

## Estructura del proyecto

| Archivo | Responsabilidad |
|---|---|
| `server.js` | Express, webhook, firma, deduplicación |
| `whatsappCloud.js` · `tokensMeta.js` · `erroresMeta.js` | Graph API, tokens cifrados por número, errores de Meta legibles |
| `numeros.js` · `roles.js` | Número → empresa · remitente → rol |
| `bot.js` | Modo cliente: prompt, tools y flujo de confirmación |
| `agenteDueno.js` | Modo dueño/staff/profesional |
| `llm.js` | Modelo compartido entre el agente y los evals |
| `estilo.js` · `memoria.js` | Estilo por negocio · memoria de clientes |
| `disponibilidad.js` · `agenda.js` | Cálculo de turnos · alta, baja y cambio de citas |
| `listaEspera.js` · `ofertas.js` | Lista de espera y ofertas de turnos liberados |
| `sinConfirmar.js` | Citas sin confirmar: aviso al profesional y liberación del turno |
| `notificaciones.js` | Recordatorios, resumen matutino, avisos al dueño |
| `voz.js` · `modal/` | Transcripción y voz clonada |
| `conversaciones.js` | Estado de cada conversación |
| `tiempo.js` | Zonas horarias y fechas |
| `admin.js` · `public/` | API y páginas del panel, landing y legales |
| `evals/` | Pruebas unitarias, eval del modelo y conversaciones end-to-end |
| `scripts/crear-usuario.js` | Crear usuarios del panel |

## Documentación

- [`DESPLEGUE-RENDER.md`](DESPLEGUE-RENDER.md): despliegue en Render
- [`DEPLOY-TESTING.md`](DEPLOY-TESTING.md): prueba con un profesional y un cliente
- [`evals/README.md`](evals/README.md): cómo probar el agente
- [`docs/CODEBASE.md`](docs/CODEBASE.md): mapa técnico del código
- [`docs/ROADMAP-MULTITENANT.md`](docs/ROADMAP-MULTITENANT.md): hoja de ruta
