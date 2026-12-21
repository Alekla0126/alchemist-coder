# Alchemist Coder Web

Vista previa de código abierto bajo AGPL-3.0. Desde la web puedes iniciar y cancelar una comprobación por cada equipo (Calidad, Desarrollo, Ventas, Finanzas y Marketing). Organización muestra el estado, los pasos y el resultado. El servidor ejecuta la comprobación y guarda su historial. Puedes cerrar el navegador y el IDE mientras el servidor sigue trabajando.

## Arrancar en un VPS

Con Docker y el plugin Compose instalados:

```sh
cd apps/web
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
openssl rand -hex 32
```

Pon los dos valores generados en `.env`, uno en `ALCHEMIST_WEB_TOKEN` y el otro en `ALCHEMIST_IDE_TOKEN`. Usa la clave web para entrar a la consola y la clave de lectura para conectar el IDE. Para una instalación en Internet, configura `ALCHEMIST_WEB_ORIGIN` con el origen HTTPS de la consola, por ejemplo `https://dashboard.example.org`. Configura el proxy TLS del VPS para reenviar ese origen a `127.0.0.1:8787`.

```sh
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:8787/healthz
```

Docker reinicia el servicio si se detiene. El volumen `organization-data` conserva el historial y debe mantenerse entre actualizaciones. Usa una instancia del servicio por volumen. Si el servicio se reinicia durante una tarea, su recibo aparece como **Interrumpida** y puedes volver a iniciarla.

## Abrir Organización en el IDE

Compila el IDE Community desde la misma revisión. Desde la raíz del repositorio, con Node.js 22.13 o posterior y pnpm 8.15.9:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

1. Abre la consola web e inicia sesión con `ALCHEMIST_WEB_TOKEN`.
2. En el IDE, abre **Organización → Organización del servidor**. Introduce el origen de la consola y `ALCHEMIST_IDE_TOKEN`.
3. Pulsa **Iniciar comprobación** en la web. El identificador, los pasos y el resultado aparecen en ambos lugares.

Si el sistema tiene un llavero disponible para Electron, el IDE guarda cifrada la clave para el próximo inicio. Para lanzar el IDE desde un servicio o en un entorno sin llavero, define `ALCHEMIST_ORG_URL` y `ALCHEMIST_ORG_TOKEN` en su entorno de ejecución.

## Desarrollo y verificación

Para abrir la consola localmente sin Docker, define las claves distintas en el entorno y ejecuta `pnpm web:start` desde la raíz. Abre `http://127.0.0.1:8787`. El historial local se guarda en `data/organization.json` por defecto. `pnpm web:test` verifica el contrato HTTP, los permisos y el diario de ejecución.

El flujo **Web MVP** abre la consola con Chromium y el IDE Community con Electron en una VM Linux de GitHub Actions. Inicia una ejecución desde la web, cierra el proceso de escritorio, verifica que el servidor sigue trabajando y vuelve a abrir el mismo perfil del IDE. El artefacto `web-ide-evidence` contiene el recibo y capturas de ambos clientes.

La comprobación de Calidad verifica el entorno Node, los archivos de la consola y el diario persistente. Desarrollo revisa el estado del repositorio en modo lectura; Ventas verifica la integridad del archivo de estado de la organización; Finanzas todavía no tiene un conector de datos de la empresa, así que reporta "Sin dato"; Marketing pide al CLI de `claude` una recomendación concreta. El MVP ofrece cada equipo con su propia ejecución activa y las 30 ejecuciones más recientes (de todos los equipos) en pantalla. El IDE consulta el mismo registro que la web y usa una clave de solo lectura.
