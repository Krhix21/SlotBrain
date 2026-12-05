# Despliegue en Render

SlotBrain es un servicio Node sin paso de build: no hay navegador, ni
compilación, ni disco que montar. Todo el estado vive en Supabase.

## Requisitos

- Cuenta en Render y el repositorio en GitHub
- Proyecto de Supabase con la base migrada
- Cuenta de Groq (`GROQ_API_KEY`)
- App de Meta con WhatsApp Cloud API
- *(Opcional)* Google Cloud con la API de Calendar, si usarás `GOOGLE_CALENDAR_ON=true`
- *(Opcional)* Endpoint de voz en Modal, si quieres responder notas de voz con voz clonada

## 1. Base de datos

En el SQL Editor de Supabase:

- **Base nueva:** ejecuta `supabase-schema.sql` y después las migraciones
  que falten.
- **Base existente:** ejecuta en orden las migraciones pendientes, de
  `supabase-migracion-v2.sql` a `supabase-migracion-v12-lista-espera.sql`.
  Son idempotentes: ejecutar una que ya estaba aplicada no rompe nada.

El README tiene la tabla de qué agrega cada migración.

## 2. Antes de desplegar

```bash
npm test     # reglas del código, sin red: debe pasar todo
```

Si cambiaste prompts o tools, corre también los evals (ver `evals/README.md`).

El `.gitignore` ya excluye `node_modules`, `.env` y los resultados de evals.

## 3. Web Service en Render

| Campo | Valor |
|---|---|
| Runtime | Node |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| Health check path | `/health` |

También hay un `Dockerfile` (Node 22 slim) si prefieres desplegar como
contenedor; para este proyecto el servicio Node nativo de Render es más simple.

## 4. Variables de entorno

```
# IA
GROQ_API_KEY=

# Base de datos
SUPABASE_URL=
SUPABASE_KEY=

# WhatsApp (Meta)
META_VERIFY_TOKEN=
META_APP_SECRET=
META_PHONE_NUMBER_ID=
META_WHATSAPP_TOKEN=
APP_ENCRYPTION_KEY=

# Google Calendar (opcional)
GOOGLE_CALENDAR_ON=false
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=https://tu-servicio.onrender.com/auth/google/callback
SECRETO_ENLACE=

# Voz clonada (opcional)
MODAL_VOICE_URL=

# Servidor y panel
PUBLIC_URL=https://tu-servicio.onrender.com
ADMIN_USER=
ADMIN_PASSWORD=
```

Notas:

- **`PORT`:** no lo pongas. Render asigna el puerto y la app lo lee solo.
- **Varios números de WhatsApp:** usa `META_TOKENS_JSON` en **una sola
  línea**: `{"111111111111111":"token-a","222222222222222":"token-b"}`.
  Los tokens que se conectan desde el panel se guardan cifrados con
  `APP_ENCRYPTION_KEY`. **No pierdas esa clave:** sin ella hay que volver a
  conectar los números.
- **`ADMIN_USER` / `ADMIN_PASSWORD`:** solo crean el superadmin la primera vez,
  cuando la tabla `usuarios_admin` está vacía. Después los usuarios se manejan
  desde el panel o con `npm run crear-usuario`.
- **`GOOGLE_CALENDAR_ON=false`:** el bot usa los horarios del panel y la base
  de datos. Con `true` sincroniza con el Google Calendar de cada profesional.
- **`SECRETO_ENLACE`:** firma los enlaces para vincular Google Calendar. Si
  queda vacío se usa `GOOGLE_CLIENT_SECRET`; si no hay ninguno, el panel no
  genera enlaces.
- **`MODAL_VOICE_URL` vacío:** las notas de voz se entienden igual, pero se
  responden por texto.

Genera `APP_ENCRYPTION_KEY` y `SECRETO_ENLACE` con:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 5. Meta: conectar el webhook

Con el servicio ya desplegado, en la app de Meta → WhatsApp → Webhooks:

- **Callback URL:** `https://tu-servicio.onrender.com/webhook/whatsapp`
- **Verify token:** el mismo de `META_VERIFY_TOKEN`
- Suscríbete al campo **messages**

Meta hace un GET para verificar y luego un POST por cada mensaje. El servidor
responde 200 de inmediato, procesa en segundo plano y verifica la firma con
`META_APP_SECRET`.

## 6. Google Cloud (solo con Calendar activo)

En **Authorized redirect URIs** agrega exactamente:

```
https://tu-servicio.onrender.com/auth/google/callback
```

Mientras la app de Google esté en modo **Testing**, solo pueden autorizar los
correos en *Test users* y los `refresh_token` caducan a los 7 días. Para uso
real, publica la app.

## 7. Primer arranque

El log debe mostrar algo así:

```
🚀 Servidor escuchando en el puerto 10000
📱 SlotBrain (bot de citas por WhatsApp, Meta Cloud API) iniciado.
🕘 Scheduler de notificaciones activo (cada minuto, con digest).
✅ 1 número(s) de respuesta activo(s):
   • 573001234567 → 123456789012345
```

Luego entra a `https://tu-servicio.onrender.com/admin.html` y configura
empresa, número, profesionales y servicios (pasos en el README).

Si sale `No hay ningún número activo en numeros_bot`, el servidor está vivo
pero ignorará los mensajes hasta que registres el número en el panel.

## Plan de Render

El plan gratuito duerme la instancia tras 15 minutos sin tráfico y tarda unos
segundos en despertar. Para un bot de citas eso pesa:

- el primer mensaje tras un rato sin uso puede tardar o llegar a Meta como
  error (Meta lo reintenta más tarde),
- el **scheduler** (recordatorios, resumen matutino, ofertas de lista de
  espera) no corre mientras la instancia duerme.

Para un negocio real usa el plan **Starter** o superior. El gratuito sirve para
pruebas.

## Health check

`GET /health` consulta Supabase y responde `{"ok":true,"supabase":true}`.
Si Supabase no responde devuelve 503, y Render reinicia el servicio.

## Problemas frecuentes

**"El número X no está registrado en numeros_bot"**
El número se guardó con otro formato. La tabla guarda solo dígitos, con código
de país y sin `+`. Ej.: `573001234567`.

**El bot responde pero no ofrece horas**
- Sin Calendar (`GOOGLE_CALENDAR_ON=false`): revisa el horario de la empresa
  o del profesional y que el servicio tenga duración.
- Con Calendar: el profesional no tiene Google enlazado
  (`⚠️ N profesional(es) sin Google Calendar` en el log). El bot prefiere no
  ofrecer horas que no puede verificar.

**El dueño escribe y el bot lo trata como cliente**
Registra su teléfono en el panel (usuario propietario/staff o ficha del
profesional), con código de país.

**Errores de Meta al enviar.** El log los explica en lenguaje claro
(`erroresMeta.js`). Los más comunes:

| Código | Qué significa |
|---|---|
| 131047 | Pasaron más de 24 h desde el último mensaje del cliente: solo se puede escribir con una plantilla aprobada |
| 131049 | Meta frenó el mensaje para proteger al usuario de exceso de mensajes |
| 131030 | Número de prueba: el destinatario no está en la lista permitida |
| 190 | Token de Meta inválido o vencido: genera uno nuevo |

**El token de Google dejó de funcionar**
Con la app de Google en modo Testing, los `refresh_token` caducan a los 7
días. Vuelve a enlazar el calendario desde el panel o publica la app.
